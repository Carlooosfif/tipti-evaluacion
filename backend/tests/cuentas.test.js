// ============================================================================
// Gestión de cuentas con POLÍTICAS por actor (usuarios.service.js).
//
// Un solo núcleo, dos políticas: el administrador gestiona evaluador/lectura
// (/usuarios); el superadministrador gestiona administradores
// (/administradores). Lo que se fija aquí son las reglas que el RBAC de rutas
// NO puede expresar por sí solo, porque dependen del CONTENIDO de la petición:
// qué rol se crea, a qué rol se cambia, sobre qué cuenta se actúa.
// ============================================================================
jest.mock('../src/repositories/colaboradores.repo');
jest.mock('../src/repositories/empresa.repo');
jest.mock('../src/repositories/evaluaciones.repo');
jest.mock('../src/config/db');
jest.mock('../src/services/sesion.service', () => ({ invalidar: jest.fn() }));

const repo = require('../src/repositories/colaboradores.repo');
const empresaRepo = require('../src/repositories/empresa.repo');
const db = require('../src/config/db');
const sesion = require('../src/services/sesion.service');
const svc = require('../src/services/usuarios.service');

const { usuarios: P_USUARIOS, administradores: P_ADMINS } = svc.POLITICAS;
const SUPER = { rol: 'superadministrador', correo: 'superadmin@tipti.market', cedula: 'M000000000' };
const ADMIN = { rol: 'administrador', correo: 'admin.do@tipti.market', cedula: 'MADMIN0001' };

const cuenta = (rol, extra = {}) => ({
  cedula: `C-${rol}`, correo: `${rol}@tipti.market`, nombre_completo: `Cuenta ${rol}`,
  rol, activo_app: true, ...extra });

let bitacora;
beforeEach(() => {
  jest.clearAllMocks();
  bitacora = [];
  empresaRepo.obtener.mockResolvedValue({ dominios_correo: ['tipti.market'] });
  repo.porCorreo.mockResolvedValue(null);
  repo.crear.mockImplementation(async (d) => ({ cedula: 'M000000099', ...d }));
  repo.actualizar.mockImplementation(async (cedula, cambios) => ({ cedula, ...cambios }));
  repo.cambiarEstado.mockImplementation(async (cedula, activo) => ({ cedula, activo_app: activo }));
  repo.listarUsuarios.mockResolvedValue([]);
  db.query = jest.fn(async (sql, params) => {
    if (/INSERT INTO bitacora/.test(sql)) bitacora.push({ usuario: params[0], accion: params[1] });
    if (/COUNT\(\*\)::int AS pendientes/.test(sql)) return { rows: [{ pendientes: 0 }] };
    return { rows: [] };
  });
  db.tx = jest.fn(async (fn) => fn({ query: jest.fn(async () => ({ rows: [] })) }));
});

const nuevaCuenta = (rol, extra = {}) => ({
  correo: 'nueva@tipti.market', nombre_completo: 'Persona Nueva', rol, ...extra });

