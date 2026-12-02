// ============================================================================
// Fases del período y reapertura con plazo (plan docs/revisiones/2026-11-07-
// fases-periodo-plan.md). Solo se simula la base: el motor, la validación, el
// RBAC y las plantillas corren de verdad. Lo que depende de PostgreSQL (triggers,
// CHECK, bloqueos, migración) está en tests/e2e/fases.pg.mjs.
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/repositories/config.repo', () => ({
  ...jest.requireActual('../src/repositories/config.repo'),
  seccionesVigentes: jest.fn(async () => [{ seccion: 'objetivos', aplica: true, peso: '100' }]),
}));

const fs = require('fs');
const path = require('path');
const db = require('../src/config/db');
const evaluaciones = require('../src/services/evaluaciones.service');
const periodos = require('../src/services/periodos.service');
const zona = require('../src/config/zona');
const { plazoEdicion, fechaTexto, sumarDias } = require('../src/utils/periodo.util');
const { PERMISO_POR_TIPO, MOTIVOS_CANCELACION } = require('../src/utils/notificaciones.util');
const outboxRepo = require('../src/repositories/outbox.repo');
const { puede, rolesCon } = require('../src/config/permisos');

const ADMIN = { rol: 'administrador', correo: 'admin@x', cedula: 'A1' };
const EVALUADOR = { rol: 'evaluador', correo: 'eva@x', cedula: 'E1' };
const OTRO = { rol: 'evaluador', correo: 'otro@x', cedula: 'E2' };
const LECTURA = { rol: 'lectura', correo: 'lec@x', cedula: 'L1' };
const falla = async (p) => { try { await p; } catch (e) { return e; } return null; };
const HOY = zona.hoy();

const FILA = (extra = {}) => ({ id: 1, orden: 1, objetivo: 'Ventas', palanca: null, unidad: null, sentido: 'directa',
  cumplimiento_minimo: '80.00', cumplimiento_meta: '100.00', cumplimiento_supera: '120.00',
  peso_objetivo: '100.00', resultado_alcanzado: null, puntaje: null, puntaje_ponderado: null,
  comentario: null, umbrales_modo: 'auto', ...extra });

const EV_BASE = (extra = {}) => ({ id: 10, periodo_id: 7, anio: 2026, numero_periodo: 4, estado: 'en_progreso',
  nombre_colaborador: 'Ana Pérez', cedula_evaluador_actual: 'E1', usa_objetivos: true, usa_competencias: false,
  peso_objetivos: 100, peso_competencias: 0, puntaje_final: null, cerrada_en: null, puntaje_al_cierre: null,
  correcciones: 0, ultima_correccion_motivo: null, observaciones: null,
  pct_minimo_meta: '80.00', pct_supera_meta: '120.00',
  objetivos_confirmados_en: null, objetivos_confirmados_por: null, plazo_edicion_hasta: null, ...extra });

