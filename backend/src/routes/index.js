// ============================================================================
// routes/index.js — Enrutamiento con RBAC declarativo por endpoint
// ============================================================================
const { Router } = require('express');
const { requireAuth } = require('../middleware/auth');
const { requireRole } = require('../middleware/rbac');
const { NODE_ENV, esProduccion, AUTH_MODE } = require('../config/env');

const auth = require('../controllers/auth.controller');
const colaboradores = require('../controllers/colaboradores.controller');
const evaluaciones = require('../controllers/evaluaciones.controller');
const periodos = require('../controllers/periodos.controller');
const formatos = require('../controllers/formatos.controller');
const sincronizacion = require('../controllers/sincronizacion.controller');
const reportes = require('../controllers/reportes.controller');
const notificaciones = require('../controllers/notificaciones.controller');
const analitica = require('../controllers/analitica.controller');
const bitacora = require('../controllers/bitacora.controller');
const usuarios = require('../controllers/usuarios.controller');
const empresa = require('../controllers/empresa.controller');
const datosMuestra = require('../controllers/datosMuestra.controller');
const asignaciones = require('../controllers/asignaciones.controller');

const router = Router();
// 'superadministrador' tiene TODO el alcance de 'administrador' (por eso
// aparece en los mismos grupos), más la configuración de marca exclusiva de
// 'soloSuperAdmin' (ver /config-empresa más abajo).
const soloAdmin = [requireAuth, requireRole('administrador', 'superadministrador')];
const evaluadorOAdmin = [requireAuth, requireRole('administrador', 'superadministrador', 'evaluador')];
const cualquierRol = [requireAuth, requireRole('administrador', 'superadministrador', 'evaluador', 'lectura')];
const adminOLectura = [requireAuth, requireRole('administrador', 'superadministrador', 'lectura')];
const soloSuperAdmin = [requireAuth, requireRole('superadministrador')];

// --- Autenticación ---
// H1: el login simulado NO EXISTE en producción — la ruta ni siquiera se
// monta, así que responde 404. Se prefiere a un 403: una puerta cerrada sigue
// siendo una puerta, y su sola presencia anuncia que el modo existe. El
// arranque además aborta si alguien despliega con AUTH_MODE≠google (ver
// config/validar.js), de modo que esta condición es la segunda línea, no la
// primera.
if (!esProduccion && AUTH_MODE === 'dev') {
  router.post('/auth/dev-login', auth.devLogin);
}
router.post('/auth/google', auth.googleLogin);
router.get('/auth/me', requireAuth, auth.me);

// H2: el diagnóstico que antes publicaba /api/health sin token. Saber en qué
// modo de autenticación corre el sistema es información de administración.
router.get('/health/detalle', ...soloAdmin, (_req, res) =>
  res.json({ ok: true, servicio: 'backend', env: NODE_ENV, auth: AUTH_MODE }));

// --- Configuración de empresa: GET es PÚBLICO (sin requireAuth) porque el
// login la necesita antes de autenticar — solo expone marca (nombre/color/
// dominio), nunca datos sensibles. Responsabilidades separadas (Fase 3):
//   * PUT /config-empresa            -> identidad visual, SOLO superadmin.
//   * PUT /config-empresa/frecuencia -> ciclo de evaluación, SOLO admin
//     (junto con creación de períodos y matriz de secciones, ya suyas).
router.get('/config-empresa', empresa.obtener);
router.put('/config-empresa', ...soloSuperAdmin, empresa.actualizar);
router.put('/config-empresa/frecuencia', ...soloAdmin, empresa.actualizarFrecuencia);

// --- Base maestra: solo administrador (RB-13) ---
router.get('/colaboradores', ...soloAdmin, colaboradores.listar);

// --- Asignaciones (Fase 4): las DOS mitades de la evaluabilidad — qué
// formato le toca a cada colaborador y quién lo evalúa — gestionadas por el
// administrador, ya sin depender de la base maestra corporativa. El evaluador
// reutiliza la propagación de reasignaciones existente (RF-03); el formato
// NO propaga a evaluaciones ya instanciadas (ver asignaciones.service.js). ---
router.get('/asignaciones', ...soloAdmin, asignaciones.listar);
router.get('/asignaciones/evaluadores', ...soloAdmin, asignaciones.evaluadoresValidos);
router.get('/asignaciones/sin-evaluador', ...soloAdmin, asignaciones.sinEvaluador);
router.get('/asignaciones/sin-formato', ...soloAdmin, asignaciones.sinFormato);
router.get('/asignaciones/formato-inactivo', ...soloAdmin, asignaciones.formatoInactivo);
router.patch('/asignaciones/:cedula', ...soloAdmin, asignaciones.asignarIndividual);
router.patch('/asignaciones/:cedula/formato', ...soloAdmin, asignaciones.asignarFormatoIndividual);
router.post('/asignaciones/masiva', ...soloAdmin, asignaciones.asignarMasivo);
router.post('/asignaciones/formato-masiva', ...soloAdmin, asignaciones.asignarFormatoMasivo);

