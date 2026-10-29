// ============================================================================
// Núcleo de decisión de la carga de colaboradores (CSV y sincronización,
// 2026-10-29): utils/cargaColaboradores.util.js. Sin base de datos: el
// contexto es una foto del estado.
// ============================================================================
const fs = require('fs');
const path = require('path');
const { leerCsv } = require('../src/utils/csv.util');
const {
  mapearCabecera, crudoDesdeCampos, interpretarFila, planificar, huellaDelPlan,
  verificadorEcuatorianoValido, CLAVES,
} = require('../src/utils/cargaColaboradores.util');

const DOMINIOS = ['tipti.market'];
const persona = (cedula, extra = {}) => ({
  cedula, nombre_completo: `Persona ${cedula}`, correo: `p${cedula}@tipti.market`, cargo: 'Analista',
  area: 'Operaciones', nivel: 'Analista', region: 'Sierra', ciudad: 'Quito', fecha_ingreso: '2020-01-15',
  correo_evaluador: null, formato_codigo: null, rol: null, activo_app: true, origen: 'sincronizado', ...extra });

const JEFE = persona('1000000001', { rol: 'evaluador', correo: 'jefe@tipti.market', nombre_completo: 'Jefa Uno' });
const OTRO_JEFE = persona('1000000002', { rol: 'evaluador', correo: 'jefe2@tipti.market' });
const ANA = persona('1000000010', { correo: 'ana@tipti.market', correo_evaluador: 'jefe@tipti.market', formato_codigo: 'ED-1A2' });
const INACTIVO = persona('1000000020', { correo: 'inactivo@tipti.market', activo_app: false });
const LECTOR = persona('1000000030', { correo: 'lector@tipti.market', rol: 'lectura' });
const MANUAL = persona('MADMIN0001', { correo: 'admin.do@tipti.market', rol: 'administrador', origen: 'manual' });
const ADMIN_SYNC = persona('1000000040', { correo: 'admin2@tipti.market', rol: 'administrador' });

function contexto(extra = {}) {
  return {
    colaboradores: [JEFE, OTRO_JEFE, ANA, INACTIVO, LECTOR, MANUAL, ADMIN_SYNC],
    formatos: [{ codigo: 'ED-1A2', activo: true }, { codigo: 'ED-3A4', activo: true }, { codigo: 'ED-OLD', activo: false }],
    dominios: DOMINIOS,
    rolesQuePuedenEvaluar: ['administrador', 'evaluador'],
    enCurso: [],
    ...extra,
  };
}
const CSV = { origen: 'csv', reactivar: true, bajasImplicitas: false, avisosCedula: true };
const SYNC = { origen: 'sincronizado', reactivar: false, bajasImplicitas: true };
const plan = (filas, ctx = contexto(), op = CSV) =>
  planificar(filas.map((crudo, i) => ({ fila: i + 2, crudo })), ctx, op);
const fila = (p, cedula) => p.filas.find((f) => f.cedula === cedula);
const motivos = (f) => f.motivos.map((m) => `${m.columna}: ${m.motivo}`).join(' | ');

// ----------------------------------------------------------------------------
describe('cabecera', () => {
  test('tolera mayúsculas, tildes, espacios y alias; ignora columnas sin título', () => {
    const { indices, errores } = mapearCabecera([' Cédula ', 'NOMBRE', 'Correo Electrónico', 'Área',
      'Fecha de ingreso', 'Formato_Codigo', 'Evaluador', 'Activo_App', '']);
    expect(errores).toEqual([]);
    expect(indices).toEqual({ cedula: 0, nombre_completo: 1, correo: 2, area: 3, fecha_ingreso: 4,
      formato: 5, correo_evaluador: 6, activo: 7 });
  });
  test('una columna desconocida rechaza el archivo (una errata no se lee como «ausente»)', () => {
    expect(mapearCabecera(['cedula', 'corre']).errores).toEqual(['columnas desconocidas: corre']);
  });
  test('columna repetida y falta de cédula', () => {
    expect(mapearCabecera(['correo', 'email']).errores).toEqual([
      'columnas repetidas: email', 'falta la columna «cedula», que identifica a cada colaborador']);
  });
  test('una columna ausente no aparece en la fila (no es lo mismo que vacía)', () => {
    const { indices } = mapearCabecera(['cedula', 'cargo']);
    expect(crudoDesdeCampos(['123456', ''], indices)).toEqual({ cedula: '123456', cargo: '' });
  });
});

