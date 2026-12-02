// ============================================================================
// routes/index.js — Enrutamiento con autorización declarativa por PERMISO
// ----------------------------------------------------------------------------
// Cada ruta declara el permiso que exige (`permitir('x')`) o que es pública
// (`publica('motivo')`). Qué roles tiene cada permiso NO se decide aquí: vive
// en config/permisos.js, la fuente de verdad, de la que se genera
// docs/matriz-rbac.md. Un test falla si alguna ruta no declara ninguna de las
// dos cosas.
//
// Superadministrador (Sistemas) y administrador (RRHH) tienen funciones
// disjuntas — ver la cabecera de config/permisos.js.
// ============================================================================
const { Router } = require('express');
const { permitir, publica } = require('../middleware/rbac');
const { limitadorGoogle, limitadorSolicitarIP, limitadorSolicitarCorreo, limitadorVerificarIP,
        limitadorVerificarCorreo } = require('../middleware/limitadores');
const { NODE_ENV, esProduccion, esTest, AUTH_MODE, DATOS_MUESTRA_HABILITADOS } = require('../config/env');
const db = require('../config/db');

const auth = require('../controllers/auth.controller');
const colaboradores = require('../controllers/colaboradores.controller');
const cargaColaboradores = require('../controllers/cargaColaboradores.controller');
const cargaHistorial = require('../controllers/cargaHistorial.controller');
const evaluaciones = require('../controllers/evaluaciones.controller');
const periodos = require('../controllers/periodos.controller');
const formatos = require('../controllers/formatos.controller');
const sincronizacion = require('../controllers/sincronizacion.controller');
const reportes = require('../controllers/reportes.controller');
const notificaciones = require('../controllers/notificaciones.controller');
const analitica = require('../controllers/analitica.controller');
const catalogoCursos = require('../controllers/catalogoCursos.controller');
const bitacora = require('../controllers/bitacora.controller');
const usuarios = require('../controllers/usuarios.controller');
const administradores = require('../controllers/administradores.controller');
const empresa = require('../controllers/empresa.controller');
const datosMuestra = require('../controllers/datosMuestra.controller');
const asignaciones = require('../controllers/asignaciones.controller');
const identidad = require('../controllers/identidad.controller');
const plantillasObjetivos = require('../controllers/plantillasObjetivos.controller');

const router = Router();

// --- Autenticación ---
// Un método por instalación (AUTH_MODE, 2026-10-29): solo se monta la ruta del
// elegido; la otra responde 404. Una puerta que no se usa no existe.
//
// H1: el login simulado solo existe con NODE_ENV=test (Jest y la pila
// desechable de la e2e). Ni en desarrollo ni en producción: en desarrollo se
// entra con el mismo método que en producción. En test se montan además los
// dos métodos, para que las pruebas y la matriz RBAC vean todas las rutas.
const pruebas = esTest && !esProduccion;
if (pruebas) {
  router.post('/auth/dev-login', publica('login simulado; solo existe con NODE_ENV=test'), auth.devLogin);
}
if (pruebas || AUTH_MODE === 'google') {
  // Verificar -> limitar -> autorizar (H2): el limitador va EN MEDIO para que
  // su clave salga de lo que Google ha probado (el `sub`) o, si no hay
  // prueba, de la IP. Nunca del cuerpo ni de un token sin verificar.
  router.post('/auth/google', publica('es la propia puerta de entrada'),
    auth.googleVerificar, limitadorGoogle, auth.googleAutorizar);
}
if (pruebas || AUTH_MODE === 'correo') {
  // Código de 6 dígitos por correo (services/loginCorreo.service.js). Límites
  // por IP y por el correo ENVIADO (exista o no la cuenta), antes de todo.
  router.post('/auth/correo/solicitar', publica('pide un código de acceso; misma respuesta exista o no la cuenta'),
    limitadorSolicitarIP, limitadorSolicitarCorreo, auth.correoSolicitar);
  router.post('/auth/correo/verificar', publica('es la propia puerta de entrada'),
    limitadorVerificarIP, limitadorVerificarCorreo, auth.correoVerificar);
}
router.get('/auth/me', ...permitir('sesion.ver'), auth.me);

// H2: diagnóstico técnico. Es información de INFRAESTRUCTURA (entorno, modo de
// autenticación, base de datos conectada), así que es del superadministrador
// —Sistemas—, no de RRHH. `base` permite además a la prueba e2e confirmar que
// corre contra su base desechable y no contra la de desarrollo.
router.get('/health/detalle', ...permitir('infra.diagnostico'), async (_req, res, next) => {
  try {
    const { rows } = await db.query('SELECT current_database() AS base');
    res.json({ ok: true, servicio: 'backend', env: NODE_ENV, auth: AUTH_MODE, base: rows[0].base });
  } catch (e) { next(e); }
});

