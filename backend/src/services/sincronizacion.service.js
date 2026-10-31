// ============================================================================
// services/sincronizacion.service.js — RF-03: sincronización con la base
// maestra corporativa (SOLO LECTURA sobre la fuente)
// ----------------------------------------------------------------------------
// Patrón adaptador para la fuente:
//   * dev : archivo JSON exportado (FUENTE_CORPORATIVA_PATH) que simula la
//           base corporativa de Tipti.
//   * prod: conexión PostgreSQL de solo lectura (FUENTE_CORPORATIVA_URL) —
//           mismo contrato leerFuente(), distinta implementación.
//
// Desde 2026-10-29 la sincronización y la carga CSV comparten el núcleo:
//   * DECIDIR: utils/cargaColaboradores.util.js::planificar — identidad por
//     cédula, un campo vacío no borra el valor local, rechazo por fila con
//     motivo (correo de otra cédula, formato inexistente o desactivado,
//     evaluador inválido, rol que no se puede conceder, cuenta manual o de
//     administración).
//   * ESCRIBIR: services/replica.service.js::aplicarPlan — formato y
//     evaluador por los núcleos de asignaciones.service, que propagan al
//     período activo por cédula.
// Lo que distingue a la sincronización son dos opciones explícitas:
//   * bajasImplicitas: quien está en la réplica y no en la fuente se da de
//     baja, pero SOLO si su origen es 'sincronizado' y no es dato de muestra
//     (es_muestra): ni las cuentas manuales (cédula sintética), ni las
//     cargadas por CSV, ni los datos de muestra vinieron de la fuente, y su
//     ausencia en ella no es una orden. La carga CSV NO da bajas implícitas.
//   * origen 'sincronizado': sus altas lo llevan, y una fila 'csv' que la
//     fuente trae (y se acepta) pasa a 'sincronizado'; desde entonces la
//     fuente manda sobre ella, también para darla de baja. Lo mismo un dato
//     de muestra que la fuente trae y se acepta: pasa a es_muestra=false
//     (BM-01), en el plan, la huella y la bitácora.
//   * reactivar: NO. Un `activo_app: true` en la fuente no reactiva a quien
//     el administrador desactivó; solo `false` explícito da de baja.
//
// Corrige tres defectos del camino anterior (bitácora 2026-10-29):
//   D1. La reasignación nunca llegaba al período activo (propagarReasignacion
//       recibía null como cédula anterior y nueva y salía sin hacer nada).
//   D2. Un correo que ya era de otra cédula abortaba TODO con un 500: ahora
//       esa fila se rechaza con su motivo y el resto se sincroniza.
//   D3. La fuente podía conceder cualquier rol, también administrador y
//       superadministrador: ahora solo evaluador o lectura.
// ============================================================================
const fs = require('fs');
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const sesion = require('./sesion.service');
const replica = require('./replica.service');
const { planificar } = require('../utils/cargaColaboradores.util');

function leerFuente() {
  if (process.env.FUENTE_CORPORATIVA_URL) {
    // Producción: SELECT sobre la BD corporativa con credenciales de solo
    // lectura gestionadas como secretos (ver docker-compose / RNF-01).
    throw new AppError(501, 'Adaptador PostgreSQL corporativo se configura en despliegue');
  }
  const ruta = process.env.FUENTE_CORPORATIVA_PATH
    || `${__dirname}/../../../db/fuente/fuente_corporativa.json`;
  if (!fs.existsSync(ruta)) {
    throw new AppError(503, `Fuente corporativa no disponible en ${ruta}`);
  }
  return JSON.parse(fs.readFileSync(ruta, 'utf8'));
}

