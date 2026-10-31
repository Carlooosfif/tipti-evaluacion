// ============================================================================
// Pruebas unitarias de evaluabilidad.util — la regla que decide QUIÉN recibe
// evaluación al activar un período (RF-01). Es la regla que antes vivía
// repartida en tres redacciones distintas (WHERE de la generación, filtro de
// la pantalla de asignaciones y aviso de exclusión); aquí se prueba la única
// definición, incluida la PRECEDENCIA entre carencias, que es la parte que la
// pantalla usa para decir qué hay que arreglar primero.
// ============================================================================
const { MOTIVOS_NO_EVALUABLE, motivoNoEvaluable, esEvaluable, etiquetaMotivo } =
  require('../src/utils/evaluabilidad.util');

const evaluable = { formato_codigo: 'ED-1A2', formato_activo: true, correo_evaluador: 'jefe@tipti.market',
  evaluador_valido: true };

describe('motivoNoEvaluable — caso evaluable', () => {
  test('formato asignado + activo + evaluador valido -> null (es evaluable)', () => {
    expect(motivoNoEvaluable(evaluable)).toBeNull();
    expect(esEvaluable(evaluable)).toBe(true);
  });
});

describe('motivoNoEvaluable — las cuatro carencias', () => {
  test('sin formato', () => {
    expect(motivoNoEvaluable({ ...evaluable, formato_codigo: null })).toBe('sin_formato');
  });

  test('formato asignado pero desactivado', () => {
    expect(motivoNoEvaluable({ ...evaluable, formato_activo: false })).toBe('formato_inactivo');
  });

  test('sin evaluador', () => {
    expect(motivoNoEvaluable({ ...evaluable, correo_evaluador: null })).toBe('sin_evaluador');
  });

  // 2026-10-29: un correo de evaluador que ya no es de una cuenta activa con
  // permiso de evaluar (p. ej. el evaluador cambió de correo) dejaba a la
  // persona sin evaluación y fuera del aviso. Ahora tiene su motivo.
  test('evaluador no valido (correo huerfano, cuenta inactiva o sin permiso, o uno mismo)', () => {
    expect(motivoNoEvaluable({ ...evaluable, evaluador_valido: false })).toBe('evaluador_no_valido');
  });

  test('falla cerrado: sin informar evaluador_valido, el evaluador NO cuenta como valido', () => {
    const { evaluador_valido: _omitido, ...sinDato } = evaluable;
    expect(motivoNoEvaluable(sinDato)).toBe('evaluador_no_valido');
    expect(motivoNoEvaluable({ ...evaluable, evaluador_valido: 'si' })).toBe('evaluador_no_valido');
  });

  test.each([
    [{}, 'sin_formato'],
    [undefined, 'sin_formato'],
  ])('objeto vacío o ausente -> sin_formato (%#)', (entrada, esperado) => {
    expect(motivoNoEvaluable(entrada)).toBe(esperado);
  });
});

describe('motivoNoEvaluable — precedencia entre carencias', () => {
  // Se reporta la carencia que hay que resolver PRIMERO: asignarle evaluador
  // a alguien sin formato no lo vuelve evaluable, así que el aviso debe
  // mandarlo a asignar formato, no evaluador.
  test('sin formato Y sin evaluador -> sin_formato', () => {
    expect(motivoNoEvaluable({ formato_codigo: null, correo_evaluador: null })).toBe('sin_formato');
  });

  test('formato desactivado Y sin evaluador -> formato_inactivo', () => {
    expect(motivoNoEvaluable({ formato_codigo: 'ED-9Z9', formato_activo: false, correo_evaluador: null }))
      .toBe('formato_inactivo');
  });

  test('MOTIVOS_NO_EVALUABLE declara los motivos EN orden de precedencia', () => {
    expect(MOTIVOS_NO_EVALUABLE).toEqual(['no_sujeto_evaluacion', 'sin_formato', 'formato_inactivo', 'sin_evaluador', 'evaluador_no_valido']);
  });

  test('sin evaluador gana a evaluador no valido (sin correo no hay a quien validar)', () => {
    expect(motivoNoEvaluable({ ...evaluable, correo_evaluador: null, evaluador_valido: false })).toBe('sin_evaluador');
  });
});

describe('etiquetaMotivo', () => {
  test('cada motivo tiene etiqueta en español', () => {
    for (const m of MOTIVOS_NO_EVALUABLE) {
      expect(etiquetaMotivo(m)).toMatch(/[a-záéíóú]/);
      expect(etiquetaMotivo(m)).not.toBe(m);
    }
  });

  test('motivo desconocido devuelve el propio código (nunca undefined)', () => {
    expect(etiquetaMotivo('otro')).toBe('otro');
  });
});
