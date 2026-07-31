const svc = require('../services/datosMuestra.service');

module.exports = {
  generar: async (req, res, next) => {
    try { res.json(await svc.generar(req.user.correo)); }
    catch (e) { next(e); }
  },
};
