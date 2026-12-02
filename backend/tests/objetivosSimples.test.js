// ============================================================================
// Objetivos simplificados, fase B (plan docs/revisiones/2026-10-30-objetivos-
// simples-plan.md): umbrales automáticos al guardar, precarga al activar y
// porcentajes en la configuración del ciclo. Solo se simula la base: el motor,
// la validación y el cálculo de umbrales corren de verdad.
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/repositories/config.repo', () => ({
  ...jest.requireActual('../src/repositories/config.repo'),
  seccionesVigentes: jest.fn(async () => [{ seccion: 'objetivos', aplica: true, peso: '100' }]),
}));

const db = require('../src/config/db');
const evaluaciones = require('../src/services/evaluaciones.service');
const periodos = require('../src/services/periodos.service');

const EVALUADOR = { rol: 'evaluador', correo: 'eva@x', cedula: 'E1' };
const falla = async (p) => { try { await p; } catch (e) { return e; } return null; };

// ----------------------------------------------------------------------------
describe('guardarObjetivos: umbrales automáticos con los porcentajes de la evaluación', () => {
  const EV = { id: 10, periodo_id: 7, estado: 'en_progreso', cedula_evaluador_actual: 'E1',
    usa_objetivos: true, usa_competencias: false, peso_objetivos: 100, peso_competencias: 0,
    cerrada_en: null, correcciones: 0, pct_minimo_meta: '90.00', pct_supera_meta: '110.00',
    objetivos_confirmados_en: null };
  function conEvaluacion() {
    const ejecutado = [];
    const client = { query: jest.fn(async (sql, params) => {
      ejecutado.push({ sql, params });
      if (/SELECT periodo_id FROM evaluaciones/.test(sql)) return { rows: [{ periodo_id: 7 }] };
      if (/SELECT estado, fase FROM config_periodo/.test(sql)) return { rows: [{ estado: 'activo', fase: 'definicion_objetivos' }] };
      if (/SELECT \* FROM evaluaciones WHERE id/.test(sql)) return { rows: [EV] };
      return { rows: [], rowCount: 0 };
    }) };
    db.tx = jest.fn(async (fn) => fn(client));
    return ejecutado;
  }
  const insertados = (ej) => ej.filter((x) => /INSERT INTO detalle_objetivos/.test(x.sql)).map((x) => ({
    minimo: x.params[4], meta: x.params[5], supera: x.params[6], modo: x.params[10] }));
  const obj = (extra) => ({ objetivo: 'Ventas', sentido: 'directa', peso_objetivo: 100, cumplimiento_meta: 100, ...extra });

  test('automático: se recalculan con los % GUARDADOS en la evaluación (90/110), ignorando lo que mande el cliente', async () => {
    const ej = conEvaluacion();
    await evaluaciones.guardarObjetivos(10, { objetivos: [
      obj({ umbrales_modo: 'auto', peso_objetivo: 50, cumplimiento_minimo: 1, cumplimiento_supera: 999 }),
      obj({ umbrales_modo: 'auto', peso_objetivo: 50, sentido: 'indirecta', cumplimiento_meta: 99 }),
    ] }, EVALUADOR);
    expect(insertados(ej)).toEqual([
      { minimo: 90, meta: 100, supera: 110, modo: 'auto' },
      { minimo: 110, meta: 99, supera: 90, modo: 'auto' },   // recíproco: 99/0,9 = 110; 99/1,1 = 90
    ]);
  });

  test('manual (y sin modo, que es manual): se guardan los del evaluador tal cual', async () => {
    const ej = conEvaluacion();
    await evaluaciones.guardarObjetivos(10, { objetivos: [
      obj({ umbrales_modo: 'manual', cumplimiento_minimo: 70, cumplimiento_supera: 150 }),
    ] }, EVALUADOR);
    expect(insertados(ej)).toEqual([{ minimo: 70, meta: 100, supera: 150, modo: 'manual' }]);
    const ej2 = conEvaluacion();
    await evaluaciones.guardarObjetivos(10, { objetivos: [obj({ cumplimiento_minimo: 70, cumplimiento_supera: 150 })] }, EVALUADOR);
    expect(insertados(ej2)[0].modo).toBe('manual');
  });

  test('automático con meta 0 o negativa: 400 con el objetivo y el campo, y no se escribe nada', async () => {
    for (const meta of [0, -10]) {
      const ej = conEvaluacion();
      const e = await falla(evaluaciones.guardarObjetivos(10, { objetivos: [obj({ umbrales_modo: 'auto', cumplimiento_meta: meta })] }, EVALUADOR));
      expect(e.status).toBe(400);
      expect(e.message).toMatch(/Objetivo 1, campo cumplimiento_meta: Con meta 0 o negativa/);
      expect(e.detalle).toMatchObject({ objetivo: 1, campo: 'cumplimiento_meta', motivo: 'meta_no_positiva' });
      expect(ej.some((x) => /INSERT INTO detalle_objetivos|DELETE FROM detalle_objetivos/.test(x.sql))).toBe(false);
    }
  });

  test('automático sin meta (borrador): umbrales vacíos', async () => {
    const ej = conEvaluacion();
    await evaluaciones.guardarObjetivos(10, { objetivos: [obj({ umbrales_modo: 'auto', cumplimiento_meta: null })] }, EVALUADOR);
    expect(insertados(ej)).toEqual([{ minimo: null, meta: null, supera: null, modo: 'auto' }]);
  });

  test('un modo desconocido es 400', async () => {
    conEvaluacion();
    const e = await falla(evaluaciones.guardarObjetivos(10, { objetivos: [obj({ umbrales_modo: 'magia' })] }, EVALUADOR));
    expect(e.status).toBe(400);
    expect(e.message).toMatch(/umbrales_modo/);
  });
});

