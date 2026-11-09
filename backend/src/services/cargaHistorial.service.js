// ============================================================================
// services/cargaHistorial.service.js — Importación del historial de resultados
// desde un CSV (permisos 'historial.cargar' y 'historial.eliminar', administrador)
// ----------------------------------------------------------------------------
// Mismo patrón de dos pasos que la carga de personal
// (cargaColaboradores.service.js):
//   1. VISTA PREVIA: lee el archivo, calcula el plan y su HUELLA. No escribe.
//   2. CONFIRMAR: reenvía el archivo con la huella. En UNA transacción bloquea,
//      relee el estado, recalcula el plan y lo compara por su huella (409 si
//      cambió). Todo o nada (D5): con una sola fila rechazada no se escribe
//      nada. Inserta el lote, sus filas y un evento de bitácora.
// Borrar un lote: motivo de 10 a 1000 caracteres, bitácora con TODAS sus filas
// (es append-only: lo borrado sigue siendo trazable) y borrado físico (D6). La
// base impone este orden: el lote solo se borra con su evento de bitácora en la
// misma transacción, y una fila solo con su lote completo (schema.sql, 2.5).
//
// Bloqueos, con lock_timeout de 5 s y 409 «Hay otra operación en curso»:
//   * confirmar: el consultivo de sujetos (primero, como activar() y el marcado
//     de no sujeto), y después períodos FOR SHARE y colaboradores EXCLUSIVE
//     (replica.bloquearColaboradores, como la carga de personal). Así se
//     serializa con lo que cambia lo que el plan valida.
//   * borrar: el consultivo de sujetos, que serializa con toda escritura de
//     historial. Sin FOR UPDATE sobre el lote: app_rw no tiene UPDATE sobre
//     estas tablas, y PostgreSQL lo exige para bloquear filas (lo encontró la
//     e2e). No toca colaboradores.
// ============================================================================
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../config/db');
const zona = require('../config/zona');
const { AppError } = require('../middleware/error');
const replica = require('./replica.service');
const { nombreSeguro } = require('./cargaColaboradores.service');
const { bloquearSujetos } = require('../repositories/colaboradores.repo');
const { leerCsv, LIMITE_BYTES, LIMITE_FILAS } = require('../utils/csv.util');
const { crudoDesdeCampos, celdasSobrantes } = require('../utils/cargaColaboradores.util');
const { CLAVES_HISTORIAL, POR_ANIO, FRECUENCIA, mapearCabeceraHistorial, planificarHistorial,
        huellaHistorial, puntajeSql } = require('../utils/cargaHistorial.util');
const { etiquetaPeriodo } = require('../utils/periodo.util');

// Generado por `npm run seed:demo` (scripts/seed-demo.js); vive en src/ porque la
// imagen del backend solo copia src/.
const RUTA_DEMO = path.join(__dirname, '..', 'recursos', 'demo-historial.csv');

const MOTIVO_MIN = 10;
const MOTIVO_MAX = 1000;
const ID_MAXIMO = 2147483647;   // SERIAL = INTEGER

function leerArchivo(buffer) {
  const archivo = leerCsv(buffer);
  const { indices, errores } = mapearCabeceraHistorial(archivo.cabecera);
  if (errores.length) {
    throw new AppError(400, `La cabecera del archivo no es válida: ${errores.join('; ')}.`,
      { errores, columnas_validas: CLAVES_HISTORIAL });
  }
  const entradas = archivo.filas.map((f) => ({ fila: f.numero, crudo: crudoDesdeCampos(f.campos, indices),
    sobrantes: celdasSobrantes(f.campos, indices) }));
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return { archivo, entradas, sha256 };
}

// Foto del estado que valida el plan, con el client de la transacción.
async function leerContexto(client) {
  const personas = await client.query(
    `SELECT cedula, nombre_completo, rol::text AS rol, no_sujeto_evaluacion, activo_app
       FROM colaboradores ORDER BY cedula`);
  const evaluaciones = await client.query(
    `SELECT e.cedula, e.anio, e.numero_periodo
       FROM evaluaciones e JOIN config_periodo p ON p.id = e.periodo_id
      WHERE p.periodos_por_anio = $1`, [POR_ANIO]);
  const importados = await client.query(
    'SELECT cedula, anio, numero_periodo, lote_id FROM historial_importado');
  return { personas: personas.rows, evaluaciones: evaluaciones.rows, importados: importados.rows };
}

