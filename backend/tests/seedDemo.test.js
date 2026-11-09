// ============================================================================
// Base de pruebas mínima (seed 'demo'): db/seed/demo.json y
// db/seed/demo-colaboradores.csv. Plan: docs/revisiones/2026-10-29-seed-plan.md.
//
// db/seed/seed.py inserta el JSON tal cual, así que lo que aquí se comprueba es
// lo que queda en la base:
//   - los archivos versionados son EXACTAMENTE lo que genera el script hoy
//     (si alguien cambia el motor, los catálogos o el script, este test pide
//     regenerarlos con `npm run seed:demo`);
//   - cada puntaje es el que calcula el motor real;
//   - las invariantes del lote 1 de la auditoría (pesos > 0 y <= 100 con suma
//     exacta 100, metas en orden estricto según el sentido, puntajes en
//     [0,5], 'lista' con puntaje y fecha_lista) se cumplen por construcción;
//   - la historia da la tendencia prevista a cada empleado;
//   - el CSV de ejemplo da «sin cambios» sobre la base sembrada y 8 altas
//     sobre una base sin ellos, con el núcleo real de la carga.
// ============================================================================
jest.mock('../src/config/db');

const fs = require('fs');
const path = require('path');
const db = require('../src/config/db');
const motor = require('../src/services/motor.service');
const { construirDemo, csvDemo, serializar, etiquetaDebil, RUTA_JSON, RUTA_CSV, DOMINIO,
        DIAS_ACTIVACION_DEMO } = require('../scripts/seed-demo');
const { verificadorEcuatorianoValido } = require('../src/utils/cargaColaboradores.util');
const { fechaInicioPeriodo, fechaFinPeriodo, sumarDias } = require('../src/utils/periodo.util');

const demo = construirDemo();
const evaluaciones = demo.periodos.flatMap((p) => p.evaluaciones.map((e) => ({ p, e })));
const centesimas = (v) => Math.round(Number(v) * 100);

describe('los archivos versionados son los que genera el script', () => {
  test('demo.json', () => {
    expect(fs.readFileSync(RUTA_JSON, 'utf8')).toBe(serializar(demo));
  });
  test('demo-colaboradores.csv', () => {
    expect(fs.readFileSync(RUTA_CSV, 'utf8')).toBe(csvDemo(demo));
  });
});

describe('contenido pedido', () => {
  test('empresa: trimestral, 60 días de activación (demo) y solo el dominio de pruebas', () => {
    expect(demo.empresa).toMatchObject({ frecuencia_evaluacion: 'trimestral',
      dias_activacion_periodo: DIAS_ACTIVACION_DEMO, dominios_correo: [DOMINIO] });
    expect(DIAS_ACTIVACION_DEMO).toBe(60);
  });

  test('cuentas: superadmin y admin de tipti-evaluacion.com; ningún Gmail personal en los archivos (D2)', () => {
    expect(demo.cuentas.map((c) => [c.correo, c.rol])).toEqual([
      ['carlos.ochoa@tipti-evaluacion.com', 'superadministrador'],
      ['admin@tipti-evaluacion.com', 'administrador']]);
    expect(fs.readFileSync(RUTA_JSON, 'utf8')).not.toMatch(/gmail/i);
    expect(fs.readFileSync(RUTA_CSV, 'utf8')).not.toMatch(/gmail/i);
  });

  test('el evaluador y los 7 empleados, con formatos repartidos y cédulas ecuatorianas válidas', () => {
    const correos = demo.colaboradores.map((c) => c.correo);
    expect(correos).toEqual(['evaluador@tipti-evaluacion.com',
      ...[1, 2, 3, 4, 5, 6, 7].map((n) => `empleado${n}@tipti-evaluacion.com`), 'gerente@tipti-evaluacion.com']);
    expect(new Set(demo.colaboradores.map((c) => c.formato_codigo))).toEqual(new Set(['ED-1A2', 'ED-3A4', 'ED-5A6', 'ED-7A8', null]));
    for (const c of demo.colaboradores) {
      expect(c.cedula).toMatch(/^\d{10}$/);
      expect(verificadorEcuatorianoValido(c.cedula)).toBe(true);
    }
    // Ninguna coincide con la fuente corporativa simulada.
    const fuente = new Set(JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'db', 'fuente',
      'fuente_corporativa.json'), 'utf8')).map((f) => String(f.cedula)));
    expect(demo.colaboradores.filter((c) => fuente.has(c.cedula))).toEqual([]);
  });

  test('el Gerente General no es sujeto y evalúa al evaluador; los empleados conservan su evaluador', () => {
    const [evaluador, ...resto] = demo.colaboradores;
    const gerente = resto.at(-1);
    const empleados = resto.slice(0, -1);
    expect(gerente).toMatchObject({ correo: 'gerente@tipti-evaluacion.com', rol: 'evaluador', no_sujeto_evaluacion: true,
      formato_codigo: null, correo_evaluador: null });
    expect(evaluador).toMatchObject({ rol: 'evaluador', formato_codigo: 'ED-5A6',
      correo_evaluador: gerente.correo });
    expect(empleados.every((e) => e.rol === null && e.correo_evaluador === evaluador.correo)).toBe(true);
  });

  test('5 períodos trimestrales cerrados, 2025-Q3 a 2026-Q3, y 35 evaluaciones', () => {
    expect(demo.periodos.map((p) => p.etiqueta)).toEqual(['2025-Q3', '2025-Q4', '2026-Q1', '2026-Q2', '2026-Q3']);
    expect(evaluaciones).toHaveLength(35);
  });

  test('las competencias y los formatos son los del catálogo de Tipti', () => {
    expect(demo.formatos.map((f) => f.codigo)).toEqual(['ED-1A2', 'ED-3A4', 'ED-5A6', 'ED-7A8']);
    for (const f of demo.formatos) {
      expect(f.competencias).toHaveLength(6);
      for (const n of [1, 2, 3, 4]) {
        const suma = f.matriz.filter((m) => m.numero_periodo === n && m.aplica).reduce((a, m) => a + m.peso, 0);
        expect(suma).toBe(100);
      }
    }
  });
});