describe('interpretarFila', () => {
  const i = (crudo, op = {}) => interpretarFila(crudo, { dominios: DOMINIOS, ...op });

  test.each([
    ['1234', 'de 5 a 15'],
    ['1234567890123456', 'de 5 a 15'],
    ['12345-678', 'de 5 a 15'],
    ['1,71E+09', 'notación científica'],
    ['1.71e9', 'notación científica'],
    ['', 'obligatoria'],
  ])('cédula %j rechazada (%s)', (cedula, motivo) => {
    expect(i({ cedula }).errores[0]).toMatchObject({ columna: 'cedula', motivo: expect.stringContaining(motivo) });
  });

  test('un pasaporte alfanumérico vale y se normaliza a mayúsculas', () => {
    expect(i({ cedula: 'ab123456' })).toMatchObject({ datos: { cedula: 'AB123456' }, errores: [] });
  });

  test('dígito verificador ecuatoriano: solo AVISO, nunca rechazo', () => {
    expect(verificadorEcuatorianoValido('1710034065')).toBe(true);
    expect(verificadorEcuatorianoValido('1710034066')).toBe(false);
    const malo = i({ cedula: '1710034066' }, { avisosCedula: true });
    expect(malo.errores).toEqual([]);
    expect(malo.avisos[0]).toMatch(/dígito verificador/);
    const sinCero = i({ cedula: '912345675' }, { avisosCedula: true });
    expect(sinCero.errores).toEqual([]);
    expect(sinCero.avisos[0]).toMatch(/quitó el 0 inicial \(0912345675\)/);
    expect(i({ cedula: '1710034066' }).avisos).toEqual([]);       // sin avisosCedula (sincronización)
  });

  test('correo: formato y dominio permitido; se guarda en minúsculas', () => {
    expect(i({ cedula: '12345', correo: 'Ana@Tipti.Market' }).datos.correo).toBe('ana@tipti.market');
    expect(i({ cedula: '12345', correo: 'ana@gmail.com' }).errores[0].motivo).toMatch(/dominio permitido \(@tipti\.market\)/);
    expect(i({ cedula: '12345', correo: 'sin-arroba' }).errores[0].motivo).toMatch(/no es un correo válido/);
  });

  test.each([
    ['15/03/2024', '2024-03-15'], ['5/3/2024', '2024-03-05'], ['2024-03-15', '2024-03-15'],
  ])('fecha %s -> %s', (fecha, iso) => expect(i({ cedula: '12345', fecha_ingreso: fecha }).datos.fecha_ingreso).toBe(iso));

  test.each([
    ['45366', /número/], ['31/02/2024', /DD\/MM\/AAAA/], ['2024/03/15', /DD\/MM\/AAAA/],
  ])('fecha %s rechazada', (fecha, motivo) => {
    expect(i({ cedula: '12345', fecha_ingreso: fecha }).errores[0].motivo).toMatch(motivo);
  });

  test.each([
    ['si', true], ['Sí', true], ['SI', true], ['1', true], ['no', false], ['NO', false], ['0', false],
  ])('activo %j -> %s', (activo, v) => expect(i({ cedula: '12345', activo }).datos.activo).toBe(v));
  test('activo vacío = sin cambios; un valor raro se rechaza; un booleano (fuente JSON) vale', () => {
    expect('activo' in i({ cedula: '12345', activo: '' }).datos).toBe(false);
    expect(i({ cedula: '12345', activo: 'quizá' }).errores[0].columna).toBe('activo');
    expect(i({ cedula: '12345', activo: false }).datos.activo).toBe(false);
  });

  test('rol: evaluador, lectura o vacío; administración se rechaza con su motivo (D3)', () => {
    expect(i({ cedula: '12345', rol: 'Evaluador' }).datos.rol).toBe('evaluador');
    expect(i({ cedula: '12345', rol: 'administrador' }).errores[0].motivo).toMatch(/las crea Sistemas/);
    expect(i({ cedula: '12345', rol: 'superadministrador' }).errores[0].motivo).toMatch(/las crea Sistemas/);
    expect(i({ cedula: '12345', rol: 'jefe' }).errores[0].motivo).toMatch(/evaluador o lectura/);
  });

  test('un valor más largo que su columna se rechaza (no un 500 de la base)', () => {
    expect(i({ cedula: '12345', area: 'x'.repeat(81) }).errores[0]).toMatchObject({ columna: 'area', motivo: 'supera los 80 caracteres' });
  });
});

