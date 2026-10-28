// ============================================================================
// services/sincronizacion.service.js — RF-03: sincronización con la base
// maestra corporativa (SOLO LECTURA sobre la fuente)
// ----------------------------------------------------------------------------
// Patrón adaptador para la fuente:
//   * dev : archivo JSON exportado (FUENTE_CORPORATIVA_PATH) que simula la
//           base corporativa de Tipti.
//   * prod: conexión PostgreSQL de solo lectura (FUENTE_CORPORATIVA_URL) —
//           mismo contrato leerFuente(), distinta implementación.
// Algoritmo (transaccional):
//   1. Leer el conjunto vigente de la fuente.
//   2. Comparar contra la réplica local: ALTAS, BAJAS, MODIFICACIONES y
//      REASIGNACIONES de evaluador. La comparación aplica la política de
//      fusión (utils/sincronizacion.util.js): un campo VACÍO en la fuente no
//      borra el valor local — es ausencia de información, no una orden de
//      borrado. Un valor presente sí manda.
//   3. Propagar reasignaciones SOLO a evaluaciones del período ACTIVO
//      (RB-05/RB-06: las históricas conservan su evaluador intacto),
//      registrando historial_reasignacion por cada evaluación afectada.
//   4. Registrar el ciclo completo en bitácora.
//
// Convivencia con la gestión de usuarios (origen 'manual'): los usuarios
// creados a mano por el administrador (usuarios.service.js) tienen cédula
// sintética (prefijo 'M', ver seq_cedula_manual) que NUNCA coincide con una
// cédula real de la fuente corporativa. Por eso jamás aparecen como ALTA ni
// MODIFICACIÓN aquí. El único riesgo real era la "baja implícita" (todo lo
// que está en la réplica pero no en la fuente se desactiva) — ahí SÍ se
// excluye explícitamente a origen='manual' para que la sincronización nunca
// los desactive.
//
// `activo_app` queda FUERA de los campos fusionados a propósito: tiene su
// propia rama, que exige `f.activo_app === false` EXPLÍCITO para dar de baja.
// Eso ya es la misma política aplicada a mano — un `activo_app` ausente no
// desactiva a nadie — y por eso `false` no puede tratarse nunca como "vacío"
// (ver la advertencia en sincronizacion.util.js::estaVacio).
// ============================================================================
const fs = require('fs');
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const correo = require('./correo.service');
const evaluacionesRepo = require('../repositories/evaluaciones.repo');
const sesion = require('./sesion.service');
const { combinarFuenteConLocal, normalizarParaAlta } = require('../utils/sincronizacion.util');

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

