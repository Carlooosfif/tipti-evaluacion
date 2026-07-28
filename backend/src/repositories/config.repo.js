// ============================================================================
// repositories/config.repo.js — Configuración metadata-driven de formatos
// ============================================================================
const db = require('../config/db');

module.exports = {
  // Secciones VIGENTES de un formato (vigente_hasta IS NULL)
  seccionesVigentes: async (codigo, client = db) => {
    const { rows } = await client.query(
      `SELECT fs.seccion, fs.aplica_q1_q3, fs.aplica_q2_q4,
              fs.peso_q1_q3, fs.peso_q2_q4
         FROM formato_secciones fs
         JOIN formatos f ON f.id = fs.formato_id
        WHERE f.codigo = $1 AND fs.vigente_hasta IS NULL`, [codigo]);
    return rows;
  },

  // Tabla REFERENCIAL puntaje 0..5 -> % de pago variable (no interviene en el
  // cálculo; el evaluador y el PDF la usan solo como guía de lectura).
  escala: async (codigo) => {
    const { rows } = await db.query(
      `SELECT ec.orden, ec.descripcion, ec.puntaje, ec.pct_pago_variable
         FROM escalas_cumplimiento ec JOIN formatos f ON f.id = ec.formato_id
        WHERE f.codigo = $1 ORDER BY ec.orden`, [codigo]);
    return rows;
  },

  catalogoCompetencias: async (codigo) => {
    const { rows } = await db.query(
      `SELECT cc.competencia, ci.orden AS orden_item, ci.descripcion
         FROM catalogo_competencias cc
         JOIN catalogo_competencia_items ci ON ci.competencia_id = cc.id
         JOIN formatos f ON f.id = cc.formato_id
        WHERE f.codigo = $1 ORDER BY cc.orden, ci.orden`, [codigo]);
    return rows;
  },

  listarFormatos: async () => {
    const { rows } = await db.query(
      `SELECT f.codigo, f.nombre, f.niveles,
              json_agg(json_build_object(
                'seccion', fs.seccion,
                'aplica_q1_q3', fs.aplica_q1_q3, 'aplica_q2_q4', fs.aplica_q2_q4,
                'peso_q1_q3', fs.peso_q1_q3, 'peso_q2_q4', fs.peso_q2_q4,
                'vigente_desde', fs.vigente_desde, 'modificado_por', fs.modificado_por
              ) ORDER BY fs.seccion) AS secciones
         FROM formatos f
         JOIN formato_secciones fs ON fs.formato_id = f.id AND fs.vigente_hasta IS NULL
        WHERE f.activo GROUP BY f.id ORDER BY f.codigo`);
    return rows;
  },

  historialPonderaciones: async (codigo) => {
    const { rows } = await db.query(
      `SELECT fs.seccion, fs.peso_q1_q3, fs.peso_q2_q4, fs.vigente_desde,
              fs.vigente_hasta, fs.modificado_por
         FROM formato_secciones fs JOIN formatos f ON f.id = fs.formato_id
        WHERE f.codigo = $1 ORDER BY fs.vigente_desde, fs.seccion`, [codigo]);
    return rows;
  },

  // Edición versionada de ponderaciones (patrón validado en Fase 1):
  // cerrar vigencia de TODAS las filas del formato e insertar el set nuevo,
  // en una única transacción; el CONSTRAINT TRIGGER diferido valida suma=100.
  reemplazarPonderaciones: async (codigo, secciones, usuario) => {
    return db.tx(async (client) => {
      const { rows } = await client.query(
        'SELECT id FROM formatos WHERE codigo = $1', [codigo]);
      if (!rows.length) return null;
      const formatoId = rows[0].id;
      await client.query(
        `UPDATE formato_secciones SET vigente_hasta = now()
          WHERE formato_id = $1 AND vigente_hasta IS NULL`, [formatoId]);
      for (const s of secciones) {
        await client.query(
          `INSERT INTO formato_secciones
             (formato_id, seccion, aplica_q1_q3, aplica_q2_q4,
              peso_q1_q3, peso_q2_q4, modificado_por)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [formatoId, s.seccion, !!s.aplica_q1_q3, !!s.aplica_q2_q4,
           s.peso_q1_q3 || 0, s.peso_q2_q4 || 0, usuario]);
      }
      await client.query(
        `INSERT INTO bitacora (usuario, accion, detalle)
         VALUES ($1, 'editar_ponderacion', $2)`,
        [usuario, JSON.stringify({ formato: codigo, secciones })]);
      return true;
    });
  },

  // Reemplazo completo del catálogo de competencias de un formato (RB-08).
  // Las evaluaciones YA generadas copiaron su detalle por valor al
  // instanciarse (sin FK al catálogo), así que este reemplazo nunca altera
  // evaluaciones existentes — solo afecta a los períodos que se activen luego.
  reemplazarCompetencias: async (codigo, competencias, usuario) => {
    return db.tx(async (client) => {
      const { rows } = await client.query('SELECT id FROM formatos WHERE codigo = $1', [codigo]);
      if (!rows.length) return null;
      const formatoId = rows[0].id;
      await client.query(
        `DELETE FROM catalogo_competencia_items WHERE competencia_id IN
           (SELECT id FROM catalogo_competencias WHERE formato_id = $1)`, [formatoId]);
      await client.query('DELETE FROM catalogo_competencias WHERE formato_id = $1', [formatoId]);
      let orden = 0;
      for (const c of competencias) {
        orden += 1;
        const { rows: compRows } = await client.query(
          `INSERT INTO catalogo_competencias (formato_id, orden, competencia)
           VALUES ($1,$2,$3) RETURNING id`, [formatoId, orden, c.competencia]);
        const competenciaId = compRows[0].id;
        let ordenItem = 0;
        for (const item of c.items) {
          ordenItem += 1;
          await client.query(
            `INSERT INTO catalogo_competencia_items (competencia_id, orden, descripcion)
             VALUES ($1,$2,$3)`, [competenciaId, ordenItem, item]);
        }
      }
      await client.query(
        `INSERT INTO bitacora (usuario, accion, detalle)
         VALUES ($1, 'editar_catalogo_competencias', $2)`,
        [usuario, JSON.stringify({ formato: codigo, n_competencias: competencias.length })]);
      return true;
    });
  },
};
