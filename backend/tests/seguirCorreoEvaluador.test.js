// ============================================================================
// Un cambio de correo de una cuenta arrastra a quienes la tienen como
// evaluadora (2026-10-29): asignaciones.service::seguirCambioDeCorreo y sus
// llamadores (gestión de usuarios y de administradores). La réplica (CSV y
// sincronización) se prueba en cargaColaboradores.*.test.js, y el conjunto,
// contra PostgreSQL real, en tests/e2e/evaluador.pg.mjs.
//
// Antes: el evaluador cambiaba de correo y sus evaluados seguían apuntando al
// viejo. Al activar un período no generaban evaluación, y el aviso de no
// evaluables (que solo contaba correo_evaluador IS NULL) no los nombraba.
// ============================================================================
jest.mock('../src/repositories/colaboradores.repo');
jest.mock('../src/repositories/evaluaciones.repo');
jest.mock('../src/repositories/empresa.repo');
jest.mock('../src/config/db');
jest.mock('../src/services/sesion.service');
jest.mock('../src/repositories/config.repo');

const colaboradoresRepo = require('../src/repositories/colaboradores.repo');
const evaluacionesRepo = require('../src/repositories/evaluaciones.repo');
const empresaRepo = require('../src/repositories/empresa.repo');
const db = require('../src/config/db');
const asignaciones = require('../src/services/asignaciones.service');
const usuarios = require('../src/services/usuarios.service');

// Base mínima en memoria para el núcleo: la cuenta que cambia de correo, sus
// evaluados y lo que se escribe.
function base({ cuenta }) {
  const s = {
    colaboradores: [
      { ...cuenta },
      { cedula: 'E1', correo: 'e1@tipti.market', correo_evaluador: 'viejo@tipti.market', activo_app: true, rol: null },
      { cedula: 'E2', correo: 'e2@tipti.market', correo_evaluador: 'VIEJO@tipti.market', activo_app: true, rol: null },
      { cedula: 'OTRO', correo: 'o@tipti.market', correo_evaluador: 'otro.jefe@tipti.market', activo_app: true, rol: null },
    ],
    bitacora: [],
  };
  const por = (c) => s.colaboradores.find((x) => x.cedula === c);
  s.client = {
    query: jest.fn(async (sql, p = []) => {
      if (/SELECT id FROM public.config_periodo.*FOR SHARE/.test(sql)) return { rows: [] };
      if (/SELECT cedula, correo, nombre_completo, rol, activo_app FROM colaboradores WHERE cedula/.test(sql)) {
        return { rows: [por(p[0])].filter(Boolean).map((x) => ({ ...x })) };
      }
      if (/WHERE lower\(correo_evaluador\) = lower\(\$1\) AND cedula <> \$2/.test(sql)) {
        return { rows: s.colaboradores.filter((x) => x.cedula !== p[1]
          && String(x.correo_evaluador).toLowerCase() === String(p[0]).toLowerCase()).map((x) => ({ cedula: x.cedula })) };
      }
      if (/SELECT \* FROM colaboradores WHERE cedula = \$1 FOR UPDATE/.test(sql)) return { rows: [{ ...por(p[0]) }] };
      if (/FROM colaboradores WHERE lower\(correo\) = lower\(\$1\) AND activo_app/.test(sql)) {
        const c = s.colaboradores.find((x) => x.correo.toLowerCase() === p[0].toLowerCase() && x.activo_app);
        return { rows: c ? [{ ...c }] : [] };
      }
      if (/UPDATE colaboradores SET correo_evaluador ?= ?\$2, jefe_reporte ?= ?\$3 WHERE cedula ?= ?\$1/.test(sql)) {
        Object.assign(por(p[0]), { correo_evaluador: p[1], jefe_reporte: p[2] });
        return { rows: [], rowCount: 1 };
      }
      if (/INSERT INTO bitacora/.test(sql)) { s.bitacora.push({ accion: p[1], detalle: JSON.parse(p[2]) }); return { rows: [] }; }
      throw new Error(`SQL no esperado: ${sql}`);
    }),
  };
  return s;
}

beforeEach(() => {
  jest.clearAllMocks();
  evaluacionesRepo.propagarReasignacion.mockResolvedValue([]);
});

