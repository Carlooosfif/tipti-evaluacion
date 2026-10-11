// ============================================================================
// roles.js — Qué ve cada rol en la interfaz
// ----------------------------------------------------------------------------
// El backend decide los permisos (backend/src/config/permisos.js) y los vuelve
// a comprobar en cada petición; esto solo evita mostrar pantallas que darían
// 403. Superadministrador (Sistemas) y administrador (RRHH) tienen funciones
// DISJUNTAS: ninguno ve las pantallas del otro.
// ============================================================================
export const SUPERADMIN = 'superadministrador';
export const ADMIN = 'administrador';
export const EVALUADOR = 'evaluador';
export const LECTURA = 'lectura';

// Pantalla de llegada de cada rol. Necesaria desde la separación de funciones:
// antes cualquier rol no autorizado acababa en /evaluaciones, y para el
// superadministrador esa pantalla es justamente un 403.
export function inicioPara(rol) {
  if (rol === SUPERADMIN) return '/configuracion';
  if (rol === ADMIN) return '/inicio';
  return '/evaluaciones';
}
