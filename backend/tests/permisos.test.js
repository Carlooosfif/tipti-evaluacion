// ============================================================================
// Separación de funciones entre superadministrador y administrador.
//
// Estos tests recorren el ENRUTADOR REAL (no su texto): cada ruta, su permiso y
// los roles de ese permiso. Por eso cubren TODOS los endpoints, no una muestra:
// una ruta nueva que se declare con un permiso equivocado los rompe.
//
// El superadministrador era un superconjunto del administrador. Ahora sus
// funciones son disjuntas (ver config/permisos.js), y lo que se fija aquí es
// justamente eso: qué puede cada uno y, sobre todo, qué NO.
// ============================================================================
// Todas las rutas que pueden existir, también la del generador de muestra
// (solo se monta con esta variable, en la pila de la e2e).
process.env.DATOS_MUESTRA_HABILITADOS = '1';
const { PERMISOS, ROLES, puede, rolesCon, definicion } = require('../src/config/permisos');
const { permitir, publica, listarRutas } = require('../src/middleware/rbac');
const router = require('../src/routes');

const rutas = listarRutas(router);
const rolesDe = (r) => (r.permiso ? PERMISOS[r.permiso].roles : []);
const etiqueta = (r) => `${r.metodo} ${r.ruta}`;

// Lo ÚNICO que puede hacer el superadministrador (más ver su propia sesión).
// 'identidad.desvincular' (H1): qué cuenta de Google entra como cada cuenta es,
// como los dominios, una decisión sobre QUIÉN entra — de Sistemas, no de RRHH.
const PERMISOS_SUPERADMIN = ['marca.editar', 'dominios.editar',
  'administradores.gestionar', 'infra.diagnostico', 'identidad.desvincular', 'sesion.ver'];

// ----------------------------------------------------------------------------
describe('mecanismo: denegado por defecto', () => {
  test('toda ruta declara un permiso o que es pública — ninguna queda abierta por olvido', () => {
    const sinDeclarar = rutas.filter((r) => !r.permiso && !r.publica).map(etiqueta);
    expect(sinDeclarar).toEqual([]);
  });

  test('todo permiso usado por una ruta existe en la tabla', () => {
    for (const r of rutas.filter((x) => x.permiso)) {
      expect(PERMISOS).toHaveProperty([r.permiso]);
    }
  });

  test('un permiso inexistente tumba la declaración de la ruta (no la deja abierta)', () => {
    expect(() => permitir('marca.editr')).toThrow(/desconocido/);
    expect(() => puede({ rol: 'administrador' }, 'no.existe')).toThrow(/desconocido/);
  });

  test('una capacidad de servicio no puede proteger una ruta', () => {
    expect(() => permitir('evaluaciones.editarCualquiera')).toThrow(/capacidad de servicio/);
  });

  test('publica() exige escribir el motivo', () => {
    expect(() => publica()).toThrow(/motivo/);
  });

  test('las únicas rutas públicas son las del login y la marca que el login necesita', () => {
    expect(rutas.filter((r) => r.publica).map(etiqueta).sort()).toEqual([
      'GET /api/config-empresa', 'POST /api/auth/correo/solicitar', 'POST /api/auth/correo/verificar',
      'POST /api/auth/dev-login', 'POST /api/auth/google']);
  });

  test('cada permiso solo menciona roles que existen', () => {
    for (const d of Object.values(PERMISOS)) {
      for (const rol of d.roles) expect(ROLES).toContain(rol);
    }
  });

  // Revisión 2026-10-30 (IS-R04): la e2e de RBAC aborta si un endpoint de
  // escritura no tiene estrategia, pero solo corre con Docker; dos rutas nuevas
  // llegaron sin clasificar con `npm test` en verde. Este espejo lo adelanta.
  test('todo endpoint de escritura está clasificado en la e2e de RBAC', () => {
    const e2e = require('fs').readFileSync(require('path').join(__dirname, 'e2e/rbac.e2e.mjs'), 'utf8');
    const sinClasificar = rutas.filter((r) => r.permiso && r.metodo !== 'GET')
      .map(etiqueta).filter((k) => !e2e.includes(`'${k}'`));
    expect(sinClasificar).toEqual([]);
  });

  test('puede() sin usuario es siempre false', () => {
    expect(puede(null, 'sesion.ver')).toBe(false);
    expect(puede(undefined, 'evaluaciones.ver')).toBe(false);
  });
});

