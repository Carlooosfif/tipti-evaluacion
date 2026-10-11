// ============================================================================
// Dominios de acceso: quién puede iniciar sesión en la instalación.
//
// Lo edita solo el superadministrador, y con dos reglas de distinto peso:
//   - BLOQUEANTE: no se puede guardar una lista que excluya a quien la guarda.
//   - AVISO: cuántas cuentas activas quedarían fuera.
// ============================================================================
jest.mock('../src/repositories/empresa.repo');
jest.mock('../src/config/db');

const empresaRepo = require('../src/repositories/empresa.repo');
const db = require('../src/config/db');
const empresa = require('../src/services/empresa.service');
const { normalizarDominios, correoPermitido, dominioDe } = require('../src/utils/dominios.util');

const SUPER = { rol: 'superadministrador', correo: 'superadmin@tipti.market', cedula: 'M000000000' };

// ----------------------------------------------------------------------------
describe('normalizarDominios', () => {
  test('minúsculas, sin espacios, sin @ inicial y sin duplicados', () => {
    expect(normalizarDominios([' Tipti.Market ', '@tipti.ec', 'tipti.market', '']))
      .toEqual({ dominios: ['tipti.market', 'tipti.ec'], invalidos: [] });
  });

  test('separa los inválidos sin descartarlos en silencio', () => {
    expect(normalizarDominios(['tipti.market', 'no es dominio', 'sinpunto']).invalidos)
      .toEqual(['no es dominio', 'sinpunto']);
  });

  test('una entrada que no es lista se trata como vacía', () => {
    expect(normalizarDominios(null).dominios).toEqual([]);
  });
});

describe('correoPermitido: coincidencia EXACTA tras la @', () => {
  test.each([
    ['ana@tipti.market', true],
    ['ANA@TIPTI.MARKET', true],
    ['ana@eviltipti.market', false],   // con un endsWith a secas, pasaría
    ['ana@tipti.market.evil.com', false],
    ['ana@sub.tipti.market', false],   // los subdominios se declaran aparte
    ['sin-arroba', false],
    ['', false],
  ])('%s -> %s', (correo, esperado) => {
    expect(correoPermitido(correo, ['tipti.market'])).toBe(esperado);
  });

  test('dominioDe toma lo que va tras la ÚLTIMA @', () => {
    expect(dominioDe('"a@b"@tipti.market')).toBe('tipti.market');
  });
});

// ----------------------------------------------------------------------------
describe('actualizarDominios', () => {
  let ejecutado;
  const cuentasFuera = (filas) => {
    ejecutado = [];
    db.query = jest.fn(async (sql, params) => {
      ejecutado.push({ sql, params });
      if (/GROUP BY rol/.test(sql)) return { rows: filas };
      return { rows: [] };
    });
  };
  beforeEach(() => {
    jest.clearAllMocks();
    empresaRepo.obtener.mockResolvedValue({ dominios_correo: ['tipti.market'], frecuencia_evaluacion: 'trimestral' });
    empresaRepo.actualizar.mockImplementation(async (c) => ({ frecuencia_evaluacion: 'trimestral', ...c }));
    cuentasFuera([]);
  });

  test('RECHAZA una lista que excluye el dominio del propio superadmin, con mensaje claro', async () => {
    let err;
    try { await empresa.actualizarDominios(['otraempresa.com'], SUPER); } catch (e) { err = e; }
    expect(err.status).toBe(400);
    expect(err.message).toMatch(/dejaría fuera tu propia cuenta/);
    expect(err.message).toMatch(/tipti\.market/);         // dice qué dominio añadir
    expect(err.detalle).toEqual({ dominio_requerido: 'tipti.market' });
    // Y no guardó nada ni dejó bitácora.
    expect(empresaRepo.actualizar).not.toHaveBeenCalled();
    expect(ejecutado.some((e) => /INSERT INTO bitacora/.test(e.sql))).toBe(false);
  });

  test('acepta varios dominios si uno es el suyo, y los guarda normalizados', async () => {
    const r = await empresa.actualizarDominios(['Tipti.Market', '@tipti.ec'], SUPER);
    expect(empresaRepo.actualizar).toHaveBeenCalledWith(
      { dominios_correo: ['tipti.market', 'tipti.ec'] }, SUPER.correo);
    expect(r.dominios_correo).toEqual(['tipti.market', 'tipti.ec']);
    expect(r.advertencia).toBeNull();
  });

  test('AVISA, sin bloquear, cuántas cuentas activas quedan fuera y de qué rol', async () => {
    cuentasFuera([{ rol: 'administrador', total: 2 }, { rol: 'evaluador', total: 5 }]);
    const r = await empresa.actualizarDominios(['tipti.market'], SUPER);
    expect(empresaRepo.actualizar).toHaveBeenCalled();        // se guardó igual
    expect(r.advertencia).toMatch(/7 cuenta\(s\) activa\(s\)/);
    expect(r.advertencia).toMatch(/2 administrador, 5 evaluador/);
  });

  test('el conteo usa coincidencia exacta del dominio, como el login', async () => {
    await empresa.actualizarDominios(['tipti.market'], SUPER);
    const consulta = ejecutado.find((e) => /GROUP BY rol/.test(e.sql));
    expect(consulta.sql).toMatch(/substring\(correo from '@\(\[\^@\]\*\)\$'\)/);
    expect(consulta.params).toEqual([['tipti.market']]);
  });

  test('deja en la bitácora la lista anterior, la nueva y cuántas cuentas quedaron fuera', async () => {
    cuentasFuera([{ rol: 'lectura', total: 1 }]);
    await empresa.actualizarDominios(['tipti.market', 'tipti.ec'], SUPER);
    const b = ejecutado.find((e) => /INSERT INTO bitacora/.test(e.sql));
    expect(b.sql).toContain("'editar_dominios'");
    expect(b.params[0]).toBe(SUPER.correo);
    expect(JSON.parse(b.params[1])).toEqual({
      anteriores: ['tipti.market'], nuevos: ['tipti.market', 'tipti.ec'], cuentas_fuera: 1 });
  });

  test.each([
    [[], /al menos un dominio/],
    [['   ', ''], /al menos un dominio/],
    [['tipti.market', 'no válido'], /no válido/],
    ['tipti.market', /lista/],
  ])('rechaza %p', async (entrada, mensaje) => {
    await expect(empresa.actualizarDominios(entrada, SUPER)).rejects.toThrow(mensaje);
    expect(empresaRepo.actualizar).not.toHaveBeenCalled();
  });
});

// ----------------------------------------------------------------------------
describe('la marca ya no acepta dominios', () => {
  test('mandar dominios a PUT /config-empresa es un error que dice dónde van', async () => {
    await expect(empresa.actualizar({ dominios_correo: ['x.com'] }, SUPER.correo))
      .rejects.toThrow(/config-empresa\/dominios/);
    await expect(empresa.actualizar({ dominio_correo: 'x.com' }, SUPER.correo))
      .rejects.toThrow(/config-empresa\/dominios/);
  });
});
