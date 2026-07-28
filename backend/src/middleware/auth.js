// ============================================================================
// middleware/auth.js — Autenticación por JWT de sesión
// ----------------------------------------------------------------------------
// Flujo: /api/auth/dev-login (desarrollo) o /api/auth/google (producción)
// emiten un JWT firmado por el backend con { correo, rol, nombre, cedula }.
// Este middleware valida el token y adjunta req.user; el RBAC posterior
// decide autorización. La IDENTIDAD viaja en el token; los PERMISOS se
// verifican SIEMPRE contra la base (el rol podría cambiar entre sesiones).
// ============================================================================
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../config/env');
const { AppError } = require('./error');

function requireAuth(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(new AppError(401, 'Token de autenticación requerido'));
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    return next();
  } catch {
    return next(new AppError(401, 'Token inválido o expirado'));
  }
}

module.exports = { requireAuth };
