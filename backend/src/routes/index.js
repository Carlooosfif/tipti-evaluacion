// ============================================================================
// routes/index.js — Enrutamiento con RBAC declarativo por endpoint
// ============================================================================
const { Router } = require('express');
const { requireAuth } = require('../middleware/auth');
const { requireRole } = require('../middleware/rbac');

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

const router = Router();
const soloAdmin = [requireAuth, requireRole('administrador')];
const evaluadorOAdmin = [requireAuth, requireRole('administrador', 'evaluador')];
const cualquierRol = [requireAuth, requireRole('administrador', 'evaluador', 'lectura')];

// --- Autenticación ---
router.post('/auth/dev-login', auth.devLogin);
router.post('/auth/google', auth.googleLogin);
router.get('/auth/me', requireAuth, auth.me);

// --- Base maestra: solo administrador (RB-13) ---
router.get('/colaboradores', ...soloAdmin, colaboradores.listar);

// --- Períodos (RF-05): gestión exclusiva del administrador ---
router.get('/periodos', ...evaluadorOAdmin, periodos.listar);
router.post('/periodos', ...soloAdmin, periodos.crear);
router.post('/periodos/:id/activar', ...soloAdmin, periodos.activar);
router.post('/periodos/:id/cerrar', ...soloAdmin, periodos.cerrar);

// --- Configuración de formatos y ponderaciones (edición versionada) ---
router.get('/formatos', ...evaluadorOAdmin, formatos.listar);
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

// --- Reportes (RF-06): exclusivos del administrador ---
router.get('/evaluaciones/:id/pdf', ...soloAdmin, reportes.pdf);
router.get('/reportes/consolidado', ...soloAdmin, reportes.consolidado);

// --- Recordatorios de período (RF-05) ---
router.post('/periodos/:id/recordatorio', ...soloAdmin, notificaciones.recordatorio);

// --- Analítica (RF-08): proxy al microservicio, exclusivo del administrador ---
router.get('/analitica/tendencias', ...soloAdmin, analitica.tendencias);
router.get('/analitica/tendencias/:cedula', ...soloAdmin, analitica.tendenciaDetalle);
router.get('/analitica/pdi/:cedula', ...soloAdmin, analitica.pdi);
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