// ----------------------------------------------------------------------------
// OS-01 (revisión 2026-10-31): con una base que SÍ devuelve lo insertado
// (como PostgreSQL, NUMERIC como texto), el recálculo y marcar lista ven los
// umbrales calculados. Antes la validación de las filas guardadas los ponía a
// NULL: sin puntaje y sin poder cerrar.
describe('OS-01: guardar en automático -> leer -> recalcular -> marcar lista', () => {
  const EV_BASE = { id: 10, periodo_id: 7, estado: 'en_progreso', cedula_evaluador_actual: 'E1',
    usa_objetivos: true, usa_competencias: false, peso_objetivos: 100, peso_competencias: 0,
    cerrada_en: null, correcciones: 0, observaciones: null, pct_minimo_meta: '90.00', pct_supera_meta: '110.00',
    objetivos_confirmados_en: null };
  const texto = (v) => (v === null || v === undefined ? null : String(v));
  function conBase() {
    const filas = [];
    const ej = [];
    const EV = { ...EV_BASE };
    const client = { query: jest.fn(async (sql, p) => {
      ej.push({ sql, params: p });
      if (/SELECT periodo_id FROM evaluaciones/.test(sql)) return { rows: [{ periodo_id: 7 }] };
      if (/SELECT estado, fase FROM config_periodo/.test(sql)) return { rows: [{ estado: 'activo', fase: 'evaluacion' }] };
      if (/SELECT \* FROM evaluaciones WHERE id/.test(sql)) return { rows: [{ ...EV }] };
      if (/SET objetivos_confirmados_en=now\(\)/.test(sql)) {
        EV.objetivos_confirmados_en = '2026-11-07T00:00:00Z';
        return { rows: [{ objetivos_confirmados_en: EV.objetivos_confirmados_en, objetivos_confirmados_por: p[1] }] };
      }
      if (/SELECT id FROM detalle_objetivos/.test(sql)) return { rows: filas.map((f) => ({ id: f.id })) };
      if (/DELETE FROM detalle_objetivos/.test(sql)) return { rows: [] };
      if (/INSERT INTO detalle_objetivos/.test(sql)) {
        filas.push({ id: filas.length + 1, orden: p[1], objetivo: p[2], palanca: p[3], cumplimiento_minimo: texto(p[4]),
          cumplimiento_meta: texto(p[5]), cumplimiento_supera: texto(p[6]), unidad: p[7], sentido: p[8],
          peso_objetivo: texto(p[9]), resultado_alcanzado: null, puntaje: null,
          puntaje_ponderado: null, comentario: null, umbrales_modo: p[10] });
        return { rows: [] };
      }
      if (/SET resultado_alcanzado=/.test(sql)) {
        filas.find((x) => x.orden === p[1]).resultado_alcanzado = texto(p[2]);
        return { rows: [], rowCount: 1 };
      }
      if (/SELECT \* FROM detalle_objetivos/.test(sql)) return { rows: filas.map((f) => ({ ...f })) };
      if (/UPDATE detalle_objetivos SET puntaje=/.test(sql)) {
        const f = filas.find((x) => x.orden === p[3]); f.puntaje = texto(p[1]); f.puntaje_ponderado = texto(p[2]);
        return { rows: [] };
      }
      if (/SET estado='lista'/.test(sql)) return { rows: [{ fecha_lista: new Date() }] };
      return { rows: [], rowCount: 0 };
    }) };
    db.tx = jest.fn(async (fn) => fn(client));
    return { filas, ej };
  }
  const OBJ = { objetivo: 'Ventas', sentido: 'directa', peso_objetivo: 100, cumplimiento_meta: 100,
    umbrales_modo: 'auto' };
  const definirYConfirmar = async () => {
    await evaluaciones.guardarObjetivos(10, { objetivos: [OBJ] }, EVALUADOR);
    await evaluaciones.confirmarObjetivos(10, EVALUADOR);
    return evaluaciones.guardarParcial(10, { objetivos: [{ orden: 1, resultado_alcanzado: 100 }] }, EVALUADOR);
  };

  test('el recálculo conserva los umbrales calculados y puntúa; marcar lista lo acepta', async () => {
    const { filas, ej } = conBase();
    const r = await definirYConfirmar();
    expect(filas[0]).toMatchObject({ cumplimiento_minimo: '90', cumplimiento_supera: '110', umbrales_modo: 'auto', puntaje: '3' });
    expect(r.puntaje_objetivos).toBe(3);
    expect(r.objetivos[0]).toMatchObject({ cumplimiento_minimo: 90, cumplimiento_supera: 110 });
    // El UPDATE del recálculo lleva el puntaje, no NULL.
    const upd = ej.filter((x) => /UPDATE detalle_objetivos SET puntaje=/.test(x.sql)).at(-1);
    expect(upd.params[1]).toBe(3);
    const lista = await evaluaciones.marcarLista(10, EVALUADOR);
    expect(lista.estado).toBe('lista');
  });

  test('editar solo las observaciones no toca los umbrales automáticos ya guardados', async () => {
    const { filas } = conBase();
    await definirYConfirmar();
    const r = await evaluaciones.guardarParcial(10, { observaciones: 'nota' }, EVALUADOR);
    expect(filas[0]).toMatchObject({ cumplimiento_minimo: '90', cumplimiento_supera: '110', puntaje: '3' });
    expect(r.puntaje_objetivos).toBe(3);
  });
});

