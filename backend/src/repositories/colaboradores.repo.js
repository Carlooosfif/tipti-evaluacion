// ============================================================================
// repositories/colaboradores.repo.js — Acceso a datos de la réplica local
// ============================================================================
const db = require('../config/db');

module.exports = {
  porCorreo: async (correo) => {
    const { rows } = await db.query(
      `SELECT cedula, nombre_completo, correo, cargo, area, nivel,
              formato_codigo, rol, correo_evaluador, activo_app
         FROM colaboradores WHERE lower(correo) = lower($1)`, [correo]);
    return rows[0] || null;
  },

  listar: async ({ area, formato, rol, limit = 50, offset = 0 }) => {
    const cond = ['activo_app = TRUE'];
    const params = [];
    if (area)    { params.push(area);    cond.push(`area = $${params.length}`); }
    if (formato) { params.push(formato); cond.push(`formato_codigo = $${params.length}`); }
    if (rol)     { params.push(rol);     cond.push(`rol = $${params.length}::rol_acceso`); }
    params.push(limit, offset);
    const { rows } = await db.query(
      `SELECT cedula, nombre_completo, correo, cargo, area, nivel,
              formato_codigo, rol, jefe_reporte, correo_evaluador, fecha_ingreso
         FROM colaboradores
        WHERE ${cond.join(' AND ')}
        ORDER BY nombre_completo
        LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return rows;
  },
};
