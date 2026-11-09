// ============================================================================
// Núcleo de decisión del historial importado (2026-11-09): cada regla de la
// sección 6 del plan (docs/revisiones/2026-11-09-csv-historial-plan.md), con su
// columna y motivo, la cabecera, la huella y «hoy» en Guayaquil.
// ============================================================================
const { COLUMNAS_HISTORIAL, CLAVES_HISTORIAL, mapearCabeceraHistorial, leerPuntaje,
        planificarHistorial, huellaHistorial, puntajeSql } = require('../src/utils/cargaHistorial.util');
const zona = require('../src/config/zona');

const HOY = '2026-11-09';
const persona = (cedula, extra = {}) => ({ cedula, nombre_completo: `Persona ${cedula}`, rol: null,
  no_sujeto_evaluacion: false, activo_app: true, ...extra });
const CONTEXTO = {
  personas: [persona('0900000001'), persona('0900000002'),
    persona('MADMIN0001', { rol: 'administrador' }), persona('M000000000', { rol: 'superadministrador' }),
    persona('0900000009', { no_sujeto_evaluacion: true, rol: 'evaluador' }),
    persona('0900000005', { activo_app: false })],
  evaluaciones: [{ cedula: '0900000001', anio: 2025, numero_periodo: 3 }],
  importados: [{ cedula: '0900000002', anio: 2024, numero_periodo: 1, lote_id: 4 }],
};
const fila = (n, crudo) => ({ fila: n, crudo: { cedula: '0900000001', anio: '2024', trimestre: '3',
  puntaje_objetivos: '3.5', puntaje_competencias: '3,25', puntaje_final: '3.40', ...crudo } });
const plan = (entradas, ctx = CONTEXTO, hoy = HOY) => planificarHistorial(entradas, ctx, { hoy });
const motivosDe = (p, n = 0) => p.filas[n].motivos;

describe('cabecera y plantilla', () => {
  test('las columnas son las de la plantilla, sin frecuencia (sistema solo trimestral)', () => {
    expect(CLAVES_HISTORIAL).toEqual(['cedula', 'anio', 'trimestre', 'puntaje_objetivos',
      'puntaje_competencias', 'puntaje_final']);
    expect(CLAVES_HISTORIAL).not.toContain('frecuencia');
  });

  test('alias y tildes: «Año», «Cédula», «Número período»', () => {
    const { indices, errores } = mapearCabeceraHistorial(['Cédula', 'Año', 'Número período', 'Puntaje final']);
    expect(errores).toEqual([]);
    expect(Object.keys(indices)).toEqual(['cedula', 'anio', 'trimestre', 'puntaje_final']);
  });

  test('una columna «frecuencia» se rechaza como desconocida; faltan las obligatorias', () => {
    const { errores } = mapearCabeceraHistorial(['cedula', 'frecuencia', 'puntaje_objetivos']);
    expect(errores.join(' | ')).toMatch(/columnas desconocidas: frecuencia/);
    for (const c of ['anio', 'trimestre', 'puntaje_final']) expect(errores.join(' | ')).toMatch(`falta la columna «${c}»`);
  });

  test('los parciales son columnas opcionales', () => {
    expect(COLUMNAS_HISTORIAL.filter((c) => c.obligatoria).map((c) => c.clave))
      .toEqual(['cedula', 'anio', 'trimestre', 'puntaje_final']);
  });
});

describe('puntajes: [0,5], 2 decimales, punto o coma, sin redondear', () => {
  test.each([['0', 0], ['5', 5], ['3,75', 3.75], ['3.75', 3.75], ['4.5', 4.5], ['', null], ['  2,10 ', 2.1]])(
    '%j -> %j', (t, v) => { expect(leerPuntaje(t)).toEqual({ valor: v }); });
  test.each([['5.01', /entre 0 y 5/], ['5,01', /entre 0 y 5/], ['3.755', /más de 2 decimales/],
    ['-1', /número de 0 a 5/], ['tres', /número de 0 a 5/], ['NaN', /número de 0 a 5/], ['1e0', /número de 0 a 5/],
    ['3,7,5', /número de 0 a 5/]])('%j se rechaza', (t, re) => { expect(leerPuntaje(t).error).toMatch(re); });
  test('puntajeSql da el texto exacto para NUMERIC(4,2)', () => {
    expect(puntajeSql(3.1)).toBe('3.10');
    expect(puntajeSql(null)).toBeNull();
  });
});

