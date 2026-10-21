// ============================================================================
// H1 — vínculo de una cuenta del sistema con su cuenta de Google.
//
// Lo que se fija aquí:
//   * la desvinculación es del superadministrador, por cédula, con motivo de
//     al menos 10 caracteres, 404 / 409 según el caso, y auditada con la
//     HUELLA del sub anterior (nunca el sub en claro);
//   * NINGÚN camino de la API escribe google_sub salvo el login (que lo fija)
//     y la desvinculación (que lo vacía). Si alguien añade otro, falla.
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/repositories/colaboradores.repo');
jest.mock('../src/repositories/empresa.repo');
jest.mock('../src/repositories/evaluaciones.repo');
jest.mock('../src/services/sesion.service', () => ({ invalidar: jest.fn() }));

const fs = require('fs');
const path = require('path');
const db = require('../src/config/db');
const repo = require('../src/repositories/colaboradores.repo');
const empresaRepo = require('../src/repositories/empresa.repo');
const sesion = require('../src/services/sesion.service');
const identidad = require('../src/services/identidad.service');
const usuarios = require('../src/services/usuarios.service');
const { PERMISOS } = require('../src/config/permisos');
const { huellaSub } = require('../src/utils/identidadGoogle.util');

const SUPER = { rol: 'superadministrador', correo: 'superadmin@tipti.market', cedula: 'M000000000' };
const SUB = '109876543210987654321';

// Transacción falsa: responde por patrón y registra lo ejecutado.
function conCuenta(cuenta) {
  const ejecutado = [];
  db.tx = jest.fn(async (fn) => fn({
    query: jest.fn(async (sql, params) => {
      ejecutado.push({ sql, params });
      if (/SELECT cedula, correo, google_sub FROM colaboradores/.test(sql)) {
        return { rows: cuenta ? [cuenta] : [] };
      }
      return { rows: [], rowCount: 1 };
    }),
  }));
  return ejecutado;
}
const falla = async (p) => { try { await p; } catch (e) { return e; } throw new Error('no falló'); };

beforeEach(() => jest.clearAllMocks());

// ----------------------------------------------------------------------------
describe('desvincular la cuenta de Google', () => {
  const VINCULADA = { cedula: '1710001624', correo: 'ana@tipti.market', google_sub: SUB };

  test('el permiso es SOLO del superadministrador', () => {
    expect(PERMISOS['identidad.desvincular'].roles).toEqual(['superadministrador']);
  });

  test.each([[undefined], [''], ['corto'], ['  123456789  ']])(
    'motivo %p (menos de 10 caracteres útiles) -> 400, sin tocar la base', async (motivo) => {
      conCuenta(VINCULADA);
      const e = await falla(identidad.desvincular('1710001624', motivo, SUPER));
      expect(e.status).toBe(400);
      expect(e.message).toMatch(/al menos 10 caracteres/);
      expect(db.tx).not.toHaveBeenCalled();
    });

  test('cédula inexistente -> 404', async () => {
    conCuenta(null);
    expect((await falla(identidad.desvincular('NOEXISTE', 'Cambio de cuenta de Google', SUPER))).status)
      .toBe(404);
  });

  test('cuenta sin vínculo -> 409 (nada que quitar)', async () => {
    const ejecutado = conCuenta({ ...VINCULADA, google_sub: null });
    expect((await falla(identidad.desvincular('1710001624', 'Cambio de cuenta de Google', SUPER))).status)
      .toBe(409);
    expect(ejecutado.some((e) => /SET google_sub = NULL/.test(e.sql))).toBe(false);
  });

  test('vaciado + bitácora con motivo y HUELLA del sub anterior, nunca el sub', async () => {
    const ejecutado = conCuenta(VINCULADA);
    const r = await identidad.desvincular('1710001624', '  Cambió de cuenta de Google  ', SUPER);

    expect(r).toEqual({ cedula: '1710001624', correo: 'ana@tipti.market', vinculada: false });
    expect(ejecutado.find((e) => /SET google_sub = NULL/.test(e.sql)).params).toEqual(['1710001624']);
    const bit = ejecutado.find((e) => /'desvincular_google'/.test(e.sql));
    expect(bit.params[0]).toBe('superadmin@tipti.market');
    const detalle = JSON.parse(bit.params[1]);
    expect(detalle).toEqual({ cedula: '1710001624', correo: 'ana@tipti.market',
                              motivo: 'Cambió de cuenta de Google', sub_anterior: huellaSub(SUB) });
    expect(bit.params[1]).not.toContain(SUB);
    expect(sesion.invalidar).toHaveBeenCalledWith('1710001624');
  });

  test('la fila se bloquea (FOR UPDATE) para no desvincular dos veces a la vez', async () => {
    const ejecutado = conCuenta(VINCULADA);
    await identidad.desvincular('1710001624', 'Cambio de cuenta de Google', SUPER);
    expect(ejecutado[0].sql).toMatch(/FOR UPDATE/);
  });
});

