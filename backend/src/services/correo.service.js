// ============================================================================
// services/correo.service.js — Transporte de correo. SOLO transporte.
// ----------------------------------------------------------------------------
//   * SMTP_HOST definido  -> nodemailer real (producción, o Mailpit en dev)
//   * sin SMTP_HOST       -> modo consola: NO sale nada, solo se registra en
//                            el log. Fuera de producción únicamente: allí el
//                            arranque lo impide (config/validar.js).
//
// M-15: antes este módulo enviaba y además escribía 'correo_enviado' en la
// bitácora, también en modo consola — una operación podía aparentar una
// notificación que nunca llegó. Ahora nadie llama aquí desde una petición:
// las notificaciones se ENCOLAN en notificaciones_outbox dentro de la
// transacción de negocio y las despacha services/outbox.consumidor.js, que es
// quien registra en bitácora lo que de verdad pasó, distinguiendo
// 'correo_enviado' (smtp) de 'correo_simulado' (consola). Por eso enviar()
// devuelve el modo en vez de auditar por su cuenta.
// ============================================================================
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM } = require('../config/env');

// Plazos explícitos (ver también M-12): un SMTP colgado no puede retener al
// consumidor indefinidamente. Los cuatro, también dnsTimeout: nodemailer trae
// uno propio de 30 s que, sin fijarlo, se sumaba en silencio al peor caso.
// La suma debe quedar claramente por debajo del plazo de reclamo de la outbox
// (OUTBOX_PLAZO_RECLAMO_SEGUNDOS): si un envío lo superara, la fila podría
// reclamarse de nuevo mientras el primero sigue en curso. Lo fija un test.
// Límite conocido: socketTimeout es de INACTIVIDAD, no total; un servidor que
// gotee bytes sin parar lo reinicia. Contra eso protege el token de reclamo
// (el resultado tardío no pisa al nuevo) y el Message-ID estable.
const TIEMPOS_SMTP = Object.freeze({
  dnsTimeout: 5_000,
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 20_000,
});
const PEOR_CASO_SMTP_MS = Object.values(TIEMPOS_SMTP).reduce((a, b) => a + b, 0);

const transporte = SMTP_HOST
  ? nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
      ...TIEMPOS_SMTP,
    })
  : null;

const modo = () => (transporte ? 'smtp' : 'consola');

// Message-ID estable derivado de la clave de idempotencia de la outbox: si un
// correo se reenvía (el proceso murió entre enviar y registrar el resultado),
// sale con el MISMO identificador y el receptor puede reconocer el duplicado.
// Se usa un hash porque la clave lleva ':' y una cédula, que no caben (ni
// deben exponerse) en la parte izquierda de un Message-ID.
function messageIdDesdeClave(clave) {
  const hash = crypto.createHash('sha256').update(String(clave)).digest('hex').slice(0, 32);
  const dominio = (SMTP_FROM.split('@')[1] || 'evaluaciones.local').trim();
  return `<${hash}@${dominio}>`;
}

async function enviar({ para, asunto, cuerpo, clave }) {
  if (!transporte) {
    console.log(`[correo:consola] SIMULADO (sin SMTP_HOST) para=${para} asunto="${asunto}"`);
    return { modo: 'consola' };
  }
  await transporte.sendMail({
    from: SMTP_FROM,
    to: para, subject: asunto, text: cuerpo,
    ...(clave ? { messageId: messageIdDesdeClave(clave) } : {}),
  });
  return { modo: 'smtp' };
}

module.exports = { enviar, modo, messageIdDesdeClave, TIEMPOS_SMTP, PEOR_CASO_SMTP_MS };
