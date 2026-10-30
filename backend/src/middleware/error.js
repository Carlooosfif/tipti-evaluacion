// ============================================================================
// middleware/error.js — Manejo uniforme de errores
// ----------------------------------------------------------------------------
// Los services lanzan AppError con status semántico; cualquier otro error se
// responde como 500 sin filtrar detalles internos.
//
// Y tampoco los filtra al LOG (revisión 2026-10-21): antes se registraba el
// error completo, y un error de PostgreSQL cita valores de la fila ("Key
// (correo)=(ana@…) already exists"), igual que muchos mensajes de librerías.
// Ahora el log de un 500 lleva solo un código cerrado (SQLSTATE, código de
// sistema o el nombre de la clase de error), el id de la petición, el método y
// el PATRÓN de la ruta dentro de /api (/usuarios/:cedula, no la cédula: aquí
// Express ya restauró baseUrl). El stack solo fuera de producción, donde sirve
// para depurar y no hay datos reales.
// ============================================================================
const { esProduccion } = require('../config/env');

class AppError extends Error {
  constructor(status, message, detalle = null) {
    super(message);
    this.status = status;
    this.detalle = detalle;
  }
}

const CODIGO_CERRADO = /^[A-Za-z0-9_]{1,40}$/;
function codigoDe(err) {
  if (typeof err?.code === 'string' && CODIGO_CERRADO.test(err.code)) return err.code;
  if (typeof err?.name === 'string' && CODIGO_CERRADO.test(err.name)) return err.name;
  return 'desconocido';
}

const rutaDe = (req) => (typeof req.route?.path === 'string' ? req.route.path : '(sin ruta)');

function errorHandler(err, req, res, _next) {
  // JSON no admite NaN/Infinity como literales numéricos.
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido', detalle: null });
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: err.message, detalle: err.detalle });
  }
  const registro = { evento: 'error_interno', peticion: req.id ?? null, metodo: req.method,
                     ruta: rutaDe(req), codigo: codigoDe(err) };
  if (!esProduccion) registro.stack = err?.stack;
  console.error('[error]', JSON.stringify(registro));
  return res.status(500).json({ error: 'Error interno del servidor',
                                detalle: req.id ? { peticion: req.id } : null });
}

module.exports = { AppError, errorHandler, codigoDe };
