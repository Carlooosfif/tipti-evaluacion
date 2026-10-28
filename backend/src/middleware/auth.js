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

// UN SOLO MENSAJE para toda sesión que deja de valer (S3, revisión
// 2026-10-28): firma inválida, token caducado, cuenta desactivada o sin rol, o
// generación revocada. Antes la revocación llevaba su propio texto y un
// `detalle.motivo`, y quien presentaba el token sabía que hubo una
// intervención sobre la cuenta y no una caducidad. El frontend muestra este
// mismo texto.
const SESION_NO_VALIDA = 'Tu sesión ya no es válida. Vuelve a iniciar sesión.';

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
    return next(new AppError(401, SESION_NO_VALIDA));
  }

  try {
    const vivo = await sesion.estadoActual(payload.cedula, payload.gen);
    // Cuenta borrada, desactivada, o que dejó de ser usuario (rol NULL =
    // colaborador evaluado, que nunca inicia sesión — ver auth.service.js).
    // O bien la sesión es de una GENERACIÓN anterior (H1): desde que se emitió
    // el token, la cuenta se desactivó, cambió de rol o de correo o se
    // desvinculó de Google — aunque después se haya deshecho. Un token sin
    // `gen` (emitido antes de esta regla) tampoco vale: denegado por defecto.
    // El mensaje es el mismo en todos los casos, y el mismo que el de un token
    // caducado (S3): no hay motivo para decirle a quien presenta un token muerto
    // qué ocurrió.
    // Number.isInteger: si faltara en los dos lados, `undefined === undefined`
    // dejaría pasar un token sin generación.
    if (!vivo || !vivo.activo_app || !vivo.rol
        || !Number.isInteger(payload.gen) || payload.gen !== vivo.sesion_generacion) {
      return next(new AppError(401, SESION_NO_VALIDA));
    }
    // El rol, el correo y la cédula VIGENTES pisan los del token. La identidad
    // de evaluador y su filtrado van por cédula; el correo vigente es el de
    // contacto y el que se registra como autor en bitácora.
    req.user = { ...payload, rol: vivo.rol, correo: vivo.correo, cedula: vivo.cedula };
    return next();
  } catch (e) {
    return next(e);
  }
}

module.exports = { requireAuth, SESION_NO_VALIDA };
