// POST /periodos/:id/recordatorio — RF-05: correo de recordatorio a cada
// evaluador con evaluaciones pendientes del período (mensaje parametrizado).
//
// M-15: el recordatorio ya no se envía durante la petición, se ENCOLA en
// notificaciones_outbox en una sola transacción (todos o ninguno) y lo
// despacha services/outbox.consumidor.js. Antes se enviaba uno a uno: si el
// tercero fallaba, los dos primeros ya habían salido y la petición daba 500.
// La respuesta conserva sus claves, pero ahora significan "encolados".
const crypto = require('crypto');
const db = require('../config/db');
const outboxRepo = require('../repositories/outbox.repo');
const { AppError } = require('../middleware/error');
const { etiquetaPeriodo } = require('../utils/periodo.util');
const { PERMISO_POR_TIPO, plantillas } = require('../utils/notificaciones.util');
const { rolesCon } = require('../config/permisos');
const zona = require('../config/zona');
const { APP_URL_PUBLICA } = require('../config/env');

module.exports = {
  recordatorio: async (req, res, next) => {
    try {
      const id = parseInt(req.params.id, 10);
      const resultado = await db.tx(async (client) => {
        const { rows: p } = await client.query(
          'SELECT * FROM config_periodo WHERE id=$1', [id]);
        if (!p.length) throw new AppError(404, 'Período no encontrado');
        // Se agrupa por CÉDULA del evaluador, pero se envía al correo VIGENTE de
        // colaboradores, no al snapshoteado en la evaluación. Es la distinción
        // identidad/contacto llevada a su consecuencia práctica: el snapshot
        // sirve para decir a quién se asignó; para ESCRIBIRLE hace falta su
        // correo de hoy. Antes se enviaba al snapshot, así que tras un cambio de
        // correo el recordatorio salía hacia un buzón inexistente.
        // Solo a cuentas activas: a quien está dado de baja no se le recuerda nada.
        // H3: y con el permiso que el consumidor revalida al enviar
        // (PERMISO_POR_TIPO); el correo, en cambio, lo vuelve a resolver él.
        // En definición, lo pendiente son los objetivos sin confirmar. En
        // evaluación, las reabiertas vencidas no cuentan: el evaluador no puede
        // hacer nada con ellas (2026-11-07). La misma regla que VIGENCIA.
        const definicion = p[0].fase === 'definicion_objetivos';
        const { rows } = await client.query(
          `SELECT c.cedula, c.correo, c.nombre_completo, COUNT(*) AS pendientes
             FROM evaluaciones e
             JOIN colaboradores c ON c.cedula = e.cedula_evaluador_actual
            WHERE e.periodo_id=$1
              AND (($3::boolean AND e.usa_objetivos AND e.objetivos_confirmados_en IS NULL)
                   OR (NOT $3::boolean AND e.estado IN ('en_progreso','reabierta')
                       AND (e.plazo_edicion_hasta IS NULL OR e.plazo_edicion_hasta >= $4::date)))
              AND c.activo_app AND c.rol::text = ANY($2::text[])
            GROUP BY c.cedula, c.correo, c.nombre_completo ORDER BY 4 DESC`,
          [id, rolesCon(PERMISO_POR_TIPO.recordatorio), definicion, zona.hoy()]);
        const etiqueta = etiquetaPeriodo(p[0].anio, p[0].numero_periodo, p[0].frecuencia);
        // Cada petición es un recordatorio NUEVO (pedirlo dos veces es
        // intencional), así que la clave lleva un lote por petición: dentro del
        // lote no hay duplicados, entre lotes sí hay dos recordatorios.
        const lote = crypto.randomUUID();
        for (const r of rows) {
          await outboxRepo.encolar(client, {
            clave: `recordatorio:${id}:${r.cedula}:${lote}`,
            tipo: 'recordatorio',
            cedula: r.cedula,
            contexto: { periodo_id: id },
            para: r.correo,
            ...plantillas.recordatorio({ etiqueta, mensaje: p[0].mensaje_recordatorio,
                                         pendientes: r.pendientes, definicion, url: APP_URL_PUBLICA }),
          });
        }
        return { evaluadores_notificados: rows.length,
                 total_pendientes: rows.reduce((a, r) => a + Number(r.pendientes), 0) };
      });
      res.json(resultado);
    } catch (e) { next(e); }
  },
};
