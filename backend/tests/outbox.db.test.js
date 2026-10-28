// ============================================================================
// O1 (revisión 2026-10-28) — cada operación de la outbox con la base tiene un
// plazo ABSOLUTO (config/dbOutbox.js), y el consumidor nunca se queda ocupado.
//
// Sin PostgreSQL: dos servidores TCP locales que se portan mal.
//   * MUDO: acepta la conexión y lee, pero no contesta al protocolo (variante B
//     de la revisión: la sesión nunca termina de establecerse).
//   * SORDO: completa el saludo del protocolo de PostgreSQL (la conexión queda
//     abierta y "lista") y después NUNCA responde a una consulta: es una
//     respuesta que no llega por la red, también la de BEGIN, COMMIT o ROLLBACK.
// En los dos: la operación termina dentro del plazo, la conexión se destruye
// (el servidor ve el cierre) y no vuelve al pool, y el bucle del consumidor
// sigue intentándolo en los ticks siguientes.
// La saturación real del pool (variante A) va contra PostgreSQL en
// tests/e2e/outbox.pg.mjs.
// ============================================================================
const net = require('net');
const dbOutbox = require('../src/config/dbOutbox');

const PLAZO = 300;
const HOLGURA = 400;

// Respuesta a una consulta simple: CommandComplete + ReadyForQuery.
function completado(etiqueta, estadoTx) {
  const texto = Buffer.from(`${etiqueta}\0`);
  const c = Buffer.alloc(5); c[0] = 0x43; c.writeInt32BE(4 + texto.length, 1);
  return Buffer.concat([c, texto, Buffer.from([0x5a, 0, 0, 0, 5, estadoTx.charCodeAt(0)])]);
}

// `responderBegin`: el sordo contesta BEGIN y calla a partir de ahí (la
// transacción queda abierta y lo siguiente —una sentencia o el ROLLBACK— no
// recibe respuesta).
function servidor(modo, { responderBegin = false } = {}) {
  const reg = { conexiones: 0, cerradas: 0, consultas: 0 };
  const srv = net.createServer((s) => {
    reg.conexiones += 1;
    s.on('error', () => {});
    s.on('close', () => { reg.cerradas += 1; });
    // Mudo: lee y descarta, nunca contesta. Hay que LEER: un socket pausado no
    // se entera de que el cliente lo cerró y la prueba no vería el cierre.
    if (modo !== 'sordo') { s.resume(); return; }
    let saludado = false;
    s.on('data', (b) => {
      if (!saludado) {
        saludado = true;
        // AuthenticationOk + ReadyForQuery('I'): la sesión queda establecida.
        s.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49]));
        return;
      }
      if (b[0] !== 0x51) return;               // solo 'Q': consulta simple
      reg.consultas += 1;
      if (responderBegin && b.toString('latin1', 5).startsWith('BEGIN')) s.write(completado('BEGIN', 'T'));
      // Cualquier otra consulta: jamás se responde.
    });
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({
    reg, url: `postgresql://u:p@127.0.0.1:${srv.address().port}/x`,
    cerrar: () => new Promise((r) => { srv.close(() => r()); setTimeout(r, 200).unref(); }),
  })));
}

