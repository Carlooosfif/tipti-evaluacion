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
jest.mock('../src/config/db');

const jwt = require('jsonwebtoken');
const google = require('google-auth-library');
const db = require('../src/config/db');
const repo = require('../src/repositories/colaboradores.repo');
const empresaRepo = require('../src/repositories/empresa.repo');
const auth = require('../src/services/auth.service');
const { JWT_SECRET } = require('../src/config/env');
const { huellaSub } = require('../src/utils/identidadGoogle.util');

const verify = google.__verifyIdToken;
const ahora = () => Math.floor(Date.now() / 1000);
const SUB = '112233445566778899001';
const payloadValido = (extra = {}) => ({
  iss: 'https://accounts.google.com', aud: CLIENT_ID, exp: ahora() + 600, sub: SUB,
  email: 'carlos@gmail.com', email_verified: true, ...extra });
const googleDevuelve = (payload) => verify.mockResolvedValue({ getPayload: () => payload });
const CUENTA = { cedula: 'MDEV00001', correo: 'carlos@gmail.com', nombre_completo: 'Carlos',
  rol: 'administrador', activo_app: true, google_sub: null };

// Eventos de identidad que el servicio deja en bitácora (solo los CONFIRMADOS:
// lo que se escribió dentro de una transacción revertida no cuenta).
let auditoria;
const auditado = (accion) => auditoria.find((a) => a.accion === accion);
// Estado de la cuenta "en la base", tal como la relee cuentaParaLogin dentro
// de la transacción del login (H4). Cada test lo ajusta.
let enBase;
// Si se define, el INSERT de bitácora de esa acción falla (para H4).
let fallaAuditoriaDe;