describe('cada puntaje es el del motor real', () => {
  test.each(evaluaciones.map(({ p, e }) => [p.etiqueta, e.correo_colaborador, e]))('%s %s', (_p, _c, e) => {
    for (const o of e.objetivos) {
      expect(motor.puntajeDesdeResultado(o)).toBe(o.puntaje);
      expect(o.puntaje_ponderado).toBe(motor.round2((o.puntaje * o.peso_objetivo) / 100));
    }
    const p = motor.calcular(e, { objetivos: e.objetivos, competencias: e.competencias });
    expect({ puntaje_objetivos: e.puntaje_objetivos, puntaje_competencias: e.puntaje_competencias,
             puntaje_final: e.puntaje_final }).toEqual(p);
  });
});

describe('invariantes del lote 1 de la auditoría', () => {
  test.each(evaluaciones.map(({ p, e }) => [p.etiqueta, e.correo_colaborador, p, e]))('%s %s', (_e, _c, p, e) => {
    // Pesos de objetivos: finitos, > 0 y <= 100; suma EXACTA de 100 en centésimas.
    for (const o of e.objetivos) {
      expect(Number.isFinite(o.peso_objetivo) && o.peso_objetivo > 0 && o.peso_objetivo <= 100).toBe(true);
    }
    expect(e.objetivos.reduce((a, o) => a + centesimas(o.peso_objetivo), 0)).toBe(10000);
    // Metas en orden estricto según el sentido; todo finito.
    for (const o of e.objetivos) {
      const [min, meta, sup] = [o.cumplimiento_minimo, o.cumplimiento_meta, o.cumplimiento_supera];
      for (const v of [min, meta, sup, o.resultado_alcanzado]) expect(Number.isFinite(v)).toBe(true);
      if (o.sentido === 'directa') expect(min < meta && meta < sup).toBe(true);
      else expect(min > meta && meta > sup).toBe(true);
      expect(o.objetivo.trim()).not.toBe('');
    }
    // Puntajes en [0,5]; competencias enteras 1..5.
    for (const v of [e.puntaje_objetivos, e.puntaje_competencias, e.puntaje_final, e.puntaje_al_cierre]) {
      if (v !== null) expect(v >= 0 && v <= 5).toBe(true);
    }
    for (const c of e.competencias) expect(Number.isInteger(c.puntaje) && c.puntaje >= 1 && c.puntaje <= 5).toBe(true);
    // 'lista' con puntaje y fecha_lista; snapshot coherente (usa_* = peso > 0, suma 100).
    expect(e.estado).toBe('lista');
    expect(e.puntaje_final).not.toBeNull();
    expect(e.fecha_lista).toBeTruthy();
    expect(e.usa_objetivos).toBe(e.peso_objetivos > 0);
    expect(e.usa_competencias).toBe(e.peso_competencias > 0);
    expect(e.peso_objetivos + e.peso_competencias).toBe(100);
    expect(e.usa_competencias).toBe(e.competencias.length > 0);
    // Sello de cierre como lo deja periodos.service::cerrar.
    expect(e.cerrada_en).toBe(p.cerrado_en);
    expect(e.puntaje_al_cierre).toBe(e.puntaje_final);
  });
});

