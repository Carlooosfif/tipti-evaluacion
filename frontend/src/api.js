// Cliente HTTP mínimo: adjunta el JWT de sesión y normaliza errores.
//
// Sesión (2026-12-12): en el navegador SOLO se guarda el token. Quién es la
// persona y qué rol tiene lo dice el backend (GET /auth/me, ver auth.jsx); antes
// el usuario se guardaba en localStorage y, con la sesión vencida, la app
// pintaba el menú y el nombre de la sesión anterior.
const CLAVE_TOKEN = 'token';
const token = () => { try { return localStorage.getItem(CLAVE_TOKEN); } catch { return null; } };
// Copias antiguas del usuario (versiones anteriores): ya no se leen; se borran
// al iniciar la app (AuthProvider).
export function limpiarRestosAntiguos() {
  try { localStorage.removeItem('usuario'); } catch { /* sin almacenamiento */ }
}

// Aviso para el login tras la redirección. Va en sessionStorage para que
// sobreviva también a una recarga completa (respaldo sin router).
// UN SOLO TEXTO para todo 401 con sesión abierta (S3, revisión 2026-10-28):
// caducada, revocada o con firma inválida se avisan igual, para no revelar
// que hubo una intervención sobre la cuenta.
const CLAVE_AVISO = 'aviso_sesion';
export const AVISO_SESION = 'Tu sesión expiró. Vuelve a iniciar sesión.';

// Quien maneja el fin de sesión en la app (AuthProvider): limpia el contexto y
// navega a /login con replace. Sin manejador registrado, se recarga en /login.
let alExpirar = null;
export function alExpirarSesion(fn) {
  alExpirar = fn;
  return () => { if (alExpirar === fn) alExpirar = null; };
}

export function guardarToken(t) { try { localStorage.setItem(CLAVE_TOKEN, t); } catch { /* sin almacenamiento */ } }
export function hayToken() { return !!token(); }
function borrarSesionLocal() {
  try { localStorage.removeItem(CLAVE_TOKEN); localStorage.removeItem('usuario'); } catch { /* sin almacenamiento */ }
}

// Interceptor global: un 401 con sesión abierta significa que la sesión ya no
// vale. Se limpia el token, se avisa al contexto de auth (que resetea el
// usuario y navega a /login con replace) y la petición queda PENDIENTE para
// siempre: la pantalla que la hizo se desmonta y no llega a procesar un
// `undefined`. Un 401 SIN sesión es un login fallido: ese error lo muestra quien
// llamó. Devuelve true si cerró la sesión.
function cerrarSiRevocada(resp) {
  if (resp.status !== 401 || !token()) return false;
  expirarSesion();
  return true;
}

export function expirarSesion({ aviso = true } = {}) {
  borrarSesionLocal();
  if (aviso) { try { sessionStorage.setItem(CLAVE_AVISO, '1'); } catch { /* sin aviso */ } }
  if (alExpirar) alExpirar();
  else window.location.replace('/login');
}
const pendiente = () => new Promise(() => {});

// El aviso pendiente, una sola vez (lo consume la pantalla de login).
export function tomarAvisoSesion() {
  try {
    const hay = sessionStorage.getItem(CLAVE_AVISO);
    sessionStorage.removeItem(CLAVE_AVISO);
    return hay ? AVISO_SESION : null;
  } catch { return null; }
}

// Para descargas (PDF, Excel): fetch con el JWT y la misma regla del 401 que
// api(). Antes cada descarga tenía su fetch propio y una sesión revocada solo
// mostraba "No se pudo generar el PDF". Devuelve null si cerró la sesión.
export async function descargarAutenticado(ruta) {
  const resp = await fetch(`/api${ruta}`,
    { headers: token() ? { Authorization: `Bearer ${token()}` } : {} });
  if (cerrarSiRevocada(resp)) return pendiente();
  return resp;
}

// Envía un archivo TAL CUAL (sus bytes, sin JSON ni multipart): la carga CSV
// decide la codificación en el servidor (Windows-1252 o UTF-8). Mismos
// errores y misma regla del 401 que api().
export async function enviarArchivo(ruta, archivo) {
  const resp = await fetch(`/api${ruta}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/csv',
      'X-Nombre-Archivo': encodeURIComponent(archivo.name || 'archivo.csv'),
      ...(token() ? { Authorization: `Bearer ${token()}` } : {}),
    },
    body: archivo,
  });
  if (cerrarSiRevocada(resp)) return pendiente();
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw Object.assign(new Error(data.error || `Error ${resp.status}`), { data, status: resp.status });
  return data;
}

export async function api(ruta, opciones = {}) {
  const resp = await fetch(`/api${ruta}`, {
    ...opciones,
    headers: {
      'Content-Type': 'application/json',
      ...(token() ? { Authorization: `Bearer ${token()}` } : {}),
      ...opciones.headers,
    },
    body: opciones.body ? JSON.stringify(opciones.body) : undefined,
  });
  if (cerrarSiRevocada(resp)) return pendiente();
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw Object.assign(new Error(data.error || 'Error'), { data, status: resp.status });
  return data;
}

// Cerrar sesión a pedido de la persona: sin aviso de expiración.
export const sesion = {
  cerrar: () => expirarSesion({ aviso: false }),
};
