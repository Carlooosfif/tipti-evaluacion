// ============================================================================
// utils/errorSmtp.util.js — Código normalizado de un error de envío (H5)
// ----------------------------------------------------------------------------
// Lo que se guarda en notificaciones_outbox.ultimo_error (y de ahí en la
// bitácora de un correo_fallido) es un CÓDIGO cerrado, nunca el mensaje del
// error. Los mensajes de nodemailer y de los servidores SMTP incluyen con
// frecuencia el destinatario ("550 5.1.1 <ana@empresa.com>: Recipient address
// rejected"), la respuesta completa del servidor o el host; persistirlos
// repartiría datos personales por una tabla que no es para eso.
//
// Forma: `smtp:<CÓDIGO>` o `smtp:<CÓDIGO>:<status SMTP>`, p. ej.
// `smtp:EENVELOPE:550`, `smtp:ECONNECTION`, `smtp:ETIMEDOUT`. El código es el
// de nodemailer o del sistema (siempre E + mayúsculas); el status, el número
// de respuesta SMTP (100-599). Cualquier otra cosa se registra como
// `smtp:DESCONOCIDO`: si un valor no tiene la forma esperada, no se copia.
// ============================================================================
const CODIGO_VALIDO = /^E[A-Z0-9_]{1,30}$/;

function codigoErrorSmtp(e) {
  const codigo = typeof e?.code === 'string' && CODIGO_VALIDO.test(e.code) ? e.code : 'DESCONOCIDO';
  const status = Number.isInteger(e?.responseCode) && e.responseCode >= 100 && e.responseCode <= 599
    ? `:${e.responseCode}` : '';
  return `smtp:${codigo}${status}`;
}

// Para los logs de errores de BASE en el consumidor: el código SQLSTATE o el
// de sistema, nunca el mensaje (un error de PostgreSQL puede citar valores de
// la fila, p. ej. "Key (para)=(…) already exists").
const codigoErrorInterno = (e) => (typeof e?.code === 'string' && /^[A-Z0-9_]{1,30}$/.test(e.code)
  ? e.code : 'desconocido');

module.exports = { codigoErrorSmtp, codigoErrorInterno };
