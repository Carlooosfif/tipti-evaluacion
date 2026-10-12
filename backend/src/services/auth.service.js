// ============================================================================
// services/auth.service.js — Emisión de sesiones
// ----------------------------------------------------------------------------
// Dos vías de autenticación, una sola forma de sesión (JWT propio):
//
//  1. dev-login (AUTH_MODE=dev): recibe un correo existente en la réplica
//     local y emite sesión. Permite probar los roles sin OAuth. Rechaza a
//     cualquier colaborador con rol NULL: esos son colaboradores EVALUADOS (un
//     dato, no una cuenta) y nunca deben poder iniciar sesión.
//  2. google: recibe el ID token de Google Identity Services y lo VERIFICA
//     (ver googleLogin). Es la única vía en producción.
//
// En ambos casos el ROL sale de la base de datos, jamás del cliente, y nunca
// se crea una cuenta al iniciar sesión: quien no la tenga, no entra.
// ============================================================================
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const { JWT_SECRET, JWT_EXPIRES, AUTH_MODE, GOOGLE_ALLOWED_DOMAIN, GOOGLE_CLIENT_ID,
        esProduccion } = require('../config/env');
const { AppError } = require('../middleware/error');
const { correoPermitido, dominioDe } = require('../utils/dominios.util');
const colaboradoresRepo = require('../repositories/colaboradores.repo');
const empresaRepo = require('../repositories/empresa.repo');

// Los dos emisores que Google usa en sus ID tokens.
const EMISORES_GOOGLE = ['accounts.google.com', 'https://accounts.google.com'];

// Dominios cuyas cuentas son PROPIEDAD de Google (cuentas personales): no
// pertenecen a ningún Workspace, así que nunca traen el claim `hd`. Para
// cualquier otro dominio se exige `hd` igual al dominio del correo.
const DOMINIOS_CUENTAS_GOOGLE = ['gmail.com'];

// Transporte de la verificación. La librería descarga los certificados públicos
// de Google (y los cachea según su max-age); por defecto esa descarga NO tiene
// timeout. Con esto, el peor caso queda acotado: 2 intentos de 4 s más un
// pequeño retardo, ~8,5 s, en vez de un login colgado.
const TRANSPORTE_GOOGLE = {
  timeout: 4000,
  retryConfig: {
    retry: 1,              // un reintento ante 5xx / 429
    noResponseRetries: 1,  // un reintento si no hubo respuesta (red, timeout)
    retryDelay: 300,
  },
};

// La librería antepone este prefijo cuando NO pudo obtener los certificados de
// Google (red caída, timeout, Google respondiendo 5xx). Eso no es culpa del
// token: es una indisponibilidad del servicio.
const FALLO_CERTIFICADOS = 'Failed to retrieve verification certificates';
const CODIGOS_RED = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN',
  'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ECONNABORTED', 'ENETUNREACH', 'EHOSTUNREACH']);
const esFalloDeRed = (e) => !!e && (
  (typeof e.message === 'string' && e.message.startsWith(FALLO_CERTIFICADOS))
  || CODIGOS_RED.has(e.code));

// Varios mensajes de la librería incluyen el token completo (p. ej.
// "Invalid token signature: <jwt>"). Al registrar el diagnóstico se sustituye
// el token, y cualquier cosa con forma de JWT, por [token].
const FORMA_JWT = /[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g;
function sanear(mensaje, idToken) {
  let s = String(mensaje || '');
  if (idToken) s = s.split(idToken).join('[token]');
  return s.replace(FORMA_JWT, '[token]').slice(0, 300);
}

// Mismo mensaje para "no existe", "inactiva" y "sin rol": no se revela a quien
// prueba correos si una cuenta existe en la base (igual que el login de
// desarrollo).
const SIN_ACCESO = 'Tu cuenta de Google no tiene acceso a este sistema. '
  + 'Pide al administrador que te dé de alta o reactive tu cuenta.';

function emitirSesion(colab) {
  const payload = {
    correo: colab.correo,
    nombre: colab.nombre_completo,
    rol: colab.rol,
    cedula: colab.cedula,
  };
  const token = jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES });
  return { token, usuario: payload };
}

// Un solo cliente por proceso: cachea las claves públicas de Google.
let clienteGoogle = null;
const cliente = () => {
  if (!clienteGoogle) {
    clienteGoogle = new OAuth2Client({ clientId: GOOGLE_CLIENT_ID, transporterOptions: TRANSPORTE_GOOGLE });
  }
  return clienteGoogle;
};

// Verifica el ID token y devuelve su payload. Dos clases de fallo, que NO se
// pueden confundir:
//   * no se pudo hablar con Google (red, timeout, 5xx al bajar certificados):
//     503. El token puede ser perfectamente válido; reintentar más tarde.
//   * el token no prueba quién es el usuario (firma, audiencia, emisor,
//     vencimiento, mal formado): 401.
// En los dos casos se registra el diagnóstico en el servidor, sin el token.
async function verificarTokenGoogle(idToken) {
  let payload;
  try {
    // La librería comprueba la firma contra las claves públicas de Google, la
    // audiencia, el emisor y el vencimiento.
    const ticket = await cliente().verifyIdToken({ idToken, audience: GOOGLE_CLIENT_ID });
    payload = ticket.getPayload();
  } catch (e) {
    if (esFalloDeRed(e)) {
      console.error('[auth.google] No se pudo verificar con Google (servicio no disponible):',
        sanear(e.message, idToken), e.code ? `(código ${e.code})` : '');
      throw new AppError(503,
        'No se pudo contactar con Google para verificar el inicio de sesión. Inténtalo de nuevo en unos minutos.');
    }
    console.warn('[auth.google] Token rechazado:', sanear(e && e.message, idToken));
    // Al cliente no se le devuelve el detalle de la librería: no aporta nada a
    // quien manda un token falso y sí información sobre la verificación.
    throw new AppError(401, 'El token de Google no es válido o ha caducado. Vuelve a iniciar sesión.');
  }
  // Las mismas condiciones, comprobadas otra vez AQUÍ. No es redundancia
  // gratuita: son las garantías de seguridad del login, y así quedan en nuestro
  // código y se pueden probar, en vez de depender de que la librería (o una
  // futura versión, o un mock) las cumpla.
  if (!payload || payload.aud !== GOOGLE_CLIENT_ID) {
    throw new AppError(401, 'El token de Google no fue emitido para esta aplicación.');
  }
  if (!EMISORES_GOOGLE.includes(payload.iss)) {
    throw new AppError(401, 'El token no fue emitido por Google.');
  }
  if (!payload.exp || payload.exp * 1000 <= Date.now()) {
    throw new AppError(401, 'El token de Google ha caducado. Vuelve a iniciar sesión.');
  }
  return payload;
}