// Una fila de la fuente, con los nombres de columna de la carga. `jefe_reporte`
// no se lee: lo escribe aplicarEvaluador con el nombre del evaluador vigente.
function adaptarFuente(f) {
  const crudo = { cedula: f.cedula == null ? '' : String(f.cedula) };
  for (const campo of ['nombre_completo', 'correo', 'cargo', 'area', 'nivel', 'region', 'ciudad',
    'fecha_ingreso', 'correo_evaluador', 'rol']) {
    if (campo in f) crudo[campo] = f[campo];
  }
  if ('no_sujeto_evaluacion' in f) crudo.no_sujeto_evaluacion = f.no_sujeto_evaluacion;
  if ('formato_codigo' in f) crudo.formato = f.formato_codigo;
  if (typeof f.activo_app === 'boolean') crudo.activo = f.activo_app;
  return crudo;
}

const TIPO_EVENTO = { alta: 'alta', baja: 'baja', reactivacion: 'reactivacion', modificacion: 'modificacion' };

function sincronizarEnTx(fuente, usuario, tocadas) {
  return db.tx(async (client) => {
    await replica.bloquearColaboradores(client);
    try {
      const contexto = await replica.leerContexto(client);
      const plan = planificar(fuente.map((f, i) => ({ fila: i + 1, crudo: adaptarFuente(f) })), contexto,
        { origen: 'sincronizado', reactivar: false, bajasImplicitas: true });
      const r = await replica.aplicarPlan(client, plan,
        { usuario, motivo: 'Sincronización con base maestra corporativa', tocadas });

      const s = plan.resumen;
      const resumen = {
        altas: s.nuevos, bajas: s.bajas + s.bajas_implicitas, modificados: s.modificados,
        reasignaciones: s.reasignaciones, evaluaciones_actualizadas: r.evaluacionesActualizadas,
        campos_conservados: s.campos_conservados, rechazados: s.rechazados,
        dejan_de_ser_muestra: s.dejan_de_ser_muestra,
      };
      const eventos = [
        ...plan.filas.filter((f) => TIPO_EVENTO[f.accion]).map((f) => ({
          tipo: TIPO_EVENTO[f.accion], cedula: f.cedula, campos: f.cambios.map((c) => c.campo),
          ...(f.conservados?.length ? { campos_conservados: f.conservados } : {}) })),
        ...plan.bajasImplicitas.map((b) => ({ tipo: 'baja_implicita', cedula: b.cedula })),
      ];
      // Las rechazadas van ENTERAS a la bitácora: son lo que el administrador
      // tiene que corregir en la fuente.
      const rechazadas = plan.filas.filter((f) => f.accion === 'rechazada')
        .map((f) => ({ cedula: f.cedula, motivos: f.motivos }));
      // Las adopciones de datos de muestra (BM-01), también enteras: los
      // eventos se recortan a 50, y desde la adopción la fuente puede darlas
      // de baja; la bitácora tiene que decir quiénes fueron.
      const dejanDeSerMuestra = plan.filas.filter((f) => f.aplicar?.deja_de_ser_muestra).map((f) => f.cedula);
      await client.query(
        `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'sincronizar',$2)`,
        [usuario, JSON.stringify({ resumen, rechazadas, dejan_de_ser_muestra: dejanDeSerMuestra,
          eventos: eventos.slice(0, 50) })]);
      return { resumen, eventos, rechazadas, dejan_de_ser_muestra: dejanDeSerMuestra };
    } catch (e) {
      throw replica.traducirBloqueo(e);
    }
  });
}

module.exports = {
  adaptarFuente,
  ejecutar: async (usuario) => {
    const fuente = leerFuente();
    // Se invalida DESPUÉS de que la transacción termine (H2, revisión
    // 2026-10-21): antes se invalidaba dentro, y otra petición podía releer el
    // estado anterior —todavía confirmado— y volver a cachearlo hasta el TTL.
    // En un `finally`: si el COMMIT falla de forma ambigua, invalidar de más
    // solo cuesta una consulta.
    const tocadas = new Set();
    try {
      return await sincronizarEnTx(fuente, usuario, tocadas);
    } finally {
      for (const cedula of tocadas) sesion.invalidar(cedula);
    }
  },
};
