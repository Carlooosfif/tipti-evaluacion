// ============================================================================
// services/auth.service.js — Emisión de sesiones
// ----------------------------------------------------------------------------
// Dos vías de autenticación, una sola forma de sesión (JWT propio):
//
//  1. dev-login (AUTH_MODE=dev): recibe un correo existente en la réplica
//     local y emite sesión. Permite probar los tres roles sin OAuth. Rechaza
//     a cualquier colaborador con rol NULL: esos son colaboradores EVALUADOS
//     (un dato, no una cuenta) y nunca deben poder iniciar sesión.
//  2. google (AUTH_MODE=google): recibe el id_token de Google Identity
//     Services, se VALIDA contra Google, se exige que el correo pertenezca a
//     uno de los dominios configurados (config_empresa.dominios_correo, que
//     edita el superadministrador; GOOGLE_ALLOWED_DOMAIN queda solo como
//     respaldo si la tabla está vacía) y que exista en la réplica local con
//     activo_app = TRUE.
//     (La validación del id_token se activa en despliegue real; la
//     estructura queda lista y documentada.)
//
// En ambos casos el ROL sale de la base de datos, jamás del cliente.
// ============================================================================
const jwt = require('jsonwebtoken');
const { JWT_SECRET, JWT_EXPIRES, AUTH_MODE, GOOGLE_ALLOWED_DOMAIN,
        esProduccion } = require('../config/env');
const { AppError } = require('../middleware/error');
const colaboradoresRepo = require('../repositories/colaboradores.repo');
const empresaRepo = require('../repositories/empresa.repo');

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

  googleLogin: async (idToken) => {
    if (!idToken) throw new AppError(400, 'Falta id_token de Google');
    // Los dominios permitidos salen de config_empresa (los edita el
    // superadministrador); GOOGLE_ALLOWED_DOMAIN solo cubre una tabla vacía.
    const cfg = await empresaRepo.obtener();
    const dominios = cfg?.dominios_correo?.length ? cfg.dominios_correo : [GOOGLE_ALLOWED_DOMAIN];
    // Producción: validar firma y audiencia con google-auth-library:
    //   const ticket = await oauthClient.verifyIdToken({ idToken, audience: GOOGLE_CLIENT_ID });
    //   const { email } = ticket.getPayload();
    //   if (!correoPermitido(email, dominios)) throw new AppError(403, 'Dominio no autorizado');
    // (correoPermitido, de utils/dominios.util.js: coincidencia EXACTA tras la
    // '@'.) Aquí se documenta el contrato; en dev se responde 501 para no
    // simular una validación de seguridad que no ocurre.
    throw new AppError(501,
      `OAuth 2.0 se habilita en despliegue con los dominios ${dominios.map((d) => `@${d}`).join(', ')}`);
  },
};
