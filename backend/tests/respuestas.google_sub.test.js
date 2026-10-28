// ============================================================================
// H1 — google_sub NUNCA aparece en una respuesta de la API.
//
// Dos barridas:
//   1. TODAS las rutas del enrutador, con un rol que tiene el permiso, contra
//      una base simulada en la que CADA fila trae google_sub. Da igual qué
//      responda cada ruta (200, 400, 404, 500...): ninguna respuesta puede
//      contener la clave google_sub ni el valor del sub.
//   2. Las rutas de gestión de cuentas, con datos coherentes para que lleguen
//      al final de su flujo: devuelven `vinculado_google` (boolean) en su lugar.
// La prueba e2e (npm run test:rbac) hace la misma comprobación sobre cada
// respuesta de la pila real, con PostgreSQL de verdad.
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/services/sesion.service', () => ({
  estadoActual: jest.fn(),
  invalidar: jest.fn(),
  invalidarTodo: jest.fn(),
  TTL_MS: 15000,
}));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const db = require('../src/config/db');
const sesion = require('../src/services/sesion.service');
const app = require('../src/index');
const router = require('../src/routes');
const { JWT_SECRET } = require('../src/config/env');
const { PERMISOS, ROLES } = require('../src/config/permisos');
const { listarRutas } = require('../src/middleware/rbac');

const SUB = 'sub-secreto-118877665544332211';

afterAll(() => (app.limitadores || []).forEach((l) => l.store?.shutdown?.()));

const CUENTAS = Object.fromEntries(ROLES.map((rol, i) => [rol, {
  cedula: `T00${i}`, correo: `${rol}@tipti.market`, nombre_completo: rol, rol, activo_app: true,
  sesion_generacion: 1 }]));
beforeEach(() => {
  sesion.estadoActual.mockImplementation(async (cedula) =>
    Object.values(CUENTAS).find((c) => c.cedula === cedula) || null);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  // El proxy analítico no debe salir a la red durante la barrida.
  jest.spyOn(global, 'fetch').mockRejectedValue(Object.assign(new Error('sin red'), { code: 'ECONNREFUSED' }));
});
afterEach(() => jest.restoreAllMocks());

const token = (rol) => jwt.sign(
  { cedula: CUENTAS[rol].cedula, correo: CUENTAS[rol].correo, rol, gen: 1 }, JWT_SECRET, { expiresIn: '1h' });
const concreta = (ruta) => ruta.replace(/:([a-z]+)/gi, (_m, p) => (p === 'id' ? '1' : 'C-1'));

// Todo el texto de la respuesta, sea JSON, texto o binario (PDF/XLSX).
function textoDe(r) {
  if (typeof r.text === 'string' && r.text) return r.text;
  if (Buffer.isBuffer(r.body)) return r.body.toString('latin1');
  return JSON.stringify(r.body ?? '');
}
function contieneClave(valor, clave) {
  if (Array.isArray(valor)) return valor.some((v) => contieneClave(v, clave));
  if (valor && typeof valor === 'object') {
    return Object.keys(valor).some((k) => k === clave || contieneClave(valor[k], clave));
  }
  return false;
}
const fuga = (r) => contieneClave(r.body, 'google_sub') || /google_sub/.test(textoDe(r))
  || textoDe(r).includes(SUB);

// ----------------------------------------------------------------------------
describe('barrida: ninguna ruta devuelve google_sub', () => {
  // Fila "universal": vale como colaborador, cuenta, evaluación o período.
  const FILA = {
    id: 1, cedula: 'C-1', correo: 'ana@tipti.market', nombre_completo: 'Ana', rol: 'evaluador',
    activo_app: true, origen: 'manual', formato_codigo: 'F1', codigo: 'F1',
    nombre: 'Formato', activo: true, estado: 'activo', anio: 2026, numero_periodo: 1,
    frecuencia: 'trimestral', periodos_por_anio: 4, dominios_correo: ['tipti.market'],
    frecuencia_evaluacion: 'trimestral', pendientes: 0, total: 1, n: 1,
  };
  // La base simulada se comporta como PostgreSQL respecto a la columna: la
  // fila trae google_sub SOLO si la consulta podría devolverlo de verdad —
  // porque la nombra, o porque hace SELECT * / RETURNING * sobre colaboradores.
  // Un SELECT de columnas explícitas nunca la trae. (Devolverla siempre daba
  // falsos positivos en listados que no la seleccionan.)
  const podriaDevolverSub = (sql) => {
    const s = String(sql).replace(/\(google_sub IS NOT NULL\) AS vinculado_google/g, '');
    return /google_sub/.test(s)
      || (/\bcolaboradores\b/.test(s) && /SELECT\s+(\w+\.)?\*|RETURNING \*/i.test(s));
  };
  const responder = async (sql) => ({
    rows: [{ ...FILA, ...(podriaDevolverSub(sql) ? { google_sub: SUB } : {}) }], rowCount: 1 });

  const permitidas = listarRutas(router)
    .filter((r) => r.permiso && !r.ruta.startsWith('/api/auth/'))
    .map((r) => [r.metodo, r.ruta, PERMISOS[r.permiso].roles[0]]);
  const resultados = [];

  beforeEach(() => {
    db.query = jest.fn(responder);
    db.tx = jest.fn(async (fn) => fn({ query: jest.fn(responder) }));
  });

  test('la barrida cubre todas las rutas protegidas', () => {
    expect(permitidas.length).toBeGreaterThanOrEqual(50);
  });

  test.each(permitidas)('%s %s (como %s): sin google_sub', async (metodo, ruta, rol) => {
    const r = await request(app)[metodo.toLowerCase()](concreta(ruta))
      .set('Authorization', `Bearer ${token(rol)}`).send({});
    resultados.push(r.status);
    expect(fuga(r)).toBe(false);
  });

  test('la barrida no es trivial: muchas rutas llegaron a responder con datos', () => {
    // Si todas fallaran con 500 antes de leer la base, "sin fuga" no probaría
    // nada. Hoy más de la mitad responden 2xx con la fila universal.
    expect(resultados.filter((s) => s >= 200 && s < 300).length).toBeGreaterThanOrEqual(25);
  });
});

