// ============================================================================
// Pruebas de los hallazgos de INTEGRIDAD de la verificación por rol
// (H5, H6, H7, H9, H10, H11). Todos comparten la misma raíz: existían dos
// caminos para la misma operación y solo uno cumplía las reglas.
//
// Sin base de datos: se mockean los repositorios y se le pasa a los services un
// `client` falso que registra las consultas, que es exactamente lo que hay que
// comprobar (qué SQL se emite y a qué funciones se delega).
// ============================================================================
jest.mock('../src/repositories/colaboradores.repo');
jest.mock('../src/repositories/evaluaciones.repo');
jest.mock('../src/repositories/empresa.repo');
jest.mock('../src/config/db');

const colaboradoresRepo = require('../src/repositories/colaboradores.repo');
const evaluacionesRepo = require('../src/repositories/evaluaciones.repo');
const empresaRepo = require('../src/repositories/empresa.repo');
const db = require('../src/config/db');
const asignaciones = require('../src/services/asignaciones.service');
const usuarios = require('../src/services/usuarios.service');

// La gestión de cuentas recibe la POLÍTICA (qué roles puede tocar) y el actor
// completo. Estos tests son los de /usuarios, que opera el administrador.
const POL = usuarios.POLITICAS.usuarios;
const ADMIN_ACTOR = { rol: 'administrador', correo: 'admin@x', cedula: 'MADMIN0001' };

// Cliente de transacción falso: responde según el SQL que recibe y guarda todo
// lo ejecutado para poder afirmar sobre ello.
function clienteFalso(respuestas = []) {
  const ejecutado = [];
  const client = {
    ejecutado,
    query: jest.fn(async (sql, params) => {
      ejecutado.push({ sql, params });
      for (const { cuando, filas } of respuestas) {
        if (cuando.test(sql)) return { rows: filas, rowCount: filas.length };
      }
      return { rows: [], rowCount: 0 };
    }),
  };
  return client;
}
const sqlDe = (client) => client.ejecutado.map((e) => e.sql).join('\n---\n');

const EVALUADO = { cedula: '111', correo: 'evaluado@tipti.market', nombre_completo: 'Evaluado',
                   rol: null, activo_app: true, correo_evaluador: 'viejo@tipti.market',
                   formato_codigo: 'ED-1A2' };
const JEFE_NUEVO = { cedula: '999', correo: 'nuevo@tipti.market', nombre_completo: 'Jefe Nuevo',
                     rol: 'evaluador', activo_app: true };
const JEFE_VIEJO = { cedula: '888', correo: 'viejo@tipti.market', nombre_completo: 'Jefe Viejo',
                     rol: 'evaluador', activo_app: true };

beforeEach(() => jest.clearAllMocks());

// ----------------------------------------------------------------------------
describe('H9 — un único predicado de quién puede evaluar', () => {
  test('incluye evaluador y administrador, y ya NO al superadministrador', () => {
    // Con la separación de funciones el superadministrador no toca
    // evaluaciones: tampoco puede figurar como evaluador de nadie.
    expect([...asignaciones.ROLES_QUE_PUEDEN_EVALUAR].sort())
      .toEqual(['administrador', 'evaluador']);
  });

  test('deja fuera a lectura y a quien no es usuario (rol NULL)', () => {
    expect(asignaciones.ROLES_QUE_PUEDEN_EVALUAR).not.toContain('lectura');
    expect(asignaciones.ROLES_QUE_PUEDEN_EVALUAR).not.toContain(null);
  });

  test('se DERIVA del permiso que protege la edición de evaluaciones', () => {
    // Poder evaluar ES poder ejecutar PATCH /evaluaciones/:id. Se comprueba
    // contra el enrutador real (no contra su texto): la ruta exige
    // 'evaluaciones.editar' y el predicado son exactamente sus roles.
    const { PERMISOS } = require('../src/config/permisos');
    const { listarRutas } = require('../src/middleware/rbac');
    const ruta = listarRutas(require('../src/routes'))
      .find((r) => r.metodo === 'PATCH' && r.ruta === '/api/evaluaciones/:id');
    expect(ruta.permiso).toBe('evaluaciones.editar');
    expect([...asignaciones.ROLES_QUE_PUEDEN_EVALUAR].sort())
      .toEqual([...PERMISOS['evaluaciones.editar'].roles].sort());
  });
});

