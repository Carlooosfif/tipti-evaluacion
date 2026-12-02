#!/usr/bin/env node
// ============================================================================
// tests/e2e/rbac.e2e.mjs — RBAC contra la API REAL, sobre una pila DESECHABLE
// ----------------------------------------------------------------------------
//   cd backend && npm run test:rbac
//
// Qué hace:
//   1. Levanta docker-compose.e2e.yml (proyecto y volúmenes PROPIOS), espera a
//      que el backend responda y lo destruye con `down -v` al terminar.
//   2. Recorre CADA endpoint del enrutador × cinco perfiles (superadmin, admin,
//      evaluador, lectura, sin sesión) y comprueba el resultado esperado según
//      config/permisos.js: 401 sin sesión, 403 sin permiso, y ni 401/403 ni
//      5xx con permiso. La lista de rutas sale del propio enrutador, no de una
//      copia: una ruta nueva entra sola en la prueba.
//   3. Comprueba las reglas que la matriz no expresa (políticas de cuentas,
//      dominios, autodesactivación, auditoría, aislamiento del evaluador).
//
// SALVAGUARDAS — se niega a correr si algo apunta a la base de desarrollo:
//   * no acepta ninguna URL de fuera: siempre crea su propia pila;
//   * el archivo compose debe declarar el proyecto 'tipti-rbac-e2e';
//   * si algo ya escucha en su puerto antes de arrancar, aborta;
//   * antes de la PRIMERA escritura, pregunta al backend a qué base está
//     conectado (/api/health/detalle) y aborta si no es 'tipti_eval_e2e'.
//
// ENDPOINTS QUE ACTÚAN SIN CUERPO. Para el perfil PERMITIDO no se puede mandar
// un cuerpo inválido y esperar un 400: actúan igual. Cada uno está clasificado
// abajo (SIN_CUERPO) con su estrategia: un ID inexistente (404 antes de hacer
// nada), o ejecutarlo de verdad sobre la base desechable. La prueba se niega a
// correr si encuentra un endpoint de escritura sin clasificar.
// Ningún correo real puede salir: los recordatorios se piden sobre un período
// inexistente (404 antes de buscar destinatarios) y, además, la pila e2e corre
// sin SMTP (correo.service queda en modo consola).
//
// Variables: E2E_PUERTO (por defecto 4099), E2E_CONSERVAR=1 para no destruir la
// pila al terminar (depuración).
// ============================================================================
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probarVinculoAtomico } from './vinculo.pg.mjs';
import { probarRevocacion } from './revocacion.pg.mjs';
import { probarOutbox } from './outbox.pg.mjs';
import { probarCompetencias } from './competencias.pg.mjs';
import { probarVentana } from './ventana.pg.mjs';
import { probarCarga, prepararOrigenAntesDeSincronizar, comprobarOrigenTrasSincronizar } from './carga.pg.mjs';
import { probarCambioCorreoEvaluador } from './evaluador.pg.mjs';
import { probarLoginCorreo } from './correo.pg.mjs';
import { probarFases } from './fases.pg.mjs';
import { probarHistorial } from './historial.pg.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, '..', '..', '..');
const COMPOSE = path.join(RAIZ, 'docker-compose.e2e.yml');
const PROYECTO = 'tipti-rbac-e2e';
const BASE_ESPERADA = 'tipti_eval_e2e';
const PUERTO = parseInt(process.env.E2E_PUERTO || '4099', 10);
// Base desechable publicada en loopback (docker-compose.e2e.yml), solo para
// las pruebas contra PostgreSQL real: atomicidad del vínculo Google
// (vinculo.pg.mjs) y revocación de sesiones (revocacion.pg.mjs).
const PUERTO_DB = parseInt(process.env.E2E_PUERTO_DB || '4098', 10);
const API = `http://127.0.0.1:${PUERTO}/api`;

// --- Lista de rutas: la del enrutador real -----------------------------------
// Se carga el enrutador en este proceso SOLO para leer qué rutas hay y qué
// permiso exige cada una. DATABASE_URL apunta a un destino inválido a propósito:
// si algo intentara consultar la base desde aquí, fallaría en vez de tocar la
// de desarrollo (que es el valor por defecto de config/env.js).
process.env.DATABASE_URL = 'postgresql://nadie:nadie@127.0.0.1:1/no_usar_desde_e2e';
// NODE_ENV=test como la pila (docker-compose.e2e.yml): el enrutador monta
// entonces las tres rutas de acceso, las mismas que el backend de la prueba.
process.env.AUTH_MODE = 'correo';
process.env.NODE_ENV = 'test';
const requerir = createRequire(import.meta.url);
const { PERMISOS, ROLES } = requerir('../../src/config/permisos.js');
const { listarRutas } = requerir('../../src/middleware/rbac.js');
const RUTAS = listarRutas(requerir('../../src/routes/index.js'));

