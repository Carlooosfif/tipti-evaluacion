// ============================================================================
// A-01 — Login con Google.
//
// La verificación criptográfica la hace google-auth-library contra las claves de
// Google; aquí se mockea, así que lo que se prueba es NUESTRO código: que se le
// pide la audiencia correcta, que se vuelven a comprobar audiencia, emisor y
// vencimiento sobre el payload, y las reglas de acceso (correo verificado,
// dominio permitido, cuenta local activa con rol). Y que nunca se crea una
// cuenta al iniciar sesión.
// ============================================================================
const CLIENT_ID = '123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_ID = CLIENT_ID;

jest.mock('google-auth-library', () => {
  const verifyIdToken = jest.fn();
  return {
    OAuth2Client: jest.fn().mockImplementation(() => ({ verifyIdToken })),
    __verifyIdToken: verifyIdToken,
  };
});
jest.mock('../src/repositories/colaboradores.repo');
jest.mock('../src/repositories/empresa.repo');

const jwt = require('jsonwebtoken');
const google = require('google-auth-library');
const repo = require('../src/repositories/colaboradores.repo');
const empresaRepo = require('../src/repositories/empresa.repo');
const auth = require('../src/services/auth.service');
const { JWT_SECRET } = require('../src/config/env');

const verify = google.__verifyIdToken;
const ahora = () => Math.floor(Date.now() / 1000);
const payloadValido = (extra = {}) => ({
  iss: 'https://accounts.google.com', aud: CLIENT_ID, exp: ahora() + 600,
  email: 'carlos@gmail.com', email_verified: true, ...extra });
const googleDevuelve = (payload) => verify.mockResolvedValue({ getPayload: () => payload });
const CUENTA = { cedula: 'MDEV00001', correo: 'carlos@gmail.com', nombre_completo: 'Carlos',
  rol: 'administrador', activo_app: true };

// El servicio registra diagnósticos: se espían (y se silencian) para poder
// comprobar QUÉ registra — en concreto, que nunca registra el token.
let logError;
let logWarn;
beforeEach(() => {
  jest.clearAllMocks();
  logError = jest.spyOn(console, 'error').mockImplementation(() => {});
  logWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  auth._reiniciarCliente();
  empresaRepo.obtener.mockResolvedValue({ dominios_correo: ['tipti.market', 'gmail.com'] });
  repo.porCorreo.mockResolvedValue(CUENTA);
  googleDevuelve(payloadValido());
});

const falla = async (promesa) => { try { await promesa; } catch (e) { return e; } throw new Error('no falló'); };

// ----------------------------------------------------------------------------
describe('caso válido', () => {
  test('emite la sesión con el MISMO formato que el login de desarrollo', async () => {
    const r = await auth.googleLogin('token.de.google');
    expect(r.usuario).toEqual({ correo: CUENTA.correo, nombre: CUENTA.nombre_completo,
      rol: 'administrador', cedula: 'MDEV00001' });
    const decodificado = jwt.verify(r.token, JWT_SECRET);
    expect(decodificado).toMatchObject(r.usuario);
  });

  test('pide a Google verificar con la audiencia de ESTA aplicación', async () => {
    await auth.googleLogin('token.de.google');
    expect(verify).toHaveBeenCalledWith({ idToken: 'token.de.google', audience: CLIENT_ID });
  });

  test('el cliente se crea con timeout explícito y reintentos ACOTADOS', async () => {
    await auth.googleLogin('t');
    const opciones = google.OAuth2Client.mock.calls[0][0];
    expect(opciones.clientId).toBe(CLIENT_ID);
    expect(opciones.transporterOptions.timeout).toBe(4000);
    expect(opciones.transporterOptions.retryConfig).toMatchObject({ retry: 1, noResponseRetries: 1 });
  });

  test('el rol sale de la base, no del token', async () => {
    googleDevuelve(payloadValido({ rol: 'superadministrador' }));
    expect((await auth.googleLogin('t')).usuario.rol).toBe('administrador');
  });

  test('acepta el emisor sin https (Google usa los dos)', async () => {
    googleDevuelve(payloadValido({ iss: 'accounts.google.com' }));
    await expect(auth.googleLogin('t')).resolves.toHaveProperty('token');
  });
});

