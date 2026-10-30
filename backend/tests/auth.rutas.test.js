// ============================================================================
// A-01 — Lo que rodea al login con Google a nivel HTTP y de arranque:
//   * un método por instalación: fuera de NODE_ENV=test solo existe la ruta
//     del AUTH_MODE elegido, y el login simulado no existe (404);
//   * H2: la clave del limitador de /auth/google sale SOLO de lo que Google
//     probó (el sub) o, sin prueba, de la IP — nunca del cuerpo ni de un token
//     sin verificar;
//   * en producción, un client ID con forma de ejemplo impide arrancar.
//
// La verificación de Google se simula: un token 'valido:<sub>' la supera y
// cualquier otro la falla con el error real de firma de la librería. Las
// cuentas locales no existen (403), así que nada toca la base.
// ============================================================================
const CID = '123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com';

jest.mock('google-auth-library', () => ({
  OAuth2Client: jest.fn().mockImplementation(() => ({
    verifyIdToken: jest.fn(async ({ idToken }) => {
      if (!idToken.startsWith('valido:')) throw new Error('Invalid token signature');
      const sub = idToken.slice('valido:'.length);
      return { getPayload: () => ({
        iss: 'https://accounts.google.com', aud: CID, exp: Math.floor(Date.now() / 1000) + 600,
        sub, email: `${sub}@tipti.market`, email_verified: true, hd: 'tipti.market' }) };
    }),
  })),
}));
jest.mock('../src/repositories/empresa.repo', () => ({
  obtener: async () => ({ dominios_correo: ['tipti.market'] }),
}));
jest.mock('../src/repositories/colaboradores.repo', () => ({
  SUJETO_EVALUACION: 'TRUE',
  porCorreo: async () => null,          // sin cuenta local: 403, sin base
}));

const request = require('supertest');
const { validarConfiguracion, clientIdGoogleValido, normalizarClientIdGoogle } =
  require('../src/config/validar');

// Un ID token falso con el payload dado (sin firma válida). Antes bastaba con
// cambiar el correo de su payload para estrenar contador: ese es el ataque.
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

// El PRIMER test del archivo paga la carga en frío de toda la app
// (isolateModules + require de src/index con pdf, exceljs, etc.): ~1,4 s en
// una corrida paralela normal, contra los 5 s por defecto de Jest. Con la
// máquina cargada llegó a superarlos (la suite tardó 14 s y falló una prueba).
// Los siguientes reutilizan las dependencias ya cargadas y tardan ~150 ms.
const CARGA_EN_FRIO_MS = 30000;

describe('qué rutas de login existen según NODE_ENV y AUTH_MODE', () => {
  const estados = async (app) => ({
    dev: (await request(app).post('/api/auth/dev-login').send({ correo: 'x@tipti.market' })).status,
    google: (await request(app).post('/api/auth/google').send({})).status,
    solicitar: (await request(app).post('/api/auth/correo/solicitar').send({})).status,
    verificar: (await request(app).post('/api/auth/correo/verificar').send({})).status,
  });

  test('desarrollo con AUTH_MODE=google: solo /auth/google; ni login simulado ni código por correo', async () => {
    const app = appCon({ NODE_ENV: 'development', AUTH_MODE: 'google' });
    try {
      expect(await estados(app)).toEqual({ dev: 404, google: 400, solicitar: 404, verificar: 404 });
    } finally { cerrar(app); }
  }, CARGA_EN_FRIO_MS);

  test('desarrollo con AUTH_MODE=correo: solo /auth/correo/*; sin Google ni login simulado', async () => {
    const app = appCon({ NODE_ENV: 'development', AUTH_MODE: 'correo' });
    try {
      expect(await estados(app)).toEqual({ dev: 404, google: 404, solicitar: 400, verificar: 400 });
    } finally { cerrar(app); }
  });

  test('LC-03: AUTH_MODE con espacios se normaliza; monta su ruta y la publica limpia', async () => {
    const app = appCon({ NODE_ENV: 'development', AUTH_MODE: '  correo ' });
    try {
      expect(await estados(app)).toEqual({ dev: 404, google: 404, solicitar: 400, verificar: 400 });
    } finally { cerrar(app); }
  });

  test('NODE_ENV=test: las tres (las pruebas y la matriz RBAC ven todas)', async () => {
    const app = appCon({ NODE_ENV: 'test', AUTH_MODE: 'correo' });
    try {
      const e = await estados(app);
      expect(e.google).toBe(400);
      expect(e.solicitar).toBe(400);
      expect(e.dev).not.toBe(404);
    } finally { cerrar(app); }
  });
});