// ----------------------------------------------------------------------------
describe('planificar — fusión y acciones', () => {
  test('un campo vacío no borra el valor local; una columna ausente no se toca', () => {
    const p = plan([{ cedula: ANA.cedula, cargo: '', area: 'Logística' }]);
    const f = fila(p, ANA.cedula);
    expect(f.accion).toBe('modificacion');
    expect(f.cambios).toEqual([{ campo: 'area', antes: 'Operaciones', despues: 'Logística' }]);
    expect(f.aplicar.persona).toEqual({ area: 'Logística' });
  });

  test('sin cambios reales: «sin_cambios»; el correo solo en mayúsculas no es un cambio', () => {
    const f = fila(plan([{ cedula: ANA.cedula, correo: 'ANA@TIPTI.MARKET', area: 'Operaciones',
      fecha_ingreso: '15/01/2020' }]), ANA.cedula);
    expect(f.accion).toBe('sin_cambios');
  });

  test('la ausencia de un colaborador NO es una baja; «activo = no» sí', () => {
    const p = plan([{ cedula: JEFE.cedula, activo: 'no' }]);
    expect(p.bajasImplicitas).toEqual([]);
    expect(p.resumen).toMatchObject({ bajas: 1, bajas_implicitas: 0, total: 1 });
    expect(fila(p, JEFE.cedula).aplicar.activo).toBe(false);
  });

  test('«activo = si» reactiva en el CSV; en la sincronización no (y avisa)', () => {
    expect(fila(plan([{ cedula: INACTIVO.cedula, activo: 'si' }]), INACTIVO.cedula).accion).toBe('reactivacion');
    const sync = fila(plan([{ cedula: INACTIVO.cedula, activo: true }], contexto(), { origen: 'sincronizado', reactivar: false }), INACTIVO.cedula);
    expect(sync.accion).toBe('sin_cambios');
    expect(sync.avisos.join()).toMatch(/no reactiva/);
  });

  test('alta: exige nombre y correo; activo por defecto', () => {
    const p = plan([{ cedula: '2000000001', nombre_completo: 'Nueva', correo: 'nueva@tipti.market' },
      { cedula: '2000000002', nombre_completo: 'Sin correo' }]);
    expect(fila(p, '2000000001')).toMatchObject({ accion: 'alta', aplicar: { activo: true } });
    expect(motivos(fila(p, '2000000002'))).toBe('correo: obligatorio para un colaborador nuevo');
  });

  test('cuentas manuales y de administración no se tocan por carga', () => {
    const p = plan([{ cedula: MANUAL.cedula, cargo: 'X' }, { cedula: ADMIN_SYNC.cedula, cargo: 'X' }]);
    expect(motivos(fila(p, MANUAL.cedula))).toMatch(/se gestiona desde Usuarios/);
    expect(motivos(fila(p, ADMIN_SYNC.cedula))).toMatch(/cuenta de administración/);
  });

  test('bajas implícitas: solo si se piden (sincronización), nunca a las manuales ni a quien vino en el archivo', () => {
    const p = plan([{ cedula: JEFE.cedula }, { cedula: ANA.cedula, correo: 'mal' }], contexto(),
      SYNC);
    expect(p.bajasImplicitas.map((b) => b.cedula).sort()).toEqual([OTRO_JEFE.cedula, LECTOR.cedula].sort());
  });

  test('CSV-01: las bajas implícitas NUNCA alcanzan cuentas de administración (aunque sean de origen sincronizado)', () => {
    const SUPER_SYNC = persona('1000000050', { correo: 'super@tipti.market', rol: 'superadministrador' });
    const ctx = contexto();
    ctx.colaboradores = [...ctx.colaboradores, SUPER_SYNC];
    const p = plan([], ctx, SYNC);
    expect(p.bajasImplicitas.map((b) => b.cedula)).not.toEqual(expect.arrayContaining([ADMIN_SYNC.cedula]));
    expect(p.bajasImplicitas.map((b) => b.cedula)).not.toContain(SUPER_SYNC.cedula);
  });

  test('CSV-02: no se acepta como evaluador a quien esta misma sincronización da de baja implícita', () => {
    // OTRO_JEFE no viene en la fuente: queda de baja. Asignárselo a Ana se rechaza.
    const p = plan([{ cedula: ANA.cedula, correo_evaluador: OTRO_JEFE.correo }, { cedula: JEFE.cedula }],
      contexto(), SYNC);
    expect(p.bajasImplicitas.map((b) => b.cedula)).toContain(OTRO_JEFE.cedula);
    expect(motivos(fila(p, ANA.cedula))).toMatch(/el evaluador está inactivo/);
  });
});

