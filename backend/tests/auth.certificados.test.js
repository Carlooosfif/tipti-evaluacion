// ============================================================================
// H4 / H3 — descarga de los certificados de Google con la librería REAL.
//
// Aquí google-auth-library NO se simula: se apunta a un servidor HTTP local que
// hace de servidor de certificados de Google (lento, colgado, caído o con 5xx).
// Así se prueba lo que de verdad hace la versión instalada con nuestra
// configuración, no lo que creemos que hace:
//   * con la caché fría, N verificaciones simultáneas hacen UNA descarga;
//   * el timeout y los reintentos se aplican de verdad (acotados);
//   * un fallo de red REAL (no un error fabricado) se clasifica como 503, y
//     un token inválido con los certificados a mano, como 401.
// ============================================================================
const http = require('http');

process.env.GOOGLE_CLIENT_ID = '123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com';
jest.mock('../src/config/db');
jest.mock('../src/repositories/colaboradores.repo');
jest.mock('../src/repositories/empresa.repo');

const auth = require('../src/services/auth.service');

// Servidor de certificados controlable. `responder(res, n)` decide qué hace con
// la petición número n; `peticiones` cuenta cuántas llegaron.
async function servidorCertificados(responder) {
  const estado = { peticiones: 0 };
  const servidor = http.createServer((req, res) => {
    estado.peticiones += 1;
    responder(res, estado.peticiones);
  });
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  estado.url = `http://127.0.0.1:${servidor.address().port}/oauth2/v1/certs`;
  estado.cerrar = () => new Promise((r) => { servidor.closeAllConnections?.(); servidor.close(r); });
  return estado;
}
// Sin cache-control: la librería no cachea, así cada llamada después de una
// descarga completa vuelve a descargar (y se ve que lo compartido es solo lo EN
// CURSO, no un resultado viejo).
const certificadosVacios = (res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end('{}');
};
const tras = (ms, fn) => (res) => setTimeout(() => fn(res), ms);

// Plazos cortos para que la prueba sea rápida; la forma es la de producción
// (timeout + 1 reintento ante falta de respuesta o 5xx).
const TRANSPORTE_PRUEBA = { timeout: 300, retryConfig: { retry: 1, noResponseRetries: 1, retryDelay: 50 } };
const clienteContra = (url) => auth.crearClienteGoogle({
  endpoints: { oauth2FederatedSignonPemCertsUrl: url }, transporterOptions: TRANSPORTE_PRUEBA });

let servidor;
beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  jest.restoreAllMocks();
  auth._reiniciarCliente();
  if (servidor) await servidor.cerrar();
  servidor = null;
});

describe('H4 — una sola descarga de certificados en vuelo', () => {
  test('5 verificaciones simultáneas con la caché fría -> 1 descarga', async () => {
    servidor = await servidorCertificados(tras(200, certificadosVacios));
    auth._usarCliente(clienteContra(servidor.url));

    const resultados = await Promise.allSettled(
      Array.from({ length: 5 }, () => auth.googleLogin('a.b.c')));

    expect(servidor.peticiones).toBe(1);
    // Con los certificados en mano, el token basura es inválido: 401, no 503.
    expect(resultados.map((r) => r.reason?.status)).toEqual([401, 401, 401, 401, 401]);
  });

  test('terminada la descarga, no se reutiliza su promesa: la siguiente descarga es nueva', async () => {
    servidor = await servidorCertificados(certificadosVacios);
    const cliente = clienteContra(servidor.url);
    await cliente.getFederatedSignonCertsAsync();
    await cliente.getFederatedSignonCertsAsync();
    expect(servidor.peticiones).toBe(2);
  });

  test('si la descarga compartida falla, fallan todos los que la esperaban, y la siguiente reintenta', async () => {
    servidor = await servidorCertificados((res, n) => (n <= 2
      ? tras(100, (r) => { r.writeHead(500); r.end(); })(res)
      : certificadosVacios(res)));
    const cliente = clienteContra(servidor.url);
    const r = await Promise.allSettled([1, 2, 3].map(() => cliente.getFederatedSignonCertsAsync()));
    expect(r.every((x) => x.status === 'rejected')).toBe(true);
    expect(servidor.peticiones).toBe(2);          // 1 intento + 1 reintento, compartidos
    await expect(cliente.getFederatedSignonCertsAsync()).resolves.toHaveProperty('certs');
  });
});

