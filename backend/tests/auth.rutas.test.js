// ============================================================================
// A-01 — Lo que rodea al login con Google a nivel HTTP y de arranque:
//   * con AUTH_MODE=google el login de desarrollo NO EXISTE (404);
//   * /auth/google sigue montado en desarrollo (se pueden usar los dos);
//   * la clave del limitador distingue cuentas también en el login con Google;
//   * en producción, un client ID con forma de ejemplo impide arrancar.
// ============================================================================
const request = require('supertest');
const { validarConfiguracion, clientIdGoogleValido, normalizarClientIdGoogle } =
  require('../src/config/validar');
const { correoSinVerificar } = require('../src/utils/tokenGoogle.util');

// Un ID token falso con el payload dado (sin firma válida: solo para la clave).
const tokenCon = (payload) =>
  ['e30', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'firma'].join('.');

function appCon(entorno) {
  let app;
  const antes = { ...process.env };
  Object.assign(process.env, entorno);
  jest.isolateModules(() => { app = require('../src/index'); });
  process.env = antes;
  return app;
}
const cerrar = (app) => (app.limitadores || []).forEach((l) => l.store?.shutdown?.());

describe('qué rutas de login existen según AUTH_MODE', () => {
  test('con AUTH_MODE=google, /auth/dev-login no existe (404)', async () => {
    const app = appCon({ AUTH_MODE: 'google' });
    try {
      expect((await request(app).post('/api/auth/dev-login').send({ correo: 'x@tipti.market' })).status)
        .toBe(404);
    } finally { cerrar(app); }
  });

  test('en desarrollo /auth/google está montado: sin token responde 400, no 404', async () => {
    const app = appCon({ AUTH_MODE: 'dev' });
    try {
      expect((await request(app).post('/api/auth/google').send({})).status).toBe(400);
    } finally { cerrar(app); }
  });
});

describe('clave del limitador de intentos', () => {
  const app = appCon({ AUTH_MODE: 'dev' });
  afterAll(() => cerrar(app));

  // `path` relativo al montaje en /api/auth, como lo ve el limitador.
  const google = (body) => ({ path: '/google', body });

  test('login con Google: la cuenta sale del correo del token', () => {
    expect(app.cuentaDe(google({ id_token: tokenCon({ email: 'Ana@Tipti.Market' }) })))
      .toBe('ana@tipti.market');
  });

  test('login con Google: el `correo` del cuerpo se IGNORA', () => {
    const req = google({ id_token: tokenCon({ email: 'ana@tipti.market' }), correo: 'otro@tipti.market' });
    expect(app.cuentaDe(req)).toBe('ana@tipti.market');
    // Sin token legible, tampoco cae en el correo del cuerpo.
    expect(app.cuentaDe(google({ correo: 'otro@tipti.market' }))).toBe('');
  });

  test('dos personas de la misma oficina NO comparten contador', () => {
    const a = app.cuentaDe(google({ id_token: tokenCon({ email: 'a@tipti.market' }) }));
    const b = app.cuentaDe(google({ id_token: tokenCon({ email: 'b@tipti.market' }) }));
    expect(a).not.toBe(b);
  });

  test('login de desarrollo: sigue usando el correo del cuerpo', () => {
    expect(app.cuentaDe({ path: '/dev-login', body: { correo: 'X@tipti.market' } })).toBe('x@tipti.market');
  });

  test.each([['basura'], ['a.b'], [undefined], [12], [tokenCon({ sub: '1' })]])(
    'token ilegible o sin correo (%p): clave vacía, sin lanzar', (t) => {
      expect(correoSinVerificar(t)).toBe('');
    });
});

describe('limitador por HTTP: /auth/google con `correo` y `id_token` a la vez', () => {
  // Sin GOOGLE_CLIENT_ID el servicio responde 503 sin salir a la red: así cada
  // petición cuenta para el limitador sin depender de Google.
  const app = appCon({ AUTH_MODE: 'dev', GOOGLE_CLIENT_ID: '', LOGIN_MAX_INTENTOS: '3' });
  afterAll(() => cerrar(app));
  const intento = (email, correo) => request(app).post('/api/auth/google')
    .send({ id_token: tokenCon({ email }), correo });

  test('cambiar `correo` en cada intento NO estrena contador: cuenta el del token', async () => {
    const estados = [];
    for (let i = 0; i < 4; i += 1) {
      estados.push((await intento('victima@tipti.market', `distinto${i}@tipti.market`)).status);
    }
    expect(estados.slice(0, 3)).toEqual([503, 503, 503]);
    expect(estados[3]).toBe(429);
  });

  test('otra cuenta (otro correo en el token) desde la misma IP sigue pudiendo', async () => {
    expect((await intento('otra.persona@tipti.market', 'victima@tipti.market')).status).toBe(503);
  });
});

describe('arranque en producción: client ID de Google', () => {
  const base = {
    NODE_ENV: 'production', AUTH_MODE: 'google',
    JWT_SECRET: 'j'.repeat(40) + 'Zx9', SERVICE_TOKEN: 's'.repeat(40) + 'Qw7',
    DATABASE_URL: 'postgresql://app:Muy-Segura-123@db:5432/x',
    POSTGRES_PASSWORD: 'p'.repeat(20), APP_RW_PASSWORD: 'a'.repeat(20),
    ANALYTICS_RO_PASSWORD: 'r'.repeat(20), CORS_ORIGINS: 'https://eval.example.com',
  };
  const errorDe = (cid) => validarConfiguracion({ ...base, GOOGLE_CLIENT_ID: cid })
    .find((e) => e.variable === 'GOOGLE_CLIENT_ID');

  test.each([
    ['123456-abc'],                                   // sin sufijo
    ['tu-client-id.apps.googleusercontent.com'],      // sin número de proyecto
    ['123456789012-ABC.apps.googleusercontent.com'],  // mayúsculas: no es el formato de Google
    ['https://123-abc.apps.googleusercontent.com'],
  ])('rechaza %p con un mensaje que dice dónde obtenerlo', (cid) => {
    const e = errorDe(cid);
    expect(e).toBeDefined();
    expect(e.motivo).toBe('invalido');
    expect(e.mensaje).toMatch(/Google Cloud Console/);
  });

  test('acepta un client ID con el formato de Google', () => {
    expect(errorDe('123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com'))
      .toBeUndefined();
  });

  test('normaliza UNA vez: la validación de arranque acepta espacios alrededor', () => {
    expect(errorDe('  123456789012-abc.apps.googleusercontent.com\t')).toBeUndefined();
    expect(normalizarClientIdGoogle('  1-a.apps.googleusercontent.com\t')).toBe('1-a.apps.googleusercontent.com');
    expect(normalizarClientIdGoogle(undefined)).toBe('');
  });

  test('el validador de formato NO limpia por su cuenta: recibe el valor ya normalizado', () => {
    expect(clientIdGoogleValido(' 1-a.apps.googleusercontent.com ')).toBe(false);
    expect(clientIdGoogleValido('1-a.apps.googleusercontent.com')).toBe(true);
    expect(clientIdGoogleValido(undefined)).toBe(false);
  });

  test('solo espacios cuenta como AUSENTE, no como formato inválido', () => {
    expect(errorDe('   ').motivo).toBe('ausente');
  });
});
