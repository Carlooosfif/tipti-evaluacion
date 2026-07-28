// ============================================================================
// services/correo.service.js — Notificaciones (lanzamiento, recordatorio,
// alerta al administrador). Transporte seleccionado por entorno:
//   * SMTP_HOST definido  -> nodemailer real (producción / staging)
//   * sin SMTP_HOST       -> modo consola (desarrollo): registra el correo
// En AMBOS modos el envío queda en bitácora ('correo_enviado'), de modo que
// la trazabilidad del RF-07 cubre también las comunicaciones.
// ============================================================================
const nodemailer = require('nodemailer');
const db = require('../config/db');

const transporte = process.env.SMTP_HOST
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      auth: process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
        : undefined,
    })
  : null;

async function enviar({ para, asunto, cuerpo }) {
  if (transporte) {
    await transporte.sendMail({
      from: process.env.SMTP_FROM || 'evaluaciones@tipti.market',
      to: para, subject: asunto, text: cuerpo,
    });
  } else {
    console.log(`[correo:dev] para=${para} asunto="${asunto}"`);
  }
  await db.query(
    `INSERT INTO bitacora (usuario, accion, detalle) VALUES ('sistema','correo_enviado',$1)`,
    [JSON.stringify({ para, asunto, modo: transporte ? 'smtp' : 'consola' })]);
}

module.exports = { enviar };