// ----------------------------------------------------------------------------
describe('gestión de cuentas: vinculado_google en vez de google_sub', () => {
  // Respuestas coherentes por patrón de SQL, para que cada operación llegue al
  // final de su flujo. `sub` decide si la cuenta guardada está vinculada.
  function baseConCuenta(rol, sub) {
    const fila = { cedula: 'C-1', correo: 'cuenta@tipti.market', nombre_completo: 'Cuenta',
                   rol, activo_app: true, origen: 'manual', google_sub: sub };
    const responder = async (sql) => {
      if (/FROM config_empresa/.test(sql)) return { rows: [{ dominios_correo: ['tipti.market'] }] };
      if (/nextval\('seq_cedula_manual'\)/.test(sql)) return { rows: [{ cedula: 'C-1' }] };
      if (/WHERE lower\(correo\) = lower/.test(sql)) return { rows: [] };
      if (/AS pendientes/.test(sql)) return { rows: [{ pendientes: 0 }] };
      // listarUsuarios: lo que devolvería PostgreSQL para su SELECT, que ya
      // trae el booleano calculado y no la columna.
      if (/AS vinculado_google/.test(sql)) {
        const { google_sub: _s, ...resto } = fila;
        return { rows: [{ ...resto, vinculado_google: sub !== null }] };
      }
      if (/SELECT \* FROM colaboradores|RETURNING \*/.test(sql)) return { rows: [{ ...fila }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    };
    db.query = jest.fn(responder);
    db.tx = jest.fn(async (fn) => fn({ query: jest.fn(responder) }));
  }

  const CASOS = [
    // [ruta base, rol de la cuenta gestionada, rol que actúa]
    ['/api/usuarios', 'evaluador', 'administrador'],
    ['/api/administradores', 'administrador', 'superadministrador'],
  ];
  const OPERACIONES = [
    ['GET', '', undefined, 200],
    ['POST', '', { correo: 'nueva@tipti.market', nombre_completo: 'Persona Nueva', rol: 'evaluador' }, 201],
    ['PUT', '/C-1', { nombre_completo: 'Otro Nombre' }, 200],
    ['PUT', '/C-1', {}, 200],                     // sin cambios: el SELECT * de usuarios.service
    ['PATCH', '/C-1/estado', { activo: false }, 200],
  ];

  describe.each(CASOS)('%s', (base, rolCuenta, actor) => {
    test.each([[SUB, true], [null, false]])('cuenta con sub=%p -> vinculado_google=%p', async (sub, esperado) => {
      for (const [metodo, sufijo, cuerpo, estado] of OPERACIONES) {
        baseConCuenta(rolCuenta, sub);
        const body = cuerpo && base === '/api/administradores' && metodo === 'POST'
          ? { ...cuerpo, rol: undefined } : cuerpo;
        const r = await request(app)[metodo.toLowerCase()](`${base}${sufijo}`)
          .set('Authorization', `Bearer ${token(actor)}`).send(body ?? {});
        const que = `${metodo} ${base}${sufijo}`;
        expect([que, r.status]).toEqual([que, estado]);
        expect([que, fuga(r)]).toEqual([que, false]);
        const filas = Array.isArray(r.body) ? r.body : [r.body];
        for (const f of filas) expect([que, f.vinculado_google]).toEqual([que, esperado]);
      }
    });
  });
});