// --- Períodos (RF-05): gestión exclusiva del administrador ---
router.get('/periodos', ...evaluadorOAdmin, periodos.listar);
router.post('/periodos', ...soloAdmin, periodos.crear);
router.post('/periodos/:id/activar', ...soloAdmin, periodos.activar);
// Cerrar exige { confirmar: true } si quedan evaluaciones sin terminar; sin
// ese campo responde 409 con el desglose. Reabrir exige motivo y que no haya
// otro período activo (ver periodos.service.js).
router.post('/periodos/:id/cerrar', ...soloAdmin, periodos.cerrar);
router.post('/periodos/:id/reabrir', ...soloAdmin, periodos.reabrir);

// --- Formatos (Fase 3: CRUD del administrador — Tipti ya no viene
// precargado, ver "Generar datos de muestra"). Ponderaciones y competencias
// siguen siendo edición versionada, como siempre. ---
router.get('/formatos', ...evaluadorOAdmin, formatos.listar);
router.post('/formatos', ...soloAdmin, formatos.crear);
router.put('/formatos/:codigo', ...soloAdmin, formatos.actualizar);
router.patch('/formatos/:codigo/estado', ...soloAdmin, formatos.cambiarEstado);
router.get('/formatos/:codigo/ponderaciones/historial', ...soloAdmin, formatos.historial);
router.put('/formatos/:codigo/ponderaciones', ...soloAdmin, formatos.editarPonderaciones);
router.get('/formatos/:codigo/competencias', ...soloAdmin, formatos.competencias);
router.put('/formatos/:codigo/competencias', ...soloAdmin, formatos.editarCompetencias);

// --- Evaluaciones: lectura por rol + ciclo de vida (RF-02) ---
router.get('/evaluaciones', ...cualquierRol, evaluaciones.listar);
router.get('/evaluaciones/:id', ...cualquierRol, evaluaciones.detalle);
router.patch('/evaluaciones/:id', ...evaluadorOAdmin, evaluaciones.guardarParcial);
router.post('/evaluaciones/:id/marcar-lista', ...evaluadorOAdmin, evaluaciones.marcarLista);
router.post('/evaluaciones/:id/reabrir', ...soloAdmin, evaluaciones.reabrir);

// --- Sincronización con base maestra corporativa (RF-03) ---
router.post('/sincronizacion', ...soloAdmin, sincronizacion.ejecutar);

// --- Datos de muestra (Fase 3): el seed base deja la BD sin evaluaciones;
// esto genera períodos históricos + evaluaciones de EJEMPLO bajo pedido
// (demo/analítica), claramente marcados (es_muestra) e idempotente — nunca
// pisa un período real. Mismo grupo que administra períodos y formatos.
router.post('/datos-muestra/generar', ...soloAdmin, datosMuestra.generar);

// --- Reportes (RF-06): exclusivos del administrador ---
router.get('/evaluaciones/:id/pdf', ...soloAdmin, reportes.pdf);
router.get('/reportes/consolidado', ...soloAdmin, reportes.consolidado);

// --- Recordatorios de período (RF-05) ---
router.post('/periodos/:id/recordatorio', ...soloAdmin, notificaciones.recordatorio);

// --- Analítica (RF-08): proxy al microservicio. Las vistas de solo lectura
// también las ve 'lectura' (observador de RRHH/dirección); entrenar/clasificar/
// corregir son acciones de escritura, exclusivas del administrador. ---
router.get('/analitica/tendencias', ...adminOLectura, analitica.tendencias);
router.get('/analitica/tendencias/:cedula', ...adminOLectura, analitica.tendenciaDetalle);
router.get('/analitica/pdi/:cedula', ...adminOLectura, analitica.pdi);
router.post('/analitica/entrenar', ...soloAdmin, analitica.entrenar);
router.post('/analitica/clasificar', ...soloAdmin, analitica.clasificar);
router.post('/analitica/correccion', ...soloAdmin, analitica.corregir);

// --- Bitácora de auditoría (RF-07): exclusiva del administrador ---
router.get('/bitacora', ...soloAdmin, bitacora.listar);

// --- Gestión de usuarios (roles evaluador/lectura): exclusiva del admin.
// El administrador único NUNCA se crea/edita por aquí (ver usuarios.service.js).
router.get('/usuarios', ...soloAdmin, usuarios.listar);
router.post('/usuarios', ...soloAdmin, usuarios.crear);
router.put('/usuarios/:cedula', ...soloAdmin, usuarios.actualizar);
router.patch('/usuarios/:cedula/estado', ...soloAdmin, usuarios.cambiarEstado);

module.exports = router;