async function medir(promesa) {
  const t0 = Date.now();
  try { await promesa; return { ok: true, ms: Date.now() - t0 }; } catch (e) { return { error: e, ms: Date.now() - t0 }; }
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

let log;
beforeEach(() => { log = jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => log.mockRestore());

describe('O1 — opciones del pool de la outbox', () => {
  test('los tres plazos del cliente y del servidor valen lo mismo que OUTBOX_PLAZO_SQL_SEGUNDOS', () => {
    const o = dbOutbox.opcionesPool('postgresql://x', 10_000);
    expect(o).toMatchObject({ connectionTimeoutMillis: 10_000, query_timeout: 10_000, statement_timeout: 10_000 });
    expect(dbOutbox.plazoMs()).toBe(10_000);
  });
});

describe('O1 — servidor que no contesta al protocolo (variante B)', () => {
  test('la operación termina dentro del plazo y la conexión se cierra', async () => {
    const s = await servidor('mudo');
    const pool = dbOutbox.crearPool(s.url, PLAZO);
    dbOutbox._usarPool(pool, PLAZO);
    try {
      const r = await medir(dbOutbox.tx(async (c) => c.query('SELECT 1')));
      expect(r.error).toBeDefined();
      expect(r.ms).toBeLessThan(PLAZO + HOLGURA);
      await esperar(100);
      expect(s.reg.conexiones).toBe(1);
      expect(s.reg.cerradas).toBe(1);
      expect(pool.totalCount).toBe(0);
    } finally {
      await pool.end().catch(() => {});
      await s.cerrar();
    }
  });
});

describe('O1 — conexión establecida cuya respuesta no llega', () => {
  // El tercer caso lo destapó la e2e contra PostgreSQL real: el servidor
  // cancela la sentencia (57014), el ROLLBACK queda sin respuesta y el reloj
  // destruye el socket con el ROLLBACK EN VUELO. Mientras la conexión está
  // prestada, pg-pool le quita su manejador de 'error', y pg emite 'error' al
  // cerrarse el socket: sin un manejador propio, el proceso entero caía.
  test.each([
    ['BEGIN', false, async () => {}],
    ['una sentencia', true, async (c) => c.query('SELECT 1')],
    ['el COMMIT', true, async () => {}],
    ['el ROLLBACK, tras un fallo de la transacción', true, async () => {
      throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
    }],
  ])('colgado en %s: termina en el plazo, la conexión se DESTRUYE y no vuelve al pool', async (_n, responderBegin, fn) => {
    const s = await servidor('sordo', { responderBegin });
    const pool = dbOutbox.crearPool(s.url, PLAZO);
    dbOutbox._usarPool(pool, PLAZO);
    try {
      const r = await medir(dbOutbox.tx(fn));
      expect(r.error?.code).toBe('EPLAZO_SQL');
      expect(r.ms).toBeLessThan(PLAZO + HOLGURA);
      expect(s.reg.consultas).toBeGreaterThanOrEqual(1);
      await esperar(100);
      expect(s.reg.cerradas).toBe(1);              // destruida, no devuelta al pool
      expect(pool.totalCount).toBe(0);
    } finally {
      await pool.end().catch(() => {});
      await s.cerrar();
    }
  });
});

// Dentro de Jest, un 'error' sin manejador no tumba el proceso ni hace fallar
// la prueba (la de arriba pasaba igual SIN el manejador). Por eso el escenario
// se ejecuta además en un proceso Node aparte, que es lo que haría el backend.
// La caída depende del orden de los eventos (medido: 2 de cada 10 ejecuciones
// sin el manejador, 0 de 10 con él), así que el proceso lo repite 30 veces en
// paralelo: sin el manejador, no caer ninguna vez es improbable (~0,8^30).
describe('O1 — un socket cortado con una sentencia en vuelo no tumba el proceso', () => {
  test('ROLLBACK en vuelo + plazo vencido, 30 veces, en un proceso Node real', () => {
    const { spawnSync } = require('child_process');
    const path = require('path');
    const ruta = JSON.stringify(path.join(__dirname, '..', 'src', 'config', 'dbOutbox.js'));
    const script = `
      const net = require('net');
      const dbOutbox = require(${ruta});
      const fin = (e, t) => { const x = Buffer.from(e + '\\0'); const c = Buffer.alloc(5); c[0] = 0x43;
        c.writeInt32BE(4 + x.length, 1); return Buffer.concat([c, x, Buffer.from([0x5a,0,0,0,5,t.charCodeAt(0)])]); };
      const srv = net.createServer((s) => { s.on('error', () => {}); let ok = false; s.on('data', (b) => {
        if (!ok) { ok = true; return s.write(Buffer.from([0x52,0,0,0,8,0,0,0,0,0x5a,0,0,0,5,0x49])); }
        if (b[0] === 0x51 && b.toString('latin1', 5).startsWith('BEGIN')) s.write(fin('BEGIN', 'T')); }); });
      srv.listen(0, '127.0.0.1', async () => {
        const url = 'postgresql://u:p@127.0.0.1:' + srv.address().port + '/x';
        const uno = () => {
          dbOutbox._usarPool(dbOutbox.crearPool(url, 300), 300);   // tx() captura este pool al empezar
          return dbOutbox.tx(async () => { throw Object.assign(new Error('x'), { code: '57014' }); })
            .then(() => 'ok', (e) => e.code);
        };
        const r = await Promise.all(Array.from({ length: 30 }, uno));
        console.log('RESULTADOS ' + [...new Set(r)].join(',') + ' ' + r.length);
        setTimeout(() => { console.log('PROCESO VIVO'); process.exit(0); }, 500);
      });`;
    const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 15_000 });
    expect(r.stderr).not.toMatch(/Unhandled 'error' event/);
    expect(r.stdout).toContain('RESULTADOS EPLAZO_SQL 30');
    expect(r.stdout).toContain('PROCESO VIVO');
    expect(r.status).toBe(0);
  });
});

describe('O1 — el bucle del consumidor no se queda ocupado', () => {
  test.each(['mudo', 'sordo'])('con un servidor %s, cada tick lo vuelve a intentar', async (modo) => {
    const s = await servidor(modo);
    const pool = dbOutbox.crearPool(s.url, PLAZO);
    dbOutbox._usarPool(pool, PLAZO);
    const consumidor = require('../src/services/outbox.consumidor');
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const parar = consumidor.iniciar({ intervaloSegundos: 0.1 });
    try {
      await esperar(5 * PLAZO);
    } finally {
      parar();
      console.log.mockRestore();
      await esperar(PLAZO + HOLGURA);              // que termine el tick en curso
      await pool.end().catch(() => {});
      await s.cerrar();
    }
    // Con 1,5 s y un plazo de 0,3 s, un consumidor bloqueado haría UNA conexión
    // (era lo que observó la revisión); uno que se libera, varias.
    expect(s.reg.conexiones).toBeGreaterThanOrEqual(3);
    expect(s.reg.cerradas).toBe(s.reg.conexiones);
    const errores = log.mock.calls.map((a) => a.join(' ')).join('\n');
    expect(errores).toContain('"evento":"error_cola"');
    // Con el mudo, el primero en saltar puede ser el connectionTimeoutMillis de
    // pg-pool o el reloj de la operación; con el sordo, siempre el reloj.
    if (modo === 'sordo') expect(errores).toContain('EPLAZO_SQL');
  });
});
