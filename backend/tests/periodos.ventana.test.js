// ============================================================================
// Regla de negocio (2026-10-29): un período solo se activa hasta su inicio +
// config_empresa.dias_activacion_periodo (30 por defecto), con «hoy» en la
// zona de la empresa (America/Guayaquil). Quien se incorpora después del plazo
// entra en el período siguiente.
//
//   * ventanaActivacion() es la única fuente de la regla (pura).
//   * crear: deriva las fechas y rechaza un período que ya nacería vencido.
//   * activar: rechaza la ventana vencida, también si el período ya está
//     activo (volver a activarlo generaría evaluaciones fuera de plazo).
//   * reabrir: NO la mira — no genera evaluaciones.
//   * listar: expone activable_hasta / activable para la interfaz.
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/repositories/config.repo');
jest.mock('../src/repositories/empresa.repo');
jest.mock('../src/repositories/colaboradores.repo', () => ({ SUJETO_EVALUACION: 'TRUE', condicionEvaluadorValido: () => 'TRUE',
  bloquearSujetos: (c) => c.query('SELECT pg_advisory_xact_lock(173026, 1)') }));
jest.mock('../src/config/zona', () => ({ ZONA_HORARIA: 'America/Guayaquil', hoy: jest.fn() }));

const db = require('../src/config/db');
const zona = require('../src/config/zona');
const empresaRepo = require('../src/repositories/empresa.repo');
const periodos = require('../src/services/periodos.service');
const { fechaInicioPeriodo, fechaFinPeriodo, sumarDias, ventanaActivacion, fechaLegible,
        PERIODOS_POR_ANIO } = require('../src/utils/periodo.util');

const Q4_2026 = { anio: 2026, numero_periodo: 4, periodos_por_anio: 4 };

describe('ventanaActivacion — la regla pura', () => {
  test('límite exacto: el día 30 aún se puede; el 31 ya no', () => {
    // 2026-Q4 empieza el 01/10/2026; 30 días después es el 31/10/2026.
    expect(ventanaActivacion(Q4_2026, 30, '2026-10-31')).toEqual(
      { inicio: '2026-10-01', hasta: '2026-10-31', activable: true });
    expect(ventanaActivacion(Q4_2026, 30, '2026-11-01').activable).toBe(false);
  });

  test('un período futuro siempre se puede activar', () => {
    expect(ventanaActivacion({ anio: 2027, numero_periodo: 1, periodos_por_anio: 4 }, 30, '2026-10-28')
      .activable).toBe(true);
    expect(ventanaActivacion(Q4_2026, 30, '2026-09-01').activable).toBe(true);
  });

  test('un período del pasado lejano no', () => {
    expect(ventanaActivacion({ anio: 2020, numero_periodo: 1, periodos_por_anio: 4 }, 30, '2026-10-28')
      .activable).toBe(false);
  });

  test('sin días configurados usa 30; con 0 solo el mismo día de inicio', () => {
    expect(ventanaActivacion(Q4_2026, undefined, '2026-10-31').hasta).toBe('2026-10-31');
    expect(ventanaActivacion(Q4_2026, null, '2026-10-31').hasta).toBe('2026-10-31');
    expect(ventanaActivacion(Q4_2026, 0, '2026-10-01')).toMatchObject({ hasta: '2026-10-01', activable: true });
    expect(ventanaActivacion(Q4_2026, 0, '2026-10-02').activable).toBe(false);
  });

  test('las comparaciones son de calendario, no de texto mal ordenado', () => {
    // 30 días desde el 1 de diciembre cruzan el año.
    const dic = { anio: 2026, numero_periodo: 12, periodos_por_anio: 12 };
    expect(ventanaActivacion(dic, 30, '2026-12-31')).toMatchObject({ hasta: '2026-12-31', activable: true });
    expect(ventanaActivacion(dic, 31, '2027-01-01')).toMatchObject({ hasta: '2027-01-01', activable: true });
    expect(ventanaActivacion(dic, 30, '2027-01-01').activable).toBe(false);
  });
});

