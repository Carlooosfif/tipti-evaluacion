// ============================================================================
// utils/identidadGoogle.util.js — Huella del `sub` de Google para auditoría
// ----------------------------------------------------------------------------
// La bitácora necesita poder decir "fue la MISMA cuenta de Google" o "fue OTRA"
// sin guardar el identificador en claro: un prefijo de su SHA-256 basta para
// correlacionar entradas y no permite reconstruir el sub. Una sola función, la
// usan el login (discrepancias) y la desvinculación (sub anterior).
// ============================================================================
const crypto = require('crypto');

const LONGITUD_HUELLA = 12;

function huellaSub(sub) {
  if (!sub) return null;
  return crypto.createHash('sha256').update(String(sub)).digest('hex').slice(0, LONGITUD_HUELLA);
}

// google_sub NUNCA sale del backend en una respuesta. Es el ancla de identidad
// del login: no es una credencial, pero exponerlo no le sirve a ninguna
// pantalla y sí a quien quiera correlacionar cuentas del sistema con cuentas de
// Google. Lo único que la gestión de cuentas necesita saber es SI la cuenta
// está vinculada. Toda fila completa de colaboradores que pueda acabar en una
// respuesta pasa por aquí; tests/respuestas.google_sub.test.js y la prueba e2e
// fallan si alguna respuesta contiene la clave.
// sesion_generacion tampoco sale: es estado interno de la revocación de
// sesiones (H1). No es secreta —sin JWT_SECRET no sirve para firmar nada—,
// pero ninguna pantalla la necesita.
function cuentaPublica(fila) {
  if (!fila) return fila;
  // eslint-disable-next-line no-unused-vars
  const { google_sub: sub, sesion_generacion: _generacion, ...resto } = fila;
  return { ...resto, vinculado_google: sub !== null && sub !== undefined };
}

module.exports = { huellaSub, cuentaPublica, LONGITUD_HUELLA };
