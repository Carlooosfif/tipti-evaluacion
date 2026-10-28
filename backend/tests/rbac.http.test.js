// ============================================================================
// RBAC a nivel HTTP: la app real de Express, petición por petición.
//
// permisos.test.js comprueba la TABLA; este comprueba que el enrutador la
// APLICA: para cada ruta y cada rol que no la tiene, una petición autenticada
// devuelve 403; sin token, 401. Se recorren TODAS las rutas del enrutador, no
// una muestra.
//
// Sin base de datos: la guarda rechaza antes de llegar al controlador, y el
// estado vivo de la cuenta (H4) se simula en sesion.service. Los casos
// PERMITIDOS sí necesitan base y los cubre la prueba e2e (npm run test:rbac).
// ============================================================================
jest.mock('../src/services/sesion.service', () => ({
  estadoActual: jest.fn(),
  invalidar: jest.fn(),
  invalidarTodo: jest.fn(),
  TTL_MS: 15000,
}));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../src/index');
const sesion = require('../src/services/sesion.service');
const { JWT_SECRET } = require('../src/config/env');
const { PERMISOS, ROLES } = require('../src/config/permisos');
const { listarRutas } = require('../src/middleware/rbac');
const router = require('../src/routes');

afterAll(() => (app.limitadores || []).forEach((l) => l.store?.shutdown?.()));

const CUENTAS = Object.fromEntries(ROLES.map((rol, i) => [rol, {
  cedula: `T00${i}`, correo: `${rol}@tipti.market`, nombre_completo: rol, rol, activo_app: true,
  sesion_generacion: 1 }]));
sesion.estadoActual.mockImplementation(async (cedula) =>
  Object.values(CUENTAS).find((c) => c.cedula === cedula) || null);

const token = (rol) => jwt.sign(
  { cedula: CUENTAS[rol].cedula, correo: CUENTAS[rol].correo, rol, gen: 1 }, JWT_SECRET, { expiresIn: '1h' });

// '/api/periodos/:id/cerrar' -> '/api/periodos/999999/cerrar'
const concreta = (ruta) => ruta.replace(/:([a-z]+)/gi, (_m, p) => (p === 'id' ? '999999' : 'NOEXISTE'));
const pedir = (metodo, ruta, rol) => {
  const r = request(app)[metodo.toLowerCase()](concreta(ruta));
  return rol ? r.set('Authorization', `Bearer ${token(rol)}`) : r;
};

// /api/auth/* comparte el limitador de intentos de login: se excluye de la
// barrida masiva para no consumirlo (lo cubre seguridad.test.js).
const protegidas = listarRutas(router).filter((r) => r.permiso && !r.ruta.startsWith('/api/auth/'));

const denegaciones = [];
for (const r of protegidas) {
  for (const rol of ROLES) {
    if (!PERMISOS[r.permiso].roles.includes(rol)) denegaciones.push([rol, r.metodo, r.ruta]);
  }
}

// Salvaguarda contra una barrida vacía: si listarRutas dejara de encontrar las
// rutas (p. ej. por un cambio de Express), los test.each de abajo no fallarían,
// simplemente no se generarían. Hoy son 52 rutas y más de 150 denegaciones.
test('la barrida encuentra las rutas protegidas (salvo /auth)', () => {
  expect(protegidas.length).toBeGreaterThanOrEqual(50);
  expect(denegaciones.length).toBeGreaterThan(100);
});

describe('403 para cada rol en cada ruta que no tiene', () => {
  test.each(denegaciones)('%s · %s %s -> 403', async (rol, metodo, ruta) => {
    const r = await pedir(metodo, ruta, rol).send({});
    expect(r.status).toBe(403);
  });
});

describe('401 sin token en cada ruta protegida', () => {
  test.each(protegidas.map((r) => [r.metodo, r.ruta]))('%s %s -> 401', async (metodo, ruta) => {
    expect((await pedir(metodo, ruta).send({})).status).toBe(401);
  });
});

describe('el rol que cuenta es el VIGENTE en la base, no el del token', () => {
  test('token de superadmin cuya cuenta hoy es admin: ya no entra a marca', async () => {
    sesion.estadoActual.mockResolvedValueOnce({ ...CUENTAS.superadministrador, rol: 'administrador' });
    const r = await request(app).put('/api/config-empresa')
      .set('Authorization', `Bearer ${token('superadministrador')}`).send({});
    expect(r.status).toBe(403);
  });
});
