const servicio = require('../services/plantillasObjetivos.service');

module.exports = {
  listar: async (req, res, next) => {
    try { res.json(await servicio.listar()); } catch (e) { next(e); }
  },
  opciones: async (req, res, next) => {
    try { res.json(await servicio.opciones()); } catch (e) { next(e); }
  },
  guardar: async (req, res, next) => {
    try { res.json(await servicio.guardar(req.body, req.user.correo)); } catch (e) { next(e); }
  },
  cambiarEstado: async (req, res, next) => {
    try { res.json(await servicio.cambiarEstado(Number(req.params.id), req.body?.activa, req.user.correo)); }
    catch (e) { next(e); }
  },
  aplicar: async (req, res, next) => {
    try { res.json(await servicio.aplicar(Number(req.params.id), req.user.correo)); } catch (e) { next(e); }
  },
};
