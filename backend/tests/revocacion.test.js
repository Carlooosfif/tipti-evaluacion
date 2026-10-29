// ============================================================================
// Revocación de sesiones (H1/H2 de la revisión 2026-10-21) — lo que no es el
// middleware ni la caché (eso está en sesion.test.js):
//
//   * H2: TODOS los productores invalidan la caché DESPUÉS del COMMIT. La
//     sincronización lo hacía dentro de su transacción.
//   * H1: el token nace con la generación de la fila con la que se decidió el
//     acceso, y no la expone en `usuario` ni en ninguna fila de respuesta.
//   * H1: ningún código escribe sesion_generacion; solo el trigger. Y el
//     trigger de schema.sql y el de su migración son el mismo.
//
// El trigger en sí se prueba contra PostgreSQL real en
// tests/e2e/revocacion.pg.mjs (npm run test:rbac).
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/repositories/colaboradores.repo');
jest.mock('../src/repositories/empresa.repo');
jest.mock('../src/repositories/evaluaciones.repo');
jest.mock('../src/services/sesion.service', () => ({ invalidar: jest.fn() }));

const fs = require('fs');
const os = require('os');
const path = require('path');
const jwt = require('jsonwebtoken');
const db = require('../src/config/db');
const repo = require('../src/repositories/colaboradores.repo');
const empresaRepo = require('../src/repositories/empresa.repo');
const sesion = require('../src/services/sesion.service');
const usuarios = require('../src/services/usuarios.service');
const identidad = require('../src/services/identidad.service');
const sincronizacion = require('../src/services/sincronizacion.service');
const auth = require('../src/services/auth.service');
const { cuentaPublica } = require('../src/utils/identidadGoogle.util');
const { JWT_SECRET } = require('../src/config/env');

const ADMIN = { rol: 'administrador', correo: 'admin.do@tipti.market', cedula: 'MADMIN0001' };
const SUPER = { rol: 'superadministrador', correo: 'superadmin@tipti.market', cedula: 'M000000000' };

// Registro ordenado de lo que pasa: BEGIN / COMMIT / ROLLBACK de la
// transacción simulada, sentencias sueltas e invalidaciones.
let eventos;
// `responder(sql, params)` decide la respuesta de cada consulta dentro de la tx.
function transaccion(responder = () => ({ rows: [], rowCount: 1 })) {
  db.tx = jest.fn(async (fn) => {
    eventos.push('BEGIN');
    try {
      const r = await fn({ query: jest.fn(async (sql, params) => responder(sql, params)) });
      eventos.push('COMMIT');
      return r;
    } catch (e) {
      eventos.push('ROLLBACK');
      throw e;
    }
  });
}
// Las invalidaciones que ocurrieron ANTES de que la transacción terminara.
const invalidadasDentro = () => {
  const fin = eventos.findIndex((e) => e === 'COMMIT' || e === 'ROLLBACK');
  return eventos.slice(0, fin).filter((e) => e.startsWith('invalidar:'));
};
const invalidadasDespues = () => {
  const fin = eventos.findIndex((e) => e === 'COMMIT' || e === 'ROLLBACK');
  return eventos.slice(fin + 1).filter((e) => e.startsWith('invalidar:'));
};

beforeEach(() => {
  jest.clearAllMocks();
  eventos = [];
  sesion.invalidar.mockImplementation((cedula) => eventos.push(`invalidar:${cedula}`));
  empresaRepo.obtener.mockResolvedValue({ dominios_correo: ['tipti.market'] });
  repo.porCorreo.mockResolvedValue(null);
  db.query = jest.fn(async (sql) => {
    if (/COUNT\(\*\)::int AS pendientes/.test(sql)) return { rows: [{ pendientes: 0 }] };
    return { rows: [] };
  });
  transaccion();
});

