// ============================================================================
// Pruebas unitarias de sincronizacion.util — la política de fusión con la
// fuente corporativa (RF-03): un campo VACÍO en la fuente no borra el valor
// local; un valor PRESENTE sí manda.
//
// Es la regla que protege las asignaciones manuales del administrador
// (formato y evaluador) de un export incompleto de la fuente.
// ============================================================================
const { CAMPOS_SINCRONIZADOS, estaVacio, valorEfectivo,
        combinarFuenteConLocal, normalizarParaAlta } =
  require('../src/utils/sincronizacion.util');

describe('estaVacio — qué cuenta como ausencia de información', () => {
  test.each([
    [null, 'null'],
    [undefined, 'undefined (campo ausente del objeto)'],
    ['', 'cadena vacía'],
    [' ', 'cadena de UN espacio'],
    ['   ', 'cadena de solo espacios'],
    ['\t\n', 'solo espacios en blanco'],
  ])('%p es vacío (%s)', (valor) => {
    expect(estaVacio(valor)).toBe(true);
  });

  test.each([
    ['ED-1A2'], ['jefe@tipti.market'], [' x '], [[]], [{}],
  ])('%p NO es vacío', (valor) => {
    expect(estaVacio(valor)).toBe(false);
  });
});

// ----------------------------------------------------------------------------
// BLOQUE CRÍTICO. Si alguien "simplifica" estaVacio a `!valor` —o a
// `!valor?.trim?.()`— estos tests fallan los tres a la vez, porque !false, !0
// y !"" son todos true.
//
// Si estás leyendo esto porque el test falla: NO lo ajustes al código nuevo.
// El invariante es que `false` y `0` son valores PRESENTES. El caso que lo
// hace crítico es activo_app: la fuente manda `false` para dar de BAJA a un
// colaborador. Si `false` se tratara como vacío, la baja se descartaría en
// silencio y esa persona seguiría activa, generando evaluaciones en cada
// período nuevo.
// ----------------------------------------------------------------------------
describe('estaVacio — false y 0 son valores PRESENTES, no vacíos', () => {
  test('false NO es vacío: la fuente lo usa para dar de baja (activo_app)', () => {
    expect(estaVacio(false)).toBe(false);
  });

  test('0 NO es vacío: el cero numérico es un dato, no una ausencia', () => {
    expect(estaVacio(0)).toBe(false);
  });

  test('false de la fuente PISA el valor local true', () => {
    expect(valorEfectivo(false, true)).toBe(false);
  });

  test('0 de la fuente PISA el valor local', () => {
    expect(valorEfectivo(0, 5)).toBe(0);
  });

  // activo_app no está hoy en CAMPOS_SINCRONIZADOS (tiene su propia rama en el
  // service), pero se pasa explícitamente para fijar la semántica del día en
  // que alguien lo añada a la lista: una baja debe llegar como cambio.
  test('activo_app=false llega como CAMBIO al pasarlo por la fusión', () => {
    const { valores, cambios, conservados } = combinarFuenteConLocal(
      { activo_app: false }, { activo_app: true }, ['activo_app']);
    expect(valores.activo_app).toBe(false);
    expect(cambios).toContain('activo_app');
    expect(conservados).toEqual([]);
  });
});

describe('valorEfectivo — la regla campo a campo', () => {
  test('fuente vacía conserva el valor local', () => {
    expect(valorEfectivo(null, 'ED-1A2')).toBe('ED-1A2');
    expect(valorEfectivo('', 'ED-1A2')).toBe('ED-1A2');
    expect(valorEfectivo(undefined, 'ED-1A2')).toBe('ED-1A2');
  });

  test('fuente con valor manda sobre el local', () => {
    expect(valorEfectivo('ED-3A4', 'ED-1A2')).toBe('ED-3A4');
  });

  test('vacío en ambos lados -> null (nunca undefined ni "")', () => {
    expect(valorEfectivo(null, null)).toBeNull();
    expect(valorEfectivo('', undefined)).toBeNull();
  });
});

