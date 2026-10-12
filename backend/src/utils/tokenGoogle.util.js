// ============================================================================
// utils/tokenGoogle.util.js — Leer el correo de un ID token SIN verificarlo
// ----------------------------------------------------------------------------
// ÚNICO uso legítimo: la CLAVE del limitador de intentos de /api/auth. El login
// con Google no manda un `correo` en el cuerpo, así que sin esto todas las
// peticiones de una misma IP compartirían contador y el undécimo inicio de
// sesión de una oficina en 15 minutos dejaría fuera a todos.
//
// NUNCA usar esto para decidir acceso: el token no está verificado. Para el
// limitador da igual: es lo mismo que hace con el `correo` del cuerpo en el
// login de desarrollo, que tampoco está verificado. Quien invente correos para
// repartir sus intentos sigue topando con el techo por IP.
// ============================================================================
function correoSinVerificar(idToken) {
  if (typeof idToken !== 'string') return '';
  const partes = idToken.split('.');
  if (partes.length !== 3) return '';
  try {
    const payload = JSON.parse(Buffer.from(partes[1], 'base64url').toString('utf8'));
    return typeof payload.email === 'string' ? payload.email.toLowerCase() : '';
  } catch {
    return '';
  }
}

module.exports = { correoSinVerificar };