describe('origen: csv, sincronizado y manual (ajuste 2026-10-29)', () => {
  const DE_CSV = persona('3000000001', { correo: 'csv@tipti.market', origen: 'csv' });
  const conCsv = () => { const c = contexto(); c.colaboradores = [...c.colaboradores, DE_CSV]; return c; };

  test('el origen es obligatorio: un camino que lo olvide no planifica', () => {
    expect(() => planificar([], contexto(), { reactivar: true })).toThrow(/origen inválido/);
    expect(() => planificar([], contexto(), { origen: 'manual' })).toThrow(/origen inválido/);
  });

  test('un alta lleva el origen de la operación', () => {
    const alta = [{ cedula: '2000000001', nombre_completo: 'Nueva', correo: 'nueva@tipti.market' }];
    expect(fila(plan(alta), '2000000001').aplicar.origen).toBe('csv');
    expect(fila(plan(alta, contexto(), SYNC), '2000000001').aplicar.origen).toBe('sincronizado');
    // El alta no lista el origen entre sus cambios (la vista previa muestra datos de la persona).
    expect(fila(plan(alta), '2000000001').cambios.map((c) => c.campo)).not.toContain('origen');
  });

  test('las bajas implícitas solo alcanzan a origen sincronizado: nunca a csv ni a manual', () => {
    const p = plan([{ cedula: JEFE.cedula }], conCsv(), SYNC);
    const bajas = p.bajasImplicitas.map((b) => b.cedula);
    expect(bajas).not.toContain(DE_CSV.cedula);
    expect(bajas).not.toContain(MANUAL.cedula);
    expect(bajas.sort()).toEqual([OTRO_JEFE.cedula, ANA.cedula, LECTOR.cedula].sort());
  });

  test('las bajas implícitas tampoco alcanzan a los datos de muestra (es_muestra), aunque sean de origen sincronizado', () => {
    const MUESTRA = persona('4000000001', { correo: 'muestra@tipti.market', es_muestra: true });
    const ctx = contexto();
    ctx.colaboradores = [...ctx.colaboradores, MUESTRA];
    const bajas = plan([{ cedula: JEFE.cedula }], ctx, SYNC).bajasImplicitas.map((b) => b.cedula);
    expect(bajas).not.toContain(MUESTRA.cedula);
    expect(bajas).toContain(OTRO_JEFE.cedula);                  // los de la fuente, sí
    // Una baja EXPLÍCITA de la fuente sí lo alcanza: la regla es contra la ausencia.
    expect(fila(plan([{ cedula: MUESTRA.cedula, activo: false }], ctx, SYNC), MUESTRA.cedula).aplicar.activo).toBe(false);
  });

  test('una fila csv que la fuente trae pasa a sincronizado, aunque no cambie nada más', () => {
    const f = fila(plan([{ cedula: DE_CSV.cedula }], conCsv(), SYNC), DE_CSV.cedula);
    expect(f.accion).toBe('modificacion');
    expect(f.cambios).toEqual([{ campo: 'origen', antes: 'csv', despues: 'sincronizado' }]);
    expect(f.aplicar.origen).toBe('sincronizado');
    expect(plan([{ cedula: DE_CSV.cedula }], conCsv(), SYNC).resumen.pasan_a_sincronizado).toBe(1);
  });

  test('si la fuente la trae pero la fila se rechaza, sigue siendo csv (y tampoco es baja implícita)', () => {
    const p = plan([{ cedula: DE_CSV.cedula, correo: 'mal' }], conCsv(), SYNC);
    expect(fila(p, DE_CSV.cedula)).toMatchObject({ accion: 'rechazada' });
    expect(fila(p, DE_CSV.cedula).aplicar).toBeUndefined();
    expect(p.bajasImplicitas.map((b) => b.cedula)).not.toContain(DE_CSV.cedula);
  });

  test('al revés no: un CSV que modifica a alguien sincronizado no cambia su origen', () => {
    const f = fila(plan([{ cedula: ANA.cedula, area: 'Logística' }]), ANA.cedula);
    expect(f.aplicar.origen).toBeNull();
    expect(f.cambios.map((c) => c.campo)).toEqual(['area']);
    expect(fila(plan([{ cedula: DE_CSV.cedula, area: 'Logística' }], conCsv()), DE_CSV.cedula).aplicar.origen).toBeNull();
  });

  describe('BM-01: un dato de muestra que la fuente trae deja de ser muestra', () => {
    const MUESTRA = persona('4000000002', { correo: 'muestra2@tipti.market', es_muestra: true });
    const conMuestra = () => { const c = contexto(); c.colaboradores = [...c.colaboradores, MUESTRA]; return c; };

    test('la sincronización que la acepta la pasa a es_muestra=false, aunque no cambie nada más', () => {
      const p = plan([{ cedula: MUESTRA.cedula }], conMuestra(), SYNC);
      const f = fila(p, MUESTRA.cedula);
      expect(f.accion).toBe('modificacion');
      expect(f.cambios).toEqual([{ campo: 'es_muestra', antes: true, despues: false }]);
      expect(f.aplicar.deja_de_ser_muestra).toBe(true);
      expect(p.resumen.dejan_de_ser_muestra).toBe(1);
    });

    test('desde entonces vuelve a estar sujeta a bajas implícitas', () => {
      const ctx = conMuestra();
      ctx.colaboradores = ctx.colaboradores.map((c) => (c.cedula === MUESTRA.cedula ? { ...c, es_muestra: false } : c));
      expect(plan([{ cedula: JEFE.cedula }], ctx, SYNC).bajasImplicitas.map((b) => b.cedula)).toContain(MUESTRA.cedula);
    });

    test('si se rechaza, sigue siendo muestra; un CSV no la cambia; el resto no se marca', () => {
      const rechazada = fila(plan([{ cedula: MUESTRA.cedula, correo: 'mal' }], conMuestra(), SYNC), MUESTRA.cedula);
      expect(rechazada.accion).toBe('rechazada');
      expect(rechazada.aplicar).toBeUndefined();
      const porCsv = fila(plan([{ cedula: MUESTRA.cedula }], conMuestra()), MUESTRA.cedula);
      expect(porCsv.accion).toBe('sin_cambios');
      expect(porCsv.aplicar.deja_de_ser_muestra).toBe(false);
      expect(fila(plan([{ cedula: ANA.cedula }], conMuestra(), SYNC), ANA.cedula).aplicar.deja_de_ser_muestra).toBe(false);
    });

    test('entra en la huella', () => {
      const entradas = [{ fila: 1, crudo: { cedula: MUESTRA.cedula } }];
      const ctx = conMuestra();
      ctx.colaboradores = ctx.colaboradores.map((c) => (c.cedula === MUESTRA.cedula ? { ...c, es_muestra: false } : c));
      expect(huellaDelPlan(planificar(entradas, conMuestra(), SYNC), 'x'))
        .not.toBe(huellaDelPlan(planificar(entradas, ctx, SYNC), 'x'));
    });
  });

  test('el cambio de origen entra en la huella', () => {
    const entradas = [{ fila: 1, crudo: { cedula: DE_CSV.cedula } }];
    const conOrigen = planificar(entradas, conCsv(), SYNC);
    const ctx = conCsv();
    ctx.colaboradores = ctx.colaboradores.map((c) => (c.cedula === DE_CSV.cedula ? { ...c, origen: 'sincronizado' } : c));
    expect(huellaDelPlan(conOrigen, 'x')).not.toBe(huellaDelPlan(planificar(entradas, ctx, SYNC), 'x'));
  });
});

