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
const { requireAuth } = require('../src/middleware/auth');
const { requireRole } = require('../src/middleware/rbac');
const { JWT_SECRET } = require('../src/config/env');

const CEDULA = '1710001659';
const activa = (rol = 'administrador') => ({
  cedula: CEDULA, correo: 'alguien@tipti.market', nombre_completo: 'Alguien', rol, activo_app: true });

// Token emitido CUANDO la cuenta era administradora y estaba activa.
const tokenAdmin = jwt.sign(
  { cedula: CEDULA, correo: 'alguien@tipti.market', nombre: 'Alguien', rol: 'administrador' },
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
    const falso = jwt.sign({ cedula: CEDULA, rol: 'administrador' }, 'otro-secreto');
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
