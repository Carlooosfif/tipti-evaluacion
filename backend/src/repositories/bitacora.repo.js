// ============================================================================
// repositories/bitacora.repo.js — Lectura de la bitácora de auditoría (RF-07)
// ----------------------------------------------------------------------------
// La tabla es append-only (trigger fn_bitacora_inmutable); este repositorio
// es solo de LECTURA. JOIN opcional a evaluaciones para dar contexto legible
// (colaborador y período) cuando la acción está asociada a una evaluación.
// ============================================================================
const db = require('../config/db');

module.exports = {
  listar: async ({ usuario, accion, desde, hasta, limit = 100, offset = 0 }) => {
    const cond = [];
    const params = [];
    if (usuario) { params.push(`%${usuario}%`); cond.push(`b.usuario ILIKE $${params.length}`); }
    if (accion)  { params.push(accion);         cond.push(`b.accion = $${params.length}`); }
    if (desde)   { params.push(desde);          cond.push(`b.creado_en >= $${params.length}`); }
    if (hasta)   { params.push(hasta);          cond.push(`b.creado_en <= $${params.length}`); }
    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
    params.push(limit, offset);
    const { rows } = await db.query(
      `SELECT b.id, b.creado_en, b.usuario, b.accion, b.detalle, b.evaluacion_id,
              e.nombre_colaborador, e.anio, e.numero_periodo
         FROM bitacora b
         LEFT JOIN evaluaciones e ON e.id = b.evaluacion_id
         ${where}
        ORDER BY b.creado_en DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return rows;
  },
};