describe('cambio de correo de un evaluador: sus evaluados lo siguen (2026-10-29)', () => {
  test('el plan fija quiénes lo siguen, con aviso; la huella cambia si cambian ellos', () => {
    const p = plan([{ cedula: JEFE.cedula, correo: 'jefa.nueva@tipti.market' }]);
    const f = fila(p, JEFE.cedula);
    expect(f.aplicar.evaluados_siguen).toEqual([ANA.cedula]);
    expect(f.avisos.join(' ')).toMatch(/1 colaborador\(es\) que lo tienen como evaluador pasarán a su correo nuevo/);
    expect(p.resumen.evaluados_siguen_correo).toBe(1);
    const ctx = contexto();
    ctx.colaboradores = [...ctx.colaboradores, persona('1000000099', { correo: 'otro@tipti.market', correo_evaluador: 'JEFE@tipti.market' })];
    const p2 = plan([{ cedula: JEFE.cedula, correo: 'jefa.nueva@tipti.market' }], ctx);
    expect(fila(p2, JEFE.cedula).aplicar.evaluados_siguen.sort()).toEqual([ANA.cedula, '1000000099'].sort());
    expect(huellaDelPlan(p, 'x')).not.toBe(huellaDelPlan(p2, 'x'));
  });

  test('CE-02: las evaluaciones activas que el seguimiento movería van en el plan y en la huella', () => {
    // Ana apunta a JEFE, pero su evaluación activa la tiene OTRO_JEFE (p. ej. un
    // período reabierto): seguir a JEFE por aplicarEvaluador la pasaría a JEFE.
    const enCurso = [{ id: 77, periodo_id: 5, cedula: ANA.cedula, cedula_evaluador_actual: OTRO_JEFE.cedula, estado: 'en_progreso' }];
    const sinEval = plan([{ cedula: JEFE.cedula, correo: 'jefa.nueva@tipti.market' }]);
    const conEval = plan([{ cedula: JEFE.cedula, correo: 'jefa.nueva@tipti.market' }], contexto({ enCurso }));
    const f = fila(conEval, JEFE.cedula);
    expect(f.aplicar.evaluaciones_por_seguimiento).toEqual([{ id: 77, periodo_id: 5, cedula_evaluador_anterior: OTRO_JEFE.cedula }]);
    expect(f.avisos.join(' ')).toMatch(/1 evaluación\(es\) del período activo de esos colaboradores tenían otro evaluador/);
    expect(huellaDelPlan(sinEval, 'x')).not.toBe(huellaDelPlan(conEval, 'x'));
    // La que ya es de JEFE no se mueve; y si JEFE no podrá evaluar, solo se mueve el puntero.
    const suya = contexto({ enCurso: [{ ...enCurso[0], cedula_evaluador_actual: JEFE.cedula }] });
    expect(fila(plan([{ cedula: JEFE.cedula, correo: 'jefa.nueva@tipti.market' }], suya), JEFE.cedula)
      .aplicar.evaluaciones_por_seguimiento).toEqual([]);
    expect(fila(plan([{ cedula: JEFE.cedula, correo: 'jefa.nueva@tipti.market', activo: 'no' }], contexto({ enCurso })), JEFE.cedula)
      .aplicar.evaluaciones_por_seguimiento).toEqual([]);
  });

  test('sin cambio de correo (o solo de mayúsculas) no arrastra a nadie', () => {
    expect(fila(plan([{ cedula: JEFE.cedula, cargo: 'Gerente' }]), JEFE.cedula).aplicar.evaluados_siguen).toEqual([]);
    expect(fila(plan([{ cedula: JEFE.cedula, correo: 'JEFE@TIPTI.MARKET' }]), JEFE.cedula).aplicar.evaluados_siguen).toEqual([]);
  });

  test('quien tiene una asignación explícita en el archivo no se arrastra; quien tiene una fila rechazada, sí', () => {
    const explicito = plan([{ cedula: JEFE.cedula, correo: 'jefa.nueva@tipti.market' },
      { cedula: ANA.cedula, correo_evaluador: OTRO_JEFE.correo }]);
    expect(fila(explicito, JEFE.cedula).aplicar.evaluados_siguen).toEqual([]);
    const rechazada = plan([{ cedula: JEFE.cedula, correo: 'jefa.nueva@tipti.market' },
      { cedula: ANA.cedula, correo_evaluador: 'nadie@tipti.market' }]);
    expect(fila(rechazada, ANA.cedula).accion).toBe('rechazada');
    expect(fila(rechazada, JEFE.cedula).aplicar.evaluados_siguen).toEqual([ANA.cedula]);
  });
});