describe('H4 — plazos y reintentos ACOTADOS (servidor lento o colgado)', () => {
  test('servidor que nunca responde -> 503 tras 1 intento + 1 reintento, sin colgarse', async () => {
    servidor = await servidorCertificados(() => { /* no responde nunca */ });
    auth._usarCliente(clienteContra(servidor.url));

    const inicio = Date.now();
    const e = await auth.googleLogin('a.b.c').catch((x) => x);
    const duracion = Date.now() - inicio;

    expect(e.status).toBe(503);
    expect(e.message).toMatch(/No se pudo contactar con Google/);
    expect(servidor.peticiones).toBe(2);
    // 2 x 300 ms de timeout + retardo: muy por debajo de "colgado".
    expect(duracion).toBeLessThan(3000);
  });

  test('Google responde 503 al bajar certificados -> 503 (reintenta una vez y desiste)', async () => {
    servidor = await servidorCertificados((res) => { res.writeHead(503); res.end(); });
    auth._usarCliente(clienteContra(servidor.url));
    const e = await auth.googleLogin('a.b.c').catch((x) => x);
    expect(e.status).toBe(503);
    expect(servidor.peticiones).toBe(2);
  });
});

// H5 (revisión 2026-10-21) — con criptografía REAL. Se firma un ID token con
// una clave RSA propia (generada aquí, en memoria) y la librería real lo
// verifica contra el servidor de certificados local, que publica la clave
// pública. Así el error de la librería es el auténtico —el que incluye el
// payload decodificado en JSON—, no un mensaje escrito en la prueba.
describe('H5 — los rechazos no dejan datos personales en el log (criptografía real)', () => {
  const { generateKeyPairSync, createSign } = require('crypto');
  const AUD = process.env.GOOGLE_CLIENT_ID;
  const PERSONA = { email: 'ana.perez.sintetica@tipti.market', sub: '104729384756102938475',
                    name: 'Ana Pérez Sintética' };
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  function firmar(payload, privateKey, kid = 'clave-prueba') {
    const cabecera = b64({ alg: 'RS256', kid, typ: 'JWT' });
    const cuerpo = b64(payload);
    const firma = createSign('RSA-SHA256').update(`${cabecera}.${cuerpo}`).sign(privateKey, 'base64url');
    return `${cabecera}.${cuerpo}.${firma}`;
  }
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const otra = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const ahora = () => Math.floor(Date.now() / 1000);

  // Rechaza el token y devuelve TODO lo que llegó al log, más la respuesta.
  async function rechazar(token) {
    const e = await auth.verificarIdentidadGoogle(token, { peticion: 'pet-h5' }).catch((x) => x);
    const log = [...console.warn.mock.calls, ...console.error.mock.calls]
      .map((a) => a.join(' ')).join('\n');
    return { e, log };
  }
  const sinDatosPersonales = (texto) => {
    expect(texto).not.toContain(PERSONA.email);
    expect(texto).not.toContain(PERSONA.sub);
    expect(texto).not.toContain(PERSONA.name);
    expect(texto).not.toMatch(/ana\.perez|Pérez/i);
  };

  beforeEach(async () => {
    servidor = await servidorCertificados((res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=600' });
      res.end(JSON.stringify({ 'clave-prueba': pem }));
    });
    auth._usarCliente(clienteContra(servidor.url));
  });

  test('token bien firmado pero CADUCADO -> 401, log con token_caducado y sin correo/sub/nombre', async () => {
    const token = firmar({ ...PERSONA, iss: 'https://accounts.google.com', aud: AUD,
                           iat: ahora() - 2000, exp: ahora() - 1000 }, privateKey);
    const { e, log } = await rechazar(token);

    expect(e.status).toBe(401);
    expect(JSON.parse(console.warn.mock.calls[0][1]))
      .toEqual({ evento: 'token_rechazado', peticion: 'pet-h5', codigo: 'token_caducado' });
    sinDatosPersonales(log);
    expect(log).not.toContain(token);
    // Tampoco en la respuesta al cliente.
    sinDatosPersonales(JSON.stringify({ error: e.message, detalle: e.detalle }));
    expect(e.detalle).toEqual({ peticion: 'pet-h5' });
  });

  test('firmado con OTRA clave -> firma_invalida, sin datos personales', async () => {
    const token = firmar({ ...PERSONA, iss: 'https://accounts.google.com', aud: AUD,
                           iat: ahora(), exp: ahora() + 600 }, otra.privateKey);
    const { e, log } = await rechazar(token);
    expect(e.status).toBe(401);
    expect(log).toMatch(/"codigo":"firma_invalida"/);
    sinDatosPersonales(log);
  });

  test('audiencia de otra aplicación -> audiencia_invalida, sin datos personales', async () => {
    const token = firmar({ ...PERSONA, iss: 'https://accounts.google.com', aud: 'otra-app',
                           iat: ahora(), exp: ahora() + 600 }, privateKey);
    const { e, log } = await rechazar(token);
    expect(e.status).toBe(401);
    expect(log).toMatch(/"codigo":"audiencia_invalida"/);
    sinDatosPersonales(log);
  });

  test('clave (kid) desconocida -> clave_desconocida', async () => {
    const token = firmar({ ...PERSONA, aud: AUD, iat: ahora(), exp: ahora() + 600 }, privateKey, 'kid-ajeno');
    const { log } = await rechazar(token);
    expect(log).toMatch(/"codigo":"clave_desconocida"/);
    sinDatosPersonales(log);
  });

  test('control: el MISMO token vigente y bien firmado SÍ se acepta (la prueba no es trivial)', async () => {
    const token = firmar({ ...PERSONA, iss: 'https://accounts.google.com', aud: AUD,
                           iat: ahora(), exp: ahora() + 600 }, privateKey);
    const payload = await auth.verificarIdentidadGoogle(token);
    expect(payload.sub).toBe(PERSONA.sub);
  });
});

