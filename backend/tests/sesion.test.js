// ============================================================================
// Pruebas de la revocación de sesiones (H4): el TOKEN aporta identidad, la
// BASE aporta permisos.
//
// Lo que estos tests fijan es exactamente lo que la verificación por rol
// encontró roto contra la API real:
//   - desactivar una cuenta dejaba el token ya emitido operando (200, incluso
//     en escritura) hasta 8 horas;
//   - degradar un rol conservaba los permisos del rol anterior.
//
// Sin base de datos: se mockea el repositorio, igual que el resto de la suite.
// ============================================================================
jest.mock('../src/repositories/colaboradores.repo', () => ({
  estadoAutorizacion: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const repo = require('../src/repositories/colaboradores.repo');
const sesion = require('../src/services/sesion.service');
const { requireAuth, SESION_NO_VALIDA } = require('../src/middleware/auth');
const { requireRole } = require('../src/middleware/rbac');
const { JWT_SECRET } = require('../src/config/env');

const CEDULA = '1710001659';
const activa = (rol = 'administrador') => ({
  cedula: CEDULA, correo: 'alguien@tipti.market', nombre_completo: 'Alguien', rol, activo_app: true,
  sesion_generacion: 1 });

// Token emitido CUANDO la cuenta era administradora y estaba activa.
const tokenAdmin = jwt.sign(
  { cedula: CEDULA, correo: 'alguien@tipti.market', nombre: 'Alguien', rol: 'administrador', gen: 1 },
  JWT_SECRET, { expiresIn: '8h' });

function peticion(token = tokenAdmin) {
  return { headers: { authorization: `Bearer ${token}` } };
}
// Ejecuta requireAuth y devuelve { req, err }
async function autenticar(token) {
  const req = peticion(token);
  let err = null;
  await requireAuth(req, {}, (e) => { err = e || null; });
  return { req, err };
}

beforeEach(() => {
  sesion.invalidarTodo();
  repo.estadoAutorizacion.mockReset();
});

describe('token válido y cuenta en regla', () => {
  test('pasa, y el rol sale de la BASE', async () => {
    repo.estadoAutorizacion.mockResolvedValue(activa('administrador'));
    const { req, err } = await autenticar();
    expect(err).toBeNull();
    expect(req.user.rol).toBe('administrador');
    expect(req.user.cedula).toBe(CEDULA);
  });
});

describe('H4 — cuenta desactivada: el token ya emitido deja de servir', () => {
  test('activo_app=false -> 401 aunque el token sea válido y no haya expirado', async () => {
    repo.estadoAutorizacion.mockResolvedValue({ ...activa(), activo_app: false });
    const { err } = await autenticar();
    expect(err.status).toBe(401);
    expect(err.message).toMatch(/desactivada|ya no es válida/i);
  });

  test('cuenta borrada de la base -> 401', async () => {
    repo.estadoAutorizacion.mockResolvedValue(null);
    expect((await autenticar()).err.status).toBe(401);
  });

  test('rol NULL (pasó a ser solo colaborador evaluado) -> 401', async () => {
    repo.estadoAutorizacion.mockResolvedValue({ ...activa(), rol: null });
    expect((await autenticar()).err.status).toBe(401);
  });
});

describe('H4 — rol degradado: no conserva los permisos del rol anterior', () => {
  test('token que dice administrador + rol real lectura -> 403 en endpoint de admin', async () => {
    repo.estadoAutorizacion.mockResolvedValue(activa('lectura'));
    const { req, err } = await autenticar();
    expect(err).toBeNull();
    // El rol del TOKEN decía 'administrador'; el vigente manda.
    expect(req.user.rol).toBe('lectura');

    let errRol = null;
    requireRole('administrador', 'superadministrador')(req, {}, (e) => { errRol = e || null; });
    expect(errRol.status).toBe(403);
  });

  test('el rol ASCENDIDO también aplica de inmediato', async () => {
    repo.estadoAutorizacion.mockResolvedValue(activa('superadministrador'));
    const { req } = await autenticar();
    let errRol = null;
    requireRole('superadministrador')(req, {}, (e) => { errRol = e || null; });
    expect(errRol).toBeNull();
  });

  test('el correo también sale de la base, no del token', async () => {
    // Importa tanto como el rol: el filtrado de filas del evaluador es por
    // correo, así que un token con el correo anterior no debe usarse.
    repo.estadoAutorizacion.mockResolvedValue({ ...activa('evaluador'), correo: 'nuevo@tipti.market' });
    const { req } = await autenticar();
    expect(req.user.correo).toBe('nuevo@tipti.market');
  });
});

describe('H4 — la invalidación es INMEDIATA, no espera al TTL', () => {
  test('desactivar deja inútil el token en la SIGUIENTE petición', async () => {
    // 1. La cuenta está activa y opera con normalidad (queda en caché).
    repo.estadoAutorizacion.mockResolvedValue(activa('administrador'));
    expect((await autenticar()).err).toBeNull();

    // 2. El admin la desactiva: usuarios.service llama a invalidar(cedula)
    //    dentro de su propio flujo. Se reproduce aquí ese efecto.
    repo.estadoAutorizacion.mockResolvedValue({ ...activa(), activo_app: false });
    sesion.invalidar(CEDULA);

    // 3. La siguiente petición YA es rechazada: sin esperar los 15 s de TTL
    //    ni las 8 h del JWT.
    const { err } = await autenticar();
    expect(err.status).toBe(401);
  });

  test('sin invalidar, la caché sirve el estado anterior hasta que caduque', async () => {
    // Documenta la ventana REAL: es lo que ocurre si alguien cambia la fila
    // directamente en psql, sin pasar por el backend.
    repo.estadoAutorizacion.mockResolvedValue(activa('administrador'));
    expect((await autenticar()).err).toBeNull();

    repo.estadoAutorizacion.mockResolvedValue({ ...activa(), activo_app: false });
    const { err } = await autenticar();   // sin invalidar
    expect(err).toBeNull();               // <- la ventana de la que avisa sesion.service.js
  });

  test('invalidar solo afecta a la cédula indicada', async () => {
    repo.estadoAutorizacion.mockResolvedValue(activa('administrador'));
    await autenticar();
    sesion.invalidar('OTRA-CEDULA');
    repo.estadoAutorizacion.mockClear();
    await autenticar();
    expect(repo.estadoAutorizacion).not.toHaveBeenCalled();  // sigue en caché
  });
});

describe('H4 — coste: la caché evita una consulta por petición', () => {
  test('N peticiones seguidas consultan la base UNA vez', async () => {
    repo.estadoAutorizacion.mockResolvedValue(activa('evaluador'));
    for (let i = 0; i < 8; i += 1) await autenticar();
    expect(repo.estadoAutorizacion).toHaveBeenCalledTimes(1);
  });

  test('tras invalidar, la siguiente petición vuelve a consultar', async () => {
    repo.estadoAutorizacion.mockResolvedValue(activa('evaluador'));
    await autenticar();
    sesion.invalidar(CEDULA);
    await autenticar();
    expect(repo.estadoAutorizacion).toHaveBeenCalledTimes(2);
  });
});

describe('token ausente o inválido', () => {
  test('sin cabecera Authorization -> 401 sin tocar la base', async () => {
    let err = null;
    await requireAuth({ headers: {} }, {}, (e) => { err = e; });
    expect(err.status).toBe(401);
    expect(repo.estadoAutorizacion).not.toHaveBeenCalled();
  });

  test('firma inválida -> 401 sin tocar la base', async () => {
    const falso = jwt.sign({ cedula: CEDULA, rol: 'administrador', gen: 1 }, 'otro-secreto');
    const { err } = await autenticar(falso);
    expect(err.status).toBe(401);
    expect(repo.estadoAutorizacion).not.toHaveBeenCalled();
  });

  test('un fallo de base de datos se propaga como error, no como acceso concedido', async () => {
    repo.estadoAutorizacion.mockRejectedValue(new Error('conexión caída'));
    const { req, err } = await autenticar();
    expect(err).toBeTruthy();
    expect(req.user).toBeUndefined();
  });
});

// ============================================================================
// H1 (revisión 2026-10-21) — GENERACIÓN DE SESIÓN: revocar es para siempre.
//
// La regla real la aplica el trigger trg_colaboradores_revocar_sesiones en
// PostgreSQL, y la prueba decisiva va contra la base real
// (tests/e2e/revocacion.pg.mjs, en npm run test:rbac). Aquí el repositorio
// simulado aplica la MISMA regla para ejercitar el middleware y la caché
// reales en cada transición del informe.
// ============================================================================
describe('H1 — la secuencia del informe, con UN mismo JWT', () => {
  let fila;
  let secuencia;
  // Réplica de fn_revocar_sesiones (db/schema.sql), para el repositorio simulado.
  function cambiar(cambios) {
    const antes = fila;
    fila = { ...fila, ...cambios };
    if ((antes.activo_app && !fila.activo_app) || fila.rol !== antes.rol
        || fila.correo !== antes.correo
        || (antes.google_sub != null && fila.google_sub !== antes.google_sub)) {
      secuencia += 1;
      fila.sesion_generacion = secuencia;
    }
    sesion.invalidar(CEDULA);   // lo que hace cada productor tras su COMMIT
  }
  const tokenDe = (gen) => jwt.sign({ cedula: CEDULA, rol: 'evaluador', gen }, JWT_SECRET, { expiresIn: '1h' });
  // Un token recién emitido funciona: el rechazo del viejo no es trivial.
  const loginNuevoEntra = async () => (await autenticar(tokenDe(fila.sesion_generacion))).err === null;

  beforeEach(() => {
    secuencia = 7;
    fila = { cedula: CEDULA, correo: 'alguien@tipti.market', nombre_completo: 'Alguien',
             rol: 'evaluador', activo_app: true, google_sub: 'sub-A', sesion_generacion: 7 };
    repo.estadoAutorizacion.mockImplementation(async () => ({ ...fila }));
  });

  test('rechazado desde la primera acción sensible y no revive nunca', async () => {
    const original = tokenDe(7);
    const resultados = [];
    const paso = async (nombre, cambios) => {
      if (cambios) cambiar(cambios);
      const { err } = await autenticar(original);
      resultados.push([nombre, err ? err.status : 200]);
    };

    await paso('activa');
    await paso('desactivada', { activo_app: false });
    await paso('reactivada', { activo_app: true });
    expect(await loginNuevoEntra()).toBe(true);
    await paso('desvinculada', { google_sub: null });
    await paso('otro sub', { google_sub: 'sub-B' });
    expect(await loginNuevoEntra()).toBe(true);
    await paso('rol quitado', { rol: null });
    await paso('rol restaurado', { rol: 'evaluador' });
    expect(await loginNuevoEntra()).toBe(true);
    await paso('correo cambiado', { correo: 'otro@tipti.market' });
    expect(await loginNuevoEntra()).toBe(true);

    expect(resultados).toEqual([
      ['activa', 200], ['desactivada', 401], ['reactivada', 401], ['desvinculada', 401],
      ['otro sub', 401], ['rol quitado', 401], ['rol restaurado', 401], ['correo cambiado', 401]]);
  });

  test.each([
    ['desactivar', { activo_app: false }],
    ['desvincular', { google_sub: null }],
    ['degradar el rol', { rol: 'lectura' }],
    ['quitar el rol', { rol: null }],
    ['cambiar el correo', { correo: 'otro@tipti.market' }],
  ])('%s, por sí solo, revoca un token que estaba en regla', async (_n, cambios) => {
    const vigente = tokenDe(7);
    expect((await autenticar(vigente)).err).toBeNull();
    cambiar(cambios);
    expect((await autenticar(vigente)).err.status).toBe(401);
  });

  test('promover el rol también revoca: el ascenso no se le concede al token anterior', async () => {
    const vigente = tokenDe(7);
    cambiar({ rol: 'administrador' });
    expect((await autenticar(vigente)).err.status).toBe(401);
  });

  test('lo que no decide acceso no revoca: el primer vínculo con Google', async () => {
    fila.google_sub = null;
    const vigente = tokenDe(7);
    cambiar({ google_sub: 'sub-nuevo' });
    expect((await autenticar(vigente)).err).toBeNull();
  });

  test('S3 — revocada, caducada o con firma ajena: el MISMO mensaje y sin detalle', async () => {
    const vigente = tokenDe(7);
    cambiar({ activo_app: false });
    const revocada = (await autenticar(vigente)).err;
    const caducada = (await autenticar(jwt.sign({ cedula: CEDULA, gen: 8, exp: 1 }, JWT_SECRET))).err;
    const ajena = (await autenticar(jwt.sign({ cedula: CEDULA, gen: 8 }, 'otro-secreto'))).err;
    for (const err of [revocada, caducada, ajena]) {
      expect(err.status).toBe(401);
      expect(err.message).toBe(SESION_NO_VALIDA);
      expect(err.detalle).toBeNull();
    }
  });
});

// ============================================================================
// S2 (revisión 2026-10-28) — la caché también guarda la AUSENCIA de una
// cuenta (`null`). Si después la cuenta se crea o se recrea, un token con
// generación —que solo puede haber salido de esa fila— relee en vez de
// rechazarse hasta que caduque el TTL.
// ============================================================================
describe('S2 — un null cacheado no rechaza una sesión nueva', () => {
  test('null cacheado -> fila creada -> JWT nuevo -> acceso', async () => {
    repo.estadoAutorizacion.mockResolvedValueOnce(null);
    expect((await autenticar(jwt.sign({ cedula: CEDULA, gen: 1 }, JWT_SECRET))).err.status).toBe(401);
    repo.estadoAutorizacion.mockResolvedValueOnce({ ...activa(), sesion_generacion: 2 });
    const { err, req } = await autenticar(jwt.sign({ cedula: CEDULA, gen: 2 }, JWT_SECRET));
    expect(err).toBeNull();
    expect(req.user.cedula).toBe(CEDULA);
    expect(repo.estadoAutorizacion).toHaveBeenCalledTimes(2);
  });

  test('el token viejo de la cuenta recreada sigue rechazado (la generación es otra)', async () => {
    repo.estadoAutorizacion.mockResolvedValue({ ...activa(), sesion_generacion: 2 });
    expect((await autenticar(jwt.sign({ cedula: CEDULA, gen: 1 }, JWT_SECRET))).err.status).toBe(401);
  });

  test('un token SIN generación no fuerza la relectura de un null cacheado', async () => {
    repo.estadoAutorizacion.mockResolvedValue(null);
    const sinGen = jwt.sign({ cedula: CEDULA }, JWT_SECRET);
    await autenticar(sinGen);
    await autenticar(sinGen);
    expect(repo.estadoAutorizacion).toHaveBeenCalledTimes(1);
  });
});

describe('H1 — tokens sin generación', () => {
  const sinGen = () => jwt.sign({ cedula: CEDULA, rol: 'administrador' }, JWT_SECRET, { expiresIn: '1h' });

  test('un token emitido antes de la regla (sin `gen`) -> 401', async () => {
    repo.estadoAutorizacion.mockResolvedValue(activa());
    expect((await autenticar(sinGen())).err.status).toBe(401);
  });

  test('ni aunque a la fila también le faltara (undefined === undefined no autoriza)', async () => {
    const { sesion_generacion: _g, ...sinGeneracion } = activa();
    repo.estadoAutorizacion.mockResolvedValue(sinGeneracion);
    expect((await autenticar(sinGen())).err.status).toBe(401);
  });

  test('`gen` como cadena tampoco vale (comparación estricta)', async () => {
    repo.estadoAutorizacion.mockResolvedValue(activa());
    const raro = jwt.sign({ cedula: CEDULA, rol: 'administrador', gen: '1' }, JWT_SECRET, { expiresIn: '1h' });
    expect((await autenticar(raro)).err.status).toBe(401);
  });
});

describe('H1 — la generación en caché', () => {
  const conGen = (gen) => jwt.sign({ cedula: CEDULA, rol: 'administrador', gen }, JWT_SECRET);

  test('un token de generación VIEJA se rechaza aunque la entrada esté en caché', async () => {
    repo.estadoAutorizacion.mockResolvedValue({ ...activa(), sesion_generacion: 5 });
    expect((await autenticar(conGen(5))).err).toBeNull();        // cachea la generación 5
    expect((await autenticar(conGen(4))).err.status).toBe(401);
    expect(repo.estadoAutorizacion).toHaveBeenCalledTimes(1);    // sin ir a la base
  });

  test('un token MÁS NUEVO que la caché la relee en vez de rechazarse', async () => {
    // Un cambio hecho en psql incrementa la generación sin invalidar la caché.
    // Quien vuelve a entrar trae una generación que salió de la base: la que
    // está atrasada es la caché.
    repo.estadoAutorizacion.mockResolvedValueOnce({ ...activa(), sesion_generacion: 5 });
    expect((await autenticar(conGen(5))).err).toBeNull();
    repo.estadoAutorizacion.mockResolvedValueOnce({ ...activa(), sesion_generacion: 6 });
    expect((await autenticar(conGen(6))).err).toBeNull();
    expect(repo.estadoAutorizacion).toHaveBeenCalledTimes(2);
  });
});

// ============================================================================
// H2 (revisión 2026-10-21) — una lectura EN CURSO al invalidar no repuebla la
// caché. Se reproduce con una promesa controlada, como en el informe.
// ============================================================================
describe('H2 — invalidar durante una lectura pendiente', () => {
  function pendiente() {
    let resolver;
    const promesa = new Promise((r) => { resolver = r; });
    return { promesa, resolver };
  }
  const esperarTurno = () => new Promise((r) => setImmediate(r));

  test('la secuencia del informe: la lectura vieja no repuebla y la petición en curso relee', async () => {
    let enBase = activa();
    const vieja = pendiente();
    repo.estadoAutorizacion
      .mockImplementationOnce(() => vieja.promesa)             // lectura antigua
      .mockImplementation(async () => ({ ...enBase }));        // las siguientes

    const enCurso = autenticar();                               // 1. empieza la lectura
    await esperarTurno();
    enBase = { ...activa(), activo_app: false, sesion_generacion: 2 };  // 2. UPDATE + COMMIT
    sesion.invalidar(CEDULA);                                   // 3. invalidar
    vieja.resolver(activa());                                   // 4. termina la lectura vieja

    // La petición en curso NO se autoriza con la lectura vieja: relee.
    expect((await enCurso).err.status).toBe(401);
    expect(repo.estadoAutorizacion).toHaveBeenCalledTimes(2);
    // 5. Y la siguiente tampoco la encuentra en caché como activa.
    // (Informe: {"dbActivo":false,"cacheActivo":true,"acceso":200}.)
    expect((await autenticar()).err.status).toBe(401);
  });

  test('la relectura sí puebla la caché si nada cambió mientras tanto', async () => {
    const vieja = pendiente();
    repo.estadoAutorizacion
      .mockImplementationOnce(() => vieja.promesa)
      .mockResolvedValue(activa());
    const enCurso = autenticar();
    await esperarTurno();
    sesion.invalidar(CEDULA);
    vieja.resolver(activa());
    expect((await enCurso).err).toBeNull();
    await autenticar();
    expect(repo.estadoAutorizacion).toHaveBeenCalledTimes(2);   // la tercera salió de la caché
  });

  test('si vuelve a invalidarse durante la relectura, se usa pero no se cachea', async () => {
    const primera = pendiente();
    const segunda = pendiente();
    repo.estadoAutorizacion
      .mockImplementationOnce(() => primera.promesa)
      .mockImplementationOnce(() => segunda.promesa)
      .mockResolvedValue({ ...activa(), activo_app: false });
    const enCurso = autenticar();
    await esperarTurno();
    sesion.invalidar(CEDULA);
    primera.resolver(activa());
    await esperarTurno();
    sesion.invalidar(CEDULA);
    segunda.resolver(activa());
    // La relectura empezó tras el primer invalidar (y su COMMIT): es válida
    // para esta petición, pero no queda en caché.
    expect((await enCurso).err).toBeNull();
    expect((await autenticar()).err.status).toBe(401);
    expect(repo.estadoAutorizacion).toHaveBeenCalledTimes(3);
  });

  test('invalidarTodo también descarta las lecturas en curso', async () => {
    const vieja = pendiente();
    repo.estadoAutorizacion
      .mockImplementationOnce(() => vieja.promesa)
      .mockResolvedValue({ ...activa(), rol: 'lectura' });
    const enCurso = autenticar();
    await esperarTurno();
    sesion.invalidarTodo();
    vieja.resolver(activa('administrador'));
    expect((await enCurso).req.user.rol).toBe('lectura');
    expect((await autenticar()).req.user.rol).toBe('lectura');
  });

  test('invalidar OTRA cédula no descarta la lectura en curso', async () => {
    const vieja = pendiente();
    repo.estadoAutorizacion.mockImplementationOnce(() => vieja.promesa);
    const enCurso = autenticar();
    await esperarTurno();
    sesion.invalidar('OTRA-CEDULA');
    vieja.resolver(activa());
    expect((await enCurso).err).toBeNull();
    await autenticar();
    expect(repo.estadoAutorizacion).toHaveBeenCalledTimes(1);
  });
});

// 2026-12-12: /auth/me devuelve solo lo que el frontend pinta, con el rol
// vigente que puso requireAuth; nunca la generación ni las fechas del token.
test('GET /auth/me: usuario saneado, sin gen/iat/exp', () => {
  const ctrl = require('../src/controllers/auth.controller');
  let cuerpo;
  ctrl.me({ user: { correo: 'a@x.com', nombre: 'Ana', rol: 'evaluador', cedula: '1', gen: 3, iat: 1, exp: 2 } },
    { json: (b) => { cuerpo = b; } });
  expect(cuerpo).toEqual({ usuario: { correo: 'a@x.com', nombre: 'Ana', rol: 'evaluador', cedula: '1' } });
});