describe('CE-03: no se ocupa un correo con evaluados huérfanos (CSV y sincronización)', () => {
  // Ana tiene como evaluador un correo que no es de nadie.
  const conHuerfana = () => {
    const ctx = contexto();
    ctx.colaboradores = ctx.colaboradores.map((c) => (c.cedula === ANA.cedula ? { ...c, correo_evaluador: 'libre@tipti.market' } : c));
    return ctx;
  };
  const ALTA = { cedula: '2000000001', nombre_completo: 'Nueva', correo: 'libre@tipti.market', rol: 'evaluador' };

  test('un alta con ese correo se rechaza, nombrando a los huérfanos y diciendo qué hacer', () => {
    const f = fila(plan([ALTA], conHuerfana()), ALTA.cedula);
    expect(f.accion).toBe('rechazada');
    expect(f.motivos[0]).toMatchObject({ columna: 'correo', valor: 'libre@tipti.market' });
    expect(f.motivos[0].motivo).toMatch(/1 colaborador\(es\) tienen como evaluador este correo, que no es de ninguna cuenta \(1000000010\).*reasígnalos primero desde Asignaciones/);
  });

  test('también un cambio de correo hacia él (y en la sincronización)', () => {
    const f = fila(plan([{ cedula: OTRO_JEFE.cedula, correo: 'LIBRE@tipti.market' }], conHuerfana(), SYNC), OTRO_JEFE.cedula);
    expect(f.accion).toBe('rechazada');
    expect(motivos(f)).toMatch(/no es de ninguna cuenta/);
  });

  test('si el archivo le asigna OTRO evaluador al huérfano, el alta pasa', () => {
    const p = plan([ALTA, { cedula: ANA.cedula, correo_evaluador: JEFE.correo }], conHuerfana());
    expect(fila(p, ALTA.cedula).accion).toBe('alta');
  });

  test('repetir el mismo correo huérfano no es una decisión (la fuente lo repite siempre): se rechaza', () => {
    const p = plan([ALTA, { cedula: ANA.cedula, correo_evaluador: 'libre@tipti.market' }], conHuerfana(), SYNC);
    expect(fila(p, ALTA.cedula).accion).toBe('rechazada');
  });

  test('en cascada: si la fila que decidía por el huérfano se rechaza, el alta también', () => {
    const p = plan([ALTA, { cedula: ANA.cedula, correo_evaluador: JEFE.correo, fecha_ingreso: 'mal' }], conHuerfana());
    expect(fila(p, ANA.cedula).accion).toBe('rechazada');
    expect(fila(p, ALTA.cedula).accion).toBe('rechazada');
  });

  test('sin huérfanos, un correo libre se ocupa con normalidad', () => {
    expect(fila(plan([ALTA]), ALTA.cedula).accion).toBe('alta');
  });
});

describe('CSV-03: la identidad del evaluador (cédula) es parte del plan', () => {
  test('el cambio de evaluador lleva su cédula y su nombre', () => {
    const f = fila(plan([{ cedula: ANA.cedula, correo_evaluador: OTRO_JEFE.correo }]), ANA.cedula);
    expect(f.cambios.find((c) => c.campo === 'correo_evaluador'))
      .toMatchObject({ cedula_evaluador: OTRO_JEFE.cedula, nombre_evaluador: OTRO_JEFE.nombre_completo });
    expect(f.aplicar.evaluador_cedula).toBe(OTRO_JEFE.cedula);
  });
  test('si el correo del evaluador pasa a ser de OTRA persona, la huella cambia', () => {
    const filas = [{ cedula: ANA.cedula, correo_evaluador: 'jefe2@tipti.market' }];
    const antes = huellaDelPlan(plan(filas), 'mismo');
    const ctx = contexto();
    // OTRO_JEFE libera el correo y una persona distinta, también evaluadora, lo toma.
    ctx.colaboradores = ctx.colaboradores.map((c) => (c.cedula === OTRO_JEFE.cedula ? { ...c, correo: 'viejo@tipti.market' } : c));
    ctx.colaboradores.push(persona('1000000099', { rol: 'evaluador', correo: 'jefe2@tipti.market' }));
    expect(huellaDelPlan(plan(filas, ctx), 'mismo')).not.toBe(antes);
  });
});

describe('CSV-V01: las evaluaciones que mueve una reasignación son parte del plan', () => {
  const filas = [{ cedula: ANA.cedula, correo_evaluador: 'jefe2@tipti.market' }];
  const conEnCurso = (enCurso) => contexto({ enCurso });
  test('el plan lleva qué evaluaciones se moverán y su evaluador anterior; las que ya son del nuevo, no', () => {
    const f = fila(plan(filas, conEnCurso([
      { id: 77, periodo_id: 9, cedula: ANA.cedula, cedula_evaluador_actual: JEFE.cedula, estado: 'en_progreso' },
      { id: 78, periodo_id: 9, cedula: ANA.cedula, cedula_evaluador_actual: OTRO_JEFE.cedula, estado: 'lista' },
    ])), ANA.cedula);
    expect(f.cambios.find((c) => c.campo === 'correo_evaluador').evaluaciones_reasignadas)
      .toEqual([{ id: 77, periodo_id: 9, cedula_evaluador_anterior: JEFE.cedula }]);
    expect(f.aplicar.evaluaciones_reasignadas).toEqual([77]);
    expect(f.avisos.filter((a) => /pasarán al nuevo evaluador/.test(a)))
      .toEqual(['1 evaluación(es) del período activo pasarán al nuevo evaluador.']);
  });
  test('cambiar UNA evaluación activa por otra (mismo número) cambia la huella', () => {
    const a = huellaDelPlan(plan(filas, conEnCurso([
      { id: 77, periodo_id: 9, cedula: ANA.cedula, cedula_evaluador_actual: JEFE.cedula, estado: 'en_progreso' }])), 'x');
    const b = huellaDelPlan(plan(filas, conEnCurso([
      { id: 88, periodo_id: 10, cedula: ANA.cedula, cedula_evaluador_actual: JEFE.cedula, estado: 'en_progreso' }])), 'x');
    const c = huellaDelPlan(plan(filas, conEnCurso([
      { id: 77, periodo_id: 9, cedula: ANA.cedula, cedula_evaluador_actual: LECTOR.cedula, estado: 'en_progreso' }])), 'x');
    expect(new Set([a, b, c]).size).toBe(3);
  });
});

