// ============================================================================
// middleware/rbac.js — Control de acceso basado en roles (RF-04)
// ----------------------------------------------------------------------------
// requireRole('administrador') / requireRole('administrador','evaluador').
// IMPORTANTE: este middleware autoriza el ACCESO al endpoint; el filtrado de
// FILAS (qué evaluaciones ve cada evaluador) se aplica en los repositorios
// con cláusulas WHERE por correo autenticado — nunca en el frontend (RNF-01).
// ============================================================================
const { AppError } = require('./error');

function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(new AppError(401, 'No autenticado'));
    if (!roles.includes(req.user.rol)) {
      return next(new AppError(403, 'No autorizado para esta operación', { rolActual: req.user.rol }));
    }
    return next();
  };
}

module.exports = { requireRole };