describe('fechas coherentes con cada período', () => {
  test.each(demo.periodos.map((p) => [p.etiqueta, p]))('%s', (_e, p) => {
    expect(p.fecha_inicio).toBe(fechaInicioPeriodo(p.anio, p.numero_periodo, 4));
    expect(p.fecha_fin).toBe(fechaFinPeriodo(p.anio, p.numero_periodo, 4));
    const t = (s) => new Date(s).getTime();
    expect(t(p.cerrado_en)).toBeGreaterThan(t(`${p.fecha_fin}T23:59:59-05:00`));
    expect(t(p.cerrado_en)).toBeLessThan(t('2026-10-29T00:00:00-05:00'));
    for (const e of p.evaluaciones) {
      // Creada dentro de la ventana de activación (inicio + 30 días, la regla por defecto).
      expect(t(e.fecha_creacion)).toBeGreaterThanOrEqual(t(`${p.fecha_inicio}T00:00:00-05:00`));
      expect(t(e.fecha_creacion)).toBeLessThanOrEqual(t(`${sumarDias(p.fecha_inicio, 30)}T23:59:59-05:00`));
      expect(t(e.fecha_lista)).toBeGreaterThan(t(e.fecha_creacion));
      expect(t(e.fecha_lista)).toBeLessThan(t(p.cerrado_en));
    }
  });
});

describe('trayectorias para la analítica', () => {
  test('cada empleado da la etiqueta prevista con las reglas de features.py', () => {
    for (const t of demo.trayectorias) expect([t.correo, t.etiqueta_debil]).toEqual([t.correo, t.prevista]);
  });
  test('2 en mejora, 2 estables, 2 en declive y 1 irregular', () => {
    const n = (k) => demo.trayectorias.filter((t) => t.prevista === k).length;
    expect([n('mejora_sostenida'), n('estable'), n('declive'), n('volatil')]).toEqual([2, 2, 2, 1]);
  });
  test('la réplica de etiqueta_debil reconoce los cuatro casos', () => {
    expect(etiquetaDebil([2, 2.5, 3, 3.5, 4])).toBe('mejora_sostenida');
    expect(etiquetaDebil([4, 3.5, 3, 2.5, 2])).toBe('declive');
    expect(etiquetaDebil([3, 3.1, 3, 3.1, 3])).toBe('estable');
    expect(etiquetaDebil([2, 4, 2, 4, 2])).toBe('volatil');
  });
});

// ----------------------------------------------------------------------------
// El CSV de ejemplo con el núcleo REAL de la carga (lectura, planificador y
// huella): solo la base se simula, con el contexto que dejaría el seed.
describe('demo-colaboradores.csv con la carga real', () => {
  const carga = require('../src/services/cargaColaboradores.service');
  const fila = (c, origen) => ({ cedula: c.cedula, nombre_completo: c.nombre_completo, correo: c.correo,
    cargo: c.cargo, area: c.area ?? null, nivel: c.nivel ?? null, region: c.region ?? null, ciudad: c.ciudad ?? null,
    correo_evaluador: c.correo_evaluador ?? null, formato_codigo: c.formato_codigo ?? null, rol: c.rol,
    fecha_ingreso: c.fecha_ingreso ?? null, activo_app: true, origen, es_muestra: false });
  const cuentas = demo.cuentas.map((c) => fila(c, 'manual'));
  const sembrados = demo.colaboradores.map((c) => fila(c, 'csv'));
  const contexto = ({ colaboradores, formatos = demo.formatos }) => {
    db.tx = jest.fn(async (fn) => fn({ query: async (sql) => {
      if (/FROM colaboradores ORDER BY cedula/.test(sql)) return { rows: colaboradores };
      if (/SELECT codigo, activo FROM formatos/.test(sql)) return { rows: formatos.map((f) => ({ codigo: f.codigo, activo: true })) };
      if (/dominios_correo FROM config_empresa/.test(sql)) return { rows: [{ dominios_correo: demo.empresa.dominios_correo }] };
      return { rows: [] };
    } }));
  };
  const archivo = () => fs.readFileSync(RUTA_CSV);

  test('sobre la base ya sembrada: 9 filas «sin cambios»', async () => {
    contexto({ colaboradores: [...cuentas, ...sembrados] });
    const r = await carga.vistaPrevia(archivo(), 'demo-colaboradores.csv');
    expect(r.resumen).toMatchObject({ total: 9, sin_cambios: 9, nuevos: 0, modificados: 0, rechazados: 0 });
  });

  test('sobre una base sin ellos: 9 altas, los evaluadores valen aunque lleguen en el mismo archivo', async () => {
    contexto({ colaboradores: cuentas });
    const r = await carga.vistaPrevia(archivo(), 'demo-colaboradores.csv');
    expect(r.resumen).toMatchObject({ total: 9, nuevos: 9, rechazados: 0 });
  });

  test('sobre una base sin los formatos: cada fila rechazada con su motivo, nunca un error', async () => {
    contexto({ colaboradores: cuentas, formatos: [] });
    const r = await carga.vistaPrevia(archivo(), 'demo-colaboradores.csv');
    expect(r.resumen.rechazados).toBe(8);
    expect(r.filas.filter(f => f.motivos.length).every((f) => f.motivos.some((m) => /no existe ese formato|evaluador/.test(m.motivo)))).toBe(true);
  });
});