// --- Configuración de la instalación ---
// GET es PÚBLICO: el login la necesita antes de autenticar. Solo expone marca y
// dominios de acceso, nunca datos sensibles.
router.get('/config-empresa', publica('el login necesita la marca antes de autenticar'), empresa.obtener);
router.put('/config-empresa', ...permitir('marca.editar'), empresa.actualizar);
// Los dominios van aparte de la marca: cambiar quién puede entrar no es lo
// mismo que cambiar un color. Tienen su propia validación (no se puede excluir
// a quien guarda) y su propia acción en la bitácora.
router.get('/config-empresa/dominios', ...permitir('dominios.editar'), empresa.obtenerDominios);
router.put('/config-empresa/dominios', ...permitir('dominios.editar'), empresa.actualizarDominios);
router.put('/config-empresa/frecuencia', ...permitir('ciclo.configurar'), empresa.actualizarFrecuencia);

// --- Cuentas de administrador: exclusivas del superadministrador ---
router.get('/administradores', ...permitir('administradores.gestionar'), administradores.listar);
router.post('/administradores', ...permitir('administradores.gestionar'), administradores.crear);
router.put('/administradores/:cedula', ...permitir('administradores.gestionar'), administradores.actualizar);
router.patch('/administradores/:cedula/estado', ...permitir('administradores.gestionar'), administradores.cambiarEstado);

// --- Identidad: vínculo de una cuenta con su cuenta de Google (H1) ---
// De Sistemas, como los dominios: decide QUIÉN entra. Por cédula, con motivo
// obligatorio y bitácora. Aplica a cualquier cuenta del sistema.
router.post('/identidad/:cedula/desvincular-google', ...permitir('identidad.desvincular'),
  identidad.desvincularGoogle);

// --- Cuentas de evaluador y lectura: exclusivas del administrador ---
router.get('/usuarios', ...permitir('usuarios.gestionar'), usuarios.listar);
router.post('/usuarios', ...permitir('usuarios.gestionar'), usuarios.crear);
router.put('/usuarios/:cedula', ...permitir('usuarios.gestionar'), usuarios.actualizar);
router.patch('/usuarios/:cedula/estado', ...permitir('usuarios.gestionar'), usuarios.cambiarEstado);

// --- Base maestra (RB-13) ---
router.get('/colaboradores', ...permitir('colaboradores.ver'), colaboradores.listar);
// Carga CSV en dos pasos: la vista previa no escribe; confirmar reenvía el
// archivo con la huella de la vista previa y aplica solo si el plan no cambió
// (ver services/cargaColaboradores.service.js). El archivo llega en bruto.
router.get('/colaboradores/carga/plantilla', ...permitir('colaboradores.cargar'), cargaColaboradores.plantilla);
router.post('/colaboradores/carga/vista-previa', ...permitir('colaboradores.cargar'),
  ...cargaColaboradores.cuerpoCsv, cargaColaboradores.vistaPrevia);
router.post('/colaboradores/carga/confirmar', ...permitir('colaboradores.cargar'),
  ...cargaColaboradores.cuerpoCsv, cargaColaboradores.confirmar);
// Historial importado (2026-11-09): resultados de períodos anteriores al
// sistema, en lotes, con el mismo patrón de vista previa y huella. Borrar un
// lote exige motivo y deja todas sus filas en la bitácora
// (ver services/cargaHistorial.service.js).
router.get('/colaboradores/historial/plantilla', ...permitir('historial.cargar'), cargaHistorial.plantilla);
router.get('/colaboradores/historial/demo', ...permitir('historial.cargar'), cargaHistorial.demo);
router.post('/colaboradores/historial/vista-previa', ...permitir('historial.cargar'),
  ...cargaHistorial.cuerpoCsv, cargaHistorial.vistaPrevia);
router.post('/colaboradores/historial/confirmar', ...permitir('historial.cargar'),
  ...cargaHistorial.cuerpoCsv, cargaHistorial.confirmar);
router.get('/colaboradores/historial/lotes', ...permitir('historial.cargar'), cargaHistorial.lotes);
router.delete('/colaboradores/historial/lotes/:id', ...permitir('historial.eliminar'), cargaHistorial.eliminarLote);

