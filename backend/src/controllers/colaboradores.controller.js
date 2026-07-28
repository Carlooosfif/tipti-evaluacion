const repo = require('../repositories/colaboradores.repo');

module.exports = {
  listar: async (req, res, next) => {
    try {
      const { area, formato, rol, limit, offset } = req.query;
      res.json(await repo.listar({
        area, formato, rol,
        limit: Math.min(parseInt(limit || '50', 10), 300),
        offset: parseInt(offset || '0', 10),
      }));
    } catch (e) { next(e); }
  },
};