describe('CSV-05: celdas con datos fuera de las columnas de la cabecera', () => {
  const { celdasSobrantes } = require('../src/utils/cargaColaboradores.util');
  test('una celda con dato más allá de la cabecera o bajo un título vacío rechaza la fila; las vacías se toleran', () => {
    const { indices } = mapearCabecera(['cedula', 'correo', '']);
    expect(celdasSobrantes([ANA.cedula, 'otro@tipti.market', '', 'no', ' '], indices))
      .toEqual([{ columna: 4, valor: 'no' }]);
    expect(celdasSobrantes([ANA.cedula, 'x', 'dato'], indices)).toEqual([{ columna: 3, valor: 'dato' }]);
    const p = planificar([{ fila: 2, crudo: { cedula: ANA.cedula, correo: 'otro@tipti.market' },
      sobrantes: [{ columna: 3, valor: 'no' }] }], contexto(), CSV);
    expect(p.filas[0].accion).toBe('rechazada');
    expect(p.filas[0].motivos[0]).toMatchObject({ columna: 'columna 3', valor: 'no' });
  });
});

describe('planificar — rechazos por fila', () => {
  test('cédula repetida en el archivo: se rechazan TODAS sus filas', () => {
    const p = plan([{ cedula: ANA.cedula, cargo: 'A' }, { cedula: JEFE.cedula }, { cedula: ANA.cedula, cargo: 'B' }]);
    expect(p.filas.filter((f) => f.accion === 'rechazada').map((f) => f.fila)).toEqual([2, 4]);
    expect(motivos(p.filas[0])).toMatch(/repetida en el archivo \(filas 2, 4\)/);
  });

  test('D2: un correo que ya es de otra cédula rechaza SOLO esa fila, con su motivo', () => {
    const p = plan([{ cedula: '2000000001', nombre_completo: 'X', correo: 'admin.do@tipti.market' },
      { cedula: '2000000002', nombre_completo: 'Y', correo: 'y@tipti.market' }]);
    expect(motivos(fila(p, '2000000001'))).toBe('correo: ya pertenece a la cédula MADMIN0001');
    expect(fila(p, '2000000002').accion).toBe('alta');
  });

  test('intercambio de correos en el mismo archivo: ambas filas rechazadas (dos cargas)', () => {
    const p = plan([{ cedula: JEFE.cedula, correo: OTRO_JEFE.correo }, { cedula: OTRO_JEFE.cedula, correo: JEFE.correo }]);
    expect(p.resumen.rechazados).toBe(2);
    expect(motivos(p.filas[0])).toMatch(/hazlo en dos cargas/);
  });

  test('dos filas con el mismo correo nuevo: ambas rechazadas', () => {
    const p = plan([{ cedula: '2000000001', nombre_completo: 'X', correo: 'igual@tipti.market' },
      { cedula: '2000000002', nombre_completo: 'Y', correo: 'igual@tipti.market' }]);
    expect(p.resumen.rechazados).toBe(2);
    expect(motivos(p.filas[1])).toMatch(/mismo correo \(filas 2, 3\)/);
  });

  test('formato: inexistente o desactivado se rechaza; el código no distingue mayúsculas', () => {
    const p = plan([{ cedula: ANA.cedula, formato: 'ED-9Z9' }, { cedula: JEFE.cedula, formato: 'ED-OLD' },
      { cedula: LECTOR.cedula, formato: 'ed-3a4' }]);
    expect(motivos(fila(p, ANA.cedula))).toBe('formato: no existe ese formato');
    expect(motivos(fila(p, JEFE.cedula))).toMatch(/desactivado/);
    expect(fila(p, LECTOR.cedula).aplicar.formato).toBe('ED-3A4');
  });

  test.each([
    ['nadie@tipti.market', /no existe/],
    ['inactivo@tipti.market', /inactivo/],
    ['lector@tipti.market', /no tiene un rol que pueda evaluar.*tiene lectura/],
    ['ana@tipti.market', /propio evaluador/],
  ])('evaluador %s rechazado', (evaluador, motivo) => {
    expect(motivos(fila(plan([{ cedula: ANA.cedula, correo_evaluador: evaluador }]), ANA.cedula))).toMatch(motivo);
  });

  test('un evaluador dado de alta EN EL MISMO ARCHIVO es válido', () => {
    const p = plan([
      { cedula: '2000000002', nombre_completo: 'Colab', correo: 'colab@tipti.market', correo_evaluador: 'nuevo.jefe@tipti.market' },
      { cedula: '2000000001', nombre_completo: 'Nuevo Jefe', correo: 'nuevo.jefe@tipti.market', rol: 'evaluador' },
    ]);
    expect(p.resumen).toMatchObject({ nuevos: 2, rechazados: 0 });
  });

  test('cascada: si se rechaza al evaluador, también a quien lo tenía de evaluador', () => {
    const p = plan([
      { cedula: '2000000001', nombre_completo: 'Jefe', correo: 'nuevo.jefe@tipti.market', rol: 'evaluador', fecha_ingreso: 'ayer' },
      { cedula: '2000000002', nombre_completo: 'Colab', correo: 'colab@tipti.market', correo_evaluador: 'nuevo.jefe@tipti.market' },
    ]);
    expect(p.resumen.rechazados).toBe(2);
    expect(motivos(fila(p, '2000000002'))).toMatch(/no existe en la base ni entre las filas válidas/);
  });

  test('un evaluador que la misma carga da de baja, o deja sin rol de evaluar, ya no vale', () => {
    const baja = plan([{ cedula: JEFE.cedula, activo: 'no' }, { cedula: LECTOR.cedula, correo_evaluador: 'jefe@tipti.market' }]);
    expect(motivos(fila(baja, LECTOR.cedula))).toMatch(/inactivo/);
    const lectura = plan([{ cedula: JEFE.cedula, rol: 'lectura' }, { cedula: LECTOR.cedula, correo_evaluador: 'jefe@tipti.market' }]);
    expect(motivos(fila(lectura, LECTOR.cedula))).toMatch(/tiene lectura/);
  });
});