// Transacción simulada con semántica real: las escrituras se aplican solo si
// la función termina sin lanzar (COMMIT); si lanza, se descartan (ROLLBACK).
function instalarBase() {
  const registrarInsert = (destino) => async (sql, params) => {
    if (/INSERT INTO bitacora/.test(sql)) {
      if (params[1] === fallaAuditoriaDe) throw Object.assign(new Error('check violado'), { code: '23514' });
      destino.push({ usuario: params[0], accion: params[1], detalle: JSON.parse(params[2]), crudo: params[2] });
    }
    return { rows: [] };
  };
  db.query = jest.fn(registrarInsert(auditoria));
  db.tx = jest.fn(async (fn) => {
    const pendiente = [];
    const vinculoAntes = enBase?.google_sub ?? null;
    const client = { query: jest.fn(registrarInsert(pendiente)) };
    try {
      const r = await fn(client);
      auditoria.push(...pendiente);
      return r;
    } catch (e) {
      if (enBase) enBase.google_sub = vinculoAntes;   // el UPDATE del vínculo se revierte
      throw e;
    }
  });
  repo.cuentaParaLogin.mockImplementation(async () => (enBase ? { ...enBase } : null));
  repo.vincularGoogleSub.mockImplementation(async (_client, _cedula, sub) => {
    if (!enBase || enBase.google_sub) return false;
    enBase.google_sub = sub;
    return true;
  });
}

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
  auditoria = [];
  enBase = { ...CUENTA };            // primer login: todavía sin vínculo
  fallaAuditoriaDe = null;
  instalarBase();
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
  ])('%s -> 503; el log lleva código "red", la causa cerrada y el id de petición', async (_n, errorLibreria) => {
    verify.mockRejectedValue(errorLibreria);
    const e = await falla(auth.verificarIdentidadGoogle(TOKEN, { peticion: 'pet-1' }));
    expect(e.status).toBe(503);
    expect(e.message).toMatch(/No se pudo contactar con Google/);
    expect(e.detalle).toEqual({ peticion: 'pet-1' });
    const log = JSON.parse(logError.mock.calls[0][1]);
    expect(log).toEqual({ evento: 'google_no_disponible', peticion: 'pet-1', codigo: 'red',
                          causa: errorLibreria.code || 'http_503' });
    // H5: nada del mensaje de la librería, ni el token, ni la URL.
    expect(registrado(logError)).not.toContain(TOKEN);
    expect(registrado(logError)).not.toMatch(/Failed to retrieve|googleapis|network timeout/);
  });

  test('token inválido -> 401; el log lleva SOLO código e id de petición, nunca el mensaje', async () => {
    // Mensaje real de la librería: incluye el token completo.
    verify.mockRejectedValue(new Error(`Invalid token signature: ${TOKEN}`));
    const e = await falla(auth.verificarIdentidadGoogle(TOKEN, { peticion: 'pet-2' }));
    expect(e.status).toBe(401);
    expect(e.detalle).toEqual({ peticion: 'pet-2' });
    expect(logWarn.mock.calls).toHaveLength(1);
    expect(JSON.parse(logWarn.mock.calls[0][1]))
      .toEqual({ evento: 'token_rechazado', peticion: 'pet-2', codigo: 'firma_invalida' });
    expect(registrado(logWarn)).not.toContain(TOKEN);
    expect(registrado(logWarn)).not.toMatch(/Invalid token signature/);
    expect(logError).not.toHaveBeenCalled();
  });

  // H5 — el caso que el saneado anterior dejaba pasar: mensajes con el PAYLOAD
  // decodificado en JSON, no con el token. Mensajes literales de la librería.
  const PAYLOAD = JSON.stringify({ email: 'ana.perez@tipti.market', sub: '998877665544', name: 'Ana Pérez' });
  test.each([
    [`Token used too late, 1760000000 > 1759000000: ${PAYLOAD}`, 'token_caducado'],
    [`Token used too early, 1760000000 < 1761000000: ${PAYLOAD}`, 'token_futuro'],
    [`No expiration time in token: ${PAYLOAD}`, 'tiempos_invalidos'],
    [`Expiration time too far in future: ${PAYLOAD}`, 'caducidad_excesiva'],
    ['No pem found for envelope: {"alg":"RS256","kid":"abc"}', 'clave_desconocida'],
    ['Wrong recipient, payload audience != requiredAudience', 'audiencia_invalida'],
    ['Invalid issuer, expected one of [accounts.google.com], but got evil', 'emisor_invalido'],
    [`Wrong number of segments in token: ${TOKEN}`, 'token_mal_formado'],
    ["Can't parse token envelope: abc", 'token_mal_formado'],
    ['algo nuevo de una versión futura de la librería', 'otro'],
  ])('%s -> código %s, sin datos del payload', async (mensaje, codigo) => {
    verify.mockRejectedValue(new Error(mensaje));
    // Id de petición FIJO. Con uno aleatorio, el UUID entraba en el log y el
    // patrón prohibido incluía 'abc' (de los mensajes de ejemplo), que es
    // hexadecimal: ~0,6 % de UUID lo contienen y el test fallaba en ~1 de
    // cada 18 corridas sin que el código hiciera nada mal.
    await falla(auth.verificarIdentidadGoogle(TOKEN, { peticion: 'pet-h5' }));
    expect(logWarn.mock.calls).toHaveLength(1);
    // El log es EXACTAMENTE esto: no cabe ningún otro dato.
    expect(JSON.parse(logWarn.mock.calls[0][1]))
      .toEqual({ evento: 'token_rechazado', peticion: 'pet-h5', codigo });
    // Y en particular, ningún campo del payload.
    const log = registrado(logWarn);
    expect(log).not.toMatch(/ana\.perez@tipti\.market|998877665544|Ana Pérez/);
    expect(log).not.toContain(TOKEN);
  });

  test('sin id de petición explícito se genera uno', async () => {
    verify.mockRejectedValue(new Error('Invalid token signature: x'));
    const e = await falla(auth.googleLogin('t'));
    expect(e.detalle.peticion).toMatch(/^[0-9a-f-]{36}$/);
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

  test('hd de otro dominio PERMITIDO (dominio secundario del mismo Workspace) -> entra', async () => {
    // Un Workspace con dominio principal tipti.market y secundario tipti.com:
    // las cuentas @tipti.com traen hd=tipti.market. Lo que se exige es que hd
    // sea un dominio permitido, no que coincida con el del correo.
    empresaRepo.obtener.mockResolvedValue({ dominios_correo: ['tipti.market', 'tipti.com'] });
    googleDevuelve(payloadValido({ email: 'ana@tipti.com', hd: 'tipti.market' }));
    await expect(auth.googleLogin('t')).resolves.toHaveProperty('token');
  });

  test('hd vacío o con espacios cuenta como AUSENTE -> 403', async () => {
    googleDevuelve(payloadValido({ email: 'ana@tipti.market', hd: '   ' }));
    expect((await falla(auth.googleLogin('t'))).status).toBe(403);
  });

  test('gmail.com SIN hd -> entra (cuentas propiedad de Google, nunca lo traen)', async () => {
    repo.porCorreo.mockResolvedValue(CUENTA);
    googleDevuelve(payloadValido({ email: 'carlos@gmail.com', hd: undefined }));
    await expect(auth.googleLogin('t')).resolves.toHaveProperty('token');
  });

  describe('correo exacto en dominios_correo (D1, plan del seed)', () => {
    test('un Gmail exacto entra sin abrir gmail.com; otro Gmail no, y el 403 no revela el correo exacto', async () => {
      empresaRepo.obtener.mockResolvedValue({ dominios_correo: ['tipti-evaluacion.com', 'carlos@gmail.com'] });
      repo.porCorreo.mockResolvedValue(CUENTA);
      googleDevuelve(payloadValido({ email: 'Carlos@Gmail.com', hd: undefined }));
      await expect(auth.googleLogin('t')).resolves.toHaveProperty('token');

      googleDevuelve(payloadValido({ email: 'otra.persona@gmail.com', hd: undefined }));
      const e = await falla(auth.googleLogin('t'));
      expect(e.status).toBe(403);
      expect(e.message).toMatch(/@tipti-evaluacion\.com y 1 correo\(s\) autorizado/);
      expect(e.message).not.toMatch(/carlos@gmail/);
    });

    test('un correo exacto de un dominio de Workspace exige hd = su dominio', async () => {
      empresaRepo.obtener.mockResolvedValue({ dominios_correo: ['tipti.market', 'ana@socio.com'] });
      repo.porCorreo.mockResolvedValue({ ...CUENTA, correo: 'ana@socio.com' });
      googleDevuelve(payloadValido({ email: 'ana@socio.com', hd: 'socio.com' }));
      await expect(auth.googleLogin('t')).resolves.toHaveProperty('token');
      googleDevuelve(payloadValido({ email: 'ana@socio.com' }));
      expect((await falla(auth.googleLogin('t'))).status).toBe(403);
      // Y el correo exacto no abre el resto de socio.com.
      googleDevuelve(payloadValido({ email: 'beto@socio.com', hd: 'socio.com' }));
      expect((await falla(auth.googleLogin('t'))).status).toBe(403);
    });
  });

  test('gmail.com solo entra si está en dominios_correo (instalación de cliente: no)', async () => {
    empresaRepo.obtener.mockResolvedValue({ dominios_correo: ['tipti.market'] });
    googleDevuelve(payloadValido({ email: 'carlos@gmail.com' }));
    expect((await falla(auth.googleLogin('t'))).status).toBe(403);
  });
});