// ----------------------------------------------------------------------------
describe('nadie escribe google_sub por la API', () => {
  // Recorre TODO el código del backend: las únicas sentencias que asignan
  // google_sub están en estos dos sitios. Un tercero (p. ej. un endpoint de
  // "editar vínculo") haría fallar este test, que es exactamente la intención.
  const ESCRITORES_PERMITIDOS = ['repositories/colaboradores.repo.js', 'services/identidad.service.js'];

  function archivos(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory()
      ? archivos(path.join(dir, d.name))
      : d.name.endsWith('.js') ? [path.join(dir, d.name)] : []));
  }

  test('solo el login y la desvinculación asignan google_sub', () => {
    const src = path.join(__dirname, '..', 'src');
    const escritores = archivos(src)
      .filter((f) => /SET[^;`]*google_sub\s*=|google_sub\s*\)\s*VALUES|INSERT INTO colaboradores[^`]*google_sub/s
        .test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(src, f).split(path.sep).join('/'))
      .sort();
    expect(escritores).toEqual([...ESCRITORES_PERMITIDOS].sort());
  });

  describe('la gestión de cuentas ignora un google_sub en la petición', () => {
    const ADMIN = { rol: 'administrador', correo: 'admin.do@tipti.market', cedula: 'MADMIN0001' };
    beforeEach(() => {
      empresaRepo.obtener.mockResolvedValue({ dominios_correo: ['tipti.market'] });
      repo.porCorreo.mockResolvedValue(null);
      repo.crear.mockImplementation(async (d) => ({ cedula: 'M000000099', ...d }));
      repo.actualizar.mockImplementation(async (cedula, cambios) => ({ cedula, ...cambios }));
      db.query = jest.fn(async () => ({ rows: [] }));
      db.tx = jest.fn(async (fn) => fn({ query: jest.fn(async () => ({ rows: [] })) }));
    });

    test('al editar una cuenta', async () => {
      repo.porCedula.mockResolvedValue({ cedula: 'C-ev', correo: 'ev@tipti.market', rol: 'evaluador',
                                         activo_app: true, nombre_completo: 'Ev' });
      await usuarios.actualizar(usuarios.POLITICAS.usuarios, 'C-ev',
        { nombre_completo: 'Otro Nombre', google_sub: 'sub-del-atacante' }, ADMIN);
      const [, cambios] = repo.actualizar.mock.calls[0];
      expect(cambios).not.toHaveProperty('google_sub');
    });

    test('al crear una cuenta', async () => {
      await usuarios.crear(usuarios.POLITICAS.usuarios,
        { correo: 'nueva@tipti.market', nombre_completo: 'Persona Nueva', rol: 'evaluador',
          google_sub: 'sub-del-atacante' }, ADMIN);
      expect(repo.crear.mock.calls[0][0]).not.toHaveProperty('google_sub');
    });
  });
});