// ----------------------------------------------------------------------------
describe('H2 — la sincronización invalida DESPUÉS del COMMIT', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-'));
  const rutaFuente = path.join(dir, 'fuente.json');
  const anterior = process.env.FUENTE_CORPORATIVA_PATH;
  beforeAll(() => { process.env.FUENTE_CORPORATIVA_PATH = rutaFuente; });
  afterAll(() => {
    if (anterior === undefined) delete process.env.FUENTE_CORPORATIVA_PATH;
    else process.env.FUENTE_CORPORATIVA_PATH = anterior;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const local = (cedula, extra = {}) => ({
    cedula, nombre_completo: `P ${cedula}`, correo: `${cedula}@tipti.market`, cargo: 'C', area: 'A',
    nivel: 'N', region: 'R', ciudad: 'Q', jefe_reporte: null, correo_evaluador: null,
    formato_codigo: null, rol: 'evaluador', activo_app: true, origen: 'sincronizado', ...extra });
  // Réplica: BAJA explícita (100), MODIFICACIÓN de rol (200), BAJA implícita
  // (300, ausente en la fuente), una sin cambios (400) y un ALTA (500, solo
  // en la fuente: S2, puede dejar atrás un null cacheado).
  const REPLICA = [local('00100'), local('00200'), local('00300'), local('00400')];
  const FUENTE = [
    { ...local('00100'), activo_app: false },
    { ...local('00200'), rol: 'lectura' },
    local('00400'),
    local('00500'),
  ];
  beforeEach(() => fs.writeFileSync(rutaFuente, JSON.stringify(FUENTE)));
  const replica = (falloEnBitacora) => (sql) => {
    // El contexto del núcleo compartido (replica.service::leerContexto).
    if (/FROM colaboradores ORDER BY cedula/.test(sql)) return { rows: REPLICA };
    if (/dominios_correo FROM config_empresa/.test(sql)) return { rows: [{ dominios_correo: ['tipti.market'] }] };
    if (falloEnBitacora && /INSERT INTO bitacora/.test(sql)) throw Object.assign(new Error('x'), { code: '23514' });
    return { rows: [], rowCount: 1 };
  };

  test('alta, baja, modificación y baja implícita: ninguna invalidación dentro, todas después', async () => {
    transaccion(replica(false));
    const r = await sincronizacion.ejecutar('admin.do@tipti.market');
    expect(r.resumen).toMatchObject({ altas: 1, bajas: 2, modificados: 1 });
    expect(invalidadasDentro()).toEqual([]);
    expect(invalidadasDespues().sort())
      .toEqual(['invalidar:00100', 'invalidar:00200', 'invalidar:00300', 'invalidar:00500']);
  });

  test('si la transacción falla, se invalida igual (tras el ROLLBACK) y el error sube', async () => {
    transaccion(replica(true));
    await expect(sincronizacion.ejecutar('admin.do@tipti.market')).rejects.toMatchObject({ code: '23514' });
    expect(eventos).toContain('ROLLBACK');
    expect(invalidadasDentro()).toEqual([]);
    expect(invalidadasDespues()).toHaveLength(4);
  });
});

// ----------------------------------------------------------------------------
describe('H2 — los demás productores también invalidan tras el COMMIT', () => {
  test('gestión de usuarios: cambio de rol', async () => {
    repo.porCedula.mockResolvedValue({ cedula: 'C-ev', correo: 'ev@tipti.market', rol: 'evaluador',
                                       activo_app: true, nombre_completo: 'Ev' });
    repo.actualizar.mockImplementation(async (cedula, cambios) => {
      eventos.push('UPDATE');
      return { cedula, ...cambios };
    });
    await usuarios.actualizar(usuarios.POLITICAS.usuarios, 'C-ev', { rol: 'lectura' }, ADMIN);
    expect(eventos).toEqual(['BEGIN', 'UPDATE', 'COMMIT', 'invalidar:C-ev']);
  });

  test('gestión de administradores: desactivar (autocommit) invalida después del UPDATE', async () => {
    repo.porCedula.mockResolvedValue({ cedula: 'C-ad', correo: 'ad@tipti.market', rol: 'administrador',
                                       activo_app: true, nombre_completo: 'Ad' });
    repo.cambiarEstado.mockImplementation(async (cedula, activo) => {
      eventos.push('UPDATE');
      return { cedula, activo_app: activo };
    });
    await usuarios.cambiarEstado(usuarios.POLITICAS.administradores, 'C-ad', false, SUPER);
    expect(eventos).toEqual(['UPDATE', 'invalidar:C-ad']);
  });

  test('S2 — alta manual de una cuenta: invalida su cédula después del COMMIT del INSERT', async () => {
    // Desde HC-01 (revisión 2026-10-29-huerfanos-ce03) el alta va en una
    // transacción con el bloqueo de colaboradores.
    transaccion(() => ({ rows: [], rowCount: 1 }));
    repo.crear.mockImplementation(async (d) => {
      eventos.push('INSERT');
      return { cedula: 'M000000099', ...d };
    });
    await usuarios.crear(usuarios.POLITICAS.usuarios,
      { correo: 'nueva@tipti.market', nombre_completo: 'Persona Nueva', rol: 'lectura' }, ADMIN);
    expect(eventos).toEqual(['BEGIN', 'INSERT', 'COMMIT', 'invalidar:M000000099']);
  });

  test('desvincular Google', async () => {
    transaccion((sql) => (/SELECT cedula, correo, google_sub/.test(sql)
      ? { rows: [{ cedula: '1710001624', correo: 'ana@tipti.market', google_sub: 'sub' }] }
      : { rows: [], rowCount: 1 }));
    await identidad.desvincular('1710001624', 'Cambio de cuenta de Google', SUPER);
    expect(eventos).toEqual(['BEGIN', 'COMMIT', 'invalidar:1710001624']);
  });
});

// ----------------------------------------------------------------------------
describe('H1 — el token nace con la generación de la fila que decidió el acceso', () => {
  test('login de desarrollo: `gen` en el token, no en `usuario`', async () => {
    repo.porCorreo.mockResolvedValue({ cedula: 'C1', correo: 'a@tipti.market', nombre_completo: 'A',
                                       rol: 'evaluador', activo_app: true, sesion_generacion: 42 });
    const { token, usuario } = await auth.devLogin('a@tipti.market');
    expect(jwt.verify(token, JWT_SECRET).gen).toBe(42);
    expect(usuario).not.toHaveProperty('gen');
    expect(usuario).not.toHaveProperty('sesion_generacion');
  });

  test('login con Google: la generación sale de la fila RELEÍDA bajo bloqueo, no de la primera lectura', async () => {
    const fila = { cedula: 'C1', correo: 'a@tipti.market', nombre_completo: 'A', rol: 'evaluador',
                   activo_app: true, google_sub: 'sub-1' };
    repo.porCorreo.mockResolvedValue({ ...fila, sesion_generacion: 3 });
    repo.cuentaParaLogin.mockResolvedValue({ ...fila, sesion_generacion: 9 });
    const { token } = await auth.autorizarGoogle({ email: 'a@tipti.market', email_verified: true,
                                                    hd: 'tipti.market', sub: 'sub-1' });
    expect(jwt.verify(token, JWT_SECRET).gen).toBe(9);
  });

  test('cuentaPublica no expone la generación', () => {
    const r = cuentaPublica({ cedula: 'C1', google_sub: null, sesion_generacion: 7, rol: 'lectura' });
    expect(r).toEqual({ cedula: 'C1', rol: 'lectura', vinculado_google: false });
  });
});

// ----------------------------------------------------------------------------
describe('H1 — solo el trigger escribe sesion_generacion', () => {
  function archivos(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory()
      ? archivos(path.join(dir, d.name))
      : d.name.endsWith('.js') ? [path.join(dir, d.name)] : []));
  }

  test('ningún archivo de src/ la asigna ni la inserta', () => {
    const src = path.join(__dirname, '..', 'src');
    const escritores = archivos(src)
      .filter((f) => /SET[^;`]*sesion_generacion\s*=|INSERT INTO colaboradores[^`]*sesion_generacion/s
        .test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(src, f));
    expect(escritores).toEqual([]);
  });

  const raiz = path.join(__dirname, '..', '..', 'db');
  const esquema = fs.readFileSync(path.join(raiz, 'schema.sql'), 'utf8');
  const migracion = fs.readFileSync(path.join(raiz, 'migraciones', '2026-10-27-sesion-generacion.sql'), 'utf8');
  const funcion = (texto) => {
    const m = texto.match(/CREATE OR REPLACE FUNCTION public\.fn_revocar_sesiones\(\)[\s\S]*?END;\s*\$\$;/);
    return m && m[0].replace(/\s+/g, ' ');
  };

  test('schema.sql y su migración declaran el MISMO trigger', () => {
    expect(funcion(esquema)).toBeTruthy();
    expect(funcion(migracion)).toBe(funcion(esquema));
    for (const texto of [esquema, migracion]) {
      expect(texto).toMatch(/CREATE TRIGGER trg_colaboradores_revocar_sesiones BEFORE INSERT OR UPDATE ON public\.colaboradores/);
      expect(texto).toMatch(/EXECUTE FUNCTION public\.fn_revocar_sesiones\(\)/);
      expect(texto).toMatch(/CREATE SEQUENCE[^;]*public\.seq_sesion_generacion AS integer/);
      expect(texto).toMatch(/DEFAULT pg_catalog\.nextval\('public\.seq_sesion_generacion'::regclass\)/);
    }
  });

  // S1 (revisión 2026-10-28): un nombre sin esquema se resolvía por el
  // search_path de quien ejecuta, y app_rw interponía su propia secuencia en
  // pg_temp. La comprobación del catálogo real está en revocacion.pg.mjs.
  test('S1 — la función nombra la secuencia con esquema y fija search_path con pg_temp al final', () => {
    const f = funcion(esquema);
    expect(f).toMatch(/SET search_path = pg_catalog, public, pg_temp AS \$\$/);
    expect(f.match(/pg_catalog\.nextval\('public\.seq_sesion_generacion'::regclass\)/g)).toHaveLength(2);
    // Ningún nextval sin calificar, ni nombre de secuencia sin esquema.
    expect(f.replace(/pg_catalog\.nextval\('public\.seq_sesion_generacion'::regclass\)/g, ''))
      .not.toMatch(/nextval|seq_sesion_generacion/);
  });

  test('S1 — schema.sql y la migración nueva quitan TEMPORARY a PUBLIC, app_rw y analytics_ro', () => {
    const temporary = fs.readFileSync(path.join(raiz, 'migraciones', '2026-10-28-revocar-temporary.sql'), 'utf8');
    for (const texto of [esquema, temporary]) {
      expect(texto).toMatch(/REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC, app_rw, analytics_ro/);
    }
  });
});