// --- Clasificación de los endpoints de escritura ------------------------------
// Ejecutar sin cuerpo los hace ACTUAR: estrategia explícita para cada uno.
const SIN_CUERPO = {
  'POST /api/datos-muestra/generar': 'se ejecuta: idempotente, sobre la base desechable',
  'POST /api/sincronizacion': 'se ejecuta AL FINAL sobre la base desechable (puede dar de baja cuentas que la prueba usa)',
  'POST /api/analitica/entrenar': 'se ejecuta: volumen de modelos desechable',
  'POST /api/analitica/clasificar': 'se ejecuta: volumen de modelos desechable',
  'POST /api/analitica/catalogo/buscar-en-linea': 'solo lee: busca candidatos, no escribe (sin análisis previo, 409)',
  'POST /api/periodos/:id/activar': 'ID inexistente: 404 antes de tocar nada',
  'POST /api/periodos/:id/iniciar-evaluacion': 'ID inexistente: 404',
  'POST /api/periodos/:id/cerrar': 'ID inexistente: 404',
  'POST /api/periodos/:id/reabrir': 'ID inexistente (y sin motivo): 400/404',
  'POST /api/periodos/:id/recordatorio': 'ID inexistente: 404 antes de buscar destinatarios; además SMTP desactivado',
  'POST /api/evaluaciones/:id/marcar-lista': 'ID inexistente: 404',
  'POST /api/evaluaciones/:id/reabrir': 'ID inexistente (y sin motivo): 400/404',
  'POST /api/evaluaciones/:id/extender-plazo': 'ID inexistente (y sin motivo): 400/404',
  'POST /api/evaluaciones/:id/objetivos/confirmar': 'ID inexistente: 404',
  'POST /api/evaluaciones/:id/objetivos/desbloquear': 'ID inexistente (y sin motivo): 400/404',
  'PATCH /api/usuarios/:cedula/estado': 'cédula inexistente: 404',
  'PATCH /api/administradores/:cedula/estado': 'cédula inexistente: 404',
  'POST /api/plantillas-objetivos/:id/aplicar': 'ID inexistente: 404',
};
// Con cuerpo vacío no hacen nada: lo rechazan (400) o es un no-op.
const CUERPO_VACIO_INOCUO = new Set([
  'PUT /api/config-empresa',              // sin campos: devuelve la config sin cambios
  'PUT /api/config-empresa/dominios',     // 400: falta la lista
  'PUT /api/config-empresa/frecuencia',   // 400: frecuencia inválida
  'POST /api/administradores', 'POST /api/usuarios', 'POST /api/periodos', 'POST /api/formatos',
  'POST /api/asignaciones/masiva', 'POST /api/asignaciones/formato-masiva',
  'POST /api/analitica/correccion',
  'POST /api/analitica/recomendaciones/:id/decision',
  'POST /api/analitica/catalogo/vista-previa', 'POST /api/analitica/catalogo/confirmar',
  'PUT /api/usuarios/:cedula', 'PUT /api/administradores/:cedula',
  'POST /api/identidad/:cedula/desvincular-google',   // 400: falta el motivo

  'PATCH /api/asignaciones/:cedula', 'PATCH /api/asignaciones/:cedula/formato',
  // Interfaz simple (2026-10-30): 400 por contrato antes de abrir la transacción
  // (faltan formato_codigo/correo_evaluador; la marca no es booleana y falta el motivo).
  'PATCH /api/asignaciones/:cedula/datos', 'PATCH /api/asignaciones/:cedula/no-sujeto-evaluacion',
  'PUT /api/formatos/:codigo', 'PATCH /api/formatos/:codigo/estado',
  'PUT /api/formatos/:codigo/ponderaciones', 'PUT /api/formatos/:codigo/competencias',
  'PATCH /api/evaluaciones/:id', 'PUT /api/evaluaciones/:id/objetivos',
  // Carga CSV: con un cuerpo JSON vacío no hay archivo (400), y confirmar
  // además exige la huella de una vista previa.
  'POST /api/colaboradores/carga/vista-previa', 'POST /api/colaboradores/carga/confirmar',
  // Historial (2026-11-09): igual que la carga de personal; borrar un lote sin
  // motivo es un 400 antes de abrir la transacción.
  'POST /api/colaboradores/historial/vista-previa', 'POST /api/colaboradores/historial/confirmar',
  'DELETE /api/colaboradores/historial/lotes/:id',
  // Plantillas por cargo y nivel (2026-12-02): sin cargo ni objetivos, 400; el
  // cambio de estado sin `activa` booleano, 400.
  'PUT /api/plantillas-objetivos', 'POST /api/plantillas-objetivos/:id/estado',
]);
const DIFERIDOS = new Set(['POST /api/sincronizacion']);

