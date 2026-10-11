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
  // Dominios de acceso (permiso 'dominios.editar'). Recibe el usuario
  // completo: la validación necesita el correo de quien guarda.
  actualizarDominios: async (req, res, next) => {
    try { res.json(await svc.actualizarDominios(req.body.dominios_correo, req.user)); }
    catch (e) { next(e); }
  },
  // Frecuencia del ciclo — exclusivo del administrador (ver routes/index.js).
  actualizarFrecuencia: async (req, res, next) => {
    try { res.json(await svc.actualizarFrecuencia(req.body.frecuencia_evaluacion, req.user.correo)); }
    catch (e) { next(e); }
  },
};