// ----------------------------------------------------------------------------
describe('superadministrador: SOLO configura la instalación', () => {
  test('sus permisos son exactamente marca, dominios, administradores, diagnóstico, identidad y su sesión', () => {
    const suyos = Object.entries(PERMISOS)
      .filter(([, d]) => d.roles.includes('superadministrador')).map(([n]) => n).sort();
    expect(suyos).toEqual([...PERMISOS_SUPERADMIN].sort());
  });

  test('403 en TODO endpoint operativo (recorrido completo del enrutador)', () => {
    const operativos = rutas.filter((r) => r.permiso && !PERMISOS_SUPERADMIN.includes(r.permiso));
    // Si este número cambia es que se añadieron o quitaron rutas: está bien,
    // pero que sea una decisión vista.
    expect(operativos.length).toBeGreaterThanOrEqual(45);
    const abiertos = operativos.filter((r) => rolesDe(r).includes('superadministrador')).map(etiqueta);
    expect(abiertos).toEqual([]);
  });

  test.each([
    ['GET', '/api/bitacora'],                      // auditoría
    ['GET', '/api/evaluaciones'],                  // evaluaciones
    ['PATCH', '/api/evaluaciones/:id'],
    ['GET', '/api/colaboradores'],                 // colaboradores
    ['POST', '/api/usuarios'],                     // evaluadores
    ['GET', '/api/asignaciones'],                  // asignaciones
    ['POST', '/api/periodos'],                     // períodos
    ['PUT', '/api/config-empresa/frecuencia'],     // ciclo
    ['POST', '/api/formatos'],                     // formatos
    ['GET', '/api/reportes/consolidado'],          // reportes
    ['GET', '/api/analitica/tendencias'],          // analítica
    ['POST', '/api/sincronizacion'],
    ['POST', '/api/datos-muestra/generar'],
  ])('%s %s no le está permitido', (metodo, ruta) => {
    const r = rutas.find((x) => x.metodo === metodo && x.ruta === ruta);
    expect(r).toBeDefined();
    expect(rolesDe(r)).not.toContain('superadministrador');
  });

  test('no ve la auditoría ni puede editar evaluaciones ajenas (capacidades de servicio)', () => {
    const su = { rol: 'superadministrador' };
    expect(puede(su, 'bitacora.ver')).toBe(false);
    expect(puede(su, 'evaluaciones.verTodas')).toBe(false);
    expect(puede(su, 'evaluaciones.editarCualquiera')).toBe(false);
  });
});

// ----------------------------------------------------------------------------
describe('administrador: opera el proceso, no configura la instalación', () => {
  test.each([
    ['PUT', '/api/config-empresa'],
    ['PUT', '/api/config-empresa/dominios'],
    ['GET', '/api/administradores'],
    ['POST', '/api/administradores'],
    ['PUT', '/api/administradores/:cedula'],
    ['PATCH', '/api/administradores/:cedula/estado'],
    ['GET', '/api/health/detalle'],
  ])('%s %s no le está permitido', (metodo, ruta) => {
    const r = rutas.find((x) => x.metodo === metodo && x.ruta === ruta);
    expect(rolesDe(r)).not.toContain('administrador');
  });

  // Única excepción deliberada (2026-12-09): los objetivos de un equipo los
  // define su evaluador (el jefe), no RRHH. El administrador conserva la
  // excepción individual por evaluación (objetivos.desbloquear / guardarObjetivos).
  const PROPIOS_DEL_EVALUADOR = ['plantillas_objetivos.gestionar'];
  test('conserva todo lo operativo que tenía: cada ruta no exclusiva del superadmin', () => {
    const operativos = rutas.filter((r) => r.permiso && !PERMISOS_SUPERADMIN.includes(r.permiso)
      && !PROPIOS_DEL_EVALUADOR.includes(r.permiso));
    const cerrados = operativos.filter((r) => !rolesDe(r).includes('administrador')).map(etiqueta);
    expect(cerrados).toEqual([]);
  });

  test('incluida la gestión de evaluadores y la auditoría', () => {
    const ad = { rol: 'administrador' };
    expect(puede(ad, 'usuarios.gestionar')).toBe(true);
    expect(puede(ad, 'bitacora.ver')).toBe(true);
  });
});

// ----------------------------------------------------------------------------
describe('ningún rol hereda de otro', () => {
  test('superadmin y admin no comparten ningún permiso salvo ver su propia sesión', () => {
    const compartidos = Object.entries(PERMISOS)
      .filter(([, d]) => d.roles.includes('superadministrador') && d.roles.includes('administrador'))
      .map(([n]) => n);
    expect(compartidos).toEqual(['sesion.ver']);
  });

  test('las plantillas de objetivos son solo del evaluador', () => {
    expect(rolesCon('plantillas_objetivos.gestionar')).toEqual(['evaluador']);
  });

  test('evaluador y lectura no ganaron nada con el cambio', () => {
    expect(rolesCon('marca.editar')).not.toContain('evaluador');
    expect(rolesCon('dominios.editar')).not.toContain('lectura');
    expect(rolesCon('administradores.gestionar')).toEqual(['superadministrador']);
  });

  test('la tabla está congelada: nadie puede ampliar un permiso en tiempo de ejecución', () => {
    expect(() => definicion('bitacora.ver').roles.push('superadministrador')).toThrow(TypeError);
    expect(definicion('bitacora.ver').roles).not.toContain('superadministrador');
    // rolesCon() entrega una copia, que sí se puede manipular sin efecto.
    const copia = rolesCon('bitacora.ver');
    copia.push('superadministrador');
    expect(rolesCon('bitacora.ver')).not.toContain('superadministrador');
  });
});
