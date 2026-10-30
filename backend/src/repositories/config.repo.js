// ============================================================================
// repositories/config.repo.js — Configuración metadata-driven de formatos
// ============================================================================
const validacion = require('../utils/evaluacionValidacion.util');
const db = require('../config/db');
const { AppError } = require('../middleware/error');

// Escala de conversión 0..5 -> % de pago variable (SOLO REFERENCIAL, ver
// escalas_cumplimiento): mismo valor por defecto para cualquier formato
// nuevo — es la única escala que este producto ha usado hasta hoy (Tipti no
// la varió entre sus 4 formatos), así que sirve como default sensato al
// crear un formato; el admin puede no usarla (queda como referencia, no
// interviene en el cálculo).
const ESCALA_DEFECTO = [
  [0, 'Por debajo de la meta mínima', 0.0, 0.0],
  [1, 'Alcanza la meta mínima', 70.0, 1.0],
  [2, 'Entre la meta mínima y la meta objetivo', 90.0, 2.0],
  [3, 'Alcanza la meta objetivo', 100.0, 3.0],
  [4, 'Supera la meta objetivo, bajo la meta máxima', 105.0, 4.0],
  [5, 'Alcanza o supera la meta máxima', 110.0, 5.0],
];

module.exports = {
  ESCALA_DEFECTO,

  // Secciones VIGENTES de un formato para UN número de período concreto del
  // ciclo (Fase 2: reemplaza la vieja "Q1/Q3 vs Q2/Q4" — el número de
  // período es un dato más, no un caso especial de código).
  seccionesVigentes: async (codigo, numeroPeriodo, client = db) => {
    const { rows } = await client.query(
      `SELECT fps.seccion, fps.aplica, fps.peso
         FROM formato_periodo_secciones fps
         JOIN formatos f ON f.id = fps.formato_id
        WHERE f.codigo = $1 AND fps.numero_periodo = $2 AND fps.vigente_hasta IS NULL`,
      [codigo, numeroPeriodo]);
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

  // Matriz completa (número de período × sección) de un formato, para el
  // editor visual del administrador — incluye TODOS los números de período
  // con configuración vigente (no solo los de la frecuencia actual, por si
  // la empresa cambió de frecuencia entre años y conserva configuración de
  // ciclos más largos). `incluirInactivos`: la pantalla de gestión de
  // formatos necesita ver también los desactivados (para poder reactivarlos);
  // el resto de la app (dropdowns de evaluaciones/reportes) solo ve activos.
  // `tiene_evaluaciones`: para la advertencia "este formato ya tiene
  // evaluaciones generadas" al editar (RB: no altera evaluaciones ya
  // creadas, que están snapshoteadas — ver periodos.service.js::activar).
  // LEFT JOIN a la matriz porque un formato recién creado aún no tiene
  // ninguna fila vigente (el admin la define después, en su propia pantalla).
  listarFormatos: async ({ incluirInactivos = false } = {}) => {
    const { rows } = await db.query(
      `SELECT f.codigo, f.nombre, f.descripcion, f.niveles,
              f.etiqueta_objetivos, f.etiqueta_competencias, f.activo, f.es_muestra,
              EXISTS(SELECT 1 FROM evaluaciones e WHERE e.formato_codigo = f.codigo) AS tiene_evaluaciones,
              COALESCE(
                json_agg(json_build_object(
                  'numero_periodo', fps.numero_periodo, 'seccion', fps.seccion,
                  'aplica', fps.aplica, 'peso', fps.peso,
                  'vigente_desde', fps.vigente_desde, 'modificado_por', fps.modificado_por
                ) ORDER BY fps.numero_periodo, fps.seccion) FILTER (WHERE fps.id IS NOT NULL),
                '[]'
              ) AS matriz
         FROM formatos f
         LEFT JOIN formato_periodo_secciones fps ON fps.formato_id = f.id AND fps.vigente_hasta IS NULL
        WHERE ${incluirInactivos ? 'TRUE' : 'f.activo'}
        GROUP BY f.id ORDER BY f.codigo`);
    return rows;
  },

  // --- CRUD de formatos (Fase 3): los crea/edita/desactiva el administrador ---
  crearFormato: async ({ codigo, nombre, descripcion, niveles, etiqueta_objetivos, etiqueta_competencias },
                        usuario, { esMuestra = false } = {}) => {
    return db.tx(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO formatos (codigo, nombre, descripcion, niveles, etiqueta_objetivos,
                                etiqueta_competencias, es_muestra)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [codigo, nombre, descripcion || null, niveles || null,
         etiqueta_objetivos || null, etiqueta_competencias || null, esMuestra]);
      const formato = rows[0];
      // Escala referencial por defecto — el admin puede no usarla, pero
      // escalas_cumplimiento no debe quedar vacía sin motivo (RB-08).
      for (const [orden, desc, pct, punt] of ESCALA_DEFECTO) {
        await client.query(
          `INSERT INTO escalas_cumplimiento (formato_id, orden, descripcion, pct_pago_variable, puntaje)
           VALUES ($1,$2,$3,$4,$5)`, [formato.id, orden, desc, pct, punt]);
      }
      await client.query(
        `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'crear_formato',$2)`,
        [usuario, JSON.stringify({ codigo, nombre, es_muestra: esMuestra })]);
      return formato;
    });
  },

  // Edición de los campos propios del formato (nombre/descripción/niveles/
  // etiquetas de sección). La matriz de secciones×período se edita SIEMPRE
  // por separado con reemplazarPonderaciones (mismo endpoint de siempre) —
  // editar estos campos NUNCA toca formato_periodo_secciones ni, por lo
  // tanto, ninguna evaluación ya generada (snapshot, ver schema.sql).
  actualizarFormato: async (codigo, cambios, usuario) => {
    const campos = Object.keys(cambios);
    if (!campos.length) {
      const { rows } = await db.query('SELECT * FROM formatos WHERE codigo = $1', [codigo]);
      return rows[0] || null;
    }
    const set = campos.map((c, i) => `${c} = $${i + 2}`).join(', ');
    const { rows } = await db.query(
      `UPDATE formatos SET ${set} WHERE codigo = $1 RETURNING *`,
      [codigo, ...campos.map((c) => cambios[c])]);
    if (!rows.length) return null;
    await db.query(
      `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'editar_formato',$2)`,
      [usuario, JSON.stringify({ codigo, cambios })]);
    return rows[0];
  },

  // Activar/desactivar (soft delete — nunca DELETE físico: un formato con
  // colaboradores/evaluaciones ya asociados no puede borrarse sin violar
  // las FK, y desactivar es reversible). Reutiliza el mismo patrón que
  // colaboradores.repo.js::cambiarEstado.
  cambiarEstadoFormato: async (codigo, activo, usuario) => {
    validacion.booleano(activo);
    const { rows } = await db.query(
      `UPDATE formatos SET activo = $2 WHERE codigo = $1 RETURNING *`, [codigo, activo]);
    if (!rows.length) return null;
    await db.query(
      `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,$2,$3)`,
      [usuario, activo ? 'activar_formato' : 'desactivar_formato', JSON.stringify({ codigo })]);
    return rows[0];
  },

  historialPonderaciones: async (codigo) => {
    const { rows } = await db.query(
      `SELECT fps.numero_periodo, fps.seccion, fps.aplica, fps.peso,
              fps.vigente_desde, fps.vigente_hasta, fps.modificado_por
         FROM formato_periodo_secciones fps JOIN formatos f ON f.id = fps.formato_id
        WHERE f.codigo = $1 ORDER BY fps.vigente_desde, fps.numero_periodo, fps.seccion`, [codigo]);
    return rows;
  },

  // Edición versionada de ponderaciones (patrón validado en Fase 1):
  // cerrar vigencia de TODAS las filas del formato e insertar la matriz
  // nueva COMPLETA, en una única transacción; el CONSTRAINT TRIGGER diferido
  // valida que cada número de período sume 100 entre sus secciones aplicadas.
  // `matriz`: [{ numero_periodo, seccion, aplica, peso }, ...]
  reemplazarPonderaciones: async (codigo, matriz, usuario) => {
    if (!Array.isArray(matriz)) throw new AppError(400, 'Matriz inválida');
    for (const m of matriz) validacion.booleano(m?.aplica);
    return db.tx(async (client) => {
      const { rows } = await client.query(
        'SELECT id FROM formatos WHERE codigo = $1', [codigo]);
      if (!rows.length) return null;
      const formatoId = rows[0].id;
      await client.query(
        `UPDATE formato_periodo_secciones SET vigente_hasta = now()
          WHERE formato_id = $1 AND vigente_hasta IS NULL`, [formatoId]);
      for (const m of matriz) {
        await client.query(
          `INSERT INTO formato_periodo_secciones
             (formato_id, numero_periodo, seccion, aplica, peso, modificado_por)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [formatoId, m.numero_periodo, m.seccion, validacion.booleano(m.aplica), m.peso || 0, usuario]);
      }
      await client.query(
        `INSERT INTO bitacora (usuario, accion, detalle)
         VALUES ($1, 'editar_ponderacion', $2)`,
        [usuario, JSON.stringify({ formato: codigo, matriz })]);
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