// ----------------------------------------------------------------------------
describe('superadministrador gestiona administradores', () => {
  test('crea un administrador', async () => {
    const r = await svc.crear(P_ADMINS, nuevaCuenta('administrador'), SUPER);
    expect(r.rol).toBe('administrador');
    // Con el client de su transacción (HC-01).
    expect(repo.crear).toHaveBeenCalledWith(expect.objectContaining({ rol: 'administrador' }), expect.anything());
  });

  test('el rol es implícito al crear un administrador; en /usuarios es obligatorio (400)', async () => {
    const r = await svc.crear(P_ADMINS,
      { correo: 'nueva@tipti.market', nombre_completo: 'Persona Nueva' }, SUPER);
    expect(r.rol).toBe('administrador');
    await expect(svc.crear(P_USUARIOS,
      { correo: 'nueva@tipti.market', nombre_completo: 'Persona Nueva' }, ADMIN))
      .rejects.toMatchObject({ status: 400 });
  });

  test('edita un administrador', async () => {
    repo.porCedula.mockResolvedValue(cuenta('administrador'));
    const r = await svc.actualizar(P_ADMINS, 'C-administrador', { nombre_completo: 'Nuevo Nombre' }, SUPER);
    expect(r.nombre_completo).toBe('Nuevo Nombre');
    expect(sesion.invalidar).toHaveBeenCalledWith('C-administrador');
  });

  test('desactiva un administrador, y la sesión viva cae al instante', async () => {
    repo.porCedula.mockResolvedValue(cuenta('administrador'));
    const r = await svc.cambiarEstado(P_ADMINS, 'C-administrador', false, SUPER);
    expect(r.activo_app).toBe(false);
    expect(sesion.invalidar).toHaveBeenCalledWith('C-administrador');
  });

  test('NO puede crear un evaluador -> 403', async () => {
    await expect(svc.crear(P_ADMINS, nuevaCuenta('evaluador'), SUPER))
      .rejects.toMatchObject({ status: 403 });
    expect(repo.crear).not.toHaveBeenCalled();
  });

  test('NO puede editar ni desactivar a un evaluador -> 403', async () => {
    repo.porCedula.mockResolvedValue(cuenta('evaluador'));
    await expect(svc.actualizar(P_ADMINS, 'C-evaluador', { nombre_completo: 'x' }, SUPER))
      .rejects.toMatchObject({ status: 403 });
    await expect(svc.cambiarEstado(P_ADMINS, 'C-evaluador', false, SUPER))
      .rejects.toMatchObject({ status: 403 });
  });

  test('NO puede degradar un administrador a evaluador (crearía un evaluador por la puerta de atrás)', async () => {
    // Limitación asumida y documentada en la matriz: el admin que pasa a
    // evaluar se desactiva y el caso se gestiona aparte.
    repo.porCedula.mockResolvedValue(cuenta('administrador'));
    await expect(svc.actualizar(P_ADMINS, 'C-administrador', { rol: 'evaluador' }, SUPER))
      .rejects.toMatchObject({ status: 403 });
    expect(repo.actualizar).not.toHaveBeenCalled();
  });

  test('una cuenta de administrador no lleva formato ni evaluador', async () => {
    await expect(svc.crear(P_ADMINS, nuevaCuenta('administrador', { formato_codigo: 'ED-1A2' }), SUPER))
      .rejects.toMatchObject({ status: 400 });
    repo.porCedula.mockResolvedValue(cuenta('administrador'));
    await expect(svc.actualizar(P_ADMINS, 'C-administrador',
      { correo_evaluador: 'evaluador@tipti.market' }, SUPER)).rejects.toMatchObject({ status: 400 });
  });

  test('solo lista administradores', async () => {
    await svc.listar(P_ADMINS, {});
    expect(repo.listarUsuarios).toHaveBeenCalledWith(expect.objectContaining({ roles: ['administrador'] }));
    // Pedirle otro rol no abre la política: devuelve vacío sin consultar.
    repo.listarUsuarios.mockClear();
    expect(await svc.listar(P_ADMINS, { rol: 'evaluador' })).toEqual([]);
    expect(repo.listarUsuarios).not.toHaveBeenCalled();
  });

  test('sus acciones quedan en la bitácora con acciones propias y su correo', async () => {
    await svc.crear(P_ADMINS, nuevaCuenta('administrador'), SUPER);
    repo.porCedula.mockResolvedValue(cuenta('administrador'));
    await svc.actualizar(P_ADMINS, 'C-administrador', { cargo: 'Jefa RRHH' }, SUPER);
    await svc.cambiarEstado(P_ADMINS, 'C-administrador', false, SUPER);
    await svc.cambiarEstado(P_ADMINS, 'C-administrador', true, SUPER);
    expect(bitacora).toEqual([
      { usuario: SUPER.correo, accion: 'crear_administrador' },
      { usuario: SUPER.correo, accion: 'editar_administrador' },
      { usuario: SUPER.correo, accion: 'desactivar_administrador' },
      { usuario: SUPER.correo, accion: 'activar_administrador' },
    ]);
  });
});

// ----------------------------------------------------------------------------
describe('administrador gestiona evaluadores y lectura, nunca administradores', () => {
  test('crea un evaluador', async () => {
    const r = await svc.crear(P_USUARIOS, nuevaCuenta('evaluador'), ADMIN);
    expect(r.rol).toBe('evaluador');
  });

  test('NO puede crear un administrador -> 403', async () => {
    await expect(svc.crear(P_USUARIOS, nuevaCuenta('administrador'), ADMIN))
      .rejects.toMatchObject({ status: 403 });
  });

  test('NO puede ascender un evaluador a administrador -> 403', async () => {
    repo.porCedula.mockResolvedValue(cuenta('evaluador'));
    await expect(svc.actualizar(P_USUARIOS, 'C-evaluador', { rol: 'administrador' }, ADMIN))
      .rejects.toMatchObject({ status: 403 });
  });

  test('NO puede editar ni desactivar a otro administrador -> 403', async () => {
    repo.porCedula.mockResolvedValue(cuenta('administrador', { cedula: 'OTRO' }));
    await expect(svc.actualizar(P_USUARIOS, 'OTRO', { nombre_completo: 'x' }, ADMIN))
      .rejects.toMatchObject({ status: 403 });
    await expect(svc.cambiarEstado(P_USUARIOS, 'OTRO', false, ADMIN))
      .rejects.toMatchObject({ status: 403 });
  });

  test('un colaborador evaluado (rol NULL) no es una cuenta: 404', async () => {
    repo.porCedula.mockResolvedValue(cuenta(null));
    await expect(svc.actualizar(P_USUARIOS, 'C-null', { nombre_completo: 'x' }, ADMIN))
      .rejects.toMatchObject({ status: 404 });
  });
});

