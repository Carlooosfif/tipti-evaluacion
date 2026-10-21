// POST /identidad/:cedula/desvincular-google — H1: el superadministrador quita
// el vínculo de una cuenta con su cuenta de Google (ver identidad.service.js).
const identidad = require('../services/identidad.service');

module.exports = {
  desvincularGoogle: async (req, res, next) => {
    try { res.json(await identidad.desvincular(req.params.cedula, req.body?.motivo, req.user)); }
    catch (e) { next(e); }
  },
};
