// ============================================================================
// config/dbOutbox.js — Pool PROPIO del consumidor de la outbox, con plazos
// ----------------------------------------------------------------------------
// O1 (revisión 2026-10-28): el consumidor fijaba statement_timeout DENTRO de su
// transacción, y eso solo acota lo que el servidor ya está ejecutando. No
// acotaba esperar una conexión del pool (saturado), establecer una sesión con
// un servidor que no contesta al protocolo, ni una respuesta que no llega por
// la red (también la del COMMIT o el ROLLBACK). Mientras tanto, el bucle del
// consumidor seguía "ocupado" y se saltaba los ticks.
//
// Aquí cada OPERACIÓN de la cola (una transacción corta) tiene un plazo
// absoluto, OUTBOX_PLAZO_SQL_SEGUNDOS, en cuatro capas:
//   1. connectionTimeoutMillis — esperar turno en el pool o abrir una conexión
//      nueva (pg-pool destruye el socket si la conexión no llega a abrirse);
//   2. query_timeout            — el cliente deja de esperar cada sentencia,
//      incluidos BEGIN, COMMIT y ROLLBACK;
//   3. statement_timeout        — el servidor cancela la sentencia (parámetro
//      de arranque de la sesión: vale para TODA conexión de este pool);
//   4. un reloj por operación   — al vencer, DESTRUYE el socket de la conexión.
//      Es lo que convierte la suma de plazos en un máximo: la operación entera
//      termina en el plazo, sea cual sea el tramo que se colgó.
// Y una conexión que no terminó en COMMIT no vuelve al pool: release(true). Un
// timeout que solo abandonara la promesa dejaría la conexión ocupada en el
// pool y reproduciría O1 con otro nombre.
//
// Pool aparte (y pequeño) a propósito: el consumidor no compite con las
// peticiones HTTP por las conexiones de config/db.js, y sus plazos cortos no
// afectan a las consultas legítimamente largas de reportes o analítica.
// ============================================================================
const { Pool } = require('pg');
const env = require('./env');
const { codigoErrorInterno } = require('../utils/errorSmtp.util');

const plazoMs = () => Math.max(1, Math.round(env.OUTBOX_PLAZO_SQL_SEGUNDOS * 1000));

function opcionesPool(connectionString, ms) {
  return {
    connectionString,
    max: 2,
    connectionTimeoutMillis: ms,
    query_timeout: ms,
    statement_timeout: ms,
    idleTimeoutMillis: 30_000,
  };
}

let pool = null;
let plazoPool = null;

function crearPool(connectionString = env.DATABASE_URL, ms = plazoMs()) {
  const p = new Pool(opcionesPool(connectionString, ms));
  // Un error de una conexión INACTIVA (p. ej. la base se reinició) no debe
  // tumbar el proceso. Solo el código, nunca el mensaje.
  p.on('error', (e) => console.error('[outbox:db]', JSON.stringify({ evento: 'error_conexion_inactiva',
                                                                       codigo: codigoErrorInterno(e) })));
  return p;
}

function obtenerPool() {
  if (!pool) {
    plazoPool = plazoMs();
    pool = crearPool(env.DATABASE_URL, plazoPool);
  }
  return pool;
}

const errorPlazo = () => Object.assign(
  new Error('Plazo de la operación de la outbox con la base vencido: conexión destruida'),
  { code: 'EPLAZO_SQL' });

// Corta la conexión sin esperar al servidor (que puede no estar respondiendo).
function destruir(client) {
  try { client.connection?.stream?.destroy(); } catch { /* ya estaba cerrada */ }
}

// Mientras una conexión está PRESTADA, pg-pool le quita su manejador de
// 'error'. Si el socket se corta con una sentencia en vuelo (lo hace el reloj de
// abajo, o la red), pg emite 'error' en el Client antes de que el `finally`
// llegue a liberarla, y un 'error' sin manejador TUMBA EL PROCESO. Lo encontró
// la e2e contra PostgreSQL real: statement_timeout del servidor, ROLLBACK en
// vuelo y reloj vencido a la vez. Por eso cada préstamo lleva el suyo.
const alErrorEnUso = (e) => console.error('[outbox:db]', JSON.stringify({ evento: 'conexion_cortada',
                                                                            codigo: codigoErrorInterno(e) }));

// Transacción con plazo absoluto. `fn(client)` hace el trabajo; BEGIN, COMMIT
// y ROLLBACK los pone esta función.
async function tx(fn) {
  const p = obtenerPool();
  const ms = plazoPool;
  let client = null;
  let vencido = false;
  let confirmado = false;
  const reloj = setTimeout(() => {
    vencido = true;
    if (client) destruir(client);
  }, ms);
  reloj.unref();
  try {
    const prestado = await p.connect();          // acotado por connectionTimeoutMillis
    prestado.on('error', alErrorEnUso);
    client = prestado;
    if (vencido) throw errorPlazo();             // llegó tarde: no se usa
    await client.query('BEGIN');
    const resultado = await fn(client);
    await client.query('COMMIT');
    confirmado = true;
    return resultado;
  } catch (e) {
    // ROLLBACK solo si la conexión sigue viva; también acotado (query_timeout
    // y el reloj). Si falla, da igual: la conexión se destruye abajo.
    if (client && !vencido) await client.query('ROLLBACK').catch(() => {});
    throw vencido ? errorPlazo() : e;
  } finally {
    clearTimeout(reloj);
    if (client) {
      if (confirmado) {
        // Vuelve sana al pool, que pone su propio manejador: se quita el
        // nuestro para no acumularlos en una conexión reutilizada.
        client.removeListener('error', alErrorEnUso);
        client.release();
      } else {
        // Destruida y descartada: se le deja el manejador, porque el cierre
        // del socket aún puede emitir 'error' después de este punto.
        destruir(client);
        client.release(true);
      }
    }
  }
}

// Solo pruebas: usar un pool construido por la prueba (base desechable, plazo
// corto, servidor que no responde) en lugar del de la configuración.
function _usarPool(p, ms) {
  pool = p;
  plazoPool = ms;
}

module.exports = { tx, crearPool, opcionesPool, obtenerPool, _usarPool, plazoMs };
