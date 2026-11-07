// ============================================================================
// H8 — corrección posterior al cierre.
//
// La decisión: un resultado cerrado SÍ se puede corregir (un reclamo formal
// legítimo no puede quedarse sin salida), pero nunca en silencio.
//
// Lo que estos tests protegen, y que es lo NO obvio de la decisión: lo que
// convierte una edición en "corrección" es el SELLO que la evaluación recibió
// al cerrarse, NO el estado actual del período. Si alguien "simplifica" esto a
// un `WHERE periodo.estado = 'cerrado'`, la marca se vuelve evadible por quien
// tendría que respetarla: reabrir el período, editar sin marca, volver a
// cerrar. El test `el camino del período reabierto TAMBIÉN queda marcado` es
// exactamente esa evasión, y debe seguir fallando quien la reintroduzca.
// ============================================================================
// Solo se simula la base: el motor de cálculo corre de verdad, porque el
// puntaje "nuevo" que se audita tiene que ser el que el motor produciría.
jest.mock('../src/config/db');

const db = require('../src/config/db');
const evaluaciones = require('../src/services/evaluaciones.service');

const ADMIN = { rol: 'administrador', correo: 'admin@x', cedula: 'A1' };
const EVALUADOR = { rol: 'evaluador', correo: 'eva@x', cedula: 'E1' };

// Una evaluación reabierta y editable. `cerrada_en` es el sello: NULL = nunca
// fue un resultado oficial; con fecha = ya se cerró y todo cambio es corrección.
const base = (extra = {}) => ({
  id: 10, periodo_id: 7, estado: 'reabierta', cedula_evaluador_actual: 'E1',
  usa_objetivos: true, usa_competencias: false,
  peso_objetivos: 100, peso_competencias: 0,
  puntaje_final: '4.00', puntaje_objetivos: '4.00', puntaje_competencias: null,
  cerrada_en: null, puntaje_al_cierre: null,
  corregida_tras_cierre: false, correcciones: 0, ultima_correccion_motivo: null,
  objetivos_confirmados_en: '2026-01-05T00:00:00Z', plazo_edicion_hasta: '2099-12-31',
  ...extra,
});

// client falso que responde por patrón de SQL y registra lo ejecutado.
function conEvaluacion(ev, { objetivos = [] } = {}) {
  const ejecutado = [];
  const client = {
    ejecutado,
    query: jest.fn(async (sql, params) => {
      ejecutado.push({ sql, params });
      if (/SELECT periodo_id FROM evaluaciones/.test(sql)) return { rows: [{ periodo_id: 7 }] };
      if (/SELECT estado, fase FROM config_periodo/.test(sql)) return { rows: [{ estado: ev.periodo_estado || 'activo', fase: 'evaluacion' }] };
      if (/SELECT \* FROM evaluaciones WHERE id/.test(sql)) return { rows: [ev] };
      if (/FROM detalle_objetivos/.test(sql)) return { rows: objetivos };
      if (/FROM detalle_competencias/.test(sql)) return { rows: [] };
      // El UPDATE que marca la corrección devuelve el contador ya incrementado.
      if (/SET corregida_tras_cierre = TRUE/.test(sql)) {
        return { rows: [{ correcciones: (ev.correcciones || 0) + 1,
                          ultima_correccion_motivo: ev.ultima_correccion_motivo }] };
      }
      return { rows: [], rowCount: 0 };
    }),
  };
  db.tx = jest.fn(async (fn) => fn(client));
  return client;
}

const sqlDe = (c) => c.ejecutado.map((e) => e.sql).join('\n');
const bitacoraDe = (c, accion) => {
  const e = c.ejecutado.find((x) => /INSERT INTO bitacora/.test(x.sql) && x.sql.includes(`'${accion}'`));
  return e ? JSON.parse(e.params[2]) : null;
};

const OBJETIVO_OK = [{
  orden: 1, objetivo: 'Objetivo válido', cumplimiento_minimo: '1', cumplimiento_meta: '2', cumplimiento_supera: '3', resultado_alcanzado: '3', sentido: 'directa', peso_objetivo: '100', puntaje: '5.0', puntaje_ponderado: '5.00',
}];

