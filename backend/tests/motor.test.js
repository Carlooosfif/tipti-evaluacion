// ============================================================================
// Pruebas unitarias del MOTOR DE CÁLCULO (módulo crítico — RB-08: los
// cálculos deben replicar exactamente la lógica de los formatos fuente).
// ============================================================================
const motor = require('../src/services/motor.service');

const RANGOS = [
  { limite_inferior: 0.00, puntaje: 1 },
  { limite_inferior: 0.60, puntaje: 2 },
  { limite_inferior: 0.80, puntaje: 3 },
  { limite_inferior: 0.95, puntaje: 4 },
  { limite_inferior: 1.10, puntaje: 5 },
];

describe('escalaDesdeCumplimiento (conversión por rangos)', () => {
  test.each([
    [0.30, 1], [0.60, 2], [0.79, 2], [0.80, 3],
    [0.94, 3], [0.95, 4], [1.09, 4], [1.10, 5], [1.50, 5],
  ])('cumplimiento %f -> escala %i', (c, esperado) => {
    expect(motor.escalaDesdeCumplimiento(c, RANGOS)).toBe(esperado);
  });
  test('cumplimiento null -> escala null (dato pendiente)', () => {
    expect(motor.escalaDesdeCumplimiento(null, RANGOS)).toBeNull();
  });
});

describe('puntajeObjetivos (promedio ponderado por ítem)', () => {
  test('pondera por el peso de cada objetivo', () => {
    expect(motor.puntajeObjetivos([
      { escala: 5, ponderacion_item: 60 },
      { escala: 3, ponderacion_item: 40 },
    ])).toBe(4.2); // (5*60 + 3*40) / 100
  });
  test('sin objetivos con escala -> null', () => {
    expect(motor.puntajeObjetivos([{ escala: null, ponderacion_item: 100 }])).toBeNull();
    expect(motor.puntajeObjetivos([])).toBeNull();
  });
});

describe('puntajeCompetencias (media de medias por competencia)', () => {
  test('replica AVERAGE de promedios, NO media de ítems (fórmula del archivo)', () => {
    const items = [
      // Competencia A: 2 ítems con 5 -> media 5
      { competencia: 'A', puntaje: 5 }, { competencia: 'A', puntaje: 5 },
      // Competencia B: 4 ítems con 1 -> media 1
      { competencia: 'B', puntaje: 1 }, { competencia: 'B', puntaje: 1 },
      { competencia: 'B', puntaje: 1 }, { competencia: 'B', puntaje: 1 },
    ];
    // Media de medias = (5 + 1) / 2 = 3.  (La media de ítems sería 2.33:
    // si este test falla con 2.33, el motor rompió la lógica del formato.)
    expect(motor.puntajeCompetencias(items)).toBe(3);
  });
  test('ignora ítems sin calificar para el parcial', () => {
    expect(motor.puntajeCompetencias([
      { competencia: 'A', puntaje: 4 }, { competencia: 'A', puntaje: null },
    ])).toBe(4);
  });
});

describe('calcular (puntaje final con pesos snapshot)', () => {
  const evQ24 = {
    usa_objetivos: true, usa_competencias: true, usa_comportamientos: false,
    peso_objetivos: 80, peso_competencias: 20, peso_comportamientos: 0,
  };
  test('final ponderado exacto con el snapshot 80/20 de ED-1A2', () => {
    const r = motor.calcular(evQ24, {
      objetivos: [{ escala: 4, ponderacion_item: 100 }],
      competencias: [{ competencia: 'A', puntaje: 3 }],
      comportamientos: [],
    });
    expect(r.puntaje_final).toBe(3.8); // 4*0.8 + 3*0.2
  });
  test('sección usada sin datos -> final null (evaluación incompleta)', () => {
    const r = motor.calcular(evQ24, {
      objetivos: [{ escala: 4, ponderacion_item: 100 }],
      competencias: [], comportamientos: [],
    });
    expect(r.puntaje_objetivos).toBe(4);
    expect(r.puntaje_final).toBeNull();
  });
  test('Q1/Q3: solo objetivos con peso 100', () => {
    const r = motor.calcular(
      { usa_objetivos: true, usa_competencias: false, usa_comportamientos: false,
        peso_objetivos: 100, peso_competencias: 0, peso_comportamientos: 0 },
      { objetivos: [{ escala: 5, ponderacion_item: 50 }, { escala: 3, ponderacion_item: 50 }],
        competencias: [], comportamientos: [] });
    expect(r.puntaje_final).toBe(4);
  });
});