// ----------------------------------------------------------------------------
describe('token inválido -> 401 (no prueba quién es)', () => {
  test.each([
    ['firma inválida', new Error('Invalid token signature')],
    ['token mal formado', new Error('Wrong number of segments in token')],
    ['caducado según la librería', new Error('Token used too late')],
    ['audiencia rechazada por la librería', new Error('Wrong recipient, payload audience != requiredAudience')],
  ])('%s', async (_n, errorLibreria) => {
    verify.mockRejectedValue(errorLibreria);
    const e = await falla(auth.googleLogin('t'));
    expect(e.status).toBe(401);
    // El detalle de la librería no se filtra al cliente.
    expect(e.message).not.toMatch(/segments|signature|recipient/);
  });

  test('AUDIENCIA INCORRECTA aunque la librería la dejara pasar', async () => {
    googleDevuelve(payloadValido({ aud: '999-otraapp.apps.googleusercontent.com' }));
    const e = await falla(auth.googleLogin('t'));
    expect(e.status).toBe(401);
    expect(e.message).toMatch(/esta aplicación/);
  });

  test('emisor que no es Google', async () => {
    googleDevuelve(payloadValido({ iss: 'https://evil.example.com' }));
    expect((await falla(auth.googleLogin('t'))).status).toBe(401);
  });

  test('vencido aunque la librería lo dejara pasar', async () => {
    googleDevuelve(payloadValido({ exp: ahora() - 1 }));
    expect((await falla(auth.googleLogin('t'))).status).toBe(401);
  });

  test('sin exp', async () => {
    googleDevuelve(payloadValido({ exp: undefined }));
    expect((await falla(auth.googleLogin('t'))).status).toBe(401);
  });

  test('payload vacío', async () => {
    verify.mockResolvedValue({ getPayload: () => null });
    expect((await falla(auth.googleLogin('t'))).status).toBe(401);
  });
});

// ----------------------------------------------------------------------------
describe('fallo de RED al verificar (503) frente a token INVÁLIDO (401)', () => {
  // Un token con forma de JWT: la librería lo incluye en algunos mensajes.
  const TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJlbWFpbCI6ImFAYi5jIn0.firmaFalsa1234567890';
  const registrado = (espia) => espia.mock.calls.map((a) => a.join(' ')).join('\n');

  test.each([
    ['red caída', Object.assign(
      new Error('Failed to retrieve verification certificates: request to https://www.googleapis.com failed, reason: connect ECONNREFUSED'),
      { code: 'ECONNREFUSED' })],
    ['Google responde 5xx al bajar los certificados', Object.assign(
      new Error('Failed to retrieve verification certificates: Request failed with status code 503'),
      { response: { status: 503 } })],
    ['timeout de red', Object.assign(new Error('network timeout at: https://www.googleapis.com/oauth2/v1/certs'),
      { code: 'ETIMEDOUT' })],
  ])('%s -> 503 y diagnóstico en el log', async (_n, errorLibreria) => {
    verify.mockRejectedValue(errorLibreria);
    const e = await falla(auth.googleLogin(TOKEN));
    expect(e.status).toBe(503);
    expect(e.message).toMatch(/No se pudo contactar con Google/);
    expect(logError).toHaveBeenCalled();
    expect(registrado(logError)).toMatch(/servicio no disponible/);
    expect(registrado(logError)).not.toContain(TOKEN);
  });

  test('token inválido -> 401, con diagnóstico en el log pero SIN el token', async () => {
    // Mensaje real de la librería: incluye el token completo.
    verify.mockRejectedValue(new Error(`Invalid token signature: ${TOKEN}`));
    const e = await falla(auth.googleLogin(TOKEN));
    expect(e.status).toBe(401);
    expect(registrado(logWarn)).toMatch(/Invalid token signature: \[token\]/);
    expect(registrado(logWarn)).not.toContain(TOKEN);
    expect(registrado(logWarn)).not.toContain('firmaFalsa');
    expect(logError).not.toHaveBeenCalled();
  });

  test('un token con forma de JWT se oculta aunque no sea el recibido', async () => {
    verify.mockRejectedValue(new Error(`Wrong number of segments in token: ${TOKEN}`));
    await falla(auth.googleLogin('otro-valor'));
    expect(registrado(logWarn)).not.toContain(TOKEN);
  });
});

// ----------------------------------------------------------------------------
describe('claim hd: cuenta corporativa de Google Workspace', () => {
  const CORPORATIVA = { ...CUENTA, correo: 'ana@tipti.market' };
  beforeEach(() => repo.porCorreo.mockResolvedValue(CORPORATIVA));

  test('dominio corporativo con hd igual al dominio -> entra', async () => {
    googleDevuelve(payloadValido({ email: 'ana@tipti.market', hd: 'tipti.market' }));
    await expect(auth.googleLogin('t')).resolves.toHaveProperty('token');
  });

  test('hd se compara sin distinguir mayúsculas', async () => {
    googleDevuelve(payloadValido({ email: 'ana@tipti.market', hd: 'Tipti.Market' }));
    await expect(auth.googleLogin('t')).resolves.toHaveProperty('token');
  });

  test('dominio corporativo SIN hd (cuenta personal de Google con ese correo) -> 403', async () => {
    googleDevuelve(payloadValido({ email: 'ana@tipti.market' }));
    const e = await falla(auth.googleLogin('t'));
    expect(e.status).toBe(403);
    expect(e.message).toMatch(/Google Workspace/);
    expect(repo.porCorreo).not.toHaveBeenCalled();
  });

  test('hd de OTRO Workspace -> 403', async () => {
    googleDevuelve(payloadValido({ email: 'ana@tipti.market', hd: 'otraempresa.com' }));
    expect((await falla(auth.googleLogin('t'))).status).toBe(403);
  });

  test('gmail.com SIN hd -> entra (cuentas propiedad de Google, nunca lo traen)', async () => {
    repo.porCorreo.mockResolvedValue(CUENTA);
    googleDevuelve(payloadValido({ email: 'carlos@gmail.com', hd: undefined }));
    await expect(auth.googleLogin('t')).resolves.toHaveProperty('token');
  });
});