// El trabajo de la sincronización, dentro de UNA transacción. `tocadas`
// recoge las cédulas cuyo acceso pudo cambiar; las invalida ejecutar()
// cuando la transacción ya terminó.
function sincronizarEnTx(fuente, usuario, tocadas) {
  return db.tx(async (client) => {
    const { rows: replica } = await client.query('SELECT * FROM colaboradores');
    const replicaPorCedula = Object.fromEntries(replica.map((r) => [r.cedula, r]));
    const fuentePorCedula = Object.fromEntries(fuente.map((r) => [r.cedula, r]));

    // `campos_conservados`: cuántos valores locales se mantuvieron porque la
    // fuente los traía vacíos. Si este número es alto de forma sostenida, la
    // fuente está exportando incompleto — señal útil para el admin.
    const resumen = { altas: 0, bajas: 0, modificados: 0,
                      reasignaciones: 0, evaluaciones_actualizadas: 0,
                      campos_conservados: 0 };
    const eventos = [];

    for (const f of fuente) {
      const r = replicaPorCedula[f.cedula];

      // Los usuarios MANUALES nunca se pisan: en la práctica esto nunca
      // debería disparar (su cédula sintética no puede coincidir con una
      // cédula real de la fuente), pero queda como defensa explícita.
      if (r && r.origen === 'manual') continue;

      if (!r) {
        // ---- ALTA ----
        // No hay valor local que conservar; la normalización solo evita que
        // un "" de la fuente entre como cadena vacía en vez de NULL.
        const v = normalizarParaAlta(f);
        await client.query(
          `INSERT INTO colaboradores (cedula, nombre_completo, correo, cargo, area,
             nivel, region, ciudad, jefe_reporte, correo_evaluador, formato_codigo,
             rol, fecha_ingreso, activo_app, origen, sincronizado_en)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::rol_acceso,$13,$14,'sincronizado',now())`,
          [f.cedula, v.nombre_completo, v.correo, v.cargo, v.area, v.nivel,
           v.region, v.ciudad, v.jefe_reporte, v.correo_evaluador,
           v.formato_codigo, v.rol, f.fecha_ingreso, f.activo_app !== false]);
        resumen.altas += 1;
        // S2: un alta puede dejar atrás un `null` cacheado para esta cédula.
        tocadas.add(f.cedula);
        eventos.push({ tipo: 'alta', cedula: f.cedula });
        continue;
      }

      // ---- BAJA (la fuente lo marca inactivo) ----
      if (f.activo_app === false && r.activo_app) {
        await client.query(
          `UPDATE colaboradores SET activo_app=FALSE, sincronizado_en=now()
            WHERE cedula=$1`, [f.cedula]);
        tocadas.add(f.cedula);   // H4: corta la sesión viva de quien causa baja
        resumen.bajas += 1;
        eventos.push({ tipo: 'baja', cedula: f.cedula });
        continue;
      }

      // ---- MODIFICACIONES / REASIGNACIÓN ----
      // `valores` ya trae la fusión resuelta: lo que venía vacío en la
      // fuente conserva el valor local. `cambios` compara el valor EFECTIVO
      // contra el local, así que un campo que solo venía vacío ya no cuenta
      // como modificación (antes generaba "modificados" fantasma, y con
      // `rol` hacía falta un `f.rol || r.rol` a mano en el UPDATE).
      const { valores, cambios, conservados } = combinarFuenteConLocal(f, r);
      if (!cambios.length) continue;

      await client.query(
        `UPDATE colaboradores SET nombre_completo=$2, correo=$3, cargo=$4, area=$5,
           nivel=$6, region=$7, ciudad=$8, jefe_reporte=$9, correo_evaluador=$10,
           formato_codigo=$11, rol=$12::rol_acceso, sincronizado_en=now()
         WHERE cedula=$1`,
        [f.cedula, valores.nombre_completo, valores.correo, valores.cargo, valores.area,
         valores.nivel, valores.region, valores.ciudad, valores.jefe_reporte,
         valores.correo_evaluador, valores.formato_codigo, valores.rol]);
      // H4: la fuente puede cambiar `rol` y `correo`, que deciden acceso.
      tocadas.add(f.cedula);
      resumen.modificados += 1;
      if (conservados.length) resumen.campos_conservados += conservados.length;

      // Los campos conservados se registran en bitácora (RF-07): deja rastro
      // de que la sincronización decidió NO pisar un valor local porque la
      // fuente venía sin ese dato. La clave se omite cuando no hubo ninguno.
      const conservadosEnEvento = conservados.length ? { campos_conservados: conservados } : {};

      if (cambios.includes('correo_evaluador')) {
        // Propagación SOLO a evaluaciones del período activo (lógica
        // compartida con la asignación manual del admin, Fase 4 — ver
        // evaluaciones.repo.js::propagarReasignacion).
        // `valores.correo_evaluador` nunca es vacío aquí: si lo fuera, el
        // campo no estaría en `cambios`. Eso es lo que impide propagar un
        // NULL a evaluaciones.correo_evaluador_actual, que es NOT NULL.
        const afectadas = await evaluacionesRepo.propagarReasignacion(client, {
          cedula: f.cedula, correoAnterior: r.correo_evaluador,
          correoNuevo: valores.correo_evaluador, jefeNuevo: valores.jefe_reporte,
          usuario, motivo: 'Sincronización con base maestra corporativa' });
        resumen.reasignaciones += 1;
        resumen.evaluaciones_actualizadas += afectadas.length;
        eventos.push({ tipo: 'reasignacion', cedula: f.cedula,
                       de: r.correo_evaluador, a: valores.correo_evaluador,
                       evaluaciones: afectadas.length, ...conservadosEnEvento });
      } else {
        eventos.push({ tipo: 'modificacion', cedula: f.cedula, campos: cambios,
                       ...conservadosEnEvento });
      }
    }

    // ---- BAJAS implícitas: en réplica pero ausentes de la fuente ----
    // IMPORTANTE: excluye origen='manual'. Sin este filtro, TODO usuario
    // creado a mano por el admin se desactivaría en la próxima sincronización
    // (la fuente corporativa jamás lo conoce, así que siempre "está ausente").
    for (const r of replica) {
      if (!fuentePorCedula[r.cedula] && r.activo_app && r.origen !== 'manual') {
        await client.query(
          `UPDATE colaboradores SET activo_app=FALSE, sincronizado_en=now()
            WHERE cedula=$1`, [r.cedula]);
        tocadas.add(r.cedula);   // H4
        resumen.bajas += 1;
        eventos.push({ tipo: 'baja_implicita', cedula: r.cedula });
      }
    }

    await client.query(
      `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'sincronizar',$2)`,
      [usuario, JSON.stringify({ resumen, eventos: eventos.slice(0, 50) })]);
    return { resumen, eventos };
  });
}

module.exports = {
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
