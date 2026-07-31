const svc = require('../services/empresa.service');

module.exports = {
  // Público (sin requireAuth): el login necesita nombre/color/dominio ANTES
  // de que exista una sesión. No expone datos sensibles (es marca, no secretos).
  obtener: async (_req, res, next) => {
    try { res.json(await svc.obtener()); } catch (e) { next(e); }
  },
  // Identidad visual — exclusivo del superadministrador (ver routes/index.js).
  actualizar: async (req, res, next) => {
    try { res.json(await svc.actualizar(req.body, req.user.correo)); }
    catch (e) { next(e); }
  },
  // Frecuencia del ciclo — exclusivo del administrador (ver routes/index.js).
  actualizarFrecuencia: async (req, res, next) => {
    try { res.json(await svc.actualizarFrecuencia(req.body.frecuencia_evaluacion, req.user.correo)); }
    catch (e) { next(e); }
  },
};