describe('OS-02: en automático, el mínimo y el supera del cliente ni se validan', () => {
  const v = require('../src/utils/evaluacionValidacion.util');
  const base = { objetivo: 'Ventas', sentido: 'directa', peso_objetivo: 100, cumplimiento_meta: 100, umbrales_modo: 'auto' };
  test.each([['basura'], [1e20], [true], [-5], [NaN]])('mínimo y supera %p se ignoran (entrada)', (valor) => {
    const n = v.objetivo({ ...base, cumplimiento_minimo: valor, cumplimiento_supera: valor });
    expect([n.cumplimiento_minimo, n.cumplimiento_supera]).toEqual([null, null]);
  });
  test('en manual siguen validándose', () => {
    expect(() => v.objetivo({ ...base, umbrales_modo: 'manual', cumplimiento_minimo: 'basura' })).toThrow(/cumplimiento_minimo/);
  });
  test('una fila guardada en automático (almacenado) conserva sus umbrales y se valida', () => {
    const n = v.objetivo({ ...base, cumplimiento_minimo: '90.00', cumplimiento_supera: '110.00' }, true);
    expect([n.cumplimiento_minimo, n.cumplimiento_supera]).toEqual([90, 110]);
    expect(() => v.objetivo({ ...base, cumplimiento_minimo: '120.00', cumplimiento_supera: '110.00' }, true)).toThrow(/orden/);
  });
});

