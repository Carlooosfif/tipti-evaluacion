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
  e.estado, e.usa_objetivos, e.usa_competencias, e.usa_comportamientos,
  e.peso_objetivos, e.peso_competencias, e.peso_comportamientos,
  e.puntaje_objetivos, e.puntaje_competencias, e.puntaje_comportamientos,
  e.puntaje_final, e.fecha_lista`;

module.exports = {
  // Listado con visibilidad según rol (RF-04):
  //  - administrador: todas
  //  - evaluador: solo las asignadas a su correo
  //  - lectura: solo las propias (donde es el colaborador evaluado)
  listarSegunRol: async (user, { anio, trimestre, estado }) => {
    const cond = [];
    const params = [];
    if (anio)      { params.push(anio);      cond.push(`e.anio = $${params.length}`); }
    if (trimestre) { params.push(trimestre); cond.push(`e.trimestre = $${params.length}`); }
    if (estado)    { params.push(estado);    cond.push(`e.estado = $${params.length}::estado_evaluacion`); }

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
    const [obj, comp, compt] = await Promise.all([
      db.query(`SELECT orden, nombre_objetivo, descripcion, meta_minima, meta_objetivo,
                       meta_maxima, unidad_medida, ponderacion_item, cumplimiento, escala, comentario
                  FROM detalle_objetivos WHERE evaluacion_id = $1 ORDER BY orden`, [id]),
      db.query(`SELECT competencia, orden_item, descripcion, puntaje, comentario
                  FROM detalle_competencias WHERE evaluacion_id = $1
                 ORDER BY competencia, orden_item`, [id]),
      db.query(`SELECT orden, comportamiento, descripcion, puntaje, comentario
                  FROM detalle_comportamientos WHERE evaluacion_id = $1 ORDER BY orden`, [id]),
    ]);
    return { objetivos: obj.rows, competencias: comp.rows, comportamientos: compt.rows };
  },
};
