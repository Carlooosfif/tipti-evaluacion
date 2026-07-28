// Pruebas del middleware RBAC (RF-04): autorización por rol de endpoint.
const { requireRole } = require('../src/middleware/rbac');
const { AppError } = require('../src/middleware/error');

const ejecutar = (rol, roles) => new Promise((resolve) => {
  requireRole(...roles)({ user: rol ? { rol } : null }, {}, resolve);
});

describe('requireRole', () => {
  test('permite el rol autorizado', async () => {
    expect(await ejecutar('administrador', ['administrador'])).toBeUndefined();
  });
  test('rechaza rol no autorizado con 403', async () => {
    const err = await ejecutar('lectura', ['administrador']);
    expect(err).toBeInstanceOf(AppError);
    expect(err.status).toBe(403);
  });
  test('rechaza sin sesión con 401', async () => {
    const err = await ejecutar(null, ['administrador']);
    expect(err.status).toBe(401);
  });
});
