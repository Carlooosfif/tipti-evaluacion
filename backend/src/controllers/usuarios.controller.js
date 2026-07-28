const svc = require('../services/usuarios.service');

module.exports = {
  listar: async (req, res, next) => {
    try {
      const { area, formato, rol, estado, q, limit, offset } = req.query;
      res.json(await svc.listar({
        area, formato, rol, estado, q,
        limit: Math.min(parseInt(limit || '200', 10), 300),
        offset: parseInt(offset || '0', 10),
      }));
    } catch (e) { next(e); }
  },
  crear: async (req, res, next) => {
    try { res.status(201).json(await svc.crear(req.body, req.user.correo)); }
    catch (e) { next(e); }
  },
  actualizar: async (req, res, next) => {
    try { res.json(await svc.actualizar(req.params.cedula, req.body, req.user.correo)); }
    catch (e) { next(e); }
  },
  cambiarEstado: async (req, res, next) => {
    try { res.json(await svc.cambiarEstado(req.params.cedula, !!req.body.activo, req.user.correo)); }
    catch (e) { next(e); }
  },
};
