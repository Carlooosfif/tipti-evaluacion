// ============================================================================
// services/cargaColaboradores.service.js — Carga de la base de colaboradores
// desde un CSV, en dos pasos (permiso 'colaboradores.cargar', administrador)
// ----------------------------------------------------------------------------
//   1. VISTA PREVIA: lee el archivo, calcula el plan (qué filas son nuevas,
//      cuáles cambian y qué, cuáles no cambian y cuáles se rechazan y por qué)
//      y devuelve su HUELLA. No escribe nada.
//   2. CONFIRMAR: reenvía el mismo archivo con la huella. En UNA transacción:
//      bloquea la tabla (con lock_timeout: si otra operación la retiene, 409),
//      relee el estado, RECALCULA el plan y lo compara por su huella. Si
//      cambió algo que altera el plan, 409 y hay que repetir la vista previa;
//      si no, aplica exactamente lo que se vio y deja un evento de bitácora.
//
// Sin estado en el servidor: no hay vistas previas guardadas que caduquen ni
// tabla nueva. La huella no se firma porque no da poder: el servidor siempre
// aplica el plan que él mismo recalcula.
//
// Decide y escribe con el MISMO núcleo que la sincronización (RF-03), ver
// utils/cargaColaboradores.util.js y services/replica.service.js. Diferencias
// deliberadas: aquí la ausencia de una fila NO es una baja, y `activo = si`
// reactiva a un inactivo (es una acción explícita del administrador).
// ============================================================================
const crypto = require('crypto');
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const sesion = require('./sesion.service');
const replica = require('./replica.service');
const { leerCsv, campoCsv, LIMITE_BYTES, LIMITE_FILAS } = require('../utils/csv.util');
const { COLUMNAS, CLAVES, mapearCabecera, crudoDesdeCampos, celdasSobrantes, planificar, huellaDelPlan } =
  require('../utils/cargaColaboradores.util');

// origen 'csv': lo que entra por aquí no es de la fuente corporativa, y sus
// bajas implícitas no lo alcanzan (ver cargaColaboradores.util.js).
const OPCIONES_CSV = { origen: 'csv', reactivar: true, bajasImplicitas: false, avisosCedula: true };

// Archivo -> entradas del planificador, o 400 si no se puede leer.
function leerArchivo(buffer) {
  const archivo = leerCsv(buffer);
  const { indices, errores } = mapearCabecera(archivo.cabecera);
  if (errores.length) {
    throw new AppError(400, `La cabecera del archivo no es válida: ${errores.join('; ')}.`,
      { errores, columnas_validas: CLAVES });
  }
  const entradas = archivo.filas.map((f) => ({ fila: f.numero, crudo: crudoDesdeCampos(f.campos, indices),
    sobrantes: celdasSobrantes(f.campos, indices) }));
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return { archivo, indices, entradas, sha256 };
}

function calcular(contexto, lectura) {
  const plan = planificar(lectura.entradas, contexto, OPCIONES_CSV);
  return { plan, huella: huellaDelPlan(plan, lectura.sha256) };
}

const nombreSeguro = (n) => String(n || 'colaboradores.csv').replace(/[\r\n]/g, ' ').slice(0, 200);

module.exports = {
  // La plantilla: UTF-8 con BOM y ';' (lo que Excel en español abre sin
  // preguntar), las columnas en su orden y una fila de ejemplo.
  plantilla: () => {
    const sep = ';';
    const lineas = [CLAVES.join(sep), COLUMNAS.map((c) => campoCsv(c.ejemplo, sep)).join(sep)];
    return `﻿${lineas.join('\r\n')}\r\n`;
  },

  limites: { bytes: LIMITE_BYTES, filas: LIMITE_FILAS },

  // Paso 1. Una transacción de SOLO LECTURA y REPEATABLE READ: todas las
  // consultas del contexto ven el mismo instante.
  vistaPrevia: async (buffer, nombre) => {
    const lectura = leerArchivo(buffer);
    const { plan, huella } = await db.tx(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      return calcular(await replica.leerContexto(client), lectura);
    });
    return {
      archivo: { nombre: nombreSeguro(nombre), sha256: lectura.sha256, codificacion: lectura.archivo.codificacion,
        separador: lectura.archivo.separador, filas: lectura.entradas.length },
      columnas: Object.keys(lectura.indices),
      columnas_ausentes: CLAVES.filter((c) => !(c in lectura.indices)),
      resumen: plan.resumen,
      filas: plan.filas.map(({ aplicar, conservados, ...resto }) => resto),
      huella,
    };
  },

  // Paso 2.
  confirmar: async (buffer, nombre, huella, usuario) => {
    if (!huella || !/^[0-9a-f]{64}$/.test(huella)) {
      throw new AppError(400, 'Falta la huella de la vista previa: haz la vista previa antes de confirmar');
    }
    const lectura = leerArchivo(buffer);
    const tocadas = new Set();
    try {
      return await db.tx(async (client) => {
        await replica.bloquearColaboradores(client);
        try {
          const { plan, huella: actual } = calcular(await replica.leerContexto(client), lectura);
          if (actual !== huella) {
            throw new AppError(409,
              'Los datos cambiaron desde la vista previa (o el archivo no es el mismo): repite la vista previa antes de confirmar.',
              { requiere_vista_previa: true });
          }
          const r = await replica.aplicarPlan(client, plan,
            { usuario, motivo: 'Carga CSV de colaboradores', tocadas });
          await client.query(
            `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'cargar_colaboradores_csv',$2)`,
            [usuario, JSON.stringify({
              archivo: nombreSeguro(nombre), sha256: lectura.sha256, codificacion: lectura.archivo.codificacion,
              resumen: plan.resumen, evaluaciones_actualizadas: r.evaluacionesActualizadas,
              filas: plan.filas.map((f) => ({ fila: f.fila, cedula: f.cedula, accion: f.accion,
                ...(f.cambios.length ? { campos: f.cambios.map((c) => c.campo) } : {}),
                ...(f.motivos.length ? { motivos: f.motivos.map((m) => `${m.columna}: ${m.motivo}`) } : {}) })),
            })]);
          return { resumen: plan.resumen, evaluaciones_actualizadas: r.evaluacionesActualizadas };
        } catch (e) {
          throw replica.traducirBloqueo(e);
        }
      });
    } finally {
      // Después del COMMIT (o del ROLLBACK): H2.
      for (const cedula of tocadas) sesion.invalidar(cedula);
    }
  },
};