module.exports = {
  devLogin: async (correo) => {
    // Defensa en profundidad: en producción esta ruta ni se monta (404, ver
    // routes/index.js) y el arranque aborta si AUTH_MODE≠google (validar.js).
    // Esta comprobación cubre el caso de invocar el service directamente.
    if (AUTH_MODE !== 'dev' || esProduccion) {
      throw new AppError(403, 'Login simulado deshabilitado: use OAuth 2.0');
    }
    if (!correo) throw new AppError(400, 'Debe indicar un correo');
    const colab = await colaboradoresRepo.porCorreo(correo);
    // rol NULL = colaborador evaluado (no es usuario): sin acceso, igual que
    // si no existiera. El mensaje es deliberadamente el mismo en ambos casos
    // para no revelar si un correo existe en la base (RNF de seguridad).
    if (!colab || !colab.rol || !colab.activo_app) {
      throw new AppError(401, 'Correo no registrado como usuario o cuenta inactiva');
    }
    return emitirSesion(colab);
  },

  // Login con Google (A-01). Orden de las comprobaciones:
  //   1. token verificado (401 si no: no sabemos quién es);
  //   2. correo verificado por Google (403);
  //   3. dominio permitido en config_empresa.dominios_correo, coincidencia
  //      exacta (403);
  //   4. claim `hd` (dominio de Google Workspace) igual al dominio del correo,
  //      salvo en dominios de cuentas propiedad de Google (gmail.com), que
  //      nunca lo traen (403);
  //   5. cuenta local existente, activa y con rol (403, mensaje único).
  // Del 2 en adelante es 403 y no 401: la identidad SÍ está probada, lo que
  // falta es permiso. Nunca se crea la cuenta: el alta la hace un
  // administrador (o el superadministrador, para administradores).
  //
  // Por qué `hd`: un correo verificado no prueba que la cuenta la gestione la
  // empresa. Alguien puede tener una cuenta de Google CONSUMIDOR registrada con
  // una dirección corporativa; `hd` solo lo pone Google cuando la cuenta
  // pertenece al Workspace de ese dominio.
  //
  // Mejora futura, no implementada: vincular la cuenta local al `sub` de
  // Google (identificador inmutable) en el primer login y exigirlo después, para
  // que un correo reasignado a otra persona no herede la cuenta. Documentado en
  // docs/matriz-rbac.md.
  //
  // Lo que NO hace: quitar un dominio de la lista no revoca las sesiones ya
  // abiertas (duran JWT_EXPIRES). Los dominios deciden quién ENTRA; para cortar
  // el acceso de inmediato se desactiva la cuenta (requireAuth lo comprueba en
  // cada petición). Documentado en docs/matriz-rbac.md.
  googleLogin: async (idToken) => {
    if (!idToken || typeof idToken !== 'string') throw new AppError(400, 'Falta id_token de Google');
    if (!GOOGLE_CLIENT_ID) {
      throw new AppError(503, 'El inicio de sesión con Google no está configurado en este servidor.');
    }

    const payload = await verificarTokenGoogle(idToken);

    if (payload.email_verified !== true) {
      throw new AppError(403, 'Google no ha verificado el correo de esta cuenta.');
    }

    const cfg = await empresaRepo.obtener();
    const dominios = cfg?.dominios_correo?.length ? cfg.dominios_correo : [GOOGLE_ALLOWED_DOMAIN];
    if (!correoPermitido(payload.email, dominios)) {
      // Los dominios ya son públicos (GET /config-empresa): nombrarlos no
      // revela nada y le dice al usuario con qué cuenta debe entrar.
      throw new AppError(403,
        `Solo pueden entrar cuentas de ${dominios.map((d) => `@${d}`).join(', ')}.`);
    }

    const dominio = dominioDe(payload.email);
    if (!DOMINIOS_CUENTAS_GOOGLE.includes(dominio)
        && String(payload.hd || '').toLowerCase() !== dominio) {
      throw new AppError(403,
        `Para entrar con una cuenta de @${dominio} tiene que ser la cuenta corporativa de ` +
        'Google Workspace de la empresa, no una cuenta personal de Google con ese correo.');
    }

    const colab = await colaboradoresRepo.porCorreo(payload.email);
    if (!colab || !colab.rol || !colab.activo_app) throw new AppError(403, SIN_ACCESO);

    return emitirSesion(colab);
  },

  // Solo para pruebas: fuerza a crear un cliente nuevo (p. ej. tras cambiar el
  // mock de la librería).
  _reiniciarCliente: () => { clienteGoogle = null; },
};
