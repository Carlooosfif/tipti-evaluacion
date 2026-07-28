const authService = require('../services/auth.service');

module.exports = {
  devLogin: async (req, res, next) => {
    try { res.json(await authService.devLogin(req.body.correo)); }
    catch (e) { next(e); }
  },
  googleLogin: async (req, res, next) => {
    try { res.json(await authService.googleLogin(req.body.id_token)); }
    catch (e) { next(e); }
  },
  me: (req, res) => res.json({ usuario: req.user }),
};