// --- Asignaciones (Fase 4): qué formato le toca a cada colaborador y quién lo
// evalúa. El evaluador reutiliza la propagación de reasignaciones (RF-03); el
// formato NO propaga a evaluaciones ya instanciadas (ver asignaciones.service). ---
router.get('/asignaciones', ...permitir('asignaciones.gestionar'), asignaciones.listar);
router.get('/asignaciones/evaluadores', ...permitir('asignaciones.gestionar'), asignaciones.evaluadoresValidos);
router.get('/asignaciones/sin-evaluador', ...permitir('asignaciones.gestionar'), asignaciones.sinEvaluador);
router.get('/asignaciones/sin-formato', ...permitir('asignaciones.gestionar'), asignaciones.sinFormato);
router.get('/asignaciones/formato-inactivo', ...permitir('asignaciones.gestionar'), asignaciones.formatoInactivo);
router.patch('/asignaciones/:cedula/datos', ...permitir('asignaciones.gestionar'), asignaciones.guardar);
router.patch('/asignaciones/:cedula/no-sujeto-evaluacion', ...permitir('asignaciones.excluir'), asignaciones.marcarNoSujeto);
router.patch('/asignaciones/:cedula', ...permitir('asignaciones.gestionar'), asignaciones.asignarIndividual);
router.patch('/asignaciones/:cedula/formato', ...permitir('asignaciones.gestionar'), asignaciones.asignarFormatoIndividual);
router.post('/asignaciones/masiva', ...permitir('asignaciones.gestionar'), asignaciones.asignarMasivo);
router.post('/asignaciones/formato-masiva', ...permitir('asignaciones.gestionar'), asignaciones.asignarFormatoMasivo);

// --- Períodos (RF-05) ---
router.get('/periodos', ...permitir('periodos.ver'), periodos.listar);
router.post('/periodos', ...permitir('periodos.gestionar'), periodos.crear);
// Activar abre la DEFINICIÓN DE OBJETIVOS y genera las evaluaciones; iniciar la
// evaluación exige { confirmar: true } si quedan objetivos sin confirmar (409 con
// el desglose, el mismo patrón que cerrar).
router.post('/periodos/:id/activar', ...permitir('periodos.gestionar'), periodos.activar);
router.post('/periodos/:id/iniciar-evaluacion', ...permitir('periodos.gestionar'), periodos.iniciarEvaluacion);
// Cerrar exige { confirmar: true } si quedan evaluaciones sin terminar; sin
// ese campo responde 409 con el desglose. Reabrir exige motivo y que no haya
// otro período activo (ver periodos.service.js).
router.post('/periodos/:id/cerrar', ...permitir('periodos.gestionar'), periodos.cerrar);
router.post('/periodos/:id/reabrir', ...permitir('periodos.gestionar'), periodos.reabrir);
router.post('/periodos/:id/recordatorio', ...permitir('periodos.gestionar'), notificaciones.recordatorio);

// --- Formatos (Fase 3): ponderaciones y competencias con edición versionada ---
router.get('/formatos', ...permitir('formatos.ver'), formatos.listar);
router.post('/formatos', ...permitir('formatos.gestionar'), formatos.crear);
router.put('/formatos/:codigo', ...permitir('formatos.gestionar'), formatos.actualizar);
router.patch('/formatos/:codigo/estado', ...permitir('formatos.gestionar'), formatos.cambiarEstado);
router.get('/formatos/:codigo/ponderaciones/historial', ...permitir('formatos.gestionar'), formatos.historial);
router.put('/formatos/:codigo/ponderaciones', ...permitir('formatos.gestionar'), formatos.editarPonderaciones);
router.get('/formatos/:codigo/competencias', ...permitir('formatos.gestionar'), formatos.competencias);
router.put('/formatos/:codigo/competencias', ...permitir('formatos.gestionar'), formatos.editarCompetencias);

// --- Evaluaciones: lectura por rol + ciclo de vida (RF-02) ---
router.get('/evaluaciones', ...permitir('evaluaciones.ver'), evaluaciones.listar);
router.get('/evaluaciones/:id', ...permitir('evaluaciones.ver'), evaluaciones.detalle);
router.patch('/evaluaciones/:id', ...permitir('evaluaciones.editar'), evaluaciones.guardarParcial);
router.post('/evaluaciones/:id/marcar-lista', ...permitir('evaluaciones.editar'), evaluaciones.marcarLista);
router.post('/evaluaciones/:id/reabrir', ...permitir('evaluaciones.reabrir'), evaluaciones.reabrir);
router.post('/evaluaciones/:id/extender-plazo', ...permitir('evaluaciones.reabrir'), evaluaciones.extenderPlazo);
// Definición de objetivos, separada de los resultados (plan 2026-11-07).
router.put('/evaluaciones/:id/objetivos', ...permitir('evaluaciones.editar'), evaluaciones.guardarObjetivos);
router.post('/evaluaciones/:id/objetivos/confirmar', ...permitir('evaluaciones.editar'), evaluaciones.confirmarObjetivos);
router.get('/evaluaciones/:id/sugerencias-meta', ...permitir('evaluaciones.editar'), analitica.sugerenciasMeta);
router.post('/evaluaciones/:id/objetivos/desbloquear', ...permitir('objetivos.desbloquear'), evaluaciones.desbloquearObjetivos);

