// Cliente HTTP mínimo: adjunta el JWT de sesión y normaliza errores.
const token = () => localStorage.getItem('token');

// Aviso para el login tras la redirección. Va en sessionStorage porque
// localStorage se vacía al cerrar la sesión.
// UN SOLO TEXTO para todo 401 con sesión abierta (S3, revisión 2026-10-28):
// caducada, revocada o con firma inválida dan lo mismo. Antes se distinguía
// la revocación ("cambió el acceso de tu cuenta") de la caducidad, y eso
// revelaba que hubo una intervención sobre la cuenta. Es el mismo texto que
// responde el backend (middleware/auth.js::SESION_NO_VALIDA).
const CLAVE_AVISO = 'aviso_sesion';
export const AVISO_SESION = 'Tu sesión ya no es válida. Vuelve a iniciar sesión.';

// Un 401 con sesión abierta significa que la sesión ya no vale: se limpia y
// se vuelve al login, que lo avisa. Un 401 SIN sesión es un intento de login
// fallido (token de Google inválido, correo no registrado): ese error lo
// muestra quien llamó. Antes se redirigía siempre, y el login fallaba sin
// decir por qué. Devuelve true si cerró la sesión.
function cerrarSiRevocada(resp) {
  if (resp.status !== 401 || !token()) return false;
  try {
    sessionStorage.setItem(CLAVE_AVISO, '1');
  } catch { /* sin almacenamiento: se redirige igual, sin aviso */ }
  localStorage.clear();
  window.location.href = '/';
  return true;
}

// El aviso pendiente, una sola vez (lo consume la pantalla de login).
export function tomarAvisoSesion() {
  try {
    const pendiente = sessionStorage.getItem(CLAVE_AVISO);
    sessionStorage.removeItem(CLAVE_AVISO);
    return pendiente ? AVISO_SESION : null;
  } catch { return null; }
}

// Para descargas (PDF, Excel): fetch con el JWT y la misma regla del 401 que
// api(). Antes cada descarga tenía su fetch propio y una sesión revocada solo
// mostraba "No se pudo generar el PDF". Devuelve null si cerró la sesión.
export async function descargarAutenticado(ruta) {
  const resp = await fetch(`/api${ruta}`,
    { headers: token() ? { Authorization: `Bearer ${token()}` } : {} });
  if (cerrarSiRevocada(resp)) return null;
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
  if (cerrarSiRevocada(resp)) return undefined;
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
  if (cerrarSiRevocada(resp)) return undefined;
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw Object.assign(new Error(data.error || 'Error'), { data, status: resp.status });
  return data;
}

export const sesion = {
  usuario: () => JSON.parse(localStorage.getItem('usuario') || 'null'),
  guardar: (d) => { localStorage.setItem('token', d.token);
                    localStorage.setItem('usuario', JSON.stringify(d.usuario)); },
  cerrar: () => { localStorage.clear(); window.location.href = '/'; },
};
