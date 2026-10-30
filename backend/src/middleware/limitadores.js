// ============================================================================
// middleware/limitadores.js — Límite de intentos de autenticación (H12, H2)
// ----------------------------------------------------------------------------
// Tres limitadores, con claves distintas a propósito:
//
//  * limitadorAuthPorIP — techo por IP sobre todo /api/auth, muy por encima del
//    uso normal: no estorba a una oficina entera entrando a la vez, pero corta
//    el escaneo masivo.
//
//  * limitadorAuth — por (IP + cuenta) para el login de DESARROLLO, cuya
//    cuenta es el `correo` del cuerpo. No se aplica a /auth/google.
//
//  * limitadorGoogle — para /auth/google, montado EN LA RUTA, después de
//    verificar el token y antes de autorizar (ver routes/index.js). Su clave
//    sale solo de lo que Google ha PROBADO:
//      - token verificado    -> `sub:<sub>` (una cuenta de Google, inmutable);
//      - token inverificable -> `ip:<ip>`.
//    Nunca del cuerpo ni de un token sin verificar. Antes la clave era el
//    correo leído de un token SIN verificar: bastaba con fabricar tokens sin
//    firma, con un correo distinto cada vez, para estrenar contador en cada
//    intento (solo frenaba el techo por IP, 20 veces más alto).
//    Los intentos fallidos de un atacante cuentan contra SU IP y nunca contra
//    el `sub` de nadie, así que no pueden dejar fuera a un usuario legítimo de
//    la misma oficina.
//    Un 503 (Google no disponible) no cuenta: no es un intento del usuario.
// ============================================================================
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { LOGIN_MAX_INTENTOS, LOGIN_VENTANA_MINUTOS } = require('../config/env');

const ventanaMs = LOGIN_VENTANA_MINUTOS * 60 * 1000;
const comunes = { windowMs: ventanaMs, standardHeaders: true, legacyHeaders: false };

// Cuenta del login de DESARROLLO: el `correo` del cuerpo. `req.path` es
// relativo al montaje en /api/auth. Cualquier otra ruta de /api/auth no
// aporta cuenta (y /google ni pasa por este limitador).
const cuentaDe = (req) => (req.path === '/dev-login' ? String(req.body?.correo || '').toLowerCase() : '');

const limitadorAuth = rateLimit({
  ...comunes,
  max: LOGIN_MAX_INTENTOS,
  // /google y /correo/* tienen sus propios limitadores, con sus claves.
  skip: (req) => req.path === '/google' || req.path.startsWith('/correo/'),
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}:${cuentaDe(req)}`,
  message: { error: 'Demasiados intentos de autenticación para esta cuenta. Espera unos minutos.' },
});

const limitadorAuthPorIP = rateLimit({
  ...comunes,
  max: LOGIN_MAX_INTENTOS * 20,
  message: { error: 'Demasiados intentos de autenticación. Espera unos minutos.' },
});

// La clave que usa limitadorGoogle. Exportada para probarla sin HTTP.
const claveGoogle = (req) => (req.identidadGoogle
  ? `sub:${req.identidadGoogle.sub}`
  : `ip:${ipKeyGenerator(req.ip)}`);

// Login por código de correo (AUTH_MODE=correo; plan 2026-10-29, L5). La
// clave por correo es el TEXTO enviado, normalizado, exista o no la cuenta:
// el límite se aplica igual a cualquier correo y su 429 no dice nada de quién
// tiene cuenta. Además, por IP. Los 5 intentos por código los cuenta la base.
const UNA_HORA = 60 * 60 * 1000;
const QUINCE_MIN = 15 * 60 * 1000;
const correoDelCuerpo = (req) => String(req.body?.correo || '').trim().toLowerCase();
const POR_CORREO = { error: 'Demasiadas solicitudes para este correo. Espera unos minutos y vuelve a intentarlo.' };
const POR_IP = { error: 'Demasiadas solicitudes desde esta conexión. Espera unos minutos.' };

const limitadorSolicitarIP = rateLimit({ windowMs: QUINCE_MIN, max: 20, standardHeaders: true,
  legacyHeaders: false, keyGenerator: (req) => `ip:${ipKeyGenerator(req.ip)}`, message: POR_IP });
const limitadorSolicitarCorreo = rateLimit({ windowMs: UNA_HORA, max: 5, standardHeaders: true,
  legacyHeaders: false, keyGenerator: (req) => `correo:${correoDelCuerpo(req)}`, message: POR_CORREO });
const limitadorVerificarIP = rateLimit({ windowMs: QUINCE_MIN, max: 30, standardHeaders: true,
  legacyHeaders: false, keyGenerator: (req) => `ip:${ipKeyGenerator(req.ip)}`, message: POR_IP });
const limitadorVerificarCorreo = rateLimit({ windowMs: QUINCE_MIN, max: 10, standardHeaders: true,
  legacyHeaders: false, keyGenerator: (req) => `correo:${correoDelCuerpo(req)}`, message: POR_CORREO });

const limitadorGoogle = rateLimit({
  ...comunes,
  max: LOGIN_MAX_INTENTOS,
  keyGenerator: claveGoogle,
  message: { error: 'Demasiados intentos de inicio de sesión. Espera unos minutos.' },
});

module.exports = {
  limitadorAuth, limitadorAuthPorIP, limitadorGoogle, cuentaDe, claveGoogle,
  limitadorSolicitarIP, limitadorSolicitarCorreo, limitadorVerificarIP, limitadorVerificarCorreo,
  correoDelCuerpo,
  // Los almacenes en memoria mantienen un temporizador de limpieza; las
  // pruebas los cierran al terminar para que Jest pueda salir.
  todos: [limitadorAuth, limitadorAuthPorIP, limitadorGoogle, limitadorSolicitarIP,
          limitadorSolicitarCorreo, limitadorVerificarIP, limitadorVerificarCorreo],
};