// ----------------------------------------------------------------------------
describe('editar una evaluación que NUNCA se cerró: no es una corrección', () => {
  test('sin sello, no se marca nada ni se escribe corregir_tras_cierre', async () => {
    const client = conEvaluacion(base({ cerrada_en: null }), { objetivos: OBJETIVO_OK });
    const r = await evaluaciones.guardarParcial(10, { observaciones: 'x' }, EVALUADOR);

    expect(sqlDe(client)).not.toMatch(/SET corregida_tras_cierre = TRUE/);
    expect(bitacoraDe(client, 'corregir_tras_cierre')).toBeNull();
    expect(r.corregida_tras_cierre).toBeUndefined();
  });

  test('una evaluación que quedó SIN TERMINAR al cerrar el período se completa sin marca', async () => {
    // periodos.service::cerrar solo sella las que estaban 'lista'. Esta quedó
    // en_progreso: nunca produjo un resultado oficial, así que terminarla
    // después es completarla, no reescribir el pasado. Marcarla de "corregida"
    // sería una acusación falsa.
    const client = conEvaluacion(
      base({ estado: 'en_progreso', cerrada_en: null, puntaje_final: null }),
      { objetivos: OBJETIVO_OK });
    await evaluaciones.guardarParcial(10, { observaciones: 'x' }, EVALUADOR);
    expect(sqlDe(client)).not.toMatch(/SET corregida_tras_cierre = TRUE/);
  });
});

// ----------------------------------------------------------------------------
describe('editar una evaluación YA CERRADA: es una corrección y queda marcada', () => {
  const CERRADA = () => base({
    cerrada_en: '2026-06-30T00:00:00Z', puntaje_al_cierre: '4.00',
    ultima_correccion_motivo: 'Reclamo formal del colaborador',
  });

  test('marca persistente en la fila, no solo bitácora', async () => {
    const client = conEvaluacion(CERRADA(), { objetivos: OBJETIVO_OK });
    const r = await evaluaciones.guardarParcial(10, { observaciones: 'x' }, EVALUADOR);

    // La marca vive en la evaluación: es lo que leen el PDF y el consolidado
    // sin tener que consultar la bitácora.
    expect(sqlDe(client)).toMatch(/SET corregida_tras_cierre = TRUE/);
    expect(sqlDe(client)).toMatch(/correcciones = correcciones \+ 1/);
    expect(sqlDe(client)).toMatch(/ultima_correccion_en = now\(\)/);
    expect(r.corregida_tras_cierre).toBe(true);
    expect(r.correcciones).toBe(1);
  });

  test('la bitácora guarda el puntaje ANTERIOR y el NUEVO, no solo el hecho', async () => {
    // Saber que "hubo una corrección" no dice si fue de 4.0 a 3.9 o de 2.0 a
    // 5.0. Sin los dos números la marca no sirve para auditar nada.
    const client = conEvaluacion(CERRADA(), { objetivos: OBJETIVO_OK });
    await evaluaciones.guardarParcial(10, { observaciones: 'x' }, EVALUADOR);

    const b = bitacoraDe(client, 'corregir_tras_cierre');
    expect(b).toMatchObject({
      puntaje_anterior: 4,      // el que tenía antes de esta edición
      puntaje_nuevo: 5,         // el recalculado por el motor
      puntaje_al_cierre: 4,     // el oficial congelado, ancla que no se mueve
      vario: true,
      correccion_numero: 1,
      motivo: 'Reclamo formal del colaborador',
    });
  });

  test('registra el motivo capturado en la reapertura', async () => {
    const client = conEvaluacion(CERRADA(), { objetivos: OBJETIVO_OK });
    await evaluaciones.guardarParcial(10, { observaciones: 'x' }, EVALUADOR);
    expect(bitacoraDe(client, 'corregir_tras_cierre').motivo)
      .toBe('Reclamo formal del colaborador');
  });

  test('una corrección que no cambia el puntaje se registra igual, con vario:false', async () => {
    // Corregir un comentario o una observación también es tocar un documento
    // ya cerrado y firmado. Se marca; el `vario` distingue el caso.
    const client = conEvaluacion(
      CERRADA(), { objetivos: [{ orden: 1, objetivo: 'Objetivo válido', cumplimiento_minimo: '1', cumplimiento_meta: '2', cumplimiento_supera: '3', resultado_alcanzado: '3', sentido: 'directa', peso_objetivo: '100', puntaje: '4.0', puntaje_ponderado: '4.00', resultado_alcanzado: '2.5' }] });
    await evaluaciones.guardarParcial(10, { observaciones: 'solo texto' }, EVALUADOR);

    const b = bitacoraDe(client, 'corregir_tras_cierre');
    expect(b.puntaje_anterior).toBe(4);
    expect(b.puntaje_nuevo).toBe(4);
    expect(b.vario).toBe(false);
    expect(sqlDe(client)).toMatch(/SET corregida_tras_cierre = TRUE/);
  });

  test('correcciones sucesivas acumulan, y el puntaje al cierre NO se mueve', async () => {
    const client = conEvaluacion(
      { ...CERRADA(), correcciones: 2, corregida_tras_cierre: true, puntaje_final: '3.50' },
      { objetivos: OBJETIVO_OK });
    const r = await evaluaciones.guardarParcial(10, { observaciones: 'x' }, EVALUADOR);

    expect(r.correcciones).toBe(3);
    const b = bitacoraDe(client, 'corregir_tras_cierre');
    expect(b.puntaje_anterior).toBe(3.5); // el de la corrección anterior
    expect(b.puntaje_al_cierre).toBe(4);  // sigue siendo el original
  });
});

