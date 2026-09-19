// ============================================================================
// services/sesion.service.js — Estado de autorización VIVO de una cuenta (H4)
// ----------------------------------------------------------------------------
// EL TOKEN APORTA IDENTIDAD; LA BASE APORTA PERMISOS.
//
// Antes, requireRole leía el rol del propio JWT. Como el token dura 8 horas y
// no hay forma de revocarlo, una cuenta desactivada seguía leyendo y
// ESCRIBIENDO hasta que expiraba, y un rol degradado conservaba los permisos
// del anterior. Verificado en su momento contra la API real: tras desactivar
// la cuenta, el login nuevo daba 401 y el token ya emitido seguía respondiendo
// 200, incluso en escritura.
//
// Ahora el rol y el estado se leen de la base en cada petición. Para que eso
// no cueste una consulta por petición, se cachean por muy poco tiempo.
//
// ----------------------------------------------------------------------------
// VENTANA REAL DE INCONSISTENCIA — qué protege esto y qué NO
// ----------------------------------------------------------------------------
// SÍ protege, de forma INMEDIATA (ventana cero), de todo cambio hecho A TRAVÉS
// DEL SISTEMA: desactivar o reactivar una cuenta, cambiar un rol y cambiar un
// correo desde la gestión de usuarios, y las bajas de la sincronización con la
// fuente corporativa. Todos esos caminos llaman a invalidar(cedula) dentro de
// su propia transacción, así que la siguiente petición del afectado ya lee el
// estado nuevo — no hay que esperar al TTL.
//
// NO protege, durante SESION_CACHE_SEGUNDOS (15 s por defecto), de cambios
// hechos DIRECTAMENTE EN LA BASE DE DATOS sin pasar por el backend: un UPDATE
// a mano en psql, una restauración de respaldo o una herramienta externa. En
// esos casos la cuenta afectada puede seguir operando con sus permisos
// anteriores hasta que caduque su entrada de caché. Es el precio consciente de
// no consultar en cada petición, y el motivo de que el TTL sea de segundos y
// no de minutos.
//
// TAMPOCO protege del robo del token en sí: quien tenga un JWT válido de una
// cuenta que sigue activa es, para el sistema, esa cuenta. Eso se mitiga con
// la vigencia del token (JWT_EXPIRES) y con HTTPS, no aquí.
//
// Este comentario describe la garantía que el código DA. El comentario
// anterior de middleware/auth.js afirmaba que los permisos se verificaban
// "SIEMPRE contra la base" cuando no era cierto, y esa clase de comentario es
// peor que no tener ninguno: invita a confiar en algo que no existe.
// ============================================================================
const { SESION_CACHE_SEGUNDOS } = require('../config/env');
const repo = require('../repositories/colaboradores.repo');

const TTL_MS = SESION_CACHE_SEGUNDOS * 1000;

// cedula -> { estado, expira }. Un Map en memoria basta: es una instalación
// por empresa, un solo proceso de backend (ver CLAUDE.md). Si algún día se
// escala a varias réplicas, esta caché deja de ser coherente entre ellas y hay
// que moverla a un almacén compartido o bajar el TTL a 0.
const cache = new Map();

async function estadoActual(cedula) {
  const ahora = Date.now();
  const enCache = cache.get(cedula);
  if (enCache && enCache.expira > ahora) return enCache.estado;

  const estado = await repo.estadoAutorizacion(cedula);
  cache.set(cedula, { estado, expira: ahora + TTL_MS });
  return estado;
}

// Se llama desde TODO camino que cambie rol, activo_app o correo. Es lo que
// hace que la ventana sea cero para los cambios hechos desde el sistema.
function invalidar(cedula) {
  if (cedula) cache.delete(cedula);
}

function invalidarTodo() {
  cache.clear();
}

module.exports = { estadoActual, invalidar, invalidarTodo, TTL_MS };
