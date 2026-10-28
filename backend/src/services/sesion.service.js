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
// Ahora el rol, el estado y la GENERACIÓN DE SESIÓN se leen de la base en cada
// petición. Para que eso no cueste una consulta por petición, se cachean por
// muy poco tiempo.
//
// ----------------------------------------------------------------------------
// REVOCACIÓN (H1, revisión 2026-10-21)
// ----------------------------------------------------------------------------
// Leer el estado vivo no bastaba: el token solo identificaba la cédula, así
// que REACTIVAR la cuenta, restaurarle el rol o vincularle otra cuenta de
// Google resucitaba los tokens anteriores. Ahora cada token lleva la
// generación de sesión de la cuenta (claim `gen`) y middleware/auth.js exige
// que coincida con la vigente. La generación la incrementa la BASE (trigger
// trg_colaboradores_revocar_sesiones, db/schema.sql) en la misma sentencia
// que la baja, el cambio de rol o de correo o la desvinculación, y nunca
// disminuye: deshacer el cambio no revive nada.
//
// ----------------------------------------------------------------------------
// VENTANA REAL DE INCONSISTENCIA — qué protege esto y qué NO
// ----------------------------------------------------------------------------
// SÍ protege, de forma INMEDIATA (ventana cero), de todo cambio hecho A TRAVÉS
// DEL SISTEMA: gestión de usuarios y de administradores, sincronización con la
// fuente corporativa y desvinculación de Google. Todos esos caminos llaman a
// invalidar(cedula) DESPUÉS del COMMIT de su transacción, así que la
// siguiente petición del afectado ya lee el estado nuevo.
//
// Una lectura que estaba EN CURSO al invalidar (H2) no puebla la caché: cada
// cédula lleva una versión que invalidar() incrementa; si cambió mientras se
// leía, el resultado se descarta y se relee UNA vez. Basta una: esa relectura
// empezó después de un invalidar(), que a su vez ocurrió después del COMMIT,
// así que ya ve ese cambio. Si la versión vuelve a cambiar durante la
// relectura, se usa su resultado pero tampoco se cachea.
//
// NO protege, durante SESION_CACHE_SEGUNDOS (15 s por defecto), de cambios
// hechos DIRECTAMENTE EN LA BASE DE DATOS sin pasar por el backend: un UPDATE
// a mano en psql, una restauración de respaldo o una herramienta externa.
// Nadie invalida la caché, así que la cuenta puede seguir operando con lo que
// estaba cacheado hasta que caduque la entrada. Pero, a diferencia de antes,
// pasada esa ventana NO revive: el trigger también incrementa la generación
// en esos UPDATE.
//
// TAMPOCO protege del robo del token en sí: quien tenga un JWT válido de una
// cuenta que sigue en regla es, para el sistema, esa cuenta. Se corta
// desactivando la cuenta (y reactivándola cuando convenga: ya no revive el
// token robado), o rotando JWT_SECRET para todas a la vez.
//
// Ni varias réplicas: esta caché y sus versiones viven en memoria del proceso.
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

// H2 — cedula -> versión, que invalidar() incrementa; `epoca` la incrementa
// invalidarTodo(). Las entradas NO se borran nunca: borrar una devolvería la
// versión a 0 y una lectura antigua que empezó con 0 volvería a parecer
// vigente. Como mucho hay una por cuenta que alguna vez se invalidó.
const versiones = new Map();
let epoca = 0;
const marca = (cedula) => `${epoca}:${versiones.get(cedula) || 0}`;

async function leer(cedula) {
  const antes = marca(cedula);
  const estado = await repo.estadoAutorizacion(cedula);
  return { estado, vigente: marca(cedula) === antes };
}

// `genToken`: la generación que trae el token. Si es MAYOR que la cacheada, la
// caché está atrasada respecto a la base (el token salió de ella), y se relee
// en vez de rechazar una sesión recién emitida. Ocurre tras un cambio hecho en
// psql, que incrementa la generación sin invalidar la caché. Es seguro porque
// la generación sale de una secuencia: solo crece.
// Lo mismo si lo cacheado es la AUSENCIA de la cuenta (`null`) y el token trae
// una generación (S2, revisión 2026-10-28): una generación solo existe si la
// fila existió, así que la cuenta pudo crearse o recrearse después de cachear
// ese null. Sin esto, la sesión recién emitida recibía 401 hasta el TTL.
function cacheAtrasada(estado, genToken) {
  if (!Number.isInteger(genToken)) return false;
  return !estado || genToken > estado.sesion_generacion;
}

async function estadoActual(cedula, genToken) {
  const ahora = Date.now();
  const enCache = cache.get(cedula);
  if (enCache && enCache.expira > ahora && !cacheAtrasada(enCache.estado, genToken)) {
    return enCache.estado;
  }

  let lectura = await leer(cedula);
  if (!lectura.vigente) lectura = await leer(cedula);
  if (lectura.vigente) cache.set(cedula, { estado: lectura.estado, expira: ahora + TTL_MS });
  return lectura.estado;
}

// Se llama desde TODO camino que cambie rol, activo_app, correo o google_sub,
// y desde los que CREAN cuentas (alta manual, alta por sincronización), que
// pueden dejar atrás un null cacheado. Siempre DESPUÉS del COMMIT: llamarla
// antes deja una ventana en la que otra petición relee el estado anterior
// —todavía confirmado— y lo cachea.
function invalidar(cedula) {
  if (!cedula) return;
  versiones.set(cedula, (versiones.get(cedula) || 0) + 1);
  cache.delete(cedula);
}

function invalidarTodo() {
  epoca += 1;
  cache.clear();
}

module.exports = { estadoActual, invalidar, invalidarTodo, TTL_MS };
