// ============================================================================
// Pruebas unitarias del MOTOR DE CÁLCULO (módulo crítico — RB-08: los
// cálculos deben replicar exactamente la lógica real de Tipti).
// ============================================================================
const motor = require('../src/services/motor.service');

describe('puntajeDesdeResultado — sentido directa (más es mejor, ej. ventas)', () => {
  const base = { cumplimiento_minimo: 80, cumplimiento_meta: 100, cumplimiento_supera: 120, sentido: 'directa' };
  test.each([
    [70, 0],   // por debajo de la mínima
    [80, 1],   // = mínima
    [90, 2],   // entre mínima y meta
    [100, 3],  // = meta
    [110, 4],  // entre meta y supera
    [120, 5],  // = supera
    [140, 5],  // por encima de supera
  ])('resultado %f -> puntaje %i', (resultado, esperado) => {
    expect(motor.puntajeDesdeResultado({ ...base, resultado_alcanzado: resultado })).toBe(esperado);
  });
});

describe('puntajeDesdeResultado — sentido indirecta (menos es mejor, ej. mermas)', () => {
  // Umbrales DESCENDENTES: mínimo (peor) > meta > supera (mejor)
  const base = { cumplimiento_minimo: 8, cumplimiento_meta: 5, cumplimiento_supera: 2, sentido: 'indirecta' };
  test.each([
    [9, 0],   // peor que la mínima
    [8, 1],   // = mínima
    [6.5, 2], // entre meta y mínima
    [5, 3],   // = meta
    [3, 4],   // entre supera y meta
    [2, 5],   // = supera
    [1, 5],   // mejor que supera
  ])('resultado %f -> puntaje %i', (resultado, esperado) => {
    expect(motor.puntajeDesdeResultado({ ...base, resultado_alcanzado: resultado })).toBe(esperado);
  });
});

describe('puntajeDesdeResultado — datos incompletos', () => {
  test('sin resultado_alcanzado -> null (pendiente)', () => {
    expect(motor.puntajeDesdeResultado({
      resultado_alcanzado: null, cumplimiento_minimo: 1, cumplimiento_meta: 2,
      cumplimiento_supera: 3, sentido: 'directa' })).toBeNull();
  });
  test('sin metas definidas -> null', () => {
    expect(motor.puntajeDesdeResultado({
      resultado_alcanzado: 10, cumplimiento_minimo: null, cumplimiento_meta: null,
      cumplimiento_supera: null, sentido: 'directa' })).toBeNull();
  });
});

describe('puntajeObjetivos (subtotal = suma de puntajes ponderados)', () => {
  test('suma los puntaje_ponderado de los objetivos ya calificados', () => {
    expect(motor.puntajeObjetivos([
      { puntaje: 5, puntaje_ponderado: 3 },   // peso 60 -> 5*0.6
      { puntaje: 3, puntaje_ponderado: 1.2 }, // peso 40 -> 3*0.4
    ])).toBe(4.2);
  });
  test('un objetivo sin puntaje aún no aporta (subtotal parcial, no proyectado)', () => {
    expect(motor.puntajeObjetivos([
      { puntaje: 4, puntaje_ponderado: 2 }, // peso 50
      { puntaje: null, puntaje_ponderado: null }, // peso 50, sin resultado todavía
    ])).toBe(2);
  });
  test('sin objetivos -> null', () => { expect(motor.puntajeObjetivos([])).toBeNull(); });
  test('ningún objetivo calificado -> null', () => {
    expect(motor.puntajeObjetivos([{ puntaje: null, puntaje_ponderado: null }])).toBeNull();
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
  const evQ24 = { usa_objetivos: true, usa_competencias: true, peso_objetivos: 80, peso_competencias: 20 };
  test('final ponderado exacto con el snapshot 80/20 de ED-1A2', () => {
    const r = motor.calcular(evQ24, {
      objetivos: [{ puntaje: 4, puntaje_ponderado: 4 }], // peso 100 -> 4*1.0
      competencias: [{ competencia: 'A', puntaje: 3 }],
    });
    expect(r.puntaje_final).toBe(3.8); // 4*0.8 + 3*0.2
  });
  test('sección usada sin datos -> final null (evaluación incompleta)', () => {
    const r = motor.calcular(evQ24, {
      objetivos: [{ puntaje: 4, puntaje_ponderado: 4 }],
      competencias: [],
    });
    expect(r.puntaje_objetivos).toBe(4);
    expect(r.puntaje_final).toBeNull();
  });
  test('Q1/Q3: solo objetivos con peso 100', () => {
    const r = motor.calcular(
      { usa_objetivos: true, usa_competencias: false, peso_objetivos: 100, peso_competencias: 0 },
      { objetivos: [{ puntaje: 5, puntaje_ponderado: 2.5 }, { puntaje: 3, puntaje_ponderado: 1.5 }],
        competencias: [] });
    expect(r.puntaje_final).toBe(4);
  });
});
// R3: los subtotales visibles son la base del resultado firmado.
test('R3: subtotales 1,15 y 2,54 con pesos 80/20 producen 1,43', () => {
 const objetivos = [30.61,22.57,46.82].map((peso_objetivo,i)=>({peso_objetivo,puntaje:[0,3,1][i]}));
 const competencias = [{competencia:'A',puntaje:2.5},{competencia:'B',puntaje:2},...[3,3.1,3.2,3.2].map(puntaje=>({competencia:'C',puntaje}))];
 expect(motor.calcular({usa_objetivos:true,usa_competencias:true,peso_objetivos:80,peso_competencias:20},{objetivos,competencias})).toEqual({puntaje_objetivos:1.15,puntaje_competencias:2.54,puntaje_final:1.43});
});