// client falso por patrón de SQL, que registra lo ejecutado.
function conBase({ ev = EV_BASE(), fase = 'evaluacion', estadoPeriodo = 'activo', filas = [FILA()],
  evaluador = { cedula: 'E1', correo: 'eva@x', rol: 'evaluador', activo_app: true }, empresa = { dias_plazo_reapertura: 5 } } = {}) {
  const ejecutado = [];
  const client = { query: jest.fn(async (sql, params) => {
    ejecutado.push({ sql, params });
    if (/SELECT periodo_id FROM evaluaciones/.test(sql)) return { rows: [{ periodo_id: 7 }] };
    if (/SELECT estado, fase FROM config_periodo/.test(sql)) return { rows: [{ estado: estadoPeriodo, fase }] };
    if (/SELECT \* FROM evaluaciones WHERE id/.test(sql)) return { rows: [{ ...ev }] };
    if (/SELECT id FROM detalle_objetivos/.test(sql)) return { rows: filas.map((f) => ({ id: f.id })) };
    if (/SELECT \* FROM detalle_objetivos/.test(sql)) return { rows: filas.map((f) => ({ ...f })) };
    if (/FROM detalle_competencias/.test(sql)) return { rows: [] };
    if (/SET resultado_alcanzado=|SET comentario=/.test(sql)) {
      return { rows: [], rowCount: filas.some((f) => f.orden === params[1]) ? 1 : 0 };
    }
    if (/FROM colaboradores WHERE cedula/.test(sql)) return { rows: evaluador ? [evaluador] : [] };
    if (/FROM config_empresa/.test(sql)) return { rows: [empresa] };
    if (/FROM config_periodo WHERE id=\$1$/.test(sql)) return { rows: [{ anio: 2026, numero_periodo: 4, frecuencia: 'trimestral' }] };
    if (/RETURNING fecha_lista/.test(sql)) return { rows: [{ fecha_lista: '2026-12-01T00:00:00Z' }] };
    if (/RETURNING objetivos_confirmados_en/.test(sql)) return { rows: [{ objetivos_confirmados_en: 'ya', objetivos_confirmados_por: params[1] }] };
    if (/SET corregida_tras_cierre = TRUE/.test(sql)) return { rows: [{ correcciones: 1, ultima_correccion_motivo: 'Reclamo' }] };
    if (/INSERT INTO notificaciones_outbox/.test(sql)) return { rows: [], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  }) };
  db.tx = jest.fn(async (fn) => fn(client));
  db.query = jest.fn(async () => { throw new Error('nada por fuera de la transacción (VA-01)'); });
  return ejecutado;
}
const sql = (ej) => ej.map((e) => e.sql).join('\n');
const bitacora = (ej, accion) => {
  const e = ej.find((x) => /INSERT INTO bitacora/.test(x.sql) && x.sql.includes(`'${accion}'`));
  return e ? JSON.parse(e.params[2]) : null;
};
const avisos = (ej) => ej.filter((x) => /INSERT INTO notificaciones_outbox/.test(x.sql)).map((x) => ({
  clave: x.params[0], tipo: x.params[1], cedula: x.params[2], contexto: JSON.parse(x.params[3]),
  asunto: x.params[5], cuerpo: x.params[6], proximo: x.params[8] }));
const CONFIRMADA = { objetivos_confirmados_en: '2026-10-05T00:00:00Z', objetivos_confirmados_por: 'eva@x' };

// ----------------------------------------------------------------------------
describe('plazoEdicion', () => {
  const reabierta = (plazo) => ({ estado: 'reabierta', plazo_edicion_hasta: plazo });
  test.each([
    ['2026-11-07', true], ['2026-11-08', true], ['2026-11-06', false],
  ])('con plazo %s y hoy 2026-11-07: vigente=%s (el último día es inclusive)', (plazo, vigente) => {
    expect(plazoEdicion(reabierta(plazo), '2026-11-07')).toEqual({ aplica: true, vigente, hasta: plazo });
  });
  test('solo aplica a una reabierta', () => {
    for (const estado of ['en_progreso', 'lista']) {
      expect(plazoEdicion({ estado, plazo_edicion_hasta: null }, '2026-11-07')).toEqual({ aplica: false, vigente: true, hasta: null });
    }
  });
  test('una reabierta sin fecha (la base lo impide) se trata como vencida', () => {
    expect(plazoEdicion(reabierta(null), '2026-11-07').vigente).toBe(false);
  });
  test('un DATE de node-pg (Date a medianoche local) no pierde un día', () => {
    expect(fechaTexto(new Date(2026, 10, 7))).toBe('2026-11-07');
    expect(plazoEdicion(reabierta(new Date(2026, 10, 7)), '2026-11-07').vigente).toBe(true);
  });
});

describe('zona: el día y la hora de la empresa, no los del servidor', () => {
  test('a las 19:00 de Guayaquil en UTC ya es el día siguiente, pero hoy() no cambia', () => {
    expect(zona.hoy(new Date('2026-11-08T00:00:00Z'))).toBe('2026-11-07');
    expect(zona.hoy(new Date('2026-11-08T04:59:59Z'))).toBe('2026-11-07');
    expect(zona.hoy(new Date('2026-11-08T05:00:00Z'))).toBe('2026-11-08');
  });
  test('instanteLocal: las 08:00 de Guayaquil son las 13:00 UTC', () => {
    expect(zona.instanteLocal('2026-11-09', '08:00').toISOString()).toBe('2026-11-09T13:00:00.000Z');
  });
});

// ----------------------------------------------------------------------------
describe('iniciar la evaluación', () => {
  const PERIODO = { id: 7, anio: 2026, numero_periodo: 4, frecuencia: 'trimestral', periodos_por_anio: 4,
    estado: 'activo', fase: 'definicion_objetivos' };
  function conPeriodo({ periodo = PERIODO, total = 7, confirmadas = 5 } = {}) {
    const ejecutado = [];
    db.tx = jest.fn(async (fn) => fn({ query: jest.fn(async (s, params) => {
      ejecutado.push({ sql: s, params });
      if (/FROM config_periodo WHERE id=\$1 FOR UPDATE/.test(s)) return { rows: periodo ? [periodo] : [] };
      if (/AS confirmadas/.test(s)) return { rows: [{ total, confirmadas }] };
      if (/AS sin_confirmar/.test(s)) return { rows: [{ cedula: 'E1', nombre: 'Eva', sin_confirmar: 2 }] };
      if (/AS asignadas/.test(s)) return { rows: [{ cedula: 'E1', correo: 'eva@x', asignadas: 3 }] };
      if (/INSERT INTO notificaciones_outbox/.test(s)) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }) }));
    return ejecutado;
  }
  test('con objetivos sin confirmar y sin confirmar:true: 409 con el desglose, y no cambia nada', async () => {
    const ej = conPeriodo();
    const e = await falla(periodos.iniciarEvaluacion(7, 'admin@x'));
    expect(e.status).toBe(409);
    expect(e.detalle).toEqual({ requiere_confirmacion: true, etiqueta: '2026-Q4', total: 7, confirmadas: 5,
      sin_confirmar: 2, por_evaluador: [{ cedula: 'E1', nombre: 'Eva', sin_confirmar: 2 }] });
    expect(sql(ej)).not.toMatch(/SET fase='evaluacion'/);
    expect(avisos(ej)).toEqual([]);
  });
  test('con confirmar:true procede: fase, correo por la outbox y bitácora, en la misma transacción', async () => {
    const ej = conPeriodo();
    const r = await periodos.iniciarEvaluacion(7, 'admin@x', { confirmar: true });
    expect(r).toMatchObject({ fase: 'evaluacion', sin_confirmar: 2, notificaciones_encoladas: 1 });
    expect(sql(ej)).toMatch(/SET fase='evaluacion'/);
    expect(avisos(ej)).toMatchObject([{ clave: 'inicio_evaluacion:7:E1', tipo: 'inicio_evaluacion', cedula: 'E1',
      contexto: { periodo_id: 7 }, asunto: 'Inicio de la evaluación del período 2026-Q4' }]);
    const b = ej.find((x) => /'iniciar_evaluacion'/.test(x.sql));
    expect(JSON.parse(b.params[1])).toMatchObject({ total: 7, confirmadas: 5, sin_confirmar: 2, confirmado: true });
  });
  test('sin pendientes procede sin pedir confirmación', async () => {
    const ej = conPeriodo({ total: 7, confirmadas: 7 });
    await periodos.iniciarEvaluacion(7, 'admin@x');
    expect(sql(ej)).toMatch(/SET fase='evaluacion'/);
  });
  test.each([
    [{ ...PERIODO, fase: 'evaluacion' }], [{ ...PERIODO, estado: 'cerrado', fase: 'evaluacion' }],
    [{ ...PERIODO, estado: 'configuracion', fase: null }],
  ])('repetirla o hacerla fuera de la definición es 409: %j', async (periodo) => {
    conPeriodo({ periodo });
    expect((await falla(periodos.iniciarEvaluacion(7, 'admin@x', { confirmar: true }))).status).toBe(409);
  });
  test('período inexistente: 404', async () => {
    conPeriodo({ periodo: null });
    expect((await falla(periodos.iniciarEvaluacion(7, 'admin@x'))).status).toBe(404);
  });
  test('confirmar debe ser un booleano', async () => {
    conPeriodo();
    expect((await falla(periodos.iniciarEvaluacion(7, 'admin@x', { confirmar: 'si' }))).status).toBe(400);
  });
  test('orden de bloqueos: lock_timeout, período, colaboradores, y solo después las evaluaciones', async () => {
    const ej = conPeriodo();
    await periodos.iniciarEvaluacion(7, 'admin@x', { confirmar: true });
    const i = (re) => ej.findIndex((x) => re.test(x.sql));
    expect(i(/lock_timeout/)).toBeLessThan(i(/config_periodo WHERE id=\$1 FOR UPDATE/));
    expect(i(/config_periodo WHERE id=\$1 FOR UPDATE/)).toBeLessThan(i(/LOCK TABLE public\.colaboradores IN ROW SHARE/));
    expect(i(/LOCK TABLE public\.colaboradores IN ROW SHARE/)).toBeLessThan(i(/AS confirmadas/));
  });
  test('la ventana de activación no aplica: no lee los días ni la configuración', async () => {
    const ej = conPeriodo();
    await periodos.iniciarEvaluacion(7, 'admin@x', { confirmar: true });
    expect(sql(ej)).not.toMatch(/config_empresa/);
  });
  test('un fallo de bloqueo es un 409 reintentable', async () => {
    db.tx = jest.fn().mockRejectedValue(Object.assign(new Error('x'), { code: '55P03' }));
    expect(await falla(periodos.iniciarEvaluacion(7, 'admin@x'))).toMatchObject({ status: 409, message: expect.stringContaining('intenta de nuevo') });
  });
});

describe('cerrar y las fases', () => {
  function conPeriodo(periodo, conteo = [{ estado: 'lista', total: 3 }], vencidas = 0) {
    const ejecutado = [];
    db.tx = jest.fn(async (fn) => fn({ query: jest.fn(async (s, params) => {
      ejecutado.push({ sql: s, params });
      if (/FROM config_periodo WHERE id/.test(s)) return { rows: [periodo] };
      if (/GROUP BY estado/.test(s)) return { rows: conteo };
      if (/plazo_edicion_hasta < \$2/.test(s)) return { rows: [{ total: vencidas }] };
      return { rows: [], rowCount: 0 };
    }) }));
    return ejecutado;
  }
  const P = { id: 7, anio: 2026, numero_periodo: 4, frecuencia: 'trimestral', estado: 'activo', fase: 'evaluacion' };
  test('en definición: 409 aunque se confirme', async () => {
    const ej = conPeriodo({ ...P, fase: 'definicion_objetivos' });
    const e = await falla(periodos.cerrar(7, 'admin@x', { confirmar: true }));
    expect(e.status).toBe(409);
    expect(e.message).toMatch(/inicia la evaluación/);
    expect(sql(ej)).not.toMatch(/SET estado='cerrado'/);
  });
  test('D5: el desglose avisa de las reabiertas vencidas, que no recibirán sello', async () => {
    conPeriodo(P, [{ estado: 'reabierta', total: 2 }, { estado: 'lista', total: 3 }], 1);
    const e = await falla(periodos.cerrar(7, 'admin@x'));
    expect(e.detalle).toMatchObject({ reabiertas: 2, reabiertas_plazo_vencido: 1 });
  });
});

// ----------------------------------------------------------------------------
describe('activar: abre la definición de objetivos', () => {
  const EMPRESA = { dias_activacion_periodo: 366, pct_minimo_meta: '80.00', pct_supera_meta: '120.00' };
  function conPeriodo(periodo) {
    const ejecutado = [];
    db.tx = jest.fn(async (fn) => fn({ query: jest.fn(async (s, params) => {
      ejecutado.push({ sql: s, params });
      if (/FROM config_periodo WHERE id/.test(s)) return { rows: [periodo] };
      if (/FROM config_empresa/.test(s)) return { rows: [EMPRESA] };
      return { rows: [], rowCount: 0 };
    }) }));
    return ejecutado;
  }
  const P = { id: 7, anio: 2026, numero_periodo: 4, frecuencia: 'trimestral', periodos_por_anio: 4 };
  test('la primera vez queda en definición', async () => {
    const ej = conPeriodo({ ...P, estado: 'configuracion', fase: null });
    const r = await periodos.activar(7, 'admin@x');
    expect(r.fase).toBe('definicion_objetivos');
    expect(sql(ej)).toMatch(/fase=COALESCE\(fase, 'definicion_objetivos'\)/);
  });
  test('reactivar no cambia la fase: un período en evaluación sigue en evaluación', async () => {
    conPeriodo({ ...P, estado: 'activo', fase: 'evaluacion' });
    expect((await periodos.activar(7, 'admin@x')).fase).toBe('evaluacion');
  });
});

// ----------------------------------------------------------------------------
describe('guardarParcial: resultados, con la fase y la confirmación que correspondan', () => {
  test('en definición: 409 también para competencias y observaciones, y también para el admin', async () => {
    for (const [payload, user] of [[{ observaciones: 'x' }, EVALUADOR], [{ competencias: [] }, EVALUADOR], [{ observaciones: 'x' }, ADMIN]]) {
      const ej = conBase({ fase: 'definicion_objetivos', ev: EV_BASE(CONFIRMADA) });
      const e = await falla(evaluaciones.guardarParcial(10, payload, user));
      expect(e.status).toBe(409);
      expect(e.message).toMatch(/definición de objetivos/);
      expect(sql(ej)).not.toMatch(/UPDATE evaluaciones/);
    }
  });
  test('con objetivos sin confirmar: 409 al guardar resultados; las competencias sí se guardan', async () => {
    const ej = conBase({ ev: EV_BASE() });
    expect((await falla(evaluaciones.guardarParcial(10, { objetivos: [{ orden: 1, resultado_alcanzado: 90 }] }, EVALUADOR))).status).toBe(409);
    expect(sql(ej)).not.toMatch(/SET resultado_alcanzado/);
    conBase({ ev: EV_BASE() });
    await expect(evaluaciones.guardarParcial(10, { observaciones: 'nota' }, EVALUADOR)).resolves.toBeDefined();
  });
  test.each(['objetivo', 'cumplimiento_meta', 'cumplimiento_minimo', 'cumplimiento_supera', 'peso_objetivo', 'sentido', 'palanca', 'unidad', 'umbrales_modo', 'puntaje'])(
    'un campo de definición (%s) en el PATCH es 400, antes de abrir la transacción', async (campo) => {
      db.tx = jest.fn();
      const e = await falla(evaluaciones.guardarParcial(10, { objetivos: [{ orden: 1, [campo]: 1 }] }, ADMIN));
      expect(e.status).toBe(400);
      expect(e.detalle).toMatchObject({ campo });
      expect(db.tx).not.toHaveBeenCalled();
    });
  test('solo escribe el resultado y el comentario, sin DELETE ni INSERT', async () => {
    const ej = conBase({ ev: EV_BASE(CONFIRMADA) });
    await evaluaciones.guardarParcial(10, { objetivos: [{ orden: 1, resultado_alcanzado: 100, comentario: ' bien ' }] }, EVALUADOR);
    const upd = ej.find((x) => /SET resultado_alcanzado=/.test(x.sql));
    expect(upd.sql).toMatch(/SET resultado_alcanzado=\$3, comentario=\$4 WHERE evaluacion_id=\$1 AND orden=\$2/);
    expect(upd.params).toEqual([10, 1, 100, 'bien']);
    expect(sql(ej)).not.toMatch(/DELETE FROM detalle_objetivos|INSERT INTO detalle_objetivos/);
  });
  test('un orden inexistente es 400', async () => {
    conBase({ ev: EV_BASE(CONFIRMADA) });
    expect((await falla(evaluaciones.guardarParcial(10, { objetivos: [{ orden: 9, resultado_alcanzado: 1 }] }, EVALUADOR))).status).toBe(400);
  });
  test('un evaluador ajeno: 403', async () => {
    conBase({ ev: EV_BASE(CONFIRMADA) });
    expect((await falla(evaluaciones.guardarParcial(10, { observaciones: 'x' }, OTRO))).status).toBe(403);
  });
});

describe('marcarLista', () => {
  const FILA_OK = FILA({ resultado_alcanzado: '100.00' });
  test('en definición: 409', async () => {
    conBase({ fase: 'definicion_objetivos', ev: EV_BASE(CONFIRMADA), filas: [FILA_OK] });
    expect((await falla(evaluaciones.marcarLista(10, EVALUADOR))).status).toBe(409);
  });
  test('sin confirmar: 422 con el faltante', async () => {
    conBase({ ev: EV_BASE(), filas: [FILA_OK] });
    const e = await falla(evaluaciones.marcarLista(10, EVALUADOR));
    expect(e.status).toBe(422);
    expect(e.detalle).toContain('objetivos sin confirmar');
  });
  test('confirmada y completa: lista, y quita el plazo', async () => {
    const ej = conBase({ ev: EV_BASE({ ...CONFIRMADA, estado: 'reabierta', plazo_edicion_hasta: '2099-01-01' }), filas: [FILA_OK] });
    await evaluaciones.marcarLista(10, EVALUADOR);
    expect(sql(ej)).toMatch(/SET estado='lista', fecha_lista=now\(\), marcada_lista_por=\$2, plazo_edicion_hasta=NULL/);
  });
});

// ----------------------------------------------------------------------------
describe('guardarObjetivos: la definición, en su pantalla', () => {
  const O = { objetivo: 'Ventas', sentido: 'directa', peso_objetivo: 100, cumplimiento_meta: 100, umbrales_modo: 'auto' };
  test('confirmados: 409 también para el admin, sin escribir', async () => {
    for (const user of [EVALUADOR, ADMIN]) {
      const ej = conBase({ ev: EV_BASE(CONFIRMADA) });
      expect((await falla(evaluaciones.guardarObjetivos(10, { objetivos: [O] }, user))).status).toBe(409);
      expect(sql(ej)).not.toMatch(/DELETE FROM detalle_objetivos|UPDATE detalle_objetivos/);
    }
  });
  test('se permite en las dos fases mientras no estén confirmados (D1, incorporados tardíos)', async () => {
    for (const fase of ['definicion_objetivos', 'evaluacion']) {
      conBase({ fase });
      await expect(evaluaciones.guardarObjetivos(10, { objetivos: [O] }, EVALUADOR)).resolves.toBeDefined();
    }
  });
  test('una fila que sobrevive se ACTUALIZA: conserva id, resultado y comentario', async () => {
    const ej = conBase({ filas: [FILA({ id: 5, peso_objetivo: '50.00', resultado_alcanzado: '90.00', comentario: 'nota' }),
      FILA({ id: 6, orden: 2, peso_objetivo: '50.00' })] });
    await evaluaciones.guardarObjetivos(10, { objetivos: [{ ...O, id: 5, cumplimiento_meta: 110 }] }, EVALUADOR);
    const del = ej.find((x) => /DELETE FROM detalle_objetivos/.test(x.sql));
    expect(del.params).toEqual([10, [5]]);            // borra solo la que se quitó
    const upd = ej.find((x) => /SET orden=\$3, objetivo=\$4/.test(x.sql));
    expect(upd.params.slice(0, 2)).toEqual([10, 5]);
    expect(upd.sql).not.toMatch(/resultado_alcanzado|comentario/);
    expect(sql(ej)).not.toMatch(/INSERT INTO detalle_objetivos/);
  });
  test('el resultado y el comentario del cliente no cuentan', async () => {
    const ej = conBase({ filas: [] });
    await evaluaciones.guardarObjetivos(10, { objetivos: [{ ...O, resultado_alcanzado: 999, comentario: 'x', puntaje: 5 }] }, EVALUADOR);
    const ins = ej.find((x) => /INSERT INTO detalle_objetivos/.test(x.sql));
    expect(ins.sql).not.toMatch(/resultado_alcanzado|comentario|puntaje/);
    expect(ins.params).not.toContain(999);
  });
  test('un id ajeno o repetido es 409, sin escribir', async () => {
    for (const objetivos of [[{ ...O, id: 99 }], [{ ...O, id: 1, peso_objetivo: 50 }, { ...O, id: 1, peso_objetivo: 50 }]]) {
      const ej = conBase();
      expect((await falla(evaluaciones.guardarObjetivos(10, { objetivos }, EVALUADOR))).status).toBe(409);
      expect(sql(ej)).not.toMatch(/DELETE FROM detalle_objetivos/);
    }
  });
  test('un id que no es entero es 400', async () => {
    db.tx = jest.fn();
    expect((await falla(evaluaciones.guardarObjetivos(10, { objetivos: [{ ...O, id: '1 OR 1=1' }] }, EVALUADOR))).status).toBe(400);
    expect(db.tx).not.toHaveBeenCalled();
  });
  test('con formato sin objetivos: 409', async () => {
    conBase({ ev: EV_BASE({ usa_objetivos: false }) });
    expect((await falla(evaluaciones.guardarObjetivos(10, { objetivos: [O] }, EVALUADOR))).status).toBe(409);
  });
  test('plantilla por cargo y nivel: el evaluador no cambia la definición (403, sin escribir)', async () => {
    const ej = conBase({ ev: EV_BASE({ plantilla_objetivos_id: 3 }) });
    expect((await falla(evaluaciones.guardarObjetivos(10, { objetivos: [O] }, EVALUADOR))).status).toBe(403);
    expect(sql(ej)).not.toMatch(/DELETE FROM detalle_objetivos|INSERT INTO detalle_objetivos/);
  });
  test('plantilla por cargo y nivel: el admin puede, como excepción marcada en la bitácora', async () => {
    const ej = conBase({ ev: EV_BASE({ plantilla_objetivos_id: 3 }) });
    await evaluaciones.guardarObjetivos(10, { objetivos: [O] }, ADMIN);
    const bit = ej.find((x) => /'editar_objetivos'/.test(x.sql));
    expect(JSON.parse(bit.params[2]).excepcion_plantilla).toBe(3);
  });
  test('H8: cambiar la definición de una sellada queda marcado como corrección', async () => {
    const ej = conBase({ ev: EV_BASE({ estado: 'reabierta', plazo_edicion_hasta: '2099-01-01',
      cerrada_en: '2026-06-30T00:00:00Z', puntaje_al_cierre: '4.00', puntaje_final: '4.00', ultima_correccion_motivo: 'Reclamo' }) });
    const r = await evaluaciones.guardarObjetivos(10, { objetivos: [{ ...O, id: 1 }] }, ADMIN);
    expect(r.corregida_tras_cierre).toBe(true);
    expect(sql(ej)).toMatch(/SET corregida_tras_cierre = TRUE/);
  });
});

describe('confirmarObjetivos', () => {
  test.each([
    ['sin objetivos', [], 'sin objetivos registrados'],
    ['metas incompletas', [FILA({ cumplimiento_meta: null, cumplimiento_minimo: null, cumplimiento_supera: null })], 'objetivos con metas incompletas'],
    ['pesos que no suman 100', [FILA({ peso_objetivo: '50.00' })], 'el peso de los objetivos suma 50% (debe sumar 100%)'],
  ])('%s: 422 con el faltante, sin confirmar', async (_n, filas, faltante) => {
    const ej = conBase({ filas });
    const e = await falla(evaluaciones.confirmarObjetivos(10, EVALUADOR));
    expect(e.status).toBe(422);
    expect(e.detalle).toContain(faltante);
    expect(sql(ej)).not.toMatch(/SET objetivos_confirmados_en=now/);
  });
  test('sin resultados se puede confirmar, y la bitácora guarda la definición', async () => {
    const ej = conBase();
    await evaluaciones.confirmarObjetivos(10, EVALUADOR);
    expect(sql(ej)).toMatch(/SET objetivos_confirmados_en=now\(\), objetivos_confirmados_por=\$2/);
    expect(bitacora(ej, 'confirmar_objetivos').objetivos).toEqual([{ orden: 1, objetivo: 'Ventas', sentido: 'directa',
      unidad: null, palanca: null, minimo: 80, meta: 100, supera: 120, peso: 100, modo: 'auto' }]);
  });
  test('confirmar dos veces: 409', async () => {
    conBase({ ev: EV_BASE(CONFIRMADA) });
    expect((await falla(evaluaciones.confirmarObjetivos(10, EVALUADOR))).status).toBe(409);
  });
  test('D11: puede el admin; un evaluador ajeno, no', async () => {
    conBase();
    await expect(evaluaciones.confirmarObjetivos(10, ADMIN)).resolves.toBeDefined();
    conBase();
    expect((await falla(evaluaciones.confirmarObjetivos(10, OTRO))).status).toBe(403);
  });
  test('vencido el plazo de una reabierta: 409', async () => {
    conBase({ ev: EV_BASE({ estado: 'reabierta', plazo_edicion_hasta: '2020-01-01' }) });
    expect((await falla(evaluaciones.confirmarObjetivos(10, ADMIN))).message).toMatch(/venció el 01\/01\/2020/);
  });
});

describe('desbloquearObjetivos', () => {
  test.each([[EVALUADOR], [LECTURA]])('sin el permiso: 403 (%j)', async (user) => {
    db.tx = jest.fn();
    expect((await falla(evaluaciones.desbloquearObjetivos(10, 'un motivo suficiente', user))).status).toBe(403);
    expect(db.tx).not.toHaveBeenCalled();
  });
  test.each([[''], ['   '], ['123456789'], ['  corto  '], [null], [undefined], [5]])('motivo inválido %p: 400', async (motivo) => {
    db.tx = jest.fn();
    expect((await falla(evaluaciones.desbloquearObjetivos(10, motivo, ADMIN))).status).toBe(400);
    expect(db.tx).not.toHaveBeenCalled();
  });
  test('motivo de 10 caracteres: desbloquea, con bitácora y correo al evaluador', async () => {
    const ej = conBase({ ev: EV_BASE(CONFIRMADA) });
    const r = await evaluaciones.desbloquearObjetivos(10, '1234567890', ADMIN);
    expect(r).toMatchObject({ objetivos_confirmados_en: null, evaluador_notificado: true });
    expect(sql(ej)).toMatch(/SET objetivos_confirmados_en=NULL, objetivos_confirmados_por=NULL/);
    expect(bitacora(ej, 'desbloquear_objetivos')).toMatchObject({ motivo: '1234567890', confirmados_por: 'eva@x' });
    expect(avisos(ej)).toMatchObject([{ tipo: 'objetivos_desbloqueados', cedula: 'E1', contexto: { evaluacion_id: 10 } }]);
  });
  test('no confirmados, o estando lista: 409', async () => {
    conBase();
    expect((await falla(evaluaciones.desbloquearObjetivos(10, 'un motivo suficiente', ADMIN))).status).toBe(409);
    conBase({ ev: EV_BASE({ ...CONFIRMADA, estado: 'lista' }) });
    expect((await falla(evaluaciones.desbloquearObjetivos(10, 'un motivo suficiente', ADMIN))).message).toMatch(/reábrela/);
  });
  test('sin evaluador notificable: desbloquea igual y lo dice', async () => {
    const ej = conBase({ ev: EV_BASE(CONFIRMADA), evaluador: { cedula: 'E1', correo: 'eva@x', rol: 'evaluador', activo_app: false } });
    expect((await evaluaciones.desbloquearObjetivos(10, 'un motivo suficiente', ADMIN)).evaluador_notificado).toBe(false);
    expect(avisos(ej)).toEqual([]);
  });
});

// ----------------------------------------------------------------------------
describe('reabrir con plazo', () => {
  const LISTA = () => EV_BASE({ ...CONFIRMADA, estado: 'lista', puntaje_final: '4.00' });
  test('por defecto: los días vigentes de la configuración, y queda en la fila y en la bitácora', async () => {
    const ej = conBase({ ev: LISTA(), empresa: { dias_plazo_reapertura: 5 } });
    const r = await evaluaciones.reabrir(10, 'Ajuste de prueba', ADMIN);
    const hasta = sumarDias(HOY, 5);
    expect(r).toMatchObject({ plazo_edicion_hasta: hasta, evaluador_notificado: true });
    const upd = ej.find((x) => /SET estado='reabierta'/.test(x.sql));
    expect(upd.params[3]).toBe(hasta);
    expect(bitacora(ej, 'reabrir').plazo_edicion_hasta).toBe(hasta);
  });
  test('el admin puede indicar otros días, y entonces no lee la configuración', async () => {
    const ej = conBase({ ev: LISTA() });
    const r = await evaluaciones.reabrir(10, 'Ajuste de prueba', ADMIN, { dias_plazo: 10 });
    expect(r.plazo_edicion_hasta).toBe(sumarDias(HOY, 10));
    expect(sql(ej)).not.toMatch(/config_empresa/);
  });
  test.each([[1], [60], ['7']])('días válidos %p', async (dias_plazo) => {
    conBase({ ev: LISTA() });
    await expect(evaluaciones.reabrir(10, 'motivo', ADMIN, { dias_plazo })).resolves.toBeDefined();
  });
  test.each([[0], [61], [-1], [1.5], ['abc'], [''], [null], [true]])('días inválidos %p: 400 sin abrir la transacción', async (dias_plazo) => {
    db.tx = jest.fn();
    expect((await falla(evaluaciones.reabrir(10, 'motivo', ADMIN, { dias_plazo }))).status).toBe(400);
    expect(db.tx).not.toHaveBeenCalled();
  });
  test('toma el bloqueo de colaboradores antes que el de la evaluación: escribe en la outbox', async () => {
    const ej = conBase({ ev: LISTA() });
    await evaluaciones.reabrir(10, 'motivo', ADMIN);
    const i = (re) => ej.findIndex((x) => re.test(x.sql));
    expect(i(/config_periodo WHERE id=\$1 FOR SHARE/)).toBeLessThan(i(/LOCK TABLE public\.colaboradores/));
    expect(i(/LOCK TABLE public\.colaboradores/)).toBeLessThan(i(/evaluaciones WHERE id=\$1 FOR UPDATE/));
  });
  test('correo con la fecha límite y recordatorio programado el día anterior a las 08:00 de Guayaquil', async () => {
    const ej = conBase({ ev: LISTA(), empresa: { dias_plazo_reapertura: 5 } });
    await evaluaciones.reabrir(10, 'motivo', ADMIN);
    const hasta = sumarDias(HOY, 5);
    const legible = hasta.split('-').reverse().join('/');
    const [aviso, recordatorio] = avisos(ej);
    expect(aviso).toMatchObject({ tipo: 'reapertura_evaluacion', cedula: 'E1', contexto: { evaluacion_id: 10, plazo: hasta }, proximo: null });
    expect(aviso.cuerpo).toContain(`hasta el ${legible}, inclusive`);
    expect(aviso.cuerpo).not.toMatch(/[Pp]untaje|4\.00/);
    expect(recordatorio).toMatchObject({ tipo: 'plazo_por_vencer', contexto: { evaluacion_id: 10, plazo: hasta } });
    expect(recordatorio.proximo).toEqual(zona.instanteLocal(sumarDias(hasta, -1), '08:00'));
  });
  test('sin evaluador notificable: reabre igual y lo dice', async () => {
    const ej = conBase({ ev: LISTA(), evaluador: null });
    expect((await evaluaciones.reabrir(10, 'motivo', ADMIN)).evaluador_notificado).toBe(false);
    expect(avisos(ej)).toEqual([]);
    expect(sql(ej)).toMatch(/SET estado='reabierta'/);
  });
});

describe('plazo vencido', () => {
  const VENCIDA = () => EV_BASE({ ...CONFIRMADA, estado: 'reabierta', plazo_edicion_hasta: '2020-03-15' });
  test.each([
    ['guardarParcial', () => evaluaciones.guardarParcial(10, { observaciones: 'x' }, ADMIN)],
    ['marcarLista', () => evaluaciones.marcarLista(10, ADMIN)],
  ])('%s: 409 también para el admin (D5)', async (_n, op) => {
    const ej = conBase({ ev: VENCIDA() });
    const e = await falla(op());
    expect(e.status).toBe(409);
    expect(e.message).toBe('El plazo para editar esta evaluación venció el 15/03/2020; pide al administrador que lo extienda.');
    expect(sql(ej)).not.toMatch(/UPDATE evaluaciones/);
  });
  test('guardarObjetivos tampoco', async () => {
    conBase({ ev: EV_BASE({ estado: 'reabierta', plazo_edicion_hasta: '2020-03-15' }) });
    expect((await falla(evaluaciones.guardarObjetivos(10, { objetivos: [] }, ADMIN))).status).toBe(409);
  });
  test('hoy sí: el último día es inclusive', async () => {
    conBase({ ev: EV_BASE({ ...CONFIRMADA, estado: 'reabierta', plazo_edicion_hasta: HOY }) });
    await expect(evaluaciones.guardarParcial(10, { observaciones: 'x' }, EVALUADOR)).resolves.toBeDefined();
  });
  test('un Date de node-pg (como llega con SELECT *) se compara bien', async () => {
    const [a, m, d] = HOY.split('-').map(Number);
    conBase({ ev: EV_BASE({ ...CONFIRMADA, estado: 'reabierta', plazo_edicion_hasta: new Date(a, m - 1, d) }) });
    await expect(evaluaciones.guardarParcial(10, { observaciones: 'x' }, EVALUADOR)).resolves.toBeDefined();
  });
});

describe('extenderPlazo', () => {
  const REABIERTA = (plazo = '2020-03-15') => EV_BASE({ ...CONFIRMADA, estado: 'reabierta', plazo_edicion_hasta: plazo });
  const BIEN = { motivo: 'El evaluador estuvo de licencia', dias_plazo: 4 };
  test('sin permiso: 403', async () => {
    db.tx = jest.fn();
    expect((await falla(evaluaciones.extenderPlazo(10, BIEN, EVALUADOR))).status).toBe(403);
  });
  test.each([['corto'], ['123456789'], [''], [null]])('motivo inválido %p: 400', async (motivo) => {
    db.tx = jest.fn();
    expect((await falla(evaluaciones.extenderPlazo(10, { ...BIEN, motivo }, ADMIN))).status).toBe(400);
  });
  test.each([[undefined], [0], [61]])('días inválidos %p: 400', async (dias_plazo) => {
    db.tx = jest.fn();
    expect((await falla(evaluaciones.extenderPlazo(10, { ...BIEN, dias_plazo }, ADMIN))).status).toBe(400);
  });
  test('también si ya venció: es la salida. Bitácora con las dos fechas y correo con la nueva', async () => {
    const ej = conBase({ ev: REABIERTA() });
    const r = await evaluaciones.extenderPlazo(10, BIEN, ADMIN);
    const hasta = sumarDias(HOY, 4);
    expect(r).toMatchObject({ plazo_edicion_hasta: hasta, evaluador_notificado: true });
    expect(bitacora(ej, 'extender_plazo')).toEqual({ motivo: BIEN.motivo, plazo_anterior: '2020-03-15', plazo_nuevo: hasta });
    const [aviso] = avisos(ej);
    expect(aviso.asunto).toMatch(/^Plazo extendido/);
    expect(aviso.contexto.plazo).toBe(hasta);
  });
  test('la fecha nueva debe ser posterior: no sirve para acortar', async () => {
    const ej = conBase({ ev: REABIERTA(sumarDias(HOY, 10)) });
    expect((await falla(evaluaciones.extenderPlazo(10, BIEN, ADMIN))).status).toBe(409);
    expect(sql(ej)).not.toMatch(/SET plazo_edicion_hasta/);
    conBase({ ev: REABIERTA(sumarDias(HOY, 4)) });
    expect((await falla(evaluaciones.extenderPlazo(10, BIEN, ADMIN))).status).toBe(409);
  });
  test('solo en una reabierta', async () => {
    conBase({ ev: EV_BASE({ ...CONFIRMADA, estado: 'lista' }) });
    expect((await falla(evaluaciones.extenderPlazo(10, BIEN, ADMIN))).status).toBe(409);
  });
});

// ----------------------------------------------------------------------------
describe('outbox: los tipos nuevos, en los dos lados', () => {
  const NUEVOS = ['inicio_evaluacion', 'objetivos_desbloqueados', 'reapertura_evaluacion', 'plazo_por_vencer'];
  const schema = fs.readFileSync(path.join(__dirname, '../../db/schema.sql'), 'utf8');
  const migracion = fs.readFileSync(path.join(__dirname, '../../db/migraciones/2026-11-07-fases-periodo.sql'), 'utf8');
  test('TIPOS, PERMISO_POR_TIPO y el CHECK de esquema y migración dicen lo mismo', () => {
    expect([...outboxRepo.TIPOS].sort()).toEqual(Object.keys(PERMISO_POR_TIPO).sort());
    for (const sqlTexto of [schema, migracion]) {
      const m = /notificaciones_outbox_tipo_check\s+CHECK \(tipo IN \(([^)]*)\)/.exec(sqlTexto);
      expect(m[1].match(/'([a-z_]+)'/g).map((s) => s.slice(1, -1)).sort()).toEqual([...outboxRepo.TIPOS].sort());
    }
    expect(MOTIVOS_CANCELACION).toContain('plazo_cambiado');
  });
  test.each(NUEVOS)('%s lo recibe quien puede completar la evaluación', (tipo) => {
    expect(PERMISO_POR_TIPO[tipo]).toBe('evaluaciones.editar');
  });
  test('encolar programa el envío con proximoIntento, y sin él sale ahora', async () => {
    const client = { query: jest.fn(async () => ({ rowCount: 1 })) };
    const momento = new Date('2026-12-01T13:00:00Z');
    await outboxRepo.encolar(client, { clave: 'c', tipo: 'plazo_por_vencer', cedula: 'E1', contexto: {}, para: 'x', asunto: 'a', cuerpo: 'b', proximoIntento: momento });
    await outboxRepo.encolar(client, { clave: 'd', tipo: 'recordatorio', cedula: 'E1', contexto: {}, para: 'x', asunto: 'a', cuerpo: 'b' });
    expect(client.query.mock.calls[0][1][8]).toBe(momento);
    expect(client.query.mock.calls[1][1][8]).toBeNull();
    expect(client.query.mock.calls[0][0]).toMatch(/COALESCE\(\$9::timestamptz, now\(\)\)/);
  });
});

describe('RBAC', () => {
  test('desbloquear y extender son solo del administrador; confirmar, de quien edita', () => {
    expect(rolesCon('objetivos.desbloquear')).toEqual(['administrador']);
    expect(rolesCon('evaluaciones.reabrir')).toEqual(['administrador']);
    expect(puede(EVALUADOR, 'evaluaciones.editar')).toBe(true);
    expect(puede({ rol: 'superadministrador' }, 'objetivos.desbloquear')).toBe(false);
  });
});

describe('esquema y migración: las mismas funciones (S1)', () => {
  const schema = fs.readFileSync(path.join(__dirname, '../../db/schema.sql'), 'utf8');
  const migracion = fs.readFileSync(path.join(__dirname, '../../db/migraciones/2026-11-07-fases-periodo.sql'), 'utf8');
  const cuerpo = (texto, nombre) => {
    const i = texto.indexOf(`CREATE OR REPLACE FUNCTION public.${nombre}`);
    return texto.slice(i, texto.indexOf('$$;', i)).replace(/\r\n/g, '\n');
  };
  test.each(['fn_periodo_transicion', 'fn_evaluacion_transicion', 'fn_detalle_objetivos_bloqueo'])('%s es idéntica y fija su search_path', (nombre) => {
    expect(cuerpo(migracion, nombre)).toBe(cuerpo(schema, nombre));
    expect(cuerpo(schema, nombre)).toContain('SET search_path = pg_catalog, public, pg_temp');
  });
});