describe('reglas por fila', () => {
  test('una fila válida', () => {
    const p = plan([fila(2)]);
    expect(p.filas[0]).toMatchObject({ fila: 2, cedula: '0900000001', nombre: 'Persona 0900000001', anio: 2024,
      trimestre: 3, periodo: '2024-Q3', puntaje_objetivos: 3.5, puntaje_competencias: 3.25, puntaje_final: 3.4,
      accion: 'valida', motivos: [] });
    expect(p.resumen).toEqual({ total: 1, validas: 1, rechazadas: 0, con_avisos: 0, personas: 1 });
    expect(p.aplicable).toBe(true);
  });

  test.each([
    ['cédula inexistente', { cedula: '0999999999' }, 'cedula', /no existe en la base maestra/],
    ['cédula vacía', { cedula: ' ' }, 'cedula', /falta la cédula/],
    ['administrador', { cedula: 'MADMIN0001' }, 'cedula', /cuenta de sistema/],
    ['superadministrador', { cedula: 'M000000000' }, 'cedula', /cuenta de sistema/],
    ['no sujeto', { cedula: '0900000009' }, 'cedula', /no sujeta a evaluación/],
    ['año corto', { anio: '24' }, 'anio', /año de 2000 a 2100/],
    ['año fuera', { anio: '1999' }, 'anio', /año de 2000 a 2100/],
    ['trimestre 0', { trimestre: '0' }, 'trimestre', /1, 2, 3 o 4/],
    ['trimestre 5', { trimestre: '5' }, 'trimestre', /1, 2, 3 o 4/],
    ['trimestre Q3', { trimestre: 'Q3' }, 'trimestre', /1, 2, 3 o 4/],
    ['final vacío', { puntaje_final: '' }, 'puntaje_final', /falta el puntaje final/],
    ['final 5,01', { puntaje_final: '5,01' }, 'puntaje_final', /entre 0 y 5/],
    ['objetivos con 3 decimales', { puntaje_objetivos: '3.333' }, 'puntaje_objetivos', /más de 2 decimales/],
    ['evaluación real en ese trimestre', { anio: '2025', trimestre: '3' }, 'trimestre', /ya tiene una evaluación en el sistema para 2025-Q3/],
    ['ya importado', { cedula: '0900000002', anio: '2024', trimestre: '1' }, 'trimestre', /ya hay un resultado importado para 2024-Q1 \(lote 4\)/],
    ['trimestre en curso', { anio: '2026', trimestre: '4' }, 'trimestre', /termina el 31\/12\/2026: solo se importan períodos terminados/],
    ['futuro', { anio: '2027', trimestre: '1' }, 'trimestre', /solo se importan períodos terminados/],
  ])('%s: rechazada con columna y motivo', (_n, crudo, columna, motivo) => {
    const p = plan([fila(2, crudo)]);
    expect(p.filas[0].accion).toBe('rechazada');
    expect(motivosDe(p)).toEqual(expect.arrayContaining([expect.objectContaining({ columna, motivo: expect.stringMatching(motivo) })]));
    expect(p.aplicable).toBe(false);
  });

  test('la evaluación real de OTRA persona en ese trimestre no impide importar', () => {
    expect(plan([fila(2, { cedula: '0900000002', anio: '2025', trimestre: '3' })]).filas[0].accion).toBe('valida');
  });

  test('una persona inactiva se importa con aviso (D11)', () => {
    const p = plan([fila(2, { cedula: '0900000005' })]);
    expect(p.filas[0].accion).toBe('valida');
    expect(p.filas[0].avisos.join()).toMatch(/inactiva/);
  });

  test('sin parciales: válida con aviso (D3)', () => {
    const p = plan([fila(2, { puntaje_objetivos: '', puntaje_competencias: '' })]);
    expect(p.filas[0]).toMatchObject({ accion: 'valida', puntaje_objetivos: null, puntaje_competencias: null });
    expect(p.filas[0].avisos.join()).toMatch(/solo se importa el final/);
  });

  test('no se exige que el final sea la ponderación de los parciales (D3)', () => {
    expect(plan([fila(2, { puntaje_objetivos: '1', puntaje_competencias: '1', puntaje_final: '5' })]).filas[0].accion)
      .toBe('valida');
  });

  test('una celda bajo una columna sin título rechaza la fila', () => {
    const p = plan([{ ...fila(2), sobrantes: [{ columna: 8, valor: 'x' }] }]);
    expect(motivosDe(p)[0]).toMatchObject({ columna: 'columna 8', valor: 'x' });
  });

  test('el mismo período repetido en el archivo rechaza TODAS esas filas', () => {
    const p = plan([fila(2), fila(3, { puntaje_final: '2' }), fila(4, { trimestre: '4' })]);
    expect(p.filas.map((f) => f.accion)).toEqual(['rechazada', 'rechazada', 'valida']);
    expect(motivosDe(p, 0)[0].motivo).toMatch(/repetido para esta cédula en el archivo \(filas 2, 3\)/);
    expect(p.resumen).toMatchObject({ total: 3, validas: 1, rechazadas: 2 });
  });

  test('todo o nada (D5): una sola rechazada deja el plan no aplicable', () => {
    const p = plan([fila(2), fila(3, { cedula: '0999999999' })]);
    expect(p.resumen.validas).toBe(1);
    expect(p.aplicable).toBe(false);
  });

  test('sin filas: no aplicable', () => {
    expect(plan([]).aplicable).toBe(false);
  });

  test('sin «hoy» no planifica: un descuido no puede saltarse la regla del futuro', () => {
    expect(() => planificarHistorial([fila(2)], CONTEXTO, {})).toThrow(/hoy/);
  });
});

