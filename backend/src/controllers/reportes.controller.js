const svc = require('../services/reportes.service');
module.exports = {
  pdf: async (req, res, next) => {
    try { await svc.pdfIndividual(parseInt(req.params.id, 10), res); }
    catch (e) { next(e); }
  },
  consolidado: async (req, res, next) => {
    try { await svc.consolidadoXLSX(req.query, res); } catch (e) { next(e); }
  },
  analitica: async (_req, res, next) => {
    try { await svc.analiticaXLSX(res); } catch (e) { next(e); }
  },
};