// ----------------------------------------------------------------------------
describe('GOOGLE_CLIENT_ID se normaliza una sola vez', () => {
  test('con espacios en el entorno, la audiencia que se usa es la normalizada', async () => {
    let authEspacios;
    let g;
    const antes = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = `  ${CLIENT_ID}\t`;
    jest.isolateModules(() => {
      authEspacios = require('../src/services/auth.service');
      // El mock se recrea en este registro aislado: hay que usar SU instancia.
      g = require('google-auth-library');
      require('../src/repositories/colaboradores.repo').porCorreo.mockResolvedValue(CUENTA);
      require('../src/repositories/empresa.repo').obtener
        .mockResolvedValue({ dominios_correo: ['gmail.com'] });
    });
    process.env.GOOGLE_CLIENT_ID = antes;
    g.__verifyIdToken.mockResolvedValue({ getPayload: () => payloadValido() });
    await authEspacios.googleLogin('t');
    expect(g.__verifyIdToken).toHaveBeenCalledWith({ idToken: 't', audience: CLIENT_ID });
    expect(g.OAuth2Client.mock.calls[0][0].clientId).toBe(CLIENT_ID);
  });
});

// ----------------------------------------------------------------------------
describe('identidad probada pero sin acceso -> 403, sin crear la cuenta', () => {
  afterEach(() => expect(repo.crear).not.toHaveBeenCalled());

  test('EMAIL NO VERIFICADO', async () => {
    googleDevuelve(payloadValido({ email_verified: false }));
    const e = await falla(auth.googleLogin('t'));
    expect(e.status).toBe(403);
    expect(e.message).toMatch(/verificado/);
    expect(repo.porCorreo).not.toHaveBeenCalled();   // ni siquiera se busca la cuenta
  });

  test('email_verified ausente cuenta como NO verificado', async () => {
    googleDevuelve(payloadValido({ email_verified: undefined }));
    expect((await falla(auth.googleLogin('t'))).status).toBe(403);
  });

  test('DOMINIO NO PERMITIDO', async () => {
    googleDevuelve(payloadValido({ email: 'ana@otraempresa.com' }));
    const e = await falla(auth.googleLogin('t'));
    expect(e.status).toBe(403);
    expect(e.message).toMatch(/@tipti\.market/);   // dice con qué cuentas se entra
    expect(repo.porCorreo).not.toHaveBeenCalled();
  });

  test('dominio que solo TERMINA igual que uno permitido', async () => {
    googleDevuelve(payloadValido({ email: 'intruso@eviltipti.market', hd: 'eviltipti.market' }));
    expect((await falla(auth.googleLogin('t'))).status).toBe(403);
  });

  test('si la tabla de dominios está vacía, rige el de respaldo (GOOGLE_ALLOWED_DOMAIN)', async () => {
    empresaRepo.obtener.mockResolvedValue(null);
    expect((await falla(auth.googleLogin('t'))).status).toBe(403);   // gmail.com ya no vale
  });

  test.each([
    ['sin cuenta local', null],
    ['CUENTA INACTIVA', { ...CUENTA, activo_app: false }],
    ['colaborador evaluado, sin rol', { ...CUENTA, rol: null }],
  ])('%s: 403 con el MISMO mensaje (no revela si la cuenta existe)', async (_n, cuenta) => {
    repo.porCorreo.mockResolvedValue(cuenta);
    const e = await falla(auth.googleLogin('t'));
    expect(e.status).toBe(403);
    expect(e.message).toMatch(/no tiene acceso a este sistema/);
  });
});

// ----------------------------------------------------------------------------
describe('peticiones mal formadas o servidor sin configurar', () => {
  test.each([[undefined], [''], [123]])('id_token %p -> 400', async (t) => {
    expect((await falla(auth.googleLogin(t))).status).toBe(400);
    expect(verify).not.toHaveBeenCalled();
  });

  test('servidor sin GOOGLE_CLIENT_ID -> 503, sin llamar a Google', async () => {
    let authSinId;
    const antes = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = '';
    jest.isolateModules(() => { authSinId = require('../src/services/auth.service'); });
    process.env.GOOGLE_CLIENT_ID = antes;
    await expect(authSinId.googleLogin('t')).rejects.toMatchObject({ status: 503 });
    expect(verify).not.toHaveBeenCalled();
  });
});