describe('planificar — avisos (no bloquean)', () => {
  test('baja de quien tiene evaluaciones sin terminar como evaluador (H11)', () => {
    const ctx = contexto({ enCurso: [{ cedula: ANA.cedula, cedula_evaluador_actual: JEFE.cedula, estado: 'en_progreso' }] });
    expect(fila(plan([{ cedula: JEFE.cedula, activo: 'no' }], ctx), JEFE.cedula).avisos.join())
      .toMatch(/1 evaluación\(es\) sin terminar/);
  });
  test('cambio de formato y de evaluador con evaluación en el período activo', () => {
    const ctx = contexto({ enCurso: [{ cedula: ANA.cedula, cedula_evaluador_actual: JEFE.cedula, estado: 'lista' }] });
    const f = fila(plan([{ cedula: ANA.cedula, formato: 'ED-3A4', correo_evaluador: 'jefe2@tipti.market' }], ctx), ANA.cedula);
    expect(f.accion).toBe('modificacion');
    expect(f.avisos.join(' ')).toMatch(/conserva su formato.*1 evaluación\(es\) del período activo pasarán/);
  });
  test('quitar el rol de evaluar a quien evalúa a otros; cambiar el correo de una cuenta', () => {
    const f = fila(plan([{ cedula: JEFE.cedula, rol: 'lectura', correo: 'jefa.nueva@tipti.market' }]), JEFE.cedula);
    expect(f.avisos.join(' ')).toMatch(/hoy evalúa a 1 colaborador.*se cerrarán sus sesiones/);
  });
});

describe('huella', () => {
  const filas = [{ cedula: ANA.cedula, area: 'Logística' }];
  test('el mismo archivo sobre el mismo estado da la misma huella', () => {
    expect(huellaDelPlan(plan(filas), 'abc')).toBe(huellaDelPlan(plan(filas), 'abc'));
  });
  test('cambia si cambia el archivo o algo que altera el plan', () => {
    const base = huellaDelPlan(plan(filas), 'abc');
    expect(huellaDelPlan(plan(filas), 'otro')).not.toBe(base);
    const ctx = contexto();
    ctx.colaboradores = ctx.colaboradores.map((c) => (c.cedula === ANA.cedula ? { ...c, area: 'Compras' } : c));
    expect(huellaDelPlan(plan(filas, ctx), 'abc')).not.toBe(base);
  });
  test('NO cambia por un cambio ajeno al plan (otro colaborador que no está en el archivo)', () => {
    const ctx = contexto();
    ctx.colaboradores = ctx.colaboradores.map((c) => (c.cedula === LECTOR.cedula ? { ...c, cargo: 'Otro' } : c));
    expect(huellaDelPlan(plan(filas, ctx), 'abc')).toBe(huellaDelPlan(plan(filas), 'abc'));
  });
});

test('el fixture con «;» de Excel en español se planifica de punta a punta', () => {
  const archivo = leerCsv(fs.readFileSync(path.join(__dirname, 'fixtures', 'csv', 'manual-puntoycoma-windows1252.csv')));
  const { indices, errores } = mapearCabecera(archivo.cabecera);
  expect(errores).toEqual([]);
  expect(Object.keys(indices)).toEqual(CLAVES);
  const p = planificar(archivo.filas.map((f) => ({ fila: f.numero, crudo: crudoDesdeCampos(f.campos, indices) })),
    contexto(), CSV);
  expect(p.filas.map((f) => [f.fila, f.cedula, f.accion])).toEqual([
    [2, '0912345675', 'alta'], [3, '1710034065', 'alta'], [4, '912345675', 'alta']]);
  expect(fila(p, '1710034065').aplicar).toMatchObject({ evaluador: 'inigo.munoz@tipti.market', formato: 'ED-3A4',
    persona: { nombre_completo: 'María José Ñáñez', cargo: 'Analista; Compras, "Senior"', fecha_ingreso: '2023-12-01' } });
  expect(fila(p, '912345675').avisos[0]).toMatch(/quitó el 0 inicial/);
});