describe('combinarFuenteConLocal — el conflicto que motivó la política', () => {
  const local = {
    nombre_completo: 'Javier Jiménez Castro',
    correo: 'javier.jimenez2@tipti.market',
    cargo: 'Operador Logístico',
    area: 'Operaciones',
    formato_codigo: 'ED-1A2',                      // asignado a mano por el admin
    correo_evaluador: 'fernando.bravo277@tipti.market',
    jefe_reporte: 'Fernando Bravo Vallejo',
  };

  test('formato asignado a mano SOBREVIVE a un export sin esa columna', () => {
    const { valores, cambios, conservados } = combinarFuenteConLocal(
      { ...local, formato_codigo: '' }, local);
    expect(valores.formato_codigo).toBe('ED-1A2');
    expect(cambios).not.toContain('formato_codigo');
    expect(conservados).toContain('formato_codigo');
  });

  test('un formato PRESENTE en la fuente sí reasigna', () => {
    const { valores, cambios, conservados } = combinarFuenteConLocal(
      { ...local, formato_codigo: 'ED-3A4' }, local);
    expect(valores.formato_codigo).toBe('ED-3A4');
    expect(cambios).toContain('formato_codigo');
    expect(conservados).not.toContain('formato_codigo');
  });

  // Regresión dura: con el evaluador vacío, el código anterior metía
  // correo_evaluador en `cambios` y disparaba propagarReasignacion(null), que
  // viola el NOT NULL de evaluaciones.correo_evaluador_actual (error 23502) y
  // abortaba la transacción ENTERA de la sincronización.
  test('evaluador vacío no entra en cambios (no dispara la reasignación a NULL)', () => {
    const { valores, cambios } = combinarFuenteConLocal(
      { ...local, correo_evaluador: null, jefe_reporte: null }, local);
    expect(valores.correo_evaluador).toBe('fernando.bravo277@tipti.market');
    expect(cambios).not.toContain('correo_evaluador');
    expect(cambios).not.toContain('jefe_reporte');
  });

  test('campos NOT NULL (nombre, correo) nunca quedan en null por un export parcial', () => {
    const { valores } = combinarFuenteConLocal(
      { ...local, nombre_completo: '   ', correo: '' }, local);
    expect(valores.nombre_completo).toBe('Javier Jiménez Castro');
    expect(valores.correo).toBe('javier.jimenez2@tipti.market');
  });

  test('vacío en fuente y en local: queda null, sin cambio ni conservación', () => {
    const { valores, cambios, conservados } = combinarFuenteConLocal(
      { region: '' }, { region: null }, ['region']);
    expect(valores.region).toBeNull();
    expect(cambios).toEqual([]);
    expect(conservados).toEqual([]);
  });

  test('una modificación real se reporta como cambio', () => {
    const { valores, cambios } = combinarFuenteConLocal(
      { ...local, cargo: 'Coordinador Logístico' }, local);
    expect(valores.cargo).toBe('Coordinador Logístico');
    expect(cambios).toEqual(['cargo']);
  });

  test('sin diferencias, no hay cambios ni conservados', () => {
    const { cambios, conservados } = combinarFuenteConLocal(local, local);
    expect(cambios).toEqual([]);
    expect(conservados).toEqual([]);
  });

  test('solo produce claves de CAMPOS_SINCRONIZADOS (ignora extras de la fuente)', () => {
    const { valores } = combinarFuenteConLocal(
      { ...local, columna_rara: 'x', activo_app: false }, local);
    expect(Object.keys(valores).sort()).toEqual([...CAMPOS_SINCRONIZADOS].sort());
  });

  test('CAMPOS_SINCRONIZADOS son los 11 campos de la réplica', () => {
    expect(CAMPOS_SINCRONIZADOS).toHaveLength(11);
    expect(CAMPOS_SINCRONIZADOS).not.toContain('activo_app');
    expect(CAMPOS_SINCRONIZADOS).not.toContain('fecha_ingreso');
  });
});

describe('combinarFuenteConLocal — entradas ausentes', () => {
  // La fila local no existe en un ALTA, y una fila de la fuente puede llegar
  // sin ninguna de las claves esperadas. Ni un caso ni otro deben reventar.
  test('sin fila local: todo queda null y nada se reporta como conservado', () => {
    const { valores, cambios, conservados } = combinarFuenteConLocal({ cargo: 'Analista' });
    expect(valores.cargo).toBe('Analista');
    expect(valores.area).toBeNull();
    expect(cambios).toEqual(['cargo']);
    expect(conservados).toEqual([]);
  });

  test('sin argumentos: no lanza y deja todos los campos en null', () => {
    const { valores, cambios, conservados } = combinarFuenteConLocal();
    expect(Object.values(valores).every((v) => v === null)).toBe(true);
    expect(cambios).toEqual([]);
    expect(conservados).toEqual([]);
  });
});

describe('normalizarParaAlta — sin valor local que conservar', () => {
  test('las cadenas vacías entran como null, no como ""', () => {
    const valores = normalizarParaAlta(
      { nombre_completo: 'Ana Ruiz', correo: 'ana@tipti.market', cargo: '', area: '   ' });
    expect(valores.nombre_completo).toBe('Ana Ruiz');
    expect(valores.cargo).toBeNull();
    expect(valores.area).toBeNull();
  });
});