// ----------------------------------------------------------------------------
describe('H6 — la identidad del evaluador es la CÉDULA, no el correo', () => {
  test('propagarReasignacion recibe cédulas, no solo correos', async () => {
    const client = clienteFalso([
      { cuando: /FROM colaboradores WHERE cedula/, filas: [EVALUADO] },
      { cuando: /lower\(correo\)=lower/, filas: [{ cedula: JEFE_VIEJO.cedula }] },
    ]);
    colaboradoresRepo.porCorreo = jest.fn();
    evaluacionesRepo.propagarReasignacion.mockResolvedValue([{ id: 1 }, { id: 2 }]);
    // validarEvaluador consulta por correo dentro del client
    client.query.mockImplementation(async (sql, params) => {
      client.ejecutado.push({ sql, params });
      if (/lower\(correo\) = lower/.test(sql)) return { rows: [JEFE_NUEVO] };
      if (/lower\(correo\)=lower/.test(sql)) return { rows: [{ cedula: JEFE_VIEJO.cedula }] };
      if (/FROM colaboradores WHERE cedula/.test(sql)) return { rows: [EVALUADO] };
      return { rows: [] };
    });

    await asignaciones.aplicarEvaluador(client, {
      cedula: EVALUADO.cedula, correoEvaluadorNuevo: JEFE_NUEVO.correo, usuario: 'admin@x' });

    const args = evaluacionesRepo.propagarReasignacion.mock.calls[0][1];
    expect(args.cedulaNueva).toBe(JEFE_NUEVO.cedula);
    // La cédula ANTERIOR ya no se deduce del correo del colaborador: la toma
    // propagarReasignacion de cada evaluación (ver el test de abajo).
    expect(args).not.toHaveProperty('cedulaAnterior');
    expect(args.correoNuevo).toBe(JEFE_NUEVO.correo);   // el correo sigue viajando como contacto
  });

  test('el filtrado de filas del evaluador se construye por cédula', () => {
    // Se inspecciona el SQL del repositorio: es donde vive la garantía de que
    // un evaluador no ve filas ajenas (RF-04).
    const fuente = require('fs').readFileSync(
      require('path').join(__dirname, '../src/repositories/evaluaciones.repo.js'), 'utf8');
    expect(fuente).toContain('e.cedula_evaluador_actual = $');
    expect(fuente).toContain('params.push(user.cedula)');
    // Y que ya no quede el filtrado por correo en el listado por rol.
    expect(fuente).not.toContain('lower(e.correo_evaluador_actual) = lower($');
  });

  test.each([
    ['controllers/evaluaciones.controller.js', 'cedula_evaluador_actual === user.cedula'],
    ['services/evaluaciones.service.js', 'ev.cedula_evaluador_actual === user.cedula'],
  ])('%s autoriza por cédula', (ruta, esperado) => {
    const fuente = require('fs').readFileSync(
      require('path').join(__dirname, '../src', ruta), 'utf8');
    expect(fuente).toContain(esperado);
    expect(fuente).not.toMatch(/correo_evaluador_actual\.toLowerCase\(\)/);
  });
});

// ----------------------------------------------------------------------------
describe('H7 — un solo camino para cambiar el evaluador', () => {
  test('la gestión de usuarios DELEGA en el núcleo compartido y propaga', async () => {
    colaboradoresRepo.porCedula.mockResolvedValue(
      { ...EVALUADO, rol: 'lectura' });   // es un usuario gestionable
    const client = clienteFalso();
    db.tx = jest.fn(async (fn) => fn(client));
    db.query = jest.fn().mockResolvedValue({ rows: [] });
    const espia = jest.spyOn(asignaciones, 'aplicarEvaluador').mockResolvedValue({});

    await usuarios.actualizar(POL, '111', { correo_evaluador: JEFE_NUEVO.correo }, ADMIN_ACTOR);

    expect(espia).toHaveBeenCalledTimes(1);
    expect(espia.mock.calls[0][1]).toMatchObject({
      cedula: '111', correoEvaluadorNuevo: JEFE_NUEVO.correo });
    espia.mockRestore();
  });

  test('la gestión de usuarios ya no escribe correo_evaluador por su cuenta', () => {
    // La regresión concreta: antes hacía UPDATE colaboradores SET
    // correo_evaluador=... sin pasar por propagarReasignacion, así que la
    // evaluación del período activo se quedaba con el evaluador viejo.
    const fuente = require('fs').readFileSync(
      require('path').join(__dirname, '../src/services/usuarios.service.js'), 'utf8');
    expect(fuente).not.toMatch(/cambios\.correo_evaluador\s*=/);
    expect(fuente).not.toMatch(/cambios\.formato_codigo\s*=/);
    expect(fuente).toContain('asignaciones.aplicarEvaluador');
    expect(fuente).toContain('asignaciones.aplicarFormato');
  });

  test('aplicarEvaluador deja siempre entrada de bitácora', async () => {
    const client = clienteFalso();
    client.query.mockImplementation(async (sql, params) => {
      client.ejecutado.push({ sql, params });
      if (/lower\(correo\) = lower/.test(sql)) return { rows: [JEFE_NUEVO] };
      if (/FROM colaboradores WHERE cedula/.test(sql)) return { rows: [EVALUADO] };
      return { rows: [] };
    });
    evaluacionesRepo.propagarReasignacion.mockResolvedValue([]);

    await asignaciones.aplicarEvaluador(client, {
      cedula: EVALUADO.cedula, correoEvaluadorNuevo: JEFE_NUEVO.correo, usuario: 'admin@x' });

    expect(sqlDe(client)).toContain('INSERT INTO bitacora');
  });
});