describe('seguirCambioDeCorreo', () => {
  const JEFE = { cedula: 'J1', correo: 'nuevo@tipti-evaluacion.com', nombre_completo: 'Jefa Uno', rol: 'evaluador', activo_app: true };

  test('evaluador válido: cada evaluado pasa por aplicarEvaluador (bitácora y propagación por cédula)', async () => {
    const s = base({ cuenta: JEFE });
    const r = await asignaciones.seguirCambioDeCorreo(s.client, { cedula: 'J1', correoAnterior: 'viejo@tipti.market', usuario: 'admin@x' });
    expect(r.seguidos).toEqual(['E1', 'E2']);                       // también el de mayúsculas distintas
    expect(s.colaboradores.find((x) => x.cedula === 'E1')).toMatchObject({ correo_evaluador: 'nuevo@tipti-evaluacion.com', jefe_reporte: 'Jefa Uno' });
    expect(s.colaboradores.find((x) => x.cedula === 'OTRO').correo_evaluador).toBe('otro.jefe@tipti.market');
    expect(evaluacionesRepo.propagarReasignacion).toHaveBeenCalledTimes(2);
    expect(evaluacionesRepo.propagarReasignacion).toHaveBeenCalledWith(s.client, expect.objectContaining({ cedula: 'E1', cedulaNueva: 'J1' }));
    expect(s.bitacora.map((b) => b.accion)).toEqual(['asignar_evaluador', 'asignar_evaluador', 'seguir_cambio_correo_evaluador']);
    expect(s.bitacora[2].detalle).toEqual({ cedula: 'J1', evaluados: 2, evaluaciones_actualizadas: 0, via: 'aplicarEvaluador' });
  });

  test.each([
    ['inactiva', { activo_app: false }],
    ['sin permiso de evaluar (lectura)', { rol: 'lectura' }],
  ])('cuenta %s: el puntero la sigue igual (nadie hereda el correo viejo), sin aplicarEvaluador', async (_c, extra) => {
    const s = base({ cuenta: { ...JEFE, ...extra } });
    const r = await asignaciones.seguirCambioDeCorreo(s.client, { cedula: 'J1', correoAnterior: 'viejo@tipti.market', usuario: 'admin@x' });
    expect(r.seguidos).toEqual(['E1', 'E2']);
    expect(s.colaboradores.find((x) => x.cedula === 'E2').correo_evaluador).toBe('nuevo@tipti-evaluacion.com');
    expect(evaluacionesRepo.propagarReasignacion).not.toHaveBeenCalled();
    expect(s.bitacora).toEqual([{ accion: 'seguir_cambio_correo_evaluador',
      detalle: { cedula: 'J1', evaluados: 2, evaluaciones_actualizadas: 0, via: 'solo_puntero_evaluador_no_valido' } }]);
  });

  test('sin evaluados, o sin cambio real de correo: no escribe nada', async () => {
    const s = base({ cuenta: JEFE });
    expect((await asignaciones.seguirCambioDeCorreo(s.client, { cedula: 'J1', correoAnterior: 'nadie@tipti.market', usuario: 'x' })).seguidos).toEqual([]);
    expect((await asignaciones.seguirCambioDeCorreo(s.client, { cedula: 'J1', correoAnterior: 'NUEVO@tipti-evaluacion.com', usuario: 'x' })).seguidos).toEqual([]);
    expect(s.bitacora).toEqual([]);
  });

  test('la propia cuenta no se arrastra a sí misma', async () => {
    const s = base({ cuenta: { ...JEFE, correo_evaluador: 'viejo@tipti.market' } });
    expect((await asignaciones.seguirCambioDeCorreo(s.client, { cedula: 'J1', correoAnterior: 'viejo@tipti.market', usuario: 'x' })).seguidos)
      .not.toContain('J1');
  });
});

