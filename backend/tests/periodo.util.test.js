// ============================================================================
// Pruebas unitarias de periodo.util (Fase 2 — ciclo de evaluación
// configurable): estas funciones puras son las que REEMPLAZAN el viejo
// `if (esQ24) ... else ...` cableado en periodos.service.js::activar. Probar
// configDesdeSecciones con la matriz real de Tipti confirma que, para cada
// trimestre, se obtienen EXACTAMENTE los mismos pesos que la regla vieja
// producía (RB-01: preservar el comportamiento de Tipti).
// ============================================================================
const { FRECUENCIAS, PERIODOS_POR_ANIO, periodosPorAnio,
        etiquetaPeriodo, configDesdeSecciones } = require('../src/utils/periodo.util');

describe('periodosPorAnio', () => {
  test.each([
    ['anual', 1], ['semestral', 2], ['cuatrimestral', 3],
    ['trimestral', 4], ['bimensual', 6], ['mensual', 12],
  ])('%s -> %i períodos/año', (frecuencia, esperado) => {
    expect(periodosPorAnio(frecuencia)).toBe(esperado);
  });

  test('frecuencia desconocida -> null', () => {
    expect(periodosPorAnio('quincenal')).toBeNull();
  });

  test('FRECUENCIAS enumera las 6 soportadas', () => {
    expect(FRECUENCIAS.sort()).toEqual(
      ['anual', 'bimensual', 'cuatrimestral', 'mensual', 'semestral', 'trimestral'].sort());
    expect(Object.keys(PERIODOS_POR_ANIO)).toHaveLength(6);
  });
});

describe('etiquetaPeriodo', () => {
  test('trimestral: 2026-Q3', () => {
    expect(etiquetaPeriodo(2026, 3, 'trimestral')).toBe('2026-Q3');
  });
  test('mensual: 2026-M07 (con cero a la izquierda)', () => {
    expect(etiquetaPeriodo(2026, 7, 'mensual')).toBe('2026-M07');
  });
  test('semestral: 2026-S1', () => {
    expect(etiquetaPeriodo(2026, 1, 'semestral')).toBe('2026-S1');
  });
  test('cuatrimestral: 2026-C2', () => {
    expect(etiquetaPeriodo(2026, 2, 'cuatrimestral')).toBe('2026-C2');
  });
  test('bimensual: 2026-B4', () => {
    expect(etiquetaPeriodo(2026, 4, 'bimensual')).toBe('2026-B4');
  });
  test('anual: solo el año, sin subdivisión', () => {
    expect(etiquetaPeriodo(2026, 1, 'anual')).toBe('2026');
  });
});

describe('configDesdeSecciones — reemplaza el if Q1/Q3 vs Q2/Q4 cableado', () => {
  // Matriz real de Tipti para ED-1A2 (80% objetivos / 20% competencias en Q2/Q4)
  const periodo1 = [ // antes: "Q1/Q3" -> solo objetivos
    { seccion: 'objetivos', aplica: true, peso: 100 },
    { seccion: 'competencias', aplica: false, peso: 0 },
  ];
  const periodo2 = [ // antes: "Q2/Q4" -> objetivos + competencias
    { seccion: 'objetivos', aplica: true, peso: 80 },
    { seccion: 'competencias', aplica: true, peso: 20 },
  ];

  test('período "solo objetivos" (antes Q1/Q3): competencias en 0 aunque tenga fila', () => {
    expect(configDesdeSecciones(periodo1)).toEqual({ objetivos: 100, competencias: 0 });
  });

  test('período "objetivos + competencias" (antes Q2/Q4): toma los pesos reales', () => {
    expect(configDesdeSecciones(periodo2)).toEqual({ objetivos: 80, competencias: 20 });
  });

  test('formato sin ninguna sección aplicada -> ambos pesos en 0', () => {
    expect(configDesdeSecciones([
      { seccion: 'objetivos', aplica: false, peso: 0 },
      { seccion: 'competencias', aplica: false, peso: 0 },
    ])).toEqual({ objetivos: 0, competencias: 0 });
  });

  test('sin filas (período sin configuración vigente) -> ambos pesos en 0', () => {
    expect(configDesdeSecciones([])).toEqual({ objetivos: 0, competencias: 0 });
  });
});
