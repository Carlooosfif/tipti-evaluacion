// Lote 2 de la auditoría (F01–F04): cola de autoguardado del formulario.
// Se carga el módulo real del frontend con vm, como lote1.frontend.test.js.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const fuente = fs.readFileSync(path.join(__dirname, '../../frontend/src/autoguardado.js'), 'utf8')
  .replace('export { crearAutoguardado };', 'globalThis.crearAutoguardado = crearAutoguardado;');
const ctx = vm.createContext({ Promise });
vm.runInContext(fuente, ctx);
const { crearAutoguardado } = ctx;

// Temporizador manual: dispara cuando el test lo pide.
function relojManual() {
  let n = 0; const tareas = new Map();
  return {
    setTimeout: (fn) => { n += 1; tareas.set(n, fn); return n; },
    clearTimeout: (t) => tareas.delete(t),
    disparar: () => { const fns = [...tareas.values()]; tareas.clear(); fns.forEach((f) => f()); },
    pendientes: () => tareas.size,
  };
}
const diferido = () => { let resolver, rechazar; const p = new Promise((a, b) => { resolver = a; rechazar = b; }); return { p, resolver, rechazar }; };
const vaciarMicrotareas = () => new Promise((r) => setImmediate(r));

test('F01: dos secciones editadas antes del debounce se envían juntas', async () => {
  const enviados = []; const reloj = relojManual();
  const cola = crearAutoguardado({ enviar: async (b) => { enviados.push(b); return {}; }, temporizador: reloj });
  cola.programar({ objetivos: [{ orden: 1, resultado_alcanzado: 10 }] });
  cola.programar({ observaciones: 'nota' });
  reloj.disparar(); await vaciarMicrotareas();
  expect(enviados).toHaveLength(1);
  expect(JSON.parse(JSON.stringify(enviados[0]))).toEqual({ objetivos: [{ orden: 1, resultado_alcanzado: 10 }], observaciones: 'nota' });
});

test('F01: si el guardado falla, lo pendiente vuelve a la cola y se reintenta', async () => {
  const enviados = []; let falla = true; const reloj = relojManual(); const estados = [];
  const cola = crearAutoguardado({ temporizador: reloj, alEstado: (e) => estados.push(e),
    enviar: async (b) => { enviados.push(b); if (falla) throw new Error('red'); return {}; } });
  cola.programar({ observaciones: 'a' });
  await expect(cola.vaciar()).rejects.toThrow('red');
  expect(estados.at(-1)).toBe('error');
  falla = false;
  cola.programar({ competencias: [] });
  await cola.vaciar();
  expect(JSON.parse(JSON.stringify(enviados.at(-1)))).toEqual({ observaciones: 'a', competencias: [] });
  expect(estados.at(-1)).toBe('sincronizado');
});

test('F02: vaciar envía ya lo pendiente y espera al guardado en vuelo', async () => {
  const d = diferido(); const reloj = relojManual(); let enviados = 0;
  const cola = crearAutoguardado({ temporizador: reloj, enviar: () => { enviados += 1; return d.p; } });
  cola.programar({ observaciones: 'último cambio' });
  let listo = false;
  const v = cola.vaciar().then(() => { listo = true; });
  await vaciarMicrotareas();
  expect(enviados).toBe(1);            // no esperó al debounce
  expect(reloj.pendientes()).toBe(0);  // y lo canceló
  expect(listo).toBe(false);           // no resuelve hasta que el servidor responde
  d.resolver({}); await v;
  expect(listo).toBe(true);
});

test('F03: un solo PATCH en vuelo y la respuesta vieja se marca como no vigente', async () => {
  const d1 = diferido(); const reloj = relojManual(); const enviados = []; const aplicados = [];
  const respuestas = [d1.p, Promise.resolve({ r: 2 })];
  const cola = crearAutoguardado({ temporizador: reloj, alAplicar: (r, o) => aplicados.push(o.vigente),
    enviar: (b) => { enviados.push(b); return respuestas.shift(); } });
  cola.programar({ objetivos: ['A'] });
  reloj.disparar(); await vaciarMicrotareas();
  cola.programar({ objetivos: ['B'] });     // se edita mientras A vuela
  reloj.disparar(); await vaciarMicrotareas();
  expect(enviados).toHaveLength(1);         // B espera: nada en paralelo
  d1.resolver({ r: 1 });
  await cola.vaciar();
  expect(enviados.map((b) => b.objetivos[0])).toEqual(['A', 'B']);
  expect(aplicados).toEqual([false, true]); // la respuesta de A no pisa B
});

test('F04: cerrar cancela el temporizador y no aplica respuestas tardías', async () => {
  const d = diferido(); const reloj = relojManual(); const aplicados = []; const estados = [];
  const cola = crearAutoguardado({ temporizador: reloj, enviar: () => d.p,
    alAplicar: () => aplicados.push(1), alEstado: (e) => estados.push(e) });
  cola.programar({ observaciones: 'x' });
  const v = cola.vaciar();
  cola.cerrar();
  expect(reloj.pendientes()).toBe(0);
  d.resolver({}); await v;
  expect(aplicados).toEqual([]);
  expect(estados).toEqual(['editando', 'guardando']);
  cola.programar({ observaciones: 'y' });
  expect(reloj.pendientes()).toBe(0);
});

// Revisión 2026-11-30, R-05.
test('R-05: un fallo transitorio se reintenta solo, sin otra edición', async () => {
  const enviados = []; let falla = true; const reloj = relojManual();
  const cola = crearAutoguardado({ temporizador: reloj,
    enviar: async (b) => { enviados.push(b); if (falla) throw Object.assign(new Error('red'), { status: 503 }); return {}; } });
  cola.programar({ observaciones: 'a' });
  reloj.disparar(); await vaciarMicrotareas();
  expect(enviados).toHaveLength(1);
  expect(reloj.pendientes()).toBe(1);          // reintento programado
  falla = false;
  reloj.disparar(); await vaciarMicrotareas();
  expect(enviados).toHaveLength(2);
  expect(cola.pendiente()).toBe(false);
});

test('R-05: un 4xx no se reintenta y lo no enviado queda disponible para rescatarlo', async () => {
  const reloj = relojManual();
  const cola = crearAutoguardado({ temporizador: reloj,
    enviar: async () => { throw Object.assign(new Error('inválido'), { status: 400 }); } });
  cola.programar({ observaciones: 'x' });
  reloj.disparar(); await vaciarMicrotareas();
  expect(reloj.pendientes()).toBe(0);
  expect(JSON.parse(JSON.stringify(cola.lote()))).toEqual({ observaciones: 'x' });
});

test('R-05: al cerrar la cola no se programan más reintentos', async () => {
  const reloj = relojManual();
  const cola = crearAutoguardado({ temporizador: reloj, enviar: async () => { throw new Error('red'); } });
  cola.programar({ observaciones: 'x' });
  const v = cola.vaciar(); cola.cerrar();
  await expect(v).rejects.toThrow('red');
  expect(reloj.pendientes()).toBe(0);
  expect(cola.lote().observaciones).toBe('x');
});
