// ============================================================================
// Pruebas de la frontera HTTP (H2/H12): cabeceras de seguridad, límite de
// intentos de autenticación y health sin datos de configuración.
//
// Se ejercita la app real con supertest (sin base de datos: ninguna de estas
// rutas la toca).
// ============================================================================
const request = require('supertest');
const app = require('../src/index');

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

  test('insistir sobre UNA cuenta acaba en 429', async () => {
    let ultimo = 0;
    for (let i = 0; i <= LOGIN_MAX_INTENTOS; i += 1) {
      ultimo = (await intentar('victima@tipti.market')).status;
    }
    expect(ultimo).toBe(429);
  });

  test('bloquear una cuenta NO bloquea a otra desde la misma IP', async () => {
    // El caso que hace inservible un límite por IP a secas: en una empresa
    // todos salen por la misma IP pública, así que un límite por IP dejaría
    // fuera a colaboradores que no han hecho nada.
    for (let i = 0; i <= LOGIN_MAX_INTENTOS; i += 1) await intentar('bloqueada@tipti.market');
    expect((await intentar('bloqueada@tipti.market')).status).toBe(429);

    const otra = await intentar('otra.persona@tipti.market');
    expect(otra.status).not.toBe(429);
  });

  test('el límite NO se aplica al resto de la API', async () => {
    // Si se aplicara globalmente, un evaluador trabajando normalmente se
    // quedaría fuera a mitad de la jornada.
    expect((await request(app).get('/api/health')).status).toBe(200);
  });
});