// Plantillas de objetivos por cargo y nivel (2026-12-02): mismos objetivos para
// quienes comparten cargo y nivel. Solo administrador.
router.get('/plantillas-objetivos', ...permitir('plantillas_objetivos.gestionar'), plantillasObjetivos.listar);
router.get('/plantillas-objetivos/opciones', ...permitir('plantillas_objetivos.gestionar'), plantillasObjetivos.opciones);
router.put('/plantillas-objetivos', ...permitir('plantillas_objetivos.gestionar'), plantillasObjetivos.guardar);
router.post('/plantillas-objetivos/:id/estado', ...permitir('plantillas_objetivos.gestionar'), plantillasObjetivos.cambiarEstado);
router.post('/plantillas-objetivos/:id/aplicar', ...permitir('plantillas_objetivos.gestionar'), plantillasObjetivos.aplicar);

// --- Sincronización con base maestra corporativa (RF-03) ---
router.post('/sincronizacion', ...permitir('sincronizacion.ejecutar'), sincronizacion.ejecutar);

// --- Datos de muestra (Fase 3): idempotente y marcado es_muestra; nunca pisa
// un período real. Solo fuera de producción (2026-10-29): en una instalación
// real la base de colaboradores se carga por CSV. Igual que el login de
// desarrollo, en producción la ruta ni se monta (404). Y desde la base de
// demo (plan del seed), tampoco en desarrollo: solo con
// DATOS_MUESTRA_HABILITADOS=1, que pone la pila de la e2e. ---
if (!esProduccion && DATOS_MUESTRA_HABILITADOS) {
  router.post('/datos-muestra/generar', ...permitir('datosMuestra.generar'), datosMuestra.generar);
}

// --- Reportes (RF-06) ---
router.get('/evaluaciones/:id/pdf', ...permitir('reportes.exportar'), reportes.pdf);
router.get('/reportes/consolidado', ...permitir('reportes.exportar'), reportes.consolidado);
router.get('/reportes/analitica', ...permitir('reportes.exportar'), reportes.analitica);

// --- Analítica (RF-08): proxy al microservicio ---
router.get('/analitica/tendencias', ...permitir('analitica.ver'), analitica.tendencias);
router.get('/analitica/tendencias/:cedula', ...permitir('analitica.ver'), analitica.tendenciaDetalle);
router.get('/analitica/pdi/:cedula', ...permitir('analitica.ver'), analitica.pdi);
router.get('/analitica/modelo', ...permitir('analitica.ver'), analitica.modelo);
router.post('/analitica/entrenar', ...permitir('analitica.gestionar'), analitica.entrenar);
router.post('/analitica/clasificar', ...permitir('analitica.gestionar'), analitica.clasificar);
router.post('/analitica/correccion', ...permitir('analitica.corregir'), analitica.corregir);
router.post('/analitica/recomendaciones/:id/decision', ...permitir('pdi.decidir'), analitica.decidir);
router.get('/analitica/catalogo', ...permitir('catalogo_cursos.gestionar'), catalogoCursos.listar);
router.get('/analitica/catalogo/plantilla', ...permitir('catalogo_cursos.gestionar'), catalogoCursos.plantilla);
router.get('/analitica/catalogo/demo', ...permitir('catalogo_cursos.gestionar'), catalogoCursos.demo);
router.post('/analitica/catalogo/vista-previa', ...permitir('catalogo_cursos.gestionar'), ...catalogoCursos.cuerpo, catalogoCursos.previa);
router.post('/analitica/catalogo/confirmar', ...permitir('catalogo_cursos.gestionar'), ...catalogoCursos.cuerpo, catalogoCursos.confirmar);
// Candidatos de Coursera y Udemy para las competencias con brechas (2026-12-02).
router.post('/analitica/catalogo/buscar-en-linea', ...permitir('catalogo_cursos.gestionar'), analitica.buscarCursos);

// --- Bitácora de auditoría (RF-07) ---
// Del administrador, no del superadministrador: quien configura la instalación
// no audita la operación. Las acciones del superadministrador SÍ quedan
// registradas aquí y las revisa el administrador.
router.get('/bitacora', ...permitir('bitacora.ver'), bitacora.listar);

module.exports = router;