function calcular(contexto, lectura) {
  const plan = planificarHistorial(lectura.entradas, contexto, { hoy: zona.hoy() });
  return { plan, huella: huellaHistorial(plan, lectura.sha256) };
}

module.exports = {
  limites: { bytes: LIMITE_BYTES, filas: LIMITE_FILAS },

  // Solo los encabezados, de la misma definición que valida la cabecera.
  plantilla: () => `﻿${CLAVES_HISTORIAL.join(';')}\r\n`,

  demo: () => fs.readFileSync(RUTA_DEMO),

  vistaPrevia: async (buffer, nombre) => {
    const lectura = leerArchivo(buffer);
    const { plan, huella } = await db.tx(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      return calcular(await leerContexto(client), lectura);
    });
    return {
      archivo: { nombre: nombreSeguro(nombre || 'historial.csv'), sha256: lectura.sha256,
        codificacion: lectura.archivo.codificacion, separador: lectura.archivo.separador,
        filas: lectura.entradas.length },
      resumen: plan.resumen,
      aplicable: plan.aplicable,
      filas: plan.filas,
      huella,
    };
  },

  confirmar: async (buffer, nombre, huella, usuario) => {
    if (!huella || !/^[0-9a-f]{64}$/.test(huella)) {
      throw new AppError(400, 'Falta la huella de la vista previa: haz la vista previa antes de confirmar');
    }
    const lectura = leerArchivo(buffer);
    const archivo = nombreSeguro(nombre || 'historial.csv');
    return db.tx(async (client) => {
      try {
        await client.query(`SET LOCAL lock_timeout = '${replica.ESPERA_BLOQUEO}'`);
        await bloquearSujetos(client);
        await replica.bloquearColaboradores(client);
        const { plan, huella: actual } = calcular(await leerContexto(client), lectura);
        if (actual !== huella) {
          throw new AppError(409,
            'Los datos cambiaron desde la vista previa (o el archivo no es el mismo): repite la vista previa antes de confirmar.',
            { requiere_vista_previa: true });
        }
        if (!plan.resumen.validas) throw new AppError(400, 'El archivo no tiene filas de historial');
        if (!plan.aplicable) {
          throw new AppError(422,
            `Hay ${plan.resumen.rechazadas} filas rechazadas: corrígelas y vuelve a cargar el archivo (no se importa nada).`);
        }
        const { rows: [lote] } = await client.query(
          `INSERT INTO historial_lotes (archivo, sha256, filas, cargado_por)
           VALUES ($1, $2, $3, $4) RETURNING id, cargado_en`,
          [archivo, lectura.sha256, plan.filas.length, usuario]);
        const f = plan.filas;
        await client.query(
          `INSERT INTO historial_importado
             (lote_id, cedula, anio, numero_periodo, frecuencia, periodos_por_anio,
              puntaje_objetivos, puntaje_competencias, puntaje_final)
           SELECT $1, x.cedula, x.anio, x.trimestre, $2::frecuencia_evaluacion, $3,
                  x.objetivos::numeric, x.competencias::numeric, x.final::numeric
             FROM unnest($4::text[], $5::int[], $6::int[], $7::text[], $8::text[], $9::text[])
                  AS x(cedula, anio, trimestre, objetivos, competencias, final)`,
          [lote.id, FRECUENCIA, POR_ANIO, f.map((r) => r.cedula), f.map((r) => r.anio), f.map((r) => r.trimestre),
           f.map((r) => puntajeSql(r.puntaje_objetivos)), f.map((r) => puntajeSql(r.puntaje_competencias)),
           f.map((r) => puntajeSql(r.puntaje_final))]);
        await client.query(
          `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'cargar_historial_csv',$2)`,
          [usuario, JSON.stringify({
            lote_id: lote.id, archivo, sha256: lectura.sha256, codificacion: lectura.archivo.codificacion,
            resumen: plan.resumen,
            filas: f.map((r) => ({ fila: r.fila, cedula: r.cedula, periodo: r.periodo,
              puntaje_objetivos: r.puntaje_objetivos, puntaje_competencias: r.puntaje_competencias,
              puntaje_final: r.puntaje_final })),
          })]);
        return { lote_id: lote.id, resumen: plan.resumen };
      } catch (e) {
        // Un CHECK, UNIQUE o trigger aquí significa que el estado cambió por
        // un camino que no toma estos bloqueos: lo mismo que una huella vieja.
        if (e?.code === '23505' || e?.code === '23514') {
          throw new AppError(409, 'Los datos cambiaron mientras se importaba: repite la vista previa.',
            { requiere_vista_previa: true });
        }
        throw replica.traducirBloqueo(e);
      }
    });
  },

  listarLotes: async () => {
    const { rows } = await db.query(
      `SELECT l.id, l.archivo, l.filas, l.cargado_por, l.cargado_en,
              count(DISTINCT h.cedula)::int AS personas,
              min(h.anio * 10 + h.numero_periodo) AS desde, max(h.anio * 10 + h.numero_periodo) AS hasta
         FROM historial_lotes l LEFT JOIN historial_importado h ON h.lote_id = l.id
        GROUP BY l.id ORDER BY l.id DESC`);
    const etiqueta = (v) => (v == null ? null : etiquetaPeriodo(Math.floor(v / 10), v % 10, FRECUENCIA));
    return rows.map(({ desde, hasta, ...l }) => ({ ...l, desde: etiqueta(desde), hasta: etiqueta(hasta) }));
  },

  eliminarLote: async (idCrudo, motivoCrudo, usuario) => {
    // Decimal canónico dentro de INTEGER (CH-03): fuera de rango, PostgreSQL
    // respondería 22003 y sería un 500.
    const id = /^[1-9]\d{0,9}$/.test(String(idCrudo ?? '')) ? Number(idCrudo) : NaN;
    if (!Number.isSafeInteger(id) || id > ID_MAXIMO) {
      throw new AppError(400, 'Identificador de lote inválido');
    }
    const motivo = typeof motivoCrudo === 'string' ? motivoCrudo.trim() : '';
    if (motivo.length < MOTIVO_MIN || motivo.length > MOTIVO_MAX) {
      throw new AppError(400, `El motivo es obligatorio, de ${MOTIVO_MIN} a ${MOTIVO_MAX} caracteres`);
    }
    return db.tx(async (client) => {
      try {
        await client.query(`SET LOCAL lock_timeout = '${replica.ESPERA_BLOQUEO}'`);
        // Sin FOR UPDATE: exigiría el privilegio UPDATE, que app_rw no tiene
        // sobre el historial (no se modifica). Lo serializa el consultivo,
        // que toman todos los que escriben historial (confirmar y borrar).
        await bloquearSujetos(client);
        const { rows: [lote] } = await client.query(
          'SELECT id, archivo, sha256, filas, cargado_por, cargado_en FROM historial_lotes WHERE id = $1',
          [id]);
        if (!lote) throw new AppError(404, 'Lote de historial no encontrado');
        const { rows: filas } = await client.query(
          `SELECT cedula, anio, numero_periodo, frecuencia::text AS frecuencia,
                  puntaje_objetivos::text AS puntaje_objetivos, puntaje_competencias::text AS puntaje_competencias,
                  puntaje_final::text AS puntaje_final
             FROM historial_importado WHERE lote_id = $1 ORDER BY cedula, anio, numero_periodo`, [id]);
        await client.query(
          `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'eliminar_lote_historial',$2)`,
          [usuario, JSON.stringify({ lote_id: id, archivo: lote.archivo, sha256: lote.sha256,
            cargado_por: lote.cargado_por, cargado_en: lote.cargado_en, motivo, filas_eliminadas: filas.length,
            filas: filas.map((r) => ({ cedula: r.cedula,
              periodo: etiquetaPeriodo(r.anio, r.numero_periodo, r.frecuencia), frecuencia: r.frecuencia,
              puntaje_objetivos: r.puntaje_objetivos, puntaje_competencias: r.puntaje_competencias,
              puntaje_final: r.puntaje_final })) })]);
        await client.query('DELETE FROM historial_importado WHERE lote_id = $1', [id]);
        await client.query('DELETE FROM historial_lotes WHERE id = $1', [id]);
        return { lote_id: id, filas_eliminadas: filas.length };
      } catch (e) {
        throw replica.traducirBloqueo(e);
      }
    });
  },
};
