const validacion = require('../utils/evaluacionValidacion.util');
const svc = require('../services/periodos.service');
module.exports = {
  listar: async (req, res, next) => {
    try { res.json(await svc.listar()); } catch (e) { next(e); }
  },
  crear: async (req, res, next) => {
    try { res.status(201).json(await svc.crear(req.body, req.user.correo)); }
    catch (e) { next(e); }
  },
  activar: async (req, res, next) => {
    try { res.json(await svc.activar(parseInt(req.params.id, 10), req.user.correo)); }
    catch (e) { next(e); }
  },
  iniciarEvaluacion: async (req, res, next) => {
    try {
      res.json(await svc.iniciarEvaluacion(parseInt(req.params.id, 10), req.user.correo,
        { confirmar: req.body?.confirmar }));
    }
    catch (e) { next(e); }
  },
  cerrar: async (req, res, next) => {
    try {
      res.json(await svc.cerrar(parseInt(req.params.id, 10), req.user.correo,
        { confirmar: req.body?.confirmar }));
    }
    catch (e) { next(e); }
  },
  reabrir: async (req, res, next) => {
    try {
      res.json(await svc.reabrir(parseInt(req.params.id, 10), req.body?.motivo, req.user.correo));
    }
    catch (e) { next(e); }
  },
};
