// ============================================================================
// Configuración del ciclo (PUT /config-empresa/frecuencia, 'ciclo.configurar'):
// frecuencia y días para activar un período. Cada campo se valida y deja su
// propia entrada en bitácora; el «año en curso» es el de la zona de la empresa.
// ============================================================================
jest.mock('../src/repositories/empresa.repo');
jest.mock('../src/config/db');
jest.mock('../src/config/zona', () => ({ ZONA_HORARIA: 'America/Guayaquil', hoy: jest.fn() }));

const empresaRepo = require('../src/repositories/empresa.repo');
const db = require('../src/config/db');
const zona = require('../src/config/zona');
const empresa = require('../src/services/empresa.service');

const ACTUAL = { frecuencia_evaluacion: 'trimestral', dias_activacion_periodo: 30 };
const errorDe = async (promesa) => { try { await promesa; } catch (e) { return e; } return null; };
const bitacora = () => db.query.mock.calls
  .filter(([sql]) => /INSERT INTO bitacora/.test(sql))
  .map(([sql, params]) => ({ accion: sql.match(/'([a-z_]+)'/)[1], detalle: JSON.parse(params[1]) }));

beforeEach(() => {
  jest.clearAllMocks();
  zona.hoy.mockReturnValue('2026-10-28');
  empresaRepo.obtener.mockResolvedValue(ACTUAL);
  empresaRepo.actualizar.mockImplementation(async (cambios) => ({ ...ACTUAL, ...cambios }));
  db.query = jest.fn(async () => ({ rows: [] }));
  // La transacción delega en db.query: así las aserciones ven sus sentencias.
  // Fuera de la transacción no debe ejecutarse nada (VA-02).
  db.tx = jest.fn(async (fn) => fn(CLIENT));
});
const CLIENT = { query: (...a) => db.query(...a) };

describe('atomicidad (VA-02)', () => {
  test('lee con FOR UPDATE y actualiza y audita con el client de la transacción', async () => {
    await empresa.actualizarCiclo({ dias_activacion_periodo: 20 }, 'admin@x');
    expect(db.tx).toHaveBeenCalledTimes(1);
    expect(empresaRepo.obtener).toHaveBeenCalledWith(CLIENT, { bloqueo: 'FOR UPDATE' });
    expect(empresaRepo.actualizar).toHaveBeenCalledWith({ dias_activacion_periodo: 20 }, 'admin@x', CLIENT);
  });

  test('si la bitácora falla, el error sale de la transacción (que la revierte)', async () => {
    db.query = jest.fn(async (sql) => {
      if (/INSERT INTO bitacora/.test(sql)) throw new Error('fallo simulado bitacora');
      return { rows: [] };
    });
    await expect(empresa.actualizarCiclo({ dias_activacion_periodo: 0 }, 'admin@x'))
      .rejects.toThrow('fallo simulado bitacora');
    expect(empresaRepo.actualizar.mock.calls[0][2]).toBe(CLIENT);
  });

  test('sin fila de configuración: 404 antes de actualizar', async () => {
    empresaRepo.obtener.mockResolvedValue(null);
    const err = await errorDe(empresa.actualizarCiclo({ dias_activacion_periodo: 20 }, 'admin@x'));
    expect(err.status).toBe(404);
    expect(empresaRepo.actualizar).not.toHaveBeenCalled();
  });
});

describe('dias_activacion_periodo', () => {
  test.each([0, 45, 366, '15'])('acepta %p', async (dias) => {
    const r = await empresa.actualizarCiclo({ dias_activacion_periodo: dias }, 'admin@x');
    expect(empresaRepo.actualizar).toHaveBeenCalledWith({ dias_activacion_periodo: Number(dias) }, 'admin@x', CLIENT);
    expect(r.dias_activacion_periodo).toBe(Number(dias));
    expect(bitacora()).toEqual([{ accion: 'editar_dias_activacion_periodo',
                                  detalle: { anterior: 30, nuevo: Number(dias) } }]);
  });

  test.each([-1, 367, 2.5, 'treinta', null, ''])('rechaza %p con 400 sin guardar', async (dias) => {
    const err = await errorDe(empresa.actualizarCiclo({ dias_activacion_periodo: dias }, 'admin@x'));
    expect(err.status).toBe(400);
    expect(empresaRepo.actualizar).not.toHaveBeenCalled();
  });
});

describe('frecuencia: solo trimestral (2026-11-09)', () => {
  test.each(['mensual', 'semestral', 'anual', 'cuatrimestral', 'bimensual'])(
    "'%s' existe en el sistema pero no se puede configurar: 400 sin tocar nada", async (f) => {
      const err = await errorDe(empresa.actualizarCiclo({ frecuencia_evaluacion: f }, 'admin@x'));
      expect(err.status).toBe(400);
      expect(err.message).toMatch(/solo trimestralmente/);
      expect(db.tx).not.toHaveBeenCalled();
      expect(empresaRepo.actualizar).not.toHaveBeenCalled();
    });

  test('frecuencia inexistente: 400', async () => {
    const err = await errorDe(empresa.actualizarCiclo({ frecuencia_evaluacion: 'quincenal' }, 'admin@x'));
    expect(err.status).toBe(400);
    expect(err.message).toMatch(/única admitida es 'trimestral'/);
  });

  test('trimestral sobre una base trimestral: se acepta y se audita', async () => {
    await empresa.actualizarCiclo({ frecuencia_evaluacion: 'trimestral' }, 'admin@x');
    expect(empresaRepo.actualizar).toHaveBeenCalledWith({ frecuencia_evaluacion: 'trimestral' }, 'admin@x', CLIENT);
    expect(bitacora().map((b) => b.accion)).toEqual(['editar_frecuencia_evaluacion']);
  });

  test('volver a trimestral desde otra frecuencia con períodos en el año en curso (de Guayaquil): 409', async () => {
    empresaRepo.obtener.mockResolvedValue({ ...ACTUAL, frecuencia_evaluacion: 'mensual' });
    db.query = jest.fn(async () => ({ rows: [{ 1: 1 }] }));
    const err = await errorDe(empresa.actualizarCiclo({ frecuencia_evaluacion: 'trimestral' }, 'admin@x'));
    expect(err.status).toBe(409);
    expect(db.query.mock.calls[0][1]).toEqual([2026]);
  });

  test('el 31/12 a las 20:00 de Guayaquil (ya 2027 en UTC) sigue siendo 2026', async () => {
    empresaRepo.obtener.mockResolvedValue({ ...ACTUAL, frecuencia_evaluacion: 'mensual' });
    zona.hoy.mockReturnValue('2026-12-31');
    await empresa.actualizarCiclo({ frecuencia_evaluacion: 'trimestral' }, 'admin@x');
    expect(db.query.mock.calls[0][1]).toEqual([2026]);
  });

  test('frecuencia y días a la vez: un solo UPDATE y dos entradas de bitácora', async () => {
    await empresa.actualizarCiclo({ frecuencia_evaluacion: 'trimestral', dias_activacion_periodo: 20 }, 'admin@x');
    expect(empresaRepo.actualizar).toHaveBeenCalledTimes(1);
    expect(bitacora().map((b) => b.accion))
      .toEqual(['editar_frecuencia_evaluacion', 'editar_dias_activacion_periodo']);
  });
});

test('sin ningún campo: 400', async () => {
  const err = await errorDe(empresa.actualizarCiclo({}, 'admin@x'));
  expect(err.status).toBe(400);
});