describe('H3 — un fallo de red REAL se clasifica como 503, no como token inválido', () => {
  test('conexión rechazada (ECONNREFUSED: nadie escucha en el puerto) -> 503', async () => {
    const cerrado = await servidorCertificados(certificadosVacios);
    const url = cerrado.url;
    await cerrado.cerrar();                       // el puerto queda sin nadie
    auth._usarCliente(clienteContra(url));

    const e = await auth.googleLogin('a.b.c').catch((x) => x);
    expect(e.status).toBe(503);
    // El diagnóstico queda en el log del servidor: código cerrado, sin el token.
    const log = console.error.mock.calls.map((a) => a.join(' ')).join('\n');
    expect(log).toMatch(/"codigo":"red"/);
    expect(log).toMatch(/"causa":"ECONNREFUSED"/);
    expect(log).not.toContain('a.b.c');
  });

  test('la clasificación reconoce el error REAL de la librería', async () => {
    const cerrado = await servidorCertificados(certificadosVacios);
    const url = cerrado.url;
    await cerrado.cerrar();
    const err = await clienteContra(url).getFederatedSignonCertsAsync().catch((x) => x);
    expect(err.message).toMatch(/^Failed to retrieve verification certificates/);
    expect(auth.esFalloDeRed(err)).toBe(true);
  });
});