describe('clave de los limitadores (sin HTTP)', () => {
  const { claveGoogle, cuentaDe } = require('../src/middleware/limitadores');

  test('/auth/google con identidad verificada: la clave es su sub', () => {
    expect(claveGoogle({ identidadGoogle: { sub: '42', email: 'a@tipti.market' }, ip: '10.0.0.1' }))
      .toBe('sub:42');
  });

  test('/auth/google sin identidad verificada: la clave es la IP, aunque haya correo y token', () => {
    const req = { ip: '10.0.0.1', body: { correo: 'victima@tipti.market',
                                           id_token: tokenCon({ email: 'victima@tipti.market' }) } };
    expect(claveGoogle(req)).toBe('ip:10.0.0.1');
  });

  test('el limitador por cuenta solo lee el correo del cuerpo en el login de DESARROLLO', () => {
    expect(cuentaDe({ path: '/dev-login', body: { correo: 'X@tipti.market' } })).toBe('x@tipti.market');
    expect(cuentaDe({ path: '/google', body: { correo: 'x@tipti.market' } })).toBe('');
  });
});

describe('H2 — limitador por HTTP en /auth/google', () => {
  const intento = (app, idToken, correo) => request(app).post('/api/auth/google')
    .send({ id_token: idToken, correo });

  test('token sin verificar con `correo` Y correo del token rotando: 10 x 401 y 429 al 11', async () => {
    const app = appCon({ AUTH_MODE: 'dev', GOOGLE_CLIENT_ID: CID, LOGIN_MAX_INTENTOS: '10' });
    try {
      const estados = [];
      for (let i = 0; i < 11; i += 1) {
        // Cada intento estrena correo en el cuerpo Y en el payload del token:
        // con la clave antigua (correo del token sin verificar) eran 11 contadores.
        const r = await intento(app, tokenCon({ email: `rota${i}@tipti.market` }), `cuerpo${i}@tipti.market`);
        estados.push(r.status);
      }
      expect(estados.slice(0, 10)).toEqual(Array(10).fill(401));
      expect(estados[10]).toBe(429);
    } finally { cerrar(app); }
  });

  test('los fallos de un atacante NO bloquean a un usuario verificado de la misma IP', async () => {
    const app = appCon({ AUTH_MODE: 'dev', GOOGLE_CLIENT_ID: CID, LOGIN_MAX_INTENTOS: '3' });
    try {
      for (let i = 0; i < 4; i += 1) await intento(app, tokenCon({ email: 'x@tipti.market' }));
      expect((await intento(app, 'basura')).status).toBe(429);      // la IP, para tokens falsos
      // Identidad probada: cuenta aparte, por su sub. 403 = sin cuenta local.
      expect((await intento(app, 'valido:ana')).status).toBe(403);
    } finally { cerrar(app); }
  });

  test('cada identidad verificada tiene su propio contador', async () => {
    const app = appCon({ AUTH_MODE: 'dev', GOOGLE_CLIENT_ID: CID, LOGIN_MAX_INTENTOS: '3' });
    try {
      const ana = [];
      for (let i = 0; i < 4; i += 1) ana.push((await intento(app, 'valido:ana', `otro${i}@tipti.market`)).status);
      expect(ana).toEqual([403, 403, 403, 429]);
      expect((await intento(app, 'valido:beto')).status).toBe(403);
    } finally { cerrar(app); }
  });

  test('503 (servidor sin configurar / Google caído) y 400 no cuentan como intentos', async () => {
    const app = appCon({ AUTH_MODE: 'dev', GOOGLE_CLIENT_ID: '', LOGIN_MAX_INTENTOS: '2' });
    try {
      const estados = [];
      for (let i = 0; i < 4; i += 1) estados.push((await intento(app, tokenCon({ email: 'a@tipti.market' }))).status);
      for (let i = 0; i < 4; i += 1) estados.push((await request(app).post('/api/auth/google').send({})).status);
      expect(estados).toEqual([503, 503, 503, 503, 400, 400, 400, 400]);
    } finally { cerrar(app); }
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