describe('fechas derivadas para cada frecuencia', () => {
  const casos = [
    // frecuencia, número, inicio, fin
    ['anual', 1, '2026-01-01', '2026-12-31'],
    ['semestral', 2, '2026-07-01', '2026-12-31'],
    ['cuatrimestral', 2, '2026-05-01', '2026-08-31'],
    ['trimestral', 1, '2026-01-01', '2026-03-31'],
    ['trimestral', 4, '2026-10-01', '2026-12-31'],
    ['bimensual', 1, '2026-01-01', '2026-02-28'],
    ['mensual', 2, '2026-02-01', '2026-02-28'],
    ['mensual', 12, '2026-12-01', '2026-12-31'],
  ];
  test.each(casos)('%s %i: %s a %s', (frecuencia, n, inicio, fin) => {
    const porAnio = PERIODOS_POR_ANIO[frecuencia];
    expect(fechaInicioPeriodo(2026, n, porAnio)).toBe(inicio);
    expect(fechaFinPeriodo(2026, n, porAnio)).toBe(fin);
  });

  test('febrero bisiesto', () => {
    expect(fechaFinPeriodo(2028, 2, 12)).toBe('2028-02-29');
    expect(fechaFinPeriodo(2028, 1, 6)).toBe('2028-02-29');
  });

  test('el mismo día de calendario da ventanas distintas según la cadencia', () => {
    // 15/03/2026: el período mensual 3 (inicio 01/03) está en plazo; el
    // trimestral 1 (inicio 01/01) y el anual ya no.
    expect(ventanaActivacion({ anio: 2026, numero_periodo: 3, periodos_por_anio: 12 }, 30, '2026-03-15')
      .activable).toBe(true);
    expect(ventanaActivacion({ anio: 2026, numero_periodo: 1, periodos_por_anio: 4 }, 30, '2026-03-15')
      .activable).toBe(false);
    expect(ventanaActivacion({ anio: 2026, numero_periodo: 1, periodos_por_anio: 1 }, 30, '2026-03-15')
      .activable).toBe(false);
  });

  test('una frecuencia que no divide el año es un error, no una fecha inventada', () => {
    expect(() => fechaInicioPeriodo(2026, 1, 5)).toThrow(/periodos_por_anio inválido/);
    expect(() => fechaInicioPeriodo(2026, 1, undefined)).toThrow(/periodos_por_anio inválido/);
  });

  test('sumarDias y fechaLegible', () => {
    expect(sumarDias('2026-01-31', 30)).toBe('2026-03-02');
    expect(fechaLegible('2026-10-31')).toBe('31/10/2026');
  });
});

describe('zona.hoy — el día es el de Guayaquil, no el del servidor', () => {
  const { hoy, ZONA_HORARIA } = jest.requireActual('../src/config/zona');

  test('la zona es America/Guayaquil (UTC−5, sin horario de verano)', () => {
    expect(ZONA_HORARIA).toBe('America/Guayaquil');
  });

  test('cerca de medianoche: 04:59 UTC del 1 de noviembre aún es 31 de octubre', () => {
    expect(hoy(new Date('2026-11-01T04:59:59Z'))).toBe('2026-10-31');
    expect(hoy(new Date('2026-11-01T05:00:00Z'))).toBe('2026-11-01');
  });

  test('no depende de la TZ del proceso', () => {
    const previa = process.env.TZ;
    try {
      for (const tz of ['UTC', 'Asia/Tokyo', 'Pacific/Kiritimati', 'America/Los_Angeles']) {
        process.env.TZ = tz;
        expect(hoy(new Date('2026-11-01T04:59:59Z'))).toBe('2026-10-31');
      }
    } finally {
      if (previa === undefined) delete process.env.TZ; else process.env.TZ = previa;
    }
  });
});

