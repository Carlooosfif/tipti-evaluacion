// ============================================================================
// Pruebas de la frontera HTTP (H2/H12): cabeceras de seguridad, límite de
// intentos de autenticación y health sin datos de configuración.
//
// Se ejercita la app real con supertest, SIN base de datos (B-03). El login de
// desarrollo busca la cuenta por correo: esa consulta se simula (ninguna cuenta
// existe -> 401), y la base queda simulada además por si algo más la tocara.
// Antes la consulta iba a PostgreSQL de verdad: con la base caída o en pausa
// los tests se colgaban, y el pool abierto impedía a Jest terminar limpio
// ("A worker process has failed to exit gracefully").
//
// Cada aserción exige el código EXACTO (401 / 429). Antes algunas eran
// "distinto de 429": con la base caída pasaban aceptando un 500.
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/repositories/colaboradores.repo', () => ({
  SUJETO_EVALUACION: 'TRUE',
  porCorreo: jest.fn(async () => null),
}));

const request = require('supertest');
const app = require('../src/index');
const colaboradoresRepo = require('../src/repositories/colaboradores.repo');

// Los almacenes de los limitadores dejan un temporizador vivo: sin esto Jest
// no sale.
afterAll(() => (app.limitadores || []).forEach((l) => l.store?.shutdown?.()));

describe('H2 — /api/health no publica configuración', () => {
  test('responde 200 para el healthcheck de Docker', async () => {
    const r = await request(app).get('/api/health');
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
  });

  test('NO expone el modo de autenticación ni el entorno', async () => {
    // Publicar auth=dev sin token le decía a cualquiera que el login simulado
    // estaba activo: el dato que convertía H1 en un vector aprovechable.
    const r = await request(app).get('/api/health');
    expect(r.body).not.toHaveProperty('auth');
    expect(r.body).not.toHaveProperty('env');
    expect(JSON.stringify(r.body)).not.toMatch(/dev|production|google/i);
  });

  test('el detalle exige autenticación', async () => {
    expect((await request(app).get('/api/health/detalle')).status).toBe(401);
  });
});

describe('H12 — cabeceras de seguridad', () => {
  test.each([
    ['x-content-type-options', 'nosniff'],
    ['x-frame-options', 'DENY'],
  ])('%s presente', async (cabecera, valor) => {
    const r = await request(app).get('/api/health');
    expect(String(r.headers[cabecera]).toLowerCase()).toBe(valor.toLowerCase());
  });

  test('no se anuncia la tecnología del servidor', async () => {
    const r = await request(app).get('/api/health');
    expect(r.headers['x-powered-by']).toBeUndefined();
  });

  test('hay política de referente', async () => {
    const r = await request(app).get('/api/health');
    expect(r.headers['referrer-policy']).toBeTruthy();
  });
});

describe('H12 — límite de intentos en /api/auth', () => {
  const { LOGIN_MAX_INTENTOS } = require('../src/config/env');
  const intentar = (correo) => request(app).post('/api/auth/dev-login').send({ correo });

  test('insistir sobre UNA cuenta: 401 en cada intento permitido y 429 al siguiente', async () => {
    const estados = [];
    for (let i = 0; i <= LOGIN_MAX_INTENTOS; i += 1) {
      estados.push((await intentar('victima@tipti.market')).status);
    }
    expect(estados.slice(0, LOGIN_MAX_INTENTOS)).toEqual(Array(LOGIN_MAX_INTENTOS).fill(401));
    expect(estados[LOGIN_MAX_INTENTOS]).toBe(429);
    // Los intentos llegaron de verdad al login (no los cortó otra cosa), y el
    // 429 ya no: el limitador responde antes de consultar la cuenta.
    expect(colaboradoresRepo.porCorreo).toHaveBeenCalledTimes(LOGIN_MAX_INTENTOS);
  });

  test('bloquear una cuenta NO bloquea a otra desde la misma IP', async () => {
    // El caso que hace inservible un límite por IP a secas: en una empresa
    // todos salen por la misma IP pública, así que un límite por IP dejaría
    // fuera a colaboradores que no han hecho nada.
    for (let i = 0; i <= LOGIN_MAX_INTENTOS; i += 1) await intentar('bloqueada@tipti.market');
    expect((await intentar('bloqueada@tipti.market')).status).toBe(429);

    // Exactamente 401 (cuenta inexistente), no "cualquier cosa menos 429".
    expect((await intentar('otra.persona@tipti.market')).status).toBe(401);
  });

  test('el límite NO se aplica al resto de la API', async () => {
    // Si se aplicara globalmente, un evaluador trabajando normalmente se
    // quedaría fuera a mitad de la jornada.
    expect((await request(app).get('/api/health')).status).toBe(200);
  });
});