// ----------------------------------------------------------------------------
describe('activar: copia los porcentajes vigentes y precarga los objetivos anteriores', () => {
  const PERIODO = { id: 7, anio: 2026, numero_periodo: 4, frecuencia: 'trimestral', periodos_por_anio: 4, estado: 'configuracion' };
  const EMPRESA = { dias_activacion_periodo: 366, pct_minimo_meta: '90.00', pct_supera_meta: '110.00' };
  // Lo que devolvería la consulta de la precarga: objetivos de la evaluación anterior.
  const ANTERIORES = [
    { evaluacion_id: 101, pct_minimo_meta: '90.00', pct_supera_meta: '110.00', orden: 1, objetivo: 'Ventas',
      palanca: 'Campaña', unidad: '$', sentido: 'directa', cumplimiento_minimo: '80.00', cumplimiento_meta: '100.00',
      cumplimiento_supera: '120.00', peso_objetivo: '60.00', umbrales_modo: 'auto' },
    { evaluacion_id: 101, pct_minimo_meta: '90.00', pct_supera_meta: '110.00', orden: 2, objetivo: 'Mermas',
      palanca: null, unidad: '%', sentido: 'indirecta', cumplimiento_minimo: '6.00', cumplimiento_meta: '3.00',
      cumplimiento_supera: '1.00', peso_objetivo: '40.00', umbrales_modo: 'manual' },
  ];
  function base({ creadas, anteriores = ANTERIORES }) {
    const sentencias = [];
    db.tx = jest.fn(async (fn) => fn({ query: jest.fn(async (sql, params) => {
      sentencias.push({ sql, params });
      if (/FROM config_periodo WHERE id/.test(sql)) return { rows: [PERIODO] };
      if (/FROM config_empresa/.test(sql)) return { rows: [EMPRESA] };
      if (/SELECT codigo FROM formatos WHERE activo/.test(sql)) return { rows: [{ codigo: 'ED-1A2' }] };
      if (/INSERT INTO evaluaciones/.test(sql)) return { rowCount: creadas.length, rows: creadas.map((id) => ({ id })) };
      if (/JOIN LATERAL \(\s*SELECT e\.id/.test(sql)) return { rows: anteriores };
      return { rows: [], rowCount: 0 };
    }) }));
    return sentencias;
  }
  const precargados = (s) => s.filter((x) => /INSERT INTO detalle_objetivos/.test(x.sql));

  test('cada evaluación nueva guarda los % vigentes de config_empresa', async () => {
    const s = base({ creadas: [101] });
    await periodos.activar(7, 'admin@x');
    const ins = s.find((x) => /INSERT INTO evaluaciones/.test(x.sql));
    expect(ins.sql).toMatch(/pct_minimo_meta, pct_supera_meta\)/);
    expect(ins.params.slice(7, 9)).toEqual([90, 110]);
  });

  test('precarga: auto se recalcula con los % nuevos, manual se copia; nunca resultado, puntaje ni comentario', async () => {
    const s = base({ creadas: [101] });
    const r = await periodos.activar(7, 'admin@x');
    const [ventas, mermas] = precargados(s);
    // (evaluacion_id, orden, objetivo, palanca, unidad, sentido, mínimo, meta, supera, peso, modo)
    expect(ventas.params).toEqual([101, 1, 'Ventas', 'Campaña', '$', 'directa', 90, '100.00', 110, '60.00', 'auto']);
    expect(mermas.params).toEqual([101, 2, 'Mermas', null, '%', 'indirecta', '6.00', '3.00', '1.00', '40.00', 'manual']);
    for (const p of precargados(s)) expect(p.sql).not.toMatch(/resultado_alcanzado|puntaje|comentario/);
    expect(r).toMatchObject({ objetivos_precargados: 2, evaluaciones_precargadas: 1 });
    const bit = s.find((x) => /'activar_periodo'/.test(x.sql));
    expect(JSON.parse(bit.params[1])).toMatchObject({ objetivos_precargados: 2, evaluaciones_precargadas: 1 });
  });

  test('si con los % nuevos un automático ya no se puede calcular, conserva los anteriores y pasa a manual', async () => {
    const s = base({ creadas: [101], anteriores: [{ ...ANTERIORES[0], cumplimiento_meta: '0.01',
      cumplimiento_minimo: null, cumplimiento_supera: null }] });
    await periodos.activar(7, 'admin@x');
    const [p] = precargados(s);
    expect(p.params[10]).toBe('manual');
  });

  test('OS-03: un borrador automático sin meta sigue automático (NULL no es 0)', async () => {
    const s = base({ creadas: [101], anteriores: [{ ...ANTERIORES[0], cumplimiento_meta: null,
      cumplimiento_minimo: null, cumplimiento_supera: null }] });
    await periodos.activar(7, 'admin@x');
    const [p] = precargados(s);
    expect(p.params.slice(6, 11)).toEqual([null, null, null, '60.00', 'auto']);
  });

  test('OS-04: las evaluaciones precargadas quedan marcadas (para el aviso del formulario)', async () => {
    const s = base({ creadas: [101, 102] });   // la consulta devuelve objetivos solo de la 101
    await periodos.activar(7, 'admin@x');
    const marca = s.find((x) => /SET objetivos_precargados = TRUE/.test(x.sql));
    expect(marca.params).toEqual([[101]]);
  });

  test('OS-04: sin nada que precargar, no se marca ninguna', async () => {
    const s = base({ creadas: [101], anteriores: [] });
    await periodos.activar(7, 'admin@x');
    expect(s.some((x) => /SET objetivos_precargados/.test(x.sql))).toBe(false);
  });

  test('la consulta: solo las evaluaciones NUEVAS con objetivos, la anterior por orden cronológico con la frecuencia de cada período', async () => {
    const s = base({ creadas: [101, 102] });
    await periodos.activar(7, 'admin@x');
    const q = s.find((x) => /JOIN LATERAL \(\s*SELECT e\.id/.test(x.sql));
    expect(q.params).toEqual([[101, 102]]);
    expect(q.sql).toMatch(/n\.id = ANY\(\$1::bigint\[\]\) AND n\.usa_objetivos/);
    expect(q.sql).toMatch(/p\.anio \+ \(p\.numero_periodo - 1\)::numeric \/ p\.periodos_por_anio\s+< pn\.anio/);
    expect(q.sql).toMatch(/ORDER BY p\.anio \+ \(p\.numero_periodo - 1\)::numeric \/ p\.periodos_por_anio DESC, e\.id DESC/);
    expect(q.sql).toMatch(/e\.cedula = n\.cedula AND e\.id <> n\.id/);
  });

  test('reactivar sin evaluaciones nuevas no precarga nada (las en curso no se tocan)', async () => {
    const s = base({ creadas: [] });
    const r = await periodos.activar(7, 'admin@x');
    expect(s.some((x) => /JOIN LATERAL/.test(x.sql))).toBe(false);
    expect(precargados(s)).toEqual([]);
    expect(r.objetivos_precargados).toBe(0);
  });

  test('sin evaluación anterior (consulta vacía), la nueva nace vacía', async () => {
    const s = base({ creadas: [101], anteriores: [] });
    const r = await periodos.activar(7, 'admin@x');
    expect(precargados(s)).toEqual([]);
    expect(r.evaluaciones_precargadas).toBe(0);
  });

  test('orden de bloqueos: lock_timeout, sujetos, período, configuración', async () => {
    const s = base({ creadas: [] });
    await periodos.activar(7, 'admin@x');
    const i = (re) => s.findIndex((x) => re.test(x.sql));
    expect(i(/lock_timeout/)).toBeLessThan(i(/pg_advisory_xact_lock/));
    expect(i(/pg_advisory_xact_lock/)).toBeLessThan(i(/FROM config_periodo WHERE id = \$1 FOR UPDATE/));
    expect(i(/FROM config_periodo WHERE id = \$1 FOR UPDATE/)).toBeLessThan(i(/FROM config_empresa LIMIT 1 FOR SHARE/));
  });
});

// ----------------------------------------------------------------------------
describe('actualizarCiclo: porcentajes de los umbrales', () => {
  const empresa = require('../src/services/empresa.service');
  const ACTUAL = { frecuencia_evaluacion: 'trimestral', dias_activacion_periodo: 30, pct_minimo_meta: '80.00', pct_supera_meta: '120.00' };
  function conEmpresa() {
    const ejecutado = [];
    const client = { query: jest.fn(async (sql, params) => {
      ejecutado.push({ sql, params });
      if (/SELECT \* FROM config_empresa/.test(sql)) return { rows: [ACTUAL] };
      if (/UPDATE config_empresa/.test(sql)) {
        const campos = sql.match(/SET (.+?), actualizado_en/s)[1].split(', ').map((c) => c.split(' = ')[0]);
        return { rows: [{ ...ACTUAL, ...Object.fromEntries(campos.map((c, i) => [c, params[i]])) }] };
      }
      return { rows: [] };
    }) };
    db.tx = jest.fn(async (fn) => fn(client));
    return ejecutado;
  }

  test('acepta números o texto con hasta 2 decimales y deja bitácora con el antes y el después', async () => {
    const ej = conEmpresa();
    const r = await empresa.actualizarCiclo({ pct_minimo_meta: 85, pct_supera_meta: '115.5' }, 'admin@x');
    expect([Number(r.pct_minimo_meta), Number(r.pct_supera_meta)]).toEqual([85, 115.5]);
    const bit = ej.find((x) => /'editar_porcentajes_umbrales'/.test(x.sql));
    expect(JSON.parse(bit.params[1])).toEqual({ anterior: { pct_minimo_meta: 80, pct_supera_meta: 120 },
      nuevo: { pct_minimo_meta: 85, pct_supera_meta: 115.5 } });
  });

  test.each([
    [{ pct_minimo_meta: 0 }], [{ pct_minimo_meta: 100 }], [{ pct_minimo_meta: -5 }], [{ pct_minimo_meta: 80.123 }],
    [{ pct_supera_meta: 100 }], [{ pct_supera_meta: 501 }], [{ pct_supera_meta: 'abc' }], [{ pct_minimo_meta: null }],
    [{ pct_minimo_meta: true }],
  ])('rechaza %p con 400 sin escribir', async (cambio) => {
    const ej = conEmpresa();
    const e = await falla(empresa.actualizarCiclo(cambio, 'admin@x'));
    expect(e.status).toBe(400);
    expect(ej.some((x) => /UPDATE config_empresa/.test(x.sql))).toBe(false);
  });
});