describe('«hoy» es el de Guayaquil, y el último día del trimestre aún no está terminado', () => {
  test('2026-Q3 termina el 30/09: el 30/09 se rechaza, el 01/10 se acepta', () => {
    const q3 = [fila(2, { anio: '2026', trimestre: '3' })];
    expect(plan(q3, CONTEXTO, '2026-09-30').filas[0].accion).toBe('rechazada');
    expect(plan(q3, CONTEXTO, '2026-10-01').filas[0].accion).toBe('valida');
  });

  test('el 30/09 a las 20:00 de Guayaquil ya es 01/10 en UTC, pero sigue siendo 30/09', () => {
    const hoy = zona.hoy(new Date('2026-10-01T01:00:00Z'));
    expect(hoy).toBe('2026-09-30');
    expect(plan([fila(2, { anio: '2026', trimestre: '3' })], CONTEXTO, hoy).filas[0].accion).toBe('rechazada');
  });
});

describe('huella', () => {
  test('cambia con el archivo y con el contexto, no entre dos cálculos iguales', () => {
    const p1 = plan([fila(2)]);
    expect(huellaHistorial(p1, 'a'.repeat(64))).toBe(huellaHistorial(plan([fila(2)]), 'a'.repeat(64)));
    expect(huellaHistorial(p1, 'a'.repeat(64))).not.toBe(huellaHistorial(p1, 'b'.repeat(64)));
    const otro = { ...CONTEXTO, evaluaciones: [...CONTEXTO.evaluaciones, { cedula: '0900000001', anio: 2024, numero_periodo: 3 }] };
    expect(huellaHistorial(plan([fila(2)], otro), 'a'.repeat(64))).not.toBe(huellaHistorial(p1, 'a'.repeat(64)));
  });
});
