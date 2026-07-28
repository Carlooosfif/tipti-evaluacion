const repo = require('../repositories/bitacora.repo');

module.exports = {
  listar: async (req, res, next) => {
    try {
      const { usuario, accion, desde, hasta, limit, offset } = req.query;
      res.json(await repo.listar({
        usuario, accion, desde, hasta,
        limit: Math.min(parseInt(limit || '100', 10), 500),
        offset: parseInt(offset || '0', 10),
      }));
    } catch (e) { next(e); }
  },
};