// --- servicio --------------------------------------------------------------
function conPeriodo(periodo) {
  const ejecutado = [];
  const client = {
    ejecutado,
    query: jest.fn(async (sql, params) => {
      ejecutado.push({ sql, params });
      if (/FROM config_periodo WHERE id/.test(sql)) return { rows: periodo ? [periodo] : [] };
      return { rows: [], rowCount: 0 };
    }),
  };
  db.tx = jest.fn(async (fn) => fn(client));
  return client;
}
const sqlDe = (c) => c.ejecutado.map((e) => e.sql).join('\n');
const errorDe = async (promesa) => { try { await promesa; } catch (e) { return e; } return null; };

const PERIODO_Q4 = { id: 9, anio: 2026, numero_periodo: 4, frecuencia: 'trimestral',
                     periodos_por_anio: 4, estado: 'configuracion', cerrado_en: null,
                     mensaje_lanzamiento: null };

beforeEach(() => {
  jest.clearAllMocks();
  empresaRepo.obtener.mockResolvedValue({ frecuencia_evaluacion: 'trimestral', dias_activacion_periodo: 30 });
});

describe('activar', () => {
  test('el día 30 activa', async () => {
    zona.hoy.mockReturnValue('2026-10-31');
    const client = conPeriodo(PERIODO_Q4);
    await periodos.activar(9, 'admin@x');
    expect(sqlDe(client)).toMatch(/SET estado='activo'/);
  });

  test('el día 31: 409 con el mensaje de la regla y sin tocar nada', async () => {
    zona.hoy.mockReturnValue('2026-11-01');
    const client = conPeriodo(PERIODO_Q4);
    const err = await errorDe(periodos.activar(9, 'admin@x'));
    expect(err.status).toBe(409);
    expect(err.message).toBe('El período 2026-Q4 solo podía activarse hasta el 31/10/2026.');
    expect(err.detalle).toBeNull();
    expect(sqlDe(client)).not.toMatch(/^\s*(UPDATE|INSERT)/m);
  });

  test('un período YA activo con la ventana vencida tampoco se reactiva', async () => {
    zona.hoy.mockReturnValue('2026-12-15');
    const client = conPeriodo({ ...PERIODO_Q4, estado: 'activo' });
    const err = await errorDe(periodos.activar(9, 'admin@x'));
    expect(err.status).toBe(409);
    expect(sqlDe(client)).not.toMatch(/INSERT INTO evaluaciones/);
  });

  test('los días configurados mandan (y se leen vigentes, no de un snapshot)', async () => {
    empresaRepo.obtener.mockResolvedValue({ frecuencia_evaluacion: 'trimestral', dias_activacion_periodo: 45 });
    zona.hoy.mockReturnValue('2026-11-15');
    conPeriodo(PERIODO_Q4);
    await expect(periodos.activar(9, 'admin@x')).resolves.toBeDefined();
    zona.hoy.mockReturnValue('2026-11-16');
    const err = await errorDe(periodos.activar(9, 'admin@x'));
    expect(err.message).toBe('El período 2026-Q4 solo podía activarse hasta el 15/11/2026.');
  });

  test('lee los días con el client de SU transacción y FOR SHARE, sin pedir otra conexión (VA-01)', async () => {
    zona.hoy.mockReturnValue('2026-10-20');
    db.query = jest.fn(async () => { throw new Error('otra conexión del pool con la transacción abierta'); });
    const client = conPeriodo(PERIODO_Q4);
    await periodos.activar(9, 'admin@x');
    expect(empresaRepo.obtener).toHaveBeenCalledWith(client, { bloqueo: 'FOR SHARE' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('la cadencia es la SNAPSHOTEADA del período, no la vigente', async () => {
    // La empresa pasó a mensual, pero 2026-Q4 nació trimestral: su inicio es
    // el 01/10, no el 01/04 que daría «período 4 de 12».
    empresaRepo.obtener.mockResolvedValue({ frecuencia_evaluacion: 'mensual', dias_activacion_periodo: 30 });
    zona.hoy.mockReturnValue('2026-10-20');
    conPeriodo(PERIODO_Q4);
    await expect(periodos.activar(9, 'admin@x')).resolves.toBeDefined();
  });

  test('un período cerrado sigue diciendo que está cerrado (no que venció)', async () => {
    zona.hoy.mockReturnValue('2027-06-01');
    conPeriodo({ ...PERIODO_Q4, estado: 'cerrado' });
    const err = await errorDe(periodos.activar(9, 'admin@x'));
    expect(err.message).toBe('El período ya está cerrado');
  });
});

describe('reabrir — no lo limita la ventana', () => {
  test('un período cerrado con la ventana vencida se reabre', async () => {
    zona.hoy.mockReturnValue('2027-06-01');
    const client = conPeriodo({ ...PERIODO_Q4, estado: 'cerrado', cerrado_en: '2027-01-05T00:00:00Z' });
    const r = await periodos.reabrir(9, 'Reclamo formal aceptado por RRHH', 'admin@x');
    expect(r).toMatchObject({ estado: 'activo', etiqueta: '2026-Q4' });
    expect(sqlDe(client)).toMatch(/SET estado='activo', cerrado_en=NULL/);
    // Ni consulta la ventana.
    expect(zona.hoy).not.toHaveBeenCalled();
  });
});

describe('crear', () => {
  beforeEach(() => {
    db.query = jest.fn(async (sql, params) =>
      (/INSERT INTO config_periodo/.test(sql)
        ? { rows: [{ id: 20, anio: params[0], numero_periodo: params[1], frecuencia: params[2],
                     periodos_por_anio: params[3], fecha_inicio: params[4], fecha_fin: params[5] }] }
        : { rows: [] }));
  });
  const insertDe = () => db.query.mock.calls.find(([sql]) => /INSERT INTO config_periodo/.test(sql));

  test('deriva las fechas e ignora las que mande el cliente', async () => {
    zona.hoy.mockReturnValue('2026-10-28');
    await periodos.crear({ anio: 2027, numero_periodo: 1,
                           fecha_inicio: '2020-05-05', fecha_fin: '2030-01-01' }, 'admin@x');
    const [, params] = insertDe();
    expect(params.slice(0, 6)).toEqual([2027, 1, 'trimestral', 4, '2027-01-01', '2027-03-31']);
  });

  test('un período en plazo se crea', async () => {
    zona.hoy.mockReturnValue('2026-10-31');
    await expect(periodos.crear({ anio: 2026, numero_periodo: 4 }, 'admin@x'))
      .resolves.toMatchObject({ etiqueta: '2026-Q4', fecha_inicio: '2026-10-01', fecha_fin: '2026-12-31' });
  });

  test('un período que nacería vencido: 409 con el mismo mensaje, y no se inserta', async () => {
    zona.hoy.mockReturnValue('2026-11-01');
    const err = await errorDe(periodos.crear({ anio: 2026, numero_periodo: 4 }, 'admin@x'));
    expect(err.status).toBe(409);
    expect(err.message).toBe('El período 2026-Q4 solo podía activarse hasta el 31/10/2026.');
    expect(insertDe()).toBeUndefined();
  });

  test('año fuera de rango o no entero: 400, nunca un 500', async () => {
    zona.hoy.mockReturnValue('2026-10-28');
    for (const anio of [1999, 2101, 2026.5, 'abc']) {
      const err = await errorDe(periodos.crear({ anio, numero_periodo: 1 }, 'admin@x'));
      expect(err.status).toBe(400);
    }
    const err = await errorDe(periodos.crear({ anio: 2027, numero_periodo: 1.5 }, 'admin@x'));
    expect(err.status).toBe(400);
  });
});

describe('listar', () => {
  test('cada período lleva su ventana', async () => {
    zona.hoy.mockReturnValue('2026-11-01');
    db.query = jest.fn(async () => ({ rows: [
      { ...PERIODO_Q4, evaluaciones: 0, listas: 0 },
      { ...PERIODO_Q4, id: 10, anio: 2027, numero_periodo: 1, evaluaciones: 0, listas: 0 },
    ] }));
    const r = await periodos.listar();
    expect(r.map((p) => [p.etiqueta, p.activable_hasta, p.activable])).toEqual([
      ['2026-Q4', '2026-10-31', false],
      ['2027-Q1', '2027-01-31', true],
    ]);
  });
});
