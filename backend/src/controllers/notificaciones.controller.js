// POST /periodos/:id/recordatorio — RF-05: correo de recordatorio a cada
// evaluador con evaluaciones pendientes del período (mensaje parametrizado).
const db = require('../config/db');
const correo = require('../services/correo.service');
const { AppError } = require('../middleware/error');
const { etiquetaPeriodo } = require('../utils/periodo.util');

module.exports = {
  recordatorio: async (req, res, next) => {
    try {
      const id = parseInt(req.params.id, 10);
      const { rows: p } = await db.query(
        'SELECT * FROM config_periodo WHERE id=$1', [id]);
      if (!p.length) throw new AppError(404, 'Período no encontrado');
      const { rows } = await db.query(
        `SELECT correo_evaluador_actual AS correo, COUNT(*) AS pendientes
           FROM evaluaciones
          WHERE periodo_id=$1 AND estado IN ('en_progreso','reabierta')
          GROUP BY 1 ORDER BY 2 DESC`, [id]);
      const etiqueta = etiquetaPeriodo(p[0].anio, p[0].numero_periodo, p[0].frecuencia);
      for (const r of rows) {
        await correo.enviar({
          para: r.correo,
          asunto: `Recordatorio: ${r.pendientes} evaluaciones pendientes (${etiqueta})`,
          cuerpo: p[0].mensaje_recordatorio || 'Tienes evaluaciones pendientes por completar.',
        });
      }
      res.json({ evaluadores_notificados: rows.length,
                 total_pendientes: rows.reduce((a, r) => a + Number(r.pendientes), 0) });
    } catch (e) { next(e); }
  },
};
