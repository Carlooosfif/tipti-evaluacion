// Cliente HTTP mínimo: adjunta el JWT de sesión y normaliza errores.
const token = () => localStorage.getItem('token');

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
  // Un 401 con sesión abierta significa que la sesión caducó o la revocaron:
  // se limpia y se vuelve al login. Un 401 SIN sesión es un intento de login
  // fallido (token de Google inválido, correo no registrado): ese error se
  // devuelve para mostrarlo. Antes se redirigía siempre, y el login fallaba
  // sin decir por qué.
  if (resp.status === 401 && token()) { localStorage.clear(); window.location.href = '/'; return; }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw Object.assign(new Error(data.error || 'Error'), { data });
  return data;
}

export const sesion = {
  usuario: () => JSON.parse(localStorage.getItem('usuario') || 'null'),
  guardar: (d) => { localStorage.setItem('token', d.token);
                    localStorage.setItem('usuario', JSON.stringify(d.usuario)); },
  cerrar: () => { localStorage.clear(); window.location.href = '/'; },
};