// DEFECTOS CONOCIDOS, AJENOS AL RBAC. Para estos endpoints se comprueba la
// parte de autorización (el perfil permitido pasa la guarda: ni 401 ni 403),
// pero un 5xx no se cuenta como fallo del RBAC: se informa APARTE en el
// resumen. Si el defecto deja de reproducirse, la prueba lo dice para que se
// quite de aquí y no se quede una excepción muerta.
// (Vacío desde 2026-10-29: la sincronización ya no aborta con 500 por un
// correo de otra cédula — rechaza esa fila con su motivo; ver los diferidos.)
const DEFECTOS_CONOCIDOS = {};
const defectosVistos = [];
const defectosNoReproducidos = [];

// --- Utilidades ------------------------------------------------------------------
const clave = (r) => `${r.metodo} ${r.ruta}`;
// listarRutas devuelve la ruta completa ('/api/...'); api() ya antepone '/api'.
const concreta = (ruta) => ruta.replace(/^\/api/, '')
  .replace(/:([a-z]+)/gi, (_m, p) => (p === 'id' ? '999999' : 'NOEXISTE'));
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const fallos = [];
let comprobaciones = 0;
function ok(cond, texto, detalle = '') {
  comprobaciones += 1;
  if (!cond) fallos.push(`${texto}${detalle ? ` — ${detalle}` : ''}`);
  console.log(`${cond ? '  OK  ' : ' FALLA'} | ${texto}${!cond && detalle ? ` — ${detalle}` : ''}`);
}
// Lanza en vez de salir: así el `finally` de abajo destruye igualmente la pila
// e2e (que es solo suya) aunque la prueba se niegue a seguir.
class Abortado extends Error {}
function abortar(motivo) {
  throw new Abortado(motivo);
}
function docker(args, { silencioso = false } = {}) {
  const r = spawnSync('docker', ['compose', '-f', COMPOSE, '-p', PROYECTO, ...args],
    { cwd: RAIZ, stdio: silencioso ? 'pipe' : 'inherit', encoding: 'utf8' });
  if (r.error) abortar(`no se pudo ejecutar docker (${r.error.message})`);
  return r;
}
// H1: google_sub no puede aparecer en NINGUNA respuesta. Cada respuesta de la
// prueba (todas las rutas, todos los perfiles, contra PostgreSQL real) se
// inspecciona aquí; el resumen falla si alguna lo trajo.
const fugasGoogleSub = [];
function contieneClave(valor, nombre) {
  if (Array.isArray(valor)) return valor.some((v) => contieneClave(v, nombre));
  if (valor && typeof valor === 'object') {
    return Object.keys(valor).some((k) => k === nombre || contieneClave(valor[k], nombre));
  }
  return false;
}
let respuestasInspeccionadas = 0;
// `plazo` (ms), opcional: corta la petición en vez de esperar sin límite (una
// prueba de bloqueo no puede bloquearse ella misma; VAV-01, revisión
// 2026-10-28-ventana-activacion-verificacion).
// `csv` (Buffer), opcional: se envía en bruto como text/csv (carga de
// colaboradores), en lugar de `body` como JSON. `texto` de la respuesta va
// en el resultado para las que no son JSON (la plantilla).
async function api(ruta, { token, method = 'GET', body, plazo, csv } = {}) {
  const r = await fetch(`${API}${ruta}`, {
    method,
    signal: plazo ? AbortSignal.timeout(plazo) : undefined,
    headers: { 'Content-Type': csv ? 'text/csv' : 'application/json',
               ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: csv || (body === undefined ? undefined : JSON.stringify(body)),
  });
  const ct = r.headers.get('content-type') || '';
  // Bytes y no r.text(): text() quita el BOM, y la plantilla CSV debe llevarlo.
  const texto = Buffer.from(await r.arrayBuffer()).toString('utf8');
  let data = null;
  if (ct.includes('json')) { try { data = JSON.parse(texto); } catch { data = null; } }
  respuestasInspeccionadas += 1;
  if (contieneClave(data, 'google_sub') || texto.includes('google_sub')) {
    fugasGoogleSub.push(`${method} ${ruta} -> ${r.status}`);
  }
  return { status: r.status, data, texto, tipo: ct };
}
async function responde() {
  try { return (await fetch(`${API}/health`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; }
}

// --- Salvaguardas previas -----------------------------------------------------------
function comprobarArchivoCompose() {
  if (!fs.existsSync(COMPOSE)) abortar(`no existe ${COMPOSE}`);
  const nombre = (fs.readFileSync(COMPOSE, 'utf8').match(/^name:\s*(\S+)/m) || [])[1];
  if (nombre !== PROYECTO) abortar(`docker-compose.e2e.yml declara el proyecto '${nombre}', se esperaba '${PROYECTO}'`);
  if (nombre === 'tipti-evaluacion') abortar('el proyecto e2e no puede ser el de desarrollo');
}
function comprobarClasificacion() {
  const sinClasificar = RUTAS
    .filter((r) => r.permiso && r.metodo !== 'GET')
    .map(clave)
    .filter((k) => !SIN_CUERPO[k] && !CUERPO_VACIO_INOCUO.has(k));
  if (sinClasificar.length) {
    abortar('endpoints de escritura sin estrategia para el perfil permitido (clasifícalos en '
      + `SIN_CUERPO o CUERPO_VACIO_INOCUO): ${sinClasificar.join(', ')}`);
  }
}

// --- Ciclo de vida de la pila -------------------------------------------------------
async function levantar() {
  console.log(`\n▶ Levantando la pila desechable '${PROYECTO}' (puerto ${PUERTO})…`);
  // Primero se tira cualquier resto de una corrida anterior DE ESTE proyecto
  // (solo toca volúmenes del proyecto e2e).
  docker(['down', '-v', '--remove-orphans'], { silencioso: true });
  if (await responde()) {
    abortar(`algo ya responde en el puerto ${PUERTO} y no es la pila e2e. `
      + 'No se arranca encima: libera el puerto o usa E2E_PUERTO.');
  }
  const r = docker(['up', '-d', '--build']);
  if (r.status !== 0) abortar('docker compose up falló');
  for (let i = 0; i < 120; i += 1) {
    if (await responde()) return;
    await espera(2000);
  }
  abortar('el backend e2e no respondió en 4 minutos');
}
function destruir() {
  if (process.env.E2E_CONSERVAR === '1') {
    console.log(`\n(E2E_CONSERVAR=1: la pila '${PROYECTO}' queda levantada)`);
    return;
  }
  console.log(`\n▶ Destruyendo la pila desechable '${PROYECTO}'…`);
  docker(['down', '-v', '--remove-orphans'], { silencioso: true });
}

const login = async (correo) => {
  const r = await api('/auth/dev-login', { method: 'POST', body: { correo } });
  if (r.status !== 200) abortar(`no se pudo iniciar sesión como ${correo} (${r.status})`);
  return r.data.token;
};

// --- Prueba ---------------------------------------------------------------------------
async function main() {
  await levantar();

  const T = {};
  T.superadministrador = await login('superadmin@tipti.market');
  T.administrador = await login('admin.do@tipti.market');

  // SALVAGUARDA FINAL, antes de la primera escritura.
  const diag = await api('/health/detalle', { token: T.superadministrador });
  if (diag.data?.base !== BASE_ESPERADA) {
    abortar(`el backend está conectado a la base '${diag.data?.base}', no a '${BASE_ESPERADA}'. `
      + 'No se escribe nada.');
  }
  console.log(`✔ Conectado a la base desechable '${diag.data.base}'.`);

  console.log('\n=== Preparación (datos de prueba aislados) ===');
  const gen = await api('/datos-muestra/generar', { token: T.administrador, method: 'POST' });
  ok(gen.status === 200, `datos de muestra generados (${gen.status})`);
  // Un período ACTIVO con evaluaciones en curso. No se fija uno a mano: qué
  // períodos crea el generador depende de la fecha en que corre la prueba, así
  // que se toma el siguiente al último que exista. Si su ventana de activación
  // ya venció (regla 2026-10-29: 409), se avanza al siguiente: alguno futuro
  // siempre está en plazo.
  const periodos = (await api('/periodos', { token: T.administrador })).data || [];
  if (!periodos.some((p) => p.estado === 'activo')) {
    const ultimo = periodos.reduce((a, p) =>
      (!a || p.anio > a.anio || (p.anio === a.anio && p.numero_periodo > a.numero_periodo) ? p : a), null);
    const m = ultimo.periodos_por_anio || 4;
    let anio = ultimo.anio;
    let numero = ultimo.numero_periodo;
    let per;
    for (let intento = 0; intento < 2 * m + 2; intento += 1) {
      if (numero >= m) { anio += 1; numero = 1; } else numero += 1;
      per = await api('/periodos', { token: T.administrador, method: 'POST',
        body: { anio, numero_periodo: numero } });
      if (!(per.status === 409 && /solo podía activarse/.test(per.data?.error || ''))) break;
    }
    ok(per.status === 201, `período ${anio}/${numero} creado (${per.status})`, JSON.stringify(per.data));
    const act = await api(`/periodos/${per.data?.id}/activar`, { token: T.administrador, method: 'POST' });
    ok(act.status === 200, `período activo para la prueba (${act.data?.generadas} evaluaciones)`);
    // Las pruebas de abajo editan, reasignan y cierran: en fase de evaluación.
    const ini = await api(`/periodos/${per.data?.id}/iniciar-evaluacion`, { token: T.administrador, method: 'POST', body: { confirmar: true } });
    ok(ini.status === 200, `evaluación iniciada para la prueba (${ini.status})`, JSON.stringify(ini.data));
  }
  const cuentas = (await api('/usuarios?limit=300', { token: T.administrador })).data || [];
  const evaluadorU = cuentas.find((u) => u.rol === 'evaluador' && u.activo_app);
  const lecturaU = cuentas.find((u) => u.rol === 'lectura' && u.activo_app);
  if (!evaluadorU || !lecturaU) abortar('los datos de muestra no trajeron evaluador y lectura');
  T.evaluador = await login(evaluadorU.correo);
  T.lectura = await login(lecturaU.correo);

  // ---- 1. Matriz completa --------------------------------------------------------
  console.log('\n=== Matriz: cada endpoint × cada perfil ===');
  const perfiles = [...ROLES, 'anonimo'];
  let enMatriz = 0;
  for (const r of RUTAS) {
    if (r.publica) continue; // el login y la marca pública se cubren aparte
    const permitidos = PERMISOS[r.permiso].roles;
    for (const perfil of perfiles) {
      const permitido = permitidos.includes(perfil);
      if (permitido && DIFERIDOS.has(clave(r))) continue;
      const res = await api(concreta(r.ruta), {
        token: perfil === 'anonimo' ? null : T[perfil],
        method: r.metodo, body: r.metodo === 'GET' ? undefined : {} });
      enMatriz += 1;
      if (perfil === 'anonimo') ok(res.status === 401, `anónimo · ${clave(r)} -> 401`, `recibió ${res.status}`);
      else if (!permitido) ok(res.status === 403, `${perfil} · ${clave(r)} -> 403`, `recibió ${res.status}`);
      else ok(res.status !== 401 && res.status !== 403 && res.status < 500,
        `${perfil} · ${clave(r)} -> permitido`, `recibió ${res.status} ${JSON.stringify(res.data)?.slice(0, 120)}`);
    }
  }
  const publico = await api('/config-empresa');
  ok(publico.status === 200 && Array.isArray(publico.data?.dominios_correo),
    'GET /config-empresa sigue siendo público y expone la lista de dominios');

  // ---- 2. Reglas que la matriz no expresa ------------------------------------------
  console.log('\n=== Superadmin gestiona administradores (y nada más) ===');
  const nuevo = await api('/administradores', { token: T.superadministrador, method: 'POST',
    body: { correo: 'rrhh.e2e@tipti.market', nombre_completo: 'RRHH E2E' } });
  ok(nuevo.status === 201 && nuevo.data?.rol === 'administrador', `crea un administrador (${nuevo.status})`);
  ok(nuevo.data?.vinculado_google === false && !('google_sub' in (nuevo.data || {})),
    'la cuenta creada informa vinculado_google=false y no expone google_sub');
  const ced = nuevo.data?.cedula;
  const editado = await api(`/administradores/${ced}`, { token: T.superadministrador, method: 'PUT',
    body: { cargo: 'Analista RRHH' } });
  ok(editado.status === 200, 'edita al administrador');
  ok(editado.data?.vinculado_google === false, 'la edición devuelve vinculado_google, no google_sub');
  const lista = await api('/administradores', { token: T.superadministrador });
  ok(Array.isArray(lista.data) && lista.data.length > 0
     && lista.data.every((c) => typeof c.vinculado_google === 'boolean'),
    'el listado de cuentas trae vinculado_google (boolean) en cada fila');
  ok((await api(`/administradores/${ced}/estado`, { token: T.superadministrador, method: 'PATCH',
    body: { activo: false } })).status === 200, 'desactiva al administrador');
  ok((await api(`/administradores/${ced}/estado`, { token: T.superadministrador, method: 'PATCH',
    body: { activo: true } })).status === 200, 'lo reactiva');
  ok((await api('/administradores', { token: T.superadministrador, method: 'POST',
    body: { correo: 'eva.e2e@tipti.market', nombre_completo: 'X', rol: 'evaluador' } })).status === 403,
    'intenta crear un evaluador por /administradores -> 403');
  ok((await api('/usuarios', { token: T.superadministrador, method: 'POST',
    body: { correo: 'eva.e2e@tipti.market', nombre_completo: 'X', rol: 'evaluador' } })).status === 403,
    'intenta crear un evaluador por /usuarios -> 403');
  ok((await api(`/administradores/${ced}`, { token: T.superadministrador, method: 'PUT',
    body: { rol: 'evaluador' } })).status === 403,
    'no puede degradar un administrador a evaluador (limitación documentada)');

  console.log('\n=== Nadie crea ni asigna el rol superadministrador ===');
  ok((await api('/administradores', { token: T.superadministrador, method: 'POST',
    body: { correo: 's2.e2e@tipti.market', nombre_completo: 'X', rol: 'superadministrador' } })).status === 403,
    'superadmin no crea otro superadmin');
  ok((await api(`/administradores/${ced}`, { token: T.superadministrador, method: 'PUT',
    body: { rol: 'superadministrador' } })).status === 403, 'superadmin no asciende un admin a superadmin');
  ok((await api('/usuarios', { token: T.administrador, method: 'POST',
    body: { correo: 's3.e2e@tipti.market', nombre_completo: 'X', rol: 'superadministrador' } })).status === 403,
    'admin no crea un superadmin');
  ok((await api(`/usuarios/${evaluadorU.cedula}`, { token: T.administrador, method: 'PUT',
    body: { rol: 'superadministrador' } })).status === 403, 'admin no asciende un evaluador a superadmin');
  ok((await api('/administradores/M000000000', { token: T.superadministrador, method: 'PUT',
    body: { nombre_completo: 'X' } })).status === 403, 'la cuenta de superadmin no se edita por la API');

  console.log('\n=== Admin no gestiona administradores ===');
  ok((await api('/usuarios', { token: T.administrador, method: 'POST',
    body: { correo: 'a2.e2e@tipti.market', nombre_completo: 'X', rol: 'administrador' } })).status === 403,
    'admin no crea administradores');
  ok((await api(`/usuarios/${ced}/estado`, { token: T.administrador, method: 'PATCH',
    body: { activo: false } })).status === 403, 'admin no desactiva a otro administrador');

  console.log('\n=== Nadie se desactiva a sí mismo ===');
  const autoSu = await api('/administradores/M000000000/estado', { token: T.superadministrador,
    method: 'PATCH', body: { activo: false } });
  ok(autoSu.status === 400 && /propia cuenta/.test(autoSu.data?.error || ''), 'superadmin -> 400');
  const autoAd = await api('/usuarios/MADMIN0001/estado', { token: T.administrador,
    method: 'PATCH', body: { activo: false } });
  ok(autoAd.status === 400 && /propia cuenta/.test(autoAd.data?.error || ''), 'admin -> 400');

  console.log('\n=== Dominios de acceso ===');
  const excluye = await api('/config-empresa/dominios', { token: T.superadministrador, method: 'PUT',
    body: { dominios_correo: ['otraempresa.com'] } });
  ok(excluye.status === 400 && /propia cuenta/.test(excluye.data?.error || ''),
    'una lista que excluye al propio superadmin -> 400 con mensaje claro', excluye.data?.error);
  const dos = await api('/config-empresa/dominios', { token: T.superadministrador, method: 'PUT',
    body: { dominios_correo: ['tipti.market', 'tipti.ec'] } });
  ok(dos.status === 200 && dos.data?.dominios_correo?.length === 2, 'acepta varios dominios');
  const enOtro = await api('/usuarios', { token: T.administrador, method: 'POST',
    body: { correo: 'lectora.e2e@tipti.ec', nombre_completo: 'Lectora EC', rol: 'lectura' } });
  ok(enOtro.status === 201, 'se crean cuentas en el segundo dominio');
  const quita = await api('/config-empresa/dominios', { token: T.superadministrador, method: 'PUT',
    body: { dominios_correo: ['tipti.market'] } });
  ok(quita.status === 200 && /1 cuenta/.test(quita.data?.advertencia || ''),
    'quitar ese dominio se guarda, pero AVISA de la cuenta que queda fuera', quita.data?.advertencia);
  ok((await api('/config-empresa', { token: T.superadministrador, method: 'PUT',
    body: { dominios_correo: ['x.com'] } })).status === 400, 'la marca ya no acepta dominios');

  console.log('\n=== Superadmin fuera de la operación ===');
  const evals = (await api('/asignaciones/evaluadores', { token: T.administrador })).data || [];
  ok(!evals.some((e) => e.rol === 'superadministrador'), 'no figura entre los evaluadores asignables');
  const cols = (await api('/colaboradores?limit=1000', { token: T.administrador })).data || [];
  ok(!cols.some((c) => c.correo === 'superadmin@tipti.market'), 'no aparece en la base maestra');
  ok((await api(`/asignaciones/${evaluadorU.cedula}`, { token: T.administrador, method: 'PATCH',
    body: { correo_evaluador: 'superadmin@tipti.market' } })).status === 400,
    'no se le puede asignar como evaluador de nadie');

  console.log('\n=== Aislamiento del evaluador (filas) ===');
  const yo = (await api('/auth/me', { token: T.evaluador })).data;
  const suyas = (await api('/evaluaciones', { token: T.evaluador })).data || [];
  ok(suyas.length > 0 && suyas.every((e) => e.cedula_evaluador_actual === (yo?.cedula || evaluadorU.cedula)),
    `solo recibe sus propias evaluaciones (${suyas.length})`);
  const todas = (await api('/evaluaciones', { token: T.administrador })).data || [];
  const ajena = todas.find((e) => e.cedula_evaluador_actual !== evaluadorU.cedula);
  ok((await api(`/evaluaciones/${ajena.id}`, { token: T.evaluador })).status === 403, 'GET ajena -> 403');
  ok((await api(`/evaluaciones/${ajena.id}`, { token: T.evaluador, method: 'PATCH',
    body: { observaciones: 'intruso' } })).status === 403, 'PATCH ajena -> 403');
  ok((await api(`/evaluaciones/${ajena.id}/marcar-lista`, { token: T.evaluador, method: 'POST' }))
    .status === 403, 'marcar-lista ajena -> 403');
  ok(((await api(`/evaluaciones?evaluador=${ajena.cedula_evaluador_actual}`, { token: T.evaluador })).data || [])
    .length === 0, 'el filtro ?evaluador=ajeno no le abre filas ajenas');
  ok(((await api('/evaluaciones', { token: T.lectura })).data || []).length === todas.length,
    'lectura ve todas, como el administrador');

  console.log('\n=== Auditoría: el superadmin queda registrado y lo revisa el admin ===');
  const bit = (await api('/bitacora?limit=500', { token: T.administrador })).data || [];
  const delSuper = new Set(bit.filter((b) => b.usuario === 'superadmin@tipti.market').map((b) => b.accion));
  for (const accion of ['crear_administrador', 'editar_administrador', 'desactivar_administrador',
    'activar_administrador', 'editar_dominios']) {
    ok(delSuper.has(accion), `bitácora contiene '${accion}' del superadmin (vista como admin)`);
  }
  ok((await api('/bitacora', { token: T.superadministrador })).status === 403,
    'el superadmin no puede ver la auditoría');

  // ---- H4: atomicidad del vínculo Google, con el código real contra esta base ------
  // Antes de los diferidos: la sincronización puede dar de baja cuentas.
  await probarVinculoAtomico({ ok, puertoDb: PUERTO_DB, abortar });

  // ---- H1/H2: revocación de sesiones, por HTTP y contra PostgreSQL real -----------
  // Sobre cuentas propias: no toca a ninguna de las de T, cuyos tokens siguen
  // haciendo falta abajo.
  await probarRevocacion({ ok, api, abortar, puertoDb: PUERTO_DB, T });

  // ---- H3/H7: outbox (destinatario vigente, cancelación, statement_timeout) -----
  // También sobre cuentas propias: no toca a ninguna de las de T.
  await probarOutbox({ ok, api, abortar, puertoDb: PUERTO_DB, T });

  // ---- Catálogo de competencias (bug 2026-10-29): base, API, snapshot, migración --
  await probarCompetencias({ ok, api, abortar, puertoDb: PUERTO_DB, T });

  // ---- Ventana de activación de períodos (regla 2026-10-29) -----------------------
  // Después de competencias, que reactiva el período activo: esta cierra y
  // reabre períodos, y lo deja activo otra vez al terminar.
  await probarVentana({ ok, api, abortar, puertoDb: PUERTO_DB, T });

  // ---- Carga CSV de colaboradores (2026-10-29): vista previa, huella, rollback,
  // lock_timeout, D1/D2 y concurrencia con Asignaciones. Necesita el período
  // activo que deja la ventana. Antes de los diferidos: la sincronización
  // de después vuelve a fijar la réplica desde la fuente.
  await probarCarga({ ok, api, abortar, puertoDb: PUERTO_DB, T });
  // El evaluador cambia de correo: sus evaluados lo siguen y un huérfano se
  // informa (2026-10-29). Necesita el período activo; no toca las cuentas de T.
  await probarCambioCorreoEvaluador({ ok, api, abortar, puertoDb: PUERTO_DB, T,
    excluir: [evaluadorU.correo, lecturaU.correo, 'admin.do@tipti.market', 'superadmin@tipti.market'] });
  // Fases del período y reapertura con plazo (2026-11-07): ciclo completo por HTTP,
  // estados imposibles como app_rw y migración sobre el esquema anterior. Cierra el
  // período activo y abre el siguiente, que queda activo en fase de evaluación.
  await probarFases({ ok, api, abortar, puertoDb: PUERTO_DB, T, login,
    excluir: [evaluadorU.correo, lecturaU.correo] });
  // Historial importado (2026-11-09): carga por HTTP, reglas de la base como
  // app_rw y analytics_ro, borrado del lote y solo trimestral. Deja la base como estaba.
  await probarHistorial({ ok, api, abortar, puertoDb: PUERTO_DB, T });
  // Login por código de correo (2026-10-29): servicio real contra PostgreSQL y HTTP.
  await probarLoginCorreo({ ok, api, abortar, puertoDb: PUERTO_DB });
  // Origen csv frente a la sincronización real de los diferidos (ajuste 2026-10-29).
  const previoOrigen = await prepararOrigenAntesDeSincronizar({ ok, abortar, puertoDb: PUERTO_DB });

  // ---- 3. Diferidos: actúan sobre datos que la prueba ya no necesita ----------------
  // Desde H1 la sincronización REVOCA las sesiones de quien da de baja o cambia
  // de rol o correo. Por eso va lo último: después de ella ninguna petición usa
  // un token de T, solo el informe final.
  for (const rol of Object.keys(T)) {
    ok((await api('/evaluaciones/999999', { token: T[rol] })).status !== 401,
      `la sesión de ${rol} sigue viva antes de los diferidos (nada de lo anterior la revocó)`);
  }
  console.log('\n=== Diferidos ===');
  for (const k of DIFERIDOS) {
    const r = RUTAS.find((x) => clave(x) === k);
    for (const rol of PERMISOS[r.permiso].roles) {
      const res = await api(concreta(r.ruta), { token: T[rol], method: r.metodo, body: {} });
      enMatriz += 1;
      if (DEFECTOS_CONOCIDOS[k]) {
        ok(res.status !== 401 && res.status !== 403,
          `${rol} · ${k} -> pasa la autorización (${SIN_CUERPO[k]})`, `recibió ${res.status}`);
        if (res.status >= 500) defectosVistos.push(`${k} -> ${res.status}: ${DEFECTOS_CONOCIDOS[k]}`);
        else defectosNoReproducidos.push(k);
      } else {
        ok(res.status !== 401 && res.status !== 403 && res.status < 500,
          `${rol} · ${k} -> permitido (${SIN_CUERPO[k]})`, `recibió ${res.status}`);
      }
      // D2 (antes, defecto conocido): el registro 1710001123 de la fuente
      // trae admin.do@tipti.market, que en la réplica es de MADMIN0001, y
      // rol administrador. Ya no aborta: esa fila se rechaza con su motivo.
      if (k === 'POST /api/sincronizacion') {
        const fila = res.data?.rechazadas?.find((x) => x.cedula === '1710001123');
        ok(res.status === 200 && fila?.motivos?.some((m) => m.columna === 'rol'),
          'sincronización: el registro con rol administrador se RECHAZA con su motivo, el resto se aplica (D2/D3)',
          `${res.status} ${JSON.stringify(res.data?.resumen)} ${JSON.stringify(fila)}`);
        await comprobarOrigenTrasSincronizar({ ok, puertoDb: PUERTO_DB, previo: previoOrigen, respuesta: res });
      }
    }
  }

  console.log('\n=== google_sub en las respuestas ===');
  ok(fugasGoogleSub.length === 0,
    `ninguna de las ${respuestasInspeccionadas} respuestas expone google_sub`, fugasGoogleSub.join('; '));

  console.log(`\n=== RESUMEN: ${comprobaciones - fallos.length}/${comprobaciones} comprobaciones OK `
    + `(${enMatriz} de matriz sobre ${RUTAS.length} rutas, ${comprobaciones - enMatriz} de reglas) ===`);
  if (fallos.length) {
    console.log('\nFallos:');
    fallos.forEach((f) => console.log(`  - ${f}`));
  }
  if (defectosVistos.length) {
    console.log('\n⚠ Defectos conocidos AJENOS AL RBAC (la autorización sí se verificó):');
    defectosVistos.forEach((d) => console.log(`  - ${d}`));
  }
  if (defectosNoReproducidos.length) {
    console.log('\n✔ Estos defectos conocidos ya NO se reproducen; quítalos de DEFECTOS_CONOCIDOS:');
    defectosNoReproducidos.forEach((d) => console.log(`  - ${d}`));
  }
  return fallos.length ? 1 : 0;
}

let codigo = 1;
let pilaCreada = false;
try {
  comprobarArchivoCompose();
  comprobarClasificacion();
  pilaCreada = true;
  codigo = await main();
} catch (e) {
  if (e instanceof Abortado) {
    console.error(`\n✖ ABORTADO: ${e.message}\n`);
    codigo = 2;
  } else {
    console.error('ERROR', e);
  }
} finally {
  // Las comprobaciones previas abortan ANTES de tocar docker: no hay nada que
  // destruir. A partir de ahí, solo se destruye el proyecto e2e.
  if (pilaCreada) destruir();
}
process.exit(codigo);
