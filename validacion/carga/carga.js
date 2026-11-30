// RNF-03 — Prueba de carga con k6 (25 usuarios concurrentes).
// Metas del anteproyecto (Tabla 11): lista de evaluaciones < 2 s, guardado
// parcial < 1 s, PDF individual < 5 s, consolidado < 15 s. Se mide el
// percentil 95 y una tasa de error < 1 %.
//
// Variables:
//   BASE_URL   URL de la app (por defecto la instalación local en la PC)
//   TOKEN      token de sesión de una cuenta de ADMINISTRADOR (dura 8 h):
//              en el navegador, F12 > Consola > localStorage.getItem('token')
//   EVAL_ID    (opcional) id de una evaluación EN PROGRESO de DATOS DE
//              MUESTRA para medir el guardado parcial. Requiere además
//              PERMITIR_ESCRITURA=1; reenvía sus observaciones sin cambiarlas,
//              pero cada guardado deja una fila en la bitácora.
//   ANIO y TRIMESTRE  período del consolidado (por defecto 2026 y 1).
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = (__ENV.BASE_URL || 'http://host.docker.internal:18080').replace(/\/$/, '');
const TOKEN = __ENV.TOKEN;
const EVAL = __ENV.EVAL_ID;
const ANIO = __ENV.ANIO || '2026';
const TRIMESTRE = __ENV.TRIMESTRE || '1';
if (!TOKEN) throw new Error('Falta TOKEN (token de sesión de un administrador)');
// R-10 / C-03: el guardado escribe y deja bitácora permanente. Exige
// PERMITIR_ESCRITURA=1 explícito y, en setup, que la evaluación sea de DATOS
// DE MUESTRA (es_muestra); la dirección de red no prueba que la base sea demo.
// Además reescribe sus propias observaciones originales: no cambia contenido.
if (EVAL && __ENV.PERMITIR_ESCRITURA !== '1') {
  throw new Error('EVAL_ID escribe en la base: añade PERMITIR_ESCRITURA=1 (y usa una evaluación de datos de muestra)');
}
const H = { headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' } };

const thresholds = {
  http_req_failed: ['rate<0.01'],
  'http_req_duration{op:lista}': ['p(95)<2000'],
  'http_req_duration{op:pdf}': ['p(95)<5000'],
  'http_req_duration{op:consolidado}': ['p(95)<15000'],
};
const scenarios = {
  evaluadores: { executor: 'constant-vus', vus: 25, duration: '3m', exec: 'navegar' },
  reportes: { executor: 'constant-vus', vus: 2, duration: '3m', exec: 'reportar', startTime: '10s' },
};
if (EVAL) {
  thresholds['http_req_duration{op:guardado}'] = ['p(95)<1000'];
  scenarios.guardado = { executor: 'constant-vus', vus: 5, duration: '3m', exec: 'guardar' };
}
export const options = { scenarios, thresholds, summaryTrendStats: ['avg', 'p(90)', 'p(95)', 'max'] };

export function setup() {
  const r = http.get(`${BASE}/api/evaluaciones`, H);
  if (r.status !== 200) throw new Error(`El token no sirve (GET /api/evaluaciones respondió ${r.status})`);
  const lista = r.json();
  const ids = (Array.isArray(lista) ? lista : lista.evaluaciones || []).map((e) => e.id);
  let observaciones = null;
  if (EVAL) {
    const ev = http.get(`${BASE}/api/evaluaciones/${EVAL}`, H);
    if (ev.status !== 200) throw new Error(`EVAL_ID ${EVAL} no existe o no es accesible (${ev.status})`);
    const d = ev.json();
    if (d.es_muestra !== true) throw new Error(`La evaluación ${EVAL} no es de datos de muestra: no se escribe en ella`);
    observaciones = d.observaciones ?? '';
  }
  return { ids, observaciones };
}

export function navegar(data) {
  const r = http.get(`${BASE}/api/evaluaciones`, { ...H, tags: { op: 'lista' } });
  check(r, { 'lista 200': (x) => x.status === 200 });
  if (data.ids.length) {
    const id = data.ids[Math.floor(Math.random() * data.ids.length)];
    const d = http.get(`${BASE}/api/evaluaciones/${id}`, { ...H, tags: { op: 'detalle' } });
    check(d, { 'detalle 200': (x) => x.status === 200 });
  }
  sleep(2 + Math.random() * 3);   // un evaluador lee y escribe entre acciones
}

export function reportar(data) {
  if (data.ids.length) {
    const id = data.ids[Math.floor(Math.random() * data.ids.length)];
    const p = http.get(`${BASE}/api/evaluaciones/${id}/pdf`, { ...H, tags: { op: 'pdf' }, responseType: 'none' });
    check(p, { 'pdf 200': (x) => x.status === 200 });
  }
  const q = `?anio=${ANIO}&numero_periodo=${TRIMESTRE}`;
  const c = http.get(`${BASE}/api/reportes/consolidado${q}`, { ...H, tags: { op: 'consolidado' }, responseType: 'none' });
  check(c, { 'consolidado 200': (x) => x.status === 200 });
  sleep(5);
}

export function guardar(data) {
  // Se reenvía el valor que ya tenía: mide el guardado sin cambiar el contenido.
  const r = http.patch(`${BASE}/api/evaluaciones/${EVAL}`, JSON.stringify({ observaciones: data.observaciones }), { ...H, tags: { op: 'guardado' } });
  check(r, { 'guardado 200': (x) => x.status === 200 });
  sleep(1.2);   // el autoguardado espera 1,2 s
}
