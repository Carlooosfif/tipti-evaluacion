// ============================================================================
// middleware/auth.js — Autenticación por JWT de sesión
// ----------------------------------------------------------------------------
// Flujo: /api/auth/dev-login (solo fuera de producción) o /api/auth/google
// emiten un JWT firmado por el backend con { correo, rol, nombre, cedula }.
//
// REPARTO DE RESPONSABILIDADES (H4):
//   * El TOKEN aporta la IDENTIDAD: su firma demuestra qué cédula es, y eso
//     no caduca hasta que caduca el token.
//   * La BASE aporta los PERMISOS: el rol y el estado de la cuenta se leen en
//     cada petición (con caché de segundos, ver sesion.service.js) y SOBRE-
//     ESCRIBEN lo que venga en el token. Un token emitido cuando la cuenta era
//     administradora no sirve de nada si hoy es de lectura o está desactivada.
//
// El comentario que había aquí afirmaba que los permisos se verificaban
// "SIEMPRE contra la base"; no era cierto — requireRole leía el rol del token.
// sesion.service.js documenta con precisión qué garantiza el mecanismo actual
// y de qué casos NO protege.
// ============================================================================
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../config/env');
const { AppError } = require('./error');
const sesion = require('../services/sesion.service');

// Middleware async: en Express 4 una promesa rechazada NO llega al manejador
// de errores por sí sola, así que todo va dentro de un try/catch con next(e).
async function requireAuth(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(new AppError(401, 'Token de autenticación requerido'));

  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
  } catch {
    return next(new AppError(401, 'Token inválido o expirado'));
  }

  try {
    const vivo = await sesion.estadoActual(payload.cedula);
    // Cuenta borrada, desactivada, o que dejó de ser usuario (rol NULL =
    // colaborador evaluado, que nunca inicia sesión — ver auth.service.js).
    // El mensaje es el mismo en los tres casos: no hay motivo para decirle a
    // quien presenta un token muerto cuál de las tres cosas ocurrió.
    if (!vivo || !vivo.activo_app || !vivo.rol) {
      return next(new AppError(401,
        'La sesión ya no es válida: la cuenta fue desactivada o dejó de tener acceso'));
    }
    // El rol y el correo VIGENTES pisan los del token. El correo importa
    // tanto como el rol: el filtrado de filas del evaluador se hace por correo
    // (evaluaciones.repo.js, evaluaciones.service.js), así que un token con el
    // correo anterior a un cambio dejaría de casar con sus asignaciones.
    req.user = { ...payload, rol: vivo.rol, correo: vivo.correo, cedula: vivo.cedula };
    return next();
  } catch (e) {
    return next(e);
  }
}

module.exports = { requireAuth };