// ----------------------------------------------------------------------------
// H1 — el sub de Google manda sobre el correo.
describe('vínculo con el sub de Google', () => {
  test('primer login: fija el vínculo y lo audita con la HUELLA del sub, en la transacción', async () => {
    await expect(auth.googleLogin('t')).resolves.toHaveProperty('token');
    const [client] = repo.cuentaParaLogin.mock.calls[0];
    expect(repo.vincularGoogleSub).toHaveBeenCalledWith(client, 'MDEV00001', SUB);
    const a = auditado('vincular_google');
    expect(a.detalle).toEqual({ cedula: 'MDEV00001', sub: huellaSub(SUB) });
    expect(a.crudo).not.toContain(SUB);
    // El INSERT de bitácora fue por el MISMO client de la transacción, no por db.
    expect(client.query).toHaveBeenCalledWith(expect.stringMatching(/INSERT INTO bitacora/), expect.anything());
    expect(db.query).not.toHaveBeenCalled();
  });

  test('logins siguientes con el MISMO sub: entra sin volver a escribir', async () => {
    enBase.google_sub = SUB;
    await expect(auth.googleLogin('t')).resolves.toHaveProperty('token');
    expect(repo.vincularGoogleSub).not.toHaveBeenCalled();
    expect(auditoria).toEqual([]);
  });

  test('la decisión se toma sobre la fila RELEÍDA, no sobre la lectura inicial', async () => {
    // La lectura sin bloqueo del inicio decía "activa, sin vínculo"; cuando se
    // bloquea y relee, ya está desactivada: no hay vínculo ni sesión.
    enBase.activo_app = false;
    const e = await falla(auth.googleLogin('t'));
    expect(e.status).toBe(403);
    expect(repo.vincularGoogleSub).not.toHaveBeenCalled();
    expect(enBase.google_sub).toBeNull();
  });

  // H4 — vínculo y auditoría atómicos.
  test('si la AUDITORÍA falla, el vínculo se revierte y no hay sesión', async () => {
    fallaAuditoriaDe = 'vincular_google';
    const e = await falla(auth.googleLogin('t'));
    expect(e.code).toBe('23514');                 // el error real, no un 403 ni una sesión
    expect(enBase.google_sub).toBeNull();
    expect(auditoria).toEqual([]);
  });

  test('reintento tras una auditoría fallida: vínculo + exactamente un evento', async () => {
    fallaAuditoriaDe = 'vincular_google';
    await falla(auth.googleLogin('t'));
    fallaAuditoriaDe = null;
    await expect(auth.googleLogin('t')).resolves.toHaveProperty('token');
    expect(enBase.google_sub).toBe(SUB);
    expect(auditoria.filter((a) => a.accion === 'vincular_google')).toHaveLength(1);
  });

  test('si esta operación NO creó el vínculo, no lo audita (dos logins con el mismo sub)', async () => {
    // Otro login confirmó el vínculo con el MISMO sub entre la lectura y el UPDATE.
    repo.vincularGoogleSub.mockImplementation(async () => { enBase.google_sub = SUB; return false; });
    await expect(auth.googleLogin('t')).resolves.toHaveProperty('token');
    expect(auditado('vincular_google')).toBeUndefined();
  });

  test('la sesión se emite DESPUÉS del commit: si la transacción falla al confirmar, no hay token', async () => {
    db.tx = jest.fn(async (fn) => { await fn({ query: jest.fn(async () => ({ rows: [] })) });
                                    throw new Error('fallo en COMMIT'); });
    await expect(auth.googleLogin('t')).rejects.toThrow('fallo en COMMIT');
  });

  test('OTRA cuenta de Google con el mismo correo -> 403 auditado (correo reasignado)', async () => {
    enBase.google_sub = 'sub-del-titular-original';
    const e = await falla(auth.googleLogin('t'));
    expect(e.status).toBe(403);
    expect(e.message).toMatch(/vinculada a otra cuenta de Google/);
    const a = auditado('login_google_sub_discrepante');
    expect(a.detalle).toEqual({ cedula: 'MDEV00001', sub_presentado: huellaSub(SUB),
                                sub_vinculado: huellaSub('sub-del-titular-original') });
    // Ni el sub en claro ni el token.
    expect(a.crudo).not.toContain(SUB);
    expect(a.crudo).not.toContain('sub-del-titular-original');
    expect(a.crudo).not.toContain('token');
  });

  test('carrera de dos primeros logins con subs DISTINTOS: el que pierde se compara -> 403', async () => {
    repo.vincularGoogleSub.mockImplementation(async () => {
      enBase.google_sub = 'sub-que-gano-la-carrera'; return false; });
    const e = await falla(auth.googleLogin('t'));
    expect(e.status).toBe(403);
    expect(auditado('login_google_sub_discrepante')).toBeDefined();
    expect(auditado('vincular_google')).toBeUndefined();
  });

  test('ESA cuenta de Google ya está vinculada a otra cédula (UNIQUE) -> 403 auditado', async () => {
    repo.vincularGoogleSub.mockRejectedValue(Object.assign(new Error('duplicate key'), { code: '23505' }));
    const e = await falla(auth.googleLogin('t'));
    expect(e.status).toBe(403);
    expect(e.message).toMatch(/ya está vinculada a otra cuenta del sistema/);
    // La transacción se revirtió entera: el evento va en una escritura propia.
    expect(db.query).toHaveBeenCalledWith(expect.stringMatching(/INSERT INTO bitacora/), expect.anything());
    expect(auditado('login_google_sub_en_otra_cuenta').detalle)
      .toEqual({ cedula: 'MDEV00001', sub_presentado: huellaSub(SUB) });
  });

  test('cualquier otro error de base al vincular NO se disfraza de 403', async () => {
    repo.vincularGoogleSub.mockRejectedValue(new Error('conexión perdida'));
    await expect(auth.googleLogin('t')).rejects.toThrow('conexión perdida');
  });

  test.each([[undefined], [''], [12345]])('token sin sub válido (%p) -> 401: no identifica a nadie', async (sub) => {
    googleDevuelve(payloadValido({ sub }));
    expect((await falla(auth.googleLogin('t'))).status).toBe(401);
    expect(repo.porCorreo).not.toHaveBeenCalled();
  });

  test('una cuenta INACTIVA no llega a vincularse', async () => {
    repo.porCorreo.mockResolvedValue({ ...CUENTA, activo_app: false });
    expect((await falla(auth.googleLogin('t'))).status).toBe(403);
    expect(repo.vincularGoogleSub).not.toHaveBeenCalled();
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
      const repoAislado = require('../src/repositories/colaboradores.repo');
      repoAislado.porCorreo.mockResolvedValue(CUENTA);
      repoAislado.cuentaParaLogin.mockResolvedValue({ ...CUENTA });
      repoAislado.vincularGoogleSub.mockResolvedValue(true);
      const dbAislada = require('../src/config/db');
      dbAislada.query = jest.fn(async () => ({ rows: [] }));
      dbAislada.tx = jest.fn(async (fn) => fn({ query: jest.fn(async () => ({ rows: [] })) }));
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
