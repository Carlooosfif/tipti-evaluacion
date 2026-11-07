const svc = require('../services/empresa.service');

module.exports = {
  // Público (sin requireAuth): el login necesita nombre/color/dominio ANTES
  // de que exista una sesión. No expone datos sensibles (es marca, no secretos).
  obtener: async (_req, res, next) => {
    try { res.json(await svc.obtener()); } catch (e) { next(e); }
  },
  // Identidad visual (permiso 'marca.editar', ver config/permisos.js).
  actualizar: async (req, res, next) => {
    try { res.json(await svc.actualizar(req.body, req.user.correo)); }
    catch (e) { next(e); }
  },
  // Lista completa de dominios y correos exactos (permiso 'dominios.editar'):
  // la pública no lleva los correos exactos.
  obtenerDominios: async (_req, res, next) => {
    try { res.json(await svc.obtenerDominios()); } catch (e) { next(e); }
  },
  // Dominios de acceso (permiso 'dominios.editar'). Recibe el usuario
  // completo: la validación necesita el correo de quien guarda.
  actualizarDominios: async (req, res, next) => {
    try { res.json(await svc.actualizarDominios(req.body.dominios_correo, req.user)); }
    catch (e) { next(e); }
  },
  // Configuración del ciclo — exclusivo del administrador (ver routes/index.js):
  // frecuencia y/o días para activar un período. La ruta conserva su nombre
  // (/config-empresa/frecuencia) y su permiso ('ciclo.configurar').
  actualizarFrecuencia: async (req, res, next) => {
    const { frecuencia_evaluacion, dias_activacion_periodo, pct_minimo_meta, pct_supera_meta,
            dias_plazo_reapertura } = req.body || {};
    try {
      res.json(await svc.actualizarCiclo({ frecuencia_evaluacion, dias_activacion_periodo,
        pct_minimo_meta, pct_supera_meta, dias_plazo_reapertura }, req.user.correo));
    }
    catch (e) { next(e); }
  },
};
