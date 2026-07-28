// ============================================================================
// repositories/evaluaciones.repo.js — Acceso a datos de evaluaciones
// ----------------------------------------------------------------------------
// El filtrado por evaluador es una cláusula WHERE aquí, en el backend:
// un evaluador jamás recibe filas ajenas aunque manipule el frontend (RF-04).
// ============================================================================
const db = require('../config/db');

const CAMPOS = `
  e.id, e.anio, e.trimestre, e.cedula, e.nombre_colaborador, e.cargo, e.area,
  e.nivel, e.formato_codigo, e.jefe_actual, e.correo_evaluador_actual,
  e.estado, e.usa_objetivos, e.usa_competencias,
  e.peso_objetivos, e.peso_competencias,
  e.puntaje_objetivos, e.puntaje_competencias,
  e.puntaje_final, e.fecha_lista`;

module.exports = {
  // Listado con visibilidad según rol (RF-04):
  //  - administrador: todas
  //  - evaluador: solo las asignadas a su correo
  //  - lectura: solo las propias (donde es el colaborador evaluado)
  listarSegunRol: async (user, { anio, trimestre, estado, area, formato, evaluador, q }) => {
    const cond = [];
    const params = [];
    if (anio)      { params.push(anio);      cond.push(`e.anio = $${params.length}`); }
    if (trimestre) { params.push(trimestre); cond.push(`e.trimestre = $${params.length}`); }
    if (estado)    { params.push(estado);    cond.push(`e.estado = $${params.length}::estado_evaluacion`); }
    if (area)      { params.push(area);      cond.push(`e.area = $${params.length}`); }
    if (formato)   { params.push(formato);   cond.push(`e.formato_codigo = $${params.length}`); }
    if (evaluador) { params.push(evaluador); cond.push(`lower(e.correo_evaluador_actual) = lower($${params.length})`); }
    if (q)         { params.push(`%${q}%`);  cond.push(`e.nombre_colaborador ILIKE $${params.length}`); }

    if (user.rol === 'evaluador') {
      params.push(user.correo);
      cond.push(`lower(e.correo_evaluador_actual) = lower($${params.length})`);
    } else if (user.rol === 'lectura') {
      params.push(user.cedula);
      cond.push(`e.cedula = $${params.length}`);
    } // administrador: sin restricción de filas

    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
    const { rows } = await db.query(
      `SELECT ${CAMPOS} FROM evaluaciones e ${where}
        ORDER BY e.anio DESC, e.trimestre DESC, e.nombre_colaborador`, params);
    return rows;
  },

  porId: async (id) => {
    const { rows } = await db.query(
      `SELECT ${CAMPOS}, e.correo_evaluador_original, e.observaciones
         FROM evaluaciones e WHERE e.id = $1`, [id]);
    return rows[0] || null;
  },

  detalles: async (id) => {
    const [obj, comp] = await Promise.all([
      db.query(`SELECT orden, objetivo, palanca, cumplimiento_minimo, cumplimiento_meta,
                       cumplimiento_supera, unidad, sentido, peso_objetivo, resultado_alcanzado,
                       puntaje, puntaje_ponderado, comentario
                  FROM detalle_objetivos WHERE evaluacion_id = $1 ORDER BY orden`, [id]),
      db.query(`SELECT competencia, orden_item, descripcion, puntaje, comentario
                  FROM detalle_competencias WHERE evaluacion_id = $1
                 ORDER BY competencia, orden_item`, [id]),
    ]);
    return { objetivos: obj.rows, competencias: comp.rows };
  },
};
