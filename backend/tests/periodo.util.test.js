// ============================================================================
// Pruebas unitarias de periodo.util (Fase 2 — ciclo de evaluación
// configurable): estas funciones puras son las que REEMPLAZAN el viejo
// `if (esQ24) ... else ...` cableado en periodos.service.js::activar. Probar
// configDesdeSecciones con la matriz real de Tipti confirma que, para cada
// trimestre, se obtienen EXACTAMENTE los mismos pesos que la regla vieja
// producía (RB-01: preservar el comportamiento de Tipti).
// ============================================================================
const { FRECUENCIAS, PERIODOS_POR_ANIO, FRECUENCIA_DEFECTO, periodosPorAnio,
        etiquetaPeriodo, etiquetaDesdeSnapshot,
        configDesdeSecciones } = require('../src/utils/periodo.util');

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
  test('frecuencia desconocida: prefijo genérico P, nunca una etiqueta rota', () => {
    // Respaldo defensivo (frecuencia_evaluacion es un ENUM en base, así que
    // esto no debería llegar): mejor '2026-P3' que un `undefined` en el PDF.
    expect(etiquetaPeriodo(2026, 3, 'quincenal')).toBe('2026-P3');
  });
});

// ----------------------------------------------------------------------------
// Patrón snapshot aplicado a la NOMENCLATURA del período (RF-06). El reporte
// de un período histórico debe llamarse como se llamaba cuando nació, no como
// se llamaría bajo la cadencia vigente hoy. Antes, reportes.service.js leía
// empresaCfg.frecuencia_evaluacion y reetiquetaba el pasado a cada cambio de
// frecuencia; estos tests fijan la regla correcta.
// ----------------------------------------------------------------------------
describe('etiquetaDesdeSnapshot — la frecuencia del período manda sobre la vigente', () => {
  test('período MENSUAL conserva su etiqueta aunque la empresa ya sea trimestral', () => {
    const periodoViejo = { anio: 2025, numero_periodo: 7, frecuencia: 'mensual' };
    // 'trimestral' es la frecuencia vigente que se pasa como respaldo: NO debe
    // usarse, porque el snapshot trae la suya. Con la vigente saldría
    // '2025-Q7', que además es un número imposible en un ciclo trimestral.
    expect(etiquetaDesdeSnapshot(periodoViejo, 'trimestral')).toBe('2025-M07');
  });

  test('período TRIMESTRAL conserva la suya aunque la empresa ya sea mensual', () => {
    const periodoViejo = { anio: 2024, numero_periodo: 3, frecuencia: 'trimestral' };
    expect(etiquetaDesdeSnapshot(periodoViejo, 'mensual')).toBe('2024-Q3');
  });

  test('período ANUAL conserva la suya aunque la empresa ya sea semestral', () => {
    expect(etiquetaDesdeSnapshot({ anio: 2023, numero_periodo: 1, frecuencia: 'anual' }, 'semestral'))
      .toBe('2023');
  });

  test.each(['semestral', 'cuatrimestral', 'bimensual'])(
    'la frecuencia snapshoteada (%s) gana a la vigente en todos los casos', (frecuencia) => {
      const conSnapshot = etiquetaDesdeSnapshot({ anio: 2025, numero_periodo: 2, frecuencia }, 'mensual');
      expect(conSnapshot).toBe(etiquetaPeriodo(2025, 2, frecuencia));
      expect(conSnapshot).not.toBe(etiquetaPeriodo(2025, 2, 'mensual'));
    });

  test('acepta `trimestre` (nombre de la columna en evaluaciones) igual que numero_periodo', () => {
    // evaluaciones.trimestre conserva el nombre histórico pero guarda el
    // numero_periodo del período que la generó (ver schema.sql).
    expect(etiquetaDesdeSnapshot({ anio: 2025, trimestre: 7, frecuencia: 'mensual' })).toBe('2025-M07');
  });

  test('numero_periodo tiene prioridad si vinieran ambos', () => {
    expect(etiquetaDesdeSnapshot({ anio: 2025, numero_periodo: 3, trimestre: 9, frecuencia: 'trimestral' }))
      .toBe('2025-Q3');
  });

  describe('respaldo defensivo (el snapshot no trajo frecuencia)', () => {
    test('usa la frecuencia de respaldo que se le pase', () => {
      expect(etiquetaDesdeSnapshot({ anio: 2025, numero_periodo: 7 }, 'mensual')).toBe('2025-M07');
    });

    test('sin respaldo explícito cae en FRECUENCIA_DEFECTO', () => {
      expect(etiquetaDesdeSnapshot({ anio: 2025, numero_periodo: 3 }))
        .toBe(etiquetaPeriodo(2025, 3, FRECUENCIA_DEFECTO));
    });

    test('un respaldo vacío no anula el default', () => {
      expect(etiquetaDesdeSnapshot({ anio: 2025, numero_periodo: 3 }, null))
        .toBe(etiquetaPeriodo(2025, 3, FRECUENCIA_DEFECTO));
    });

    test('snapshot ausente no lanza', () => {
      expect(() => etiquetaDesdeSnapshot(null)).not.toThrow();
      expect(() => etiquetaDesdeSnapshot(undefined)).not.toThrow();
    });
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