describe('gestión de usuarios y de administradores: el cambio de correo arrastra a los evaluados en SU transacción', () => {
  // El client de la transacción: la relectura bajo bloqueo devuelve el correo
  // VIGENTE (puede no ser el leído antes, CE-01).
  let correoBloqueado;
  const cliente = { query: jest.fn(async (sql) => (/SELECT correo FROM colaboradores WHERE cedula/.test(sql)
    ? { rows: [{ correo: correoBloqueado }] } : { rows: [] })) };
  beforeEach(() => {
    db.tx = jest.fn(async (fn) => fn(cliente));
    db.query = jest.fn(async () => ({ rows: [] }));
    empresaRepo.obtener.mockResolvedValue({ dominios_correo: ['tipti.market', 'tipti-evaluacion.com'] });
    colaboradoresRepo.porCorreo.mockResolvedValue(null);
    colaboradoresRepo.actualizar.mockImplementation(async (cedula, cambios) => ({ cedula, ...cambios }));
  });
  beforeEach(() => { correoBloqueado = 'jefa@tipti.market'; });
  afterEach(() => jest.restoreAllMocks());

  test('CE-01/CE-04: con cambio de correo, bloquea como la carga CSV ANTES de escribir y usa el correo releído bajo bloqueo', async () => {
    // Leído antes de la transacción: a@. Bajo bloqueo ya es b@ (otro cambio
    // se confirmó entretanto): los evaluados a seguir son los de b@.
    colaboradoresRepo.porCedula.mockResolvedValue({ cedula: 'J1', correo: 'a@tipti.market', rol: 'evaluador' });
    correoBloqueado = 'b@tipti.market';
    const seguir = jest.spyOn(asignaciones, 'seguirCambioDeCorreo').mockResolvedValue({ seguidos: [] });
    await usuarios.actualizar(usuarios.POLITICAS.usuarios, 'J1', { correo: 'c@tipti.market' },
      { rol: 'administrador', correo: 'admin@x' });
    expect(seguir).toHaveBeenCalledWith(cliente, expect.objectContaining({ correoAnterior: 'b@tipti.market' }));
    const sql = cliente.query.mock.calls.map((c) => c[0]);
    expect(sql.slice(0, 4)).toEqual(["SET LOCAL lock_timeout = '5s'", 'SELECT id FROM public.config_periodo ORDER BY id FOR SHARE',
      'LOCK TABLE public.colaboradores IN EXCLUSIVE MODE', 'SELECT correo FROM colaboradores WHERE cedula = $1']);
    expect(cliente.query.mock.invocationCallOrder[2]).toBeLessThan(colaboradoresRepo.actualizar.mock.invocationCallOrder[0]);
  });

  test('si otra operación retiene la tabla (55P03) o hay interbloqueo (40P01): 409, no 500', async () => {
    colaboradoresRepo.porCedula.mockResolvedValue({ cedula: 'J1', correo: 'jefa@tipti.market', rol: 'evaluador' });
    for (const code of ['55P03', '40P01']) {
      cliente.query.mockImplementationOnce(async () => { throw Object.assign(new Error('bloqueo'), { code }); });
      await expect(usuarios.actualizar(usuarios.POLITICAS.usuarios, 'J1', { correo: 'nuevo@tipti.market' },
        { rol: 'administrador', correo: 'admin@x' })).rejects.toMatchObject({ status: 409 });
    }
  });

  test('sin cambio de correo no se toma el bloqueo de la tabla', async () => {
    colaboradoresRepo.porCedula.mockResolvedValue({ cedula: 'J1', correo: 'jefa@tipti.market', rol: 'evaluador' });
    await usuarios.actualizar(usuarios.POLITICAS.usuarios, 'J1', { nombre_completo: 'Jefa' }, { rol: 'administrador', correo: 'admin@x' });
    expect(cliente.query.mock.calls.map((c) => c[0])).not.toContain('LOCK TABLE public.colaboradores IN EXCLUSIVE MODE');
  });

  test.each([
    ['usuarios', { cedula: 'J1', correo: 'jefa@tipti.market', rol: 'evaluador' }, { rol: 'administrador', correo: 'admin@x' }],
    ['administradores', { cedula: 'MADMIN0001', correo: 'admin.do@tipti.market', rol: 'administrador' }, { rol: 'superadministrador', correo: 'super@x' }],
  ])('%s', async (politica, cuenta, actor) => {
    colaboradoresRepo.porCedula.mockResolvedValue(cuenta);
    correoBloqueado = cuenta.correo;
    const seguir = jest.spyOn(asignaciones, 'seguirCambioDeCorreo').mockResolvedValue({ seguidos: [] });
    await usuarios.actualizar(usuarios.POLITICAS[politica], cuenta.cedula, { correo: 'nuevo@tipti-evaluacion.com' }, actor);
    expect(seguir).toHaveBeenCalledWith(cliente, expect.objectContaining({
      cedula: cuenta.cedula, correoAnterior: cuenta.correo, usuario: actor.correo }));
    // DESPUÉS de escribir el correo nuevo, con el mismo client.
    expect(colaboradoresRepo.actualizar.mock.invocationCallOrder[0]).toBeLessThan(seguir.mock.invocationCallOrder[0]);
    expect(colaboradoresRepo.actualizar).toHaveBeenCalledWith(cuenta.cedula, { correo: 'nuevo@tipti-evaluacion.com' }, cliente);
  });

  test('sin cambio de correo (o solo de mayúsculas) no arrastra a nadie', async () => {
    colaboradoresRepo.porCedula.mockResolvedValue({ cedula: 'J1', correo: 'jefa@tipti.market', rol: 'evaluador' });
    const seguir = jest.spyOn(asignaciones, 'seguirCambioDeCorreo');
    await usuarios.actualizar(usuarios.POLITICAS.usuarios, 'J1', { correo: 'JEFA@tipti.market', nombre_completo: 'Jefa' },
      { rol: 'administrador', correo: 'admin@x' });
    expect(seguir).not.toHaveBeenCalled();
  });

  // CE-03: ocupar un correo con evaluados huérfanos se rechaza (400 con la lista).
  const HUERFANOS = [{ cedula: '1000000010', nombre_completo: 'Ana Huérfana' }];
  const conHuerfanos = (sql) => /NOT EXISTS \(SELECT 1 FROM colaboradores ev WHERE lower\(ev\.correo\) = lower\(\$1\)\)/.test(sql);

  test.each(['usuarios', 'administradores'])('CE-03 crear (%s): 400 con la lista, y la cuenta no se crea', async (politica) => {
    // HC-01: la comprobación va DENTRO de la transacción del alta, bajo el bloqueo.
    cliente.query.mockImplementation(async (sql) => (conHuerfanos(sql) ? { rows: HUERFANOS } : { rows: [] }));
    const actor = politica === 'usuarios' ? { rol: 'administrador', correo: 'admin@x' } : { rol: 'superadministrador', correo: 'super@x' };
    const e = await usuarios.crear(usuarios.POLITICAS[politica],
      { correo: 'libre@tipti.market', nombre_completo: 'Nueva', rol: politica === 'usuarios' ? 'evaluador' : 'administrador' }, actor)
      .catch((x) => x);
    expect(e).toMatchObject({ status: 400, detalle: { evaluados_huerfanos: [{ cedula: '1000000010', nombre: 'Ana Huérfana' }] } });
    expect(e.message).toMatch(/No se puede usar el correo libre@tipti\.market: 1 colaborador\(es\).*reasígnalos primero desde Asignaciones/);
    expect(colaboradoresRepo.crear).not.toHaveBeenCalled();
    const sql = cliente.query.mock.calls.map((c) => c[0]);
    expect(sql.indexOf('LOCK TABLE public.colaboradores IN EXCLUSIVE MODE')).toBeLessThan(sql.findIndex(conHuerfanos));
    cliente.query.mockImplementation(async (s) => (/SELECT correo FROM colaboradores WHERE cedula/.test(s)
      ? { rows: [{ correo: correoBloqueado }] } : { rows: [] }));
  });

  test('HC-01: el alta comprueba, lee al evaluador e inserta con el client de SU transacción, bajo el bloqueo', async () => {
    cliente.query.mockClear();
    colaboradoresRepo.porCorreo.mockImplementation(async (c) => (c === 'jefa@tipti.market'
      ? { cedula: 'J1', correo: c, rol: 'evaluador', nombre_completo: 'Jefa' } : null));
    colaboradoresRepo.crear.mockImplementation(async (d) => ({ cedula: 'M1', ...d }));
    await usuarios.crear(usuarios.POLITICAS.usuarios,
      { correo: 'nueva@tipti.market', nombre_completo: 'Nueva', rol: 'lectura', correo_evaluador: 'jefa@tipti.market' },
      { rol: 'administrador', correo: 'admin@x' });
    expect(db.tx).toHaveBeenCalledTimes(1);
    expect(colaboradoresRepo.porCorreo).toHaveBeenCalledWith('nueva@tipti.market', cliente);
    expect(colaboradoresRepo.porCorreo).toHaveBeenCalledWith('jefa@tipti.market', cliente);
    expect(colaboradoresRepo.crear).toHaveBeenCalledWith(expect.objectContaining({ correo_evaluador: 'jefa@tipti.market' }), cliente);
    expect(cliente.query.mock.calls[2][0]).toBe('LOCK TABLE public.colaboradores IN EXCLUSIVE MODE');
    expect(cliente.query.mock.invocationCallOrder[2]).toBeLessThan(colaboradoresRepo.porCorreo.mock.invocationCallOrder[0]);
    colaboradoresRepo.porCorreo.mockResolvedValue(null);
  });

  test.each(['usuarios', 'administradores'])('CE-03 cambiar correo (%s): 400 bajo el bloqueo, antes de escribir nada', async (politica) => {
    const cuenta = politica === 'usuarios'
      ? { cedula: 'J1', correo: 'jefa@tipti.market', rol: 'evaluador' }
      : { cedula: 'MADMIN0001', correo: 'admin.do@tipti.market', rol: 'administrador' };
    colaboradoresRepo.porCedula.mockResolvedValue(cuenta);
    correoBloqueado = cuenta.correo;
    cliente.query.mockImplementation(async (sql) => {
      if (/SELECT correo FROM colaboradores WHERE cedula/.test(sql)) return { rows: [{ correo: correoBloqueado }] };
      if (conHuerfanos(sql)) return { rows: HUERFANOS };
      return { rows: [] };
    });
    const seguir = jest.spyOn(asignaciones, 'seguirCambioDeCorreo');
    const e = await usuarios.actualizar(usuarios.POLITICAS[politica], cuenta.cedula, { correo: 'libre@tipti.market' },
      { rol: politica === 'usuarios' ? 'administrador' : 'superadministrador', correo: 'actor@x' }).catch((x) => x);
    expect(e).toMatchObject({ status: 400, detalle: { evaluados_huerfanos: [expect.objectContaining({ cedula: '1000000010' })] } });
    expect(colaboradoresRepo.actualizar).not.toHaveBeenCalled();
    expect(seguir).not.toHaveBeenCalled();
    const sql = cliente.query.mock.calls.map((c) => c[0]);
    expect(sql.indexOf('LOCK TABLE public.colaboradores IN EXCLUSIVE MODE')).toBeLessThan(sql.findIndex(conHuerfanos));
    cliente.query.mockImplementation(async (s) => (/SELECT correo FROM colaboradores WHERE cedula/.test(s)
      ? { rows: [{ correo: correoBloqueado }] } : { rows: [] }));
  });

  test('si arrastrar falla, el cambio de correo se revierte con todo (misma transacción)', async () => {
    colaboradoresRepo.porCedula.mockResolvedValue({ cedula: 'J1', correo: 'jefa@tipti.market', rol: 'evaluador' });
    jest.spyOn(asignaciones, 'seguirCambioDeCorreo').mockRejectedValue(new Error('fallo al arrastrar'));
    await expect(usuarios.actualizar(usuarios.POLITICAS.usuarios, 'J1', { correo: 'nuevo@tipti-evaluacion.com' },
      { rol: 'administrador', correo: 'admin@x' })).rejects.toThrow('fallo al arrastrar');
    expect(db.query).not.toHaveBeenCalledWith(expect.stringMatching(/INSERT INTO bitacora/), expect.anything());
  });
});

describe('HC-02: el generador de datos de muestra tampoco ocupa correos con evaluados huérfanos', () => {
  test('si algún correo generado tiene huérfanos: 409 con los correos, ANTES de escribir nada', async () => {
    const configRepo = require('../src/repositories/config.repo');
    const datosMuestra = require('../src/services/datosMuestra.service');
    db.query = jest.fn(async (sql) => {
      if (/FROM formatos WHERE codigo = 'ED-1A2'/.test(sql)) return { rows: [] };
      if (/lower\(c\.correo_evaluador\) = ANY\(\$1::text\[\]\)/.test(sql)) return { rows: [{ correo: 'luis.vega1@tipti.market' }] };
      return { rows: [] };
    });
    const e = await datosMuestra.generar('admin@x').catch((x) => x);
    expect(e).toMatchObject({ status: 409, detalle: { correos: ['luis.vega1@tipti.market'] } });
    expect(e.message).toMatch(/Reasígnalos primero desde Asignaciones/);
    expect(configRepo.crearFormato).not.toHaveBeenCalled();
    expect(db.query.mock.calls.map((c) => c[0]).some((s) => /INSERT INTO/.test(s))).toBe(false);
  });
});