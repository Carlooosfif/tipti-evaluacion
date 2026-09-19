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
      // Se agrupa por CÉDULA del evaluador, pero se envía al correo VIGENTE de
      // colaboradores, no al snapshoteado en la evaluación. Es la distinción
      // identidad/contacto llevada a su consecuencia práctica: el snapshot
      // sirve para decir a quién se asignó; para ESCRIBIRLE hace falta su
      // correo de hoy. Antes se enviaba al snapshot, así que tras un cambio de
      // correo el recordatorio salía hacia un buzón inexistente.
      // Solo a cuentas activas: a quien está dado de baja no se le recuerda nada.
      const { rows } = await db.query(
        `SELECT c.correo, c.nombre_completo, COUNT(*) AS pendientes
           FROM evaluaciones e
           JOIN colaboradores c ON c.cedula = e.cedula_evaluador_actual
          WHERE e.periodo_id=$1 AND e.estado IN ('en_progreso','reabierta')
            AND c.activo_app
          GROUP BY c.correo, c.nombre_completo ORDER BY 3 DESC`, [id]);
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
