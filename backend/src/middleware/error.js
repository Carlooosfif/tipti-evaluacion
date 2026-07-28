// ============================================================================
// middleware/error.js — Manejo uniforme de errores
// ----------------------------------------------------------------------------
// Los services lanzan AppError con status semántico; cualquier otro error se
// responde como 500 sin filtrar detalles internos (los detalles van al log).
// ============================================================================
class AppError extends Error {
  constructor(status, message, detalle = null) {
    super(message);
    this.status = status;
    this.detalle = detalle;
  }
}

function errorHandler(err, _req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: err.message, detalle: err.detalle });
  }
  console.error('[error]', err);
  return res.status(500).json({ error: 'Error interno del servidor' });
}

module.exports = { AppError, errorHandler };