// ----------------------------------------------------------------------------
describe('H10 — el dominio corporativo sale de config_empresa', () => {
  test('acepta el dominio configurado por la empresa, no el de la variable de entorno', async () => {
    empresaRepo.obtener.mockResolvedValue({ dominios_correo: ['otraempresa.com'] });
    colaboradoresRepo.porCorreo.mockResolvedValue(null);
    colaboradoresRepo.crear.mockResolvedValue({ cedula: 'M1', correo: 'ana@otraempresa.com', rol: 'lectura' });
    db.query = jest.fn().mockResolvedValue({ rows: [] });

    await expect(usuarios.crear(POL,
      { correo: 'ana@otraempresa.com', nombre_completo: 'Ana', rol: 'lectura' }, ADMIN_ACTOR))
      .resolves.toBeTruthy();
  });

  test('rechaza el dominio de OTRA empresa aunque sea el de la variable de entorno', async () => {
    empresaRepo.obtener.mockResolvedValue({ dominios_correo: ['otraempresa.com'] });
    await expect(usuarios.crear(POL,
      { correo: 'ana@tipti.market', nombre_completo: 'Ana', rol: 'lectura' }, ADMIN_ACTOR))
      .rejects.toThrow(/otraempresa\.com/);
  });

  test('si config_empresa está vacía, cae en la variable de entorno como respaldo', async () => {
    empresaRepo.obtener.mockResolvedValue(null);
    await expect(usuarios.crear(POL,
      { correo: 'ana@fuera.com', nombre_completo: 'Ana', rol: 'lectura' }, ADMIN_ACTOR))
      .rejects.toThrow(/tipti\.market/);
  });
});

// ----------------------------------------------------------------------------
describe('H11 — desactivar a un evaluador con trabajo en curso avisa', () => {
  const evaluador = { ...JEFE_NUEVO, rol: 'evaluador' };

  test('devuelve advertencia con el número de evaluaciones sin terminar', async () => {
    colaboradoresRepo.porCedula.mockResolvedValue(evaluador);
    colaboradoresRepo.cambiarEstado.mockResolvedValue({ ...evaluador, activo_app: false });
    db.query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ pendientes: 7 }] })   // conteo
      .mockResolvedValue({ rows: [] });                       // bitácora

    const r = await usuarios.cambiarEstado(POL, evaluador.cedula, false, ADMIN_ACTOR);
    expect(r.advertencia).toMatch(/7 evaluación/);
    expect(r.advertencia).toMatch(/Asignaciones/);
  });

  test('no avisa si no hay nada pendiente', async () => {
    colaboradoresRepo.porCedula.mockResolvedValue(evaluador);
    colaboradoresRepo.cambiarEstado.mockResolvedValue({ ...evaluador, activo_app: false });
    db.query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ pendientes: 0 }] })
      .mockResolvedValue({ rows: [] });

    expect((await usuarios.cambiarEstado(POL, evaluador.cedula, false, ADMIN_ACTOR)).advertencia).toBeNull();
  });

  test('reactivar no consulta pendientes ni avisa', async () => {
    colaboradoresRepo.porCedula.mockResolvedValue({ ...evaluador, activo_app: false });
    colaboradoresRepo.cambiarEstado.mockResolvedValue(evaluador);
    db.query = jest.fn().mockResolvedValue({ rows: [] });

    const r = await usuarios.cambiarEstado(POL, evaluador.cedula, true, ADMIN_ACTOR);
    expect(r.advertencia).toBeNull();
  });
});