// ----------------------------------------------------------------------------
describe('reabrir — captura el motivo y distingue si toca un resultado cerrado', () => {
  test('sin motivo no se reabre (regla previa, se mantiene)', async () => {
    await expect(evaluaciones.reabrir(10, '', ADMIN)).rejects.toMatchObject({ status: 400 });
    await expect(evaluaciones.reabrir(10, '   ', ADMIN)).rejects.toMatchObject({ status: 400 });
  });

  test('solo el administrador reabre (regla previa, se mantiene)', async () => {
    await expect(evaluaciones.reabrir(10, 'motivo', EVALUADOR))
      .rejects.toMatchObject({ status: 403 });
  });

  test('reabrir una CERRADA guarda el motivo EN LA FILA y lo marca en bitácora', async () => {
    const client = conEvaluacion(base({
      estado: 'lista', cerrada_en: '2026-06-30T00:00:00Z', puntaje_al_cierre: '4.00' }));
    const r = await evaluaciones.reabrir(10, '  Reclamo formal  ', ADMIN);

    // El motivo se persiste: toda edición pasa por reabrir (EDITABLES excluye
    // 'lista'), así que ninguna corrección puede acabar sin motivo.
    const upd = client.ejecutado.find((e) => /SET estado='reabierta'/.test(e.sql));
    expect(upd.sql).toMatch(/ultima_correccion_motivo = CASE WHEN/);
    expect(upd.params.slice(0, 3)).toEqual([10, true, 'Reclamo formal']);  // recortado

    expect(r.tras_cierre).toBe(true);
    expect(bitacoraDe(client, 'reabrir')).toMatchObject({
      motivo: 'Reclamo formal', tras_cierre: true, puntaje_al_cierre: 4 });
  });

  test('reabrir una NO cerrada no toca el motivo de corrección', async () => {
    const client = conEvaluacion(base({ estado: 'lista', cerrada_en: null }));
    const r = await evaluaciones.reabrir(10, 'Ajuste antes de cerrar', ADMIN);

    const upd = client.ejecutado.find((e) => /SET estado='reabierta'/.test(e.sql));
    expect(upd.params[1]).toBe(false);   // el CASE WHEN no aplica
    expect(r.tras_cierre).toBe(false);
    expect(bitacoraDe(client, 'reabrir').tras_cierre).toBe(false);
  });

  test('solo se reabren evaluaciones en estado lista (regla previa)', async () => {
    conEvaluacion(base({ estado: 'en_progreso' }));
    await expect(evaluaciones.reabrir(10, 'motivo', ADMIN)).rejects.toThrow(/lista/);
  });
});

// ----------------------------------------------------------------------------
describe('EL PUNTO CENTRAL: la marca no depende del estado del período', () => {
  test.each(['cerrado', 'activo'])('sellada con período %s: se permite corregir y queda marcada', async (periodo_estado) => {
    // Escenario de evasión: el admin reabre el PERÍODO (queda 'activo'), reabre
    // la evaluación y la edita. Con un control basado en `periodo.estado` esto
    // no dejaría ninguna marca, y sería la vía limpia para reescribir el pasado.
    // Como el sello vive en la evaluación y el cierre no lo borra, se marca
    // igual que por el otro camino.
    //
    // El período se bloquea para serializar; su estado no decide la marca.
    // El sello de la evaluación determina la corrección en ambos estados.
    const client = conEvaluacion(base({
      cerrada_en: '2026-06-30T00:00:00Z', puntaje_al_cierre: '4.00',
      ultima_correccion_motivo: 'Periodo reabierto por error de carga', periodo_estado,
    }), { objetivos: OBJETIVO_OK });

    const r = await evaluaciones.guardarParcial(10, { observaciones: 'x' }, ADMIN);

    expect(r.corregida_tras_cierre).toBe(true);
    expect(bitacoraDe(client, 'corregir_tras_cierre')).toMatchObject({
      puntaje_al_cierre: 4, puntaje_anterior: 4, puntaje_nuevo: 5 });
    // Se consulta y bloquea el período, pero la marca depende del sello.
    expect(sqlDe(client)).toMatch(/config_periodo.*FOR SHARE/);
  });
});

test.each(['40P01','55P03'])('R1: conflicto %s se traduce a 409 reintentable', async code => {
  conEvaluacion(base());
  db.tx.mockRejectedValueOnce(Object.assign(new Error('conflicto'), { code }));
  await expect(evaluaciones.marcarLista(10, ADMIN)).rejects.toMatchObject({status:409,message:expect.stringContaining('intenta de nuevo')});
});