// ----------------------------------------------------------------------------
describe('NADIE crea ni asigna el rol superadministrador por la API', () => {
  test.each([
    ['administrador', P_USUARIOS, ADMIN],
    ['superadministrador', P_ADMINS, SUPER],
  ])('crear con rol superadministrador (actor %s) -> 403', async (_n, politica, actor) => {
    await expect(svc.crear(politica, nuevaCuenta('superadministrador'), actor))
      .rejects.toThrow(/superadministrador no se asigna/);
    expect(repo.crear).not.toHaveBeenCalled();
  });

  test.each([
    ['administrador', P_USUARIOS, ADMIN, 'evaluador'],
    ['superadministrador', P_ADMINS, SUPER, 'administrador'],
  ])('cambiar HACIA superadministrador (actor %s) -> 403', async (_n, politica, actor, rolActual) => {
    repo.porCedula.mockResolvedValue(cuenta(rolActual));
    await expect(svc.actualizar(politica, `C-${rolActual}`, { rol: 'superadministrador' }, actor))
      .rejects.toThrow(/superadministrador no se asigna/);
    expect(repo.actualizar).not.toHaveBeenCalled();
  });

  test.each([
    ['administrador', P_USUARIOS, ADMIN],
    ['superadministrador', P_ADMINS, SUPER],
  ])('cambiar DESDE superadministrador (actor %s) -> 403', async (_n, politica, actor) => {
    repo.porCedula.mockResolvedValue(cuenta('superadministrador', { cedula: 'OTRO-SUPER' }));
    await expect(svc.actualizar(politica, 'OTRO-SUPER', { rol: 'administrador' }, actor))
      .rejects.toMatchObject({ status: 403 });
    await expect(svc.cambiarEstado(politica, 'OTRO-SUPER', false, actor))
      .rejects.toMatchObject({ status: 403 });
  });

  test('ninguna política incluye el rol superadministrador', () => {
    for (const p of Object.values(svc.POLITICAS)) {
      expect(p.rolesGestionables).not.toContain('superadministrador');
    }
  });
});

// ----------------------------------------------------------------------------
describe('nadie puede desactivarse a sí mismo', () => {
  test.each([
    ['superadministrador', P_ADMINS, SUPER],
    ['administrador', P_USUARIOS, ADMIN],
  ])('%s sobre su propia cédula -> 400, antes de tocar nada', async (_n, politica, actor) => {
    // Se rechaza ANTES de cargar la cuenta: la regla no depende de que la
    // política haga hoy inalcanzable el caso.
    await expect(svc.cambiarEstado(politica, actor.cedula, false, actor))
      .rejects.toThrow(/propia cuenta/);
    expect(repo.porCedula).not.toHaveBeenCalled();
    expect(repo.cambiarEstado).not.toHaveBeenCalled();
  });

  test('reactivar no es autodesactivar: no se bloquea por la regla', async () => {
    repo.porCedula.mockResolvedValue(cuenta('administrador', { cedula: SUPER.cedula }));
    // (el caso es artificial; lo que importa es que la regla mira solo `activo=false`)
    await expect(svc.cambiarEstado(P_ADMINS, SUPER.cedula, true, SUPER)).resolves.toBeTruthy();
  });
});

// ----------------------------------------------------------------------------
describe('dominios de acceso en la creación de cuentas', () => {
  test('acepta cualquiera de los dominios configurados', async () => {
    empresaRepo.obtener.mockResolvedValue({ dominios_correo: ['tipti.market', 'tipti.ec'] });
    await expect(svc.crear(P_ADMINS,
      nuevaCuenta('administrador', { correo: 'rrhh@tipti.ec' }), SUPER)).resolves.toBeTruthy();
  });

  test('coincidencia EXACTA del dominio: un dominio que solo termina igual no pasa', async () => {
    await expect(svc.crear(P_ADMINS,
      nuevaCuenta('administrador', { correo: 'intruso@eviltipti.market' }), SUPER))
      .rejects.toMatchObject({ status: 400 });
  });
});