// ----------------------------------------------------------------------------
// Historial importado de demo (2026-11-09): src/recursos/demo-historial.csv, para
// «Descargar CSV demo». La instalación publicada tiene a los 7 empleados de la
// demo, así que debe cargarse SIN RECHAZOS sobre la base sembrada (D8).
describe('demo-historial.csv', () => {
  const { historialDemo, csvHistorialDemo, seriesCompletas, RUTA_CSV_HISTORIAL,
          PERIODOS_HISTORIA, EMPLEADOS } = require('../scripts/seed-demo');
  const { planificarHistorial } = require('../src/utils/cargaHistorial.util');
  const { leerCsv } = require('../src/utils/csv.util');
  const { crudoDesdeCampos } = require('../src/utils/cargaColaboradores.util');
  const { mapearCabeceraHistorial } = require('../src/utils/cargaHistorial.util');
  const zona = require('../src/config/zona');
  const historial = historialDemo(demo);

  test('el archivo versionado es el que genera el script', () => {
    expect(fs.readFileSync(RUTA_CSV_HISTORIAL, 'utf8')).toBe(csvHistorialDemo(demo));
  });

  test('2024-Q3 a 2025-Q2 para los 7 empleados: 28 filas, anteriores a la base sembrada', () => {
    expect(PERIODOS_HISTORIA).toEqual([[2024, 3], [2024, 4], [2025, 1], [2025, 2]]);
    expect(historial).toHaveLength(28);
    expect(new Set(historial.map((h) => h.cedula))).toEqual(new Set(EMPLEADOS.map((e) => e.cedula)));
    const primero = demo.periodos[0];
    for (const h of historial) expect(h.anio * 10 + h.trimestre).toBeLessThan(primero.anio * 10 + primero.numero_periodo);
  });

  test('puntajes en [0,5] con 2 decimales, y el final es la ponderación del formato de ese trimestre', () => {
    const porCodigo = new Map(demo.formatos.map((f) => [f.codigo, f]));
    for (const h of historial) {
      const e = EMPLEADOS.find((x) => x.cedula === h.cedula);
      const pesos = { objetivos: 0, competencias: 0 };
      for (const m of porCodigo.get(e.formato).matriz) if (m.numero_periodo === h.trimestre && m.aplica) pesos[m.seccion] = m.peso;
      for (const v of [h.puntaje_objetivos, h.puntaje_competencias, h.puntaje_final].filter((x) => x !== null)) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(5);
        expect(centesimas(v) / 100).toBe(v);
      }
      expect(h.puntaje_objetivos === null).toBe(pesos.objetivos === 0);
      expect(h.puntaje_competencias === null).toBe(pesos.competencias === 0);
      expect(h.puntaje_final).toBe(motor.round2(((h.puntaje_objetivos ?? 0) * pesos.objetivos
        + (h.puntaje_competencias ?? 0) * pesos.competencias) / 100));
    }
  });

  test('cada serie de 9 puntos (4 importados + 5 reales) da la etiqueta prevista', () => {
    for (const t of seriesCompletas(demo)) {
      expect(t.serie).toHaveLength(9);
      expect(t.etiqueta_debil).toBe(t.prevista);
    }
  });

  test('D8: sobre la base demo sembrada se carga SIN rechazos, con el planificador real y el «hoy» real', () => {
    const archivo = leerCsv(fs.readFileSync(RUTA_CSV_HISTORIAL));
    const { indices, errores } = mapearCabeceraHistorial(archivo.cabecera);
    expect(errores).toEqual([]);
    const entradas = archivo.filas.map((f) => ({ fila: f.numero, crudo: crudoDesdeCampos(f.campos, indices) }));
    const contexto = {
      personas: [...demo.cuentas.map((c) => ({ ...c, no_sujeto_evaluacion: false, activo_app: true })),
        ...demo.colaboradores.map((c) => ({ ...c, no_sujeto_evaluacion: !!c.no_sujeto_evaluacion, activo_app: true }))],
      evaluaciones: demo.periodos.flatMap((p) => p.evaluaciones.map((e) => ({ cedula: e.cedula, anio: p.anio,
        numero_periodo: p.numero_periodo }))),
      importados: [],
    };
    const plan = planificarHistorial(entradas, contexto, { hoy: zona.hoy() });
    expect(plan.filas.filter((f) => f.accion === 'rechazada')).toEqual([]);
    expect(plan.resumen).toEqual({ total: 28, validas: 28, rechazadas: 0, con_avisos: 0, personas: 7 });
    expect(plan.aplicable).toBe(true);
  });
});
