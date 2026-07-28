const svc = require('../services/sincronizacion.service');
module.exports = {
  ejecutar: async (req, res, next) => {
    try { res.json(await svc.ejecutar(req.user.correo)); } catch (e) { next(e); }
  },
};
