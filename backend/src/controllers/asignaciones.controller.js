const svc = require('../services/asignaciones.service');
const { AppError } = require('../middleware/error');
function rechazarMarca(datos) {
  if (Object.hasOwn(datos, 'no_sujeto_evaluacion')) throw new AppError(400, 'Use la operación de no sujeto a evaluación, con motivo');
}

module.exports = {
  guardar: async (req, res, next) => {
    try { res.json(await svc.guardar(req.params.cedula, req.body, req.user.correo)); } catch (e) { next(e); }
  },
  marcarNoSujeto: async (req, res, next) => {
    try { res.json(await svc.marcarNoSujeto(req.params.cedula, req.body, req.user.correo)); } catch (e) { next(e); }
  },
  listar: async (req, res, next) => {
    try {
      const { area, formato, estado } = req.query;
      res.json(await svc.listar({ area, formato, estado }));
    } catch (e) { next(e); }
  },

  evaluadoresValidos: async (_req, res, next) => {
    try { res.json(await svc.evaluadoresValidos()); }
    catch (e) { next(e); }
  },

  sinEvaluador: async (_req, res, next) => {
    try { res.json(await svc.sinEvaluador()); }
    catch (e) { next(e); }
  },

  asignarIndividual: async (req, res, next) => {
    try {
      rechazarMarca(req.body);
      const r = await svc.asignarIndividual(
        req.params.cedula, req.body.correo_evaluador, req.user.correo, req.body.motivo);
      res.json(r);
    } catch (e) { next(e); }
  },

  asignarMasivo: async (req, res, next) => {
    try {
      rechazarMarca(req.body);
      const r = await svc.asignarMasivo(req.body.cedulas, req.body.correo_evaluador, req.user.correo);
      res.json(r);
    } catch (e) { next(e); }
  },

  // --- Formato (misma pantalla que el evaluador) ---------------------------
  sinFormato: async (_req, res, next) => {
    try { res.json(await svc.sinFormato()); }
    catch (e) { next(e); }
  },

  formatoInactivo: async (_req, res, next) => {
    try { res.json(await svc.formatoInactivo()); }
    catch (e) { next(e); }
  },

  asignarFormatoIndividual: async (req, res, next) => {
    try {
      rechazarMarca(req.body);
      const r = await svc.asignarFormatoIndividual(
        req.params.cedula, req.body.formato_codigo, req.user.correo);
      res.json(r);
    } catch (e) { next(e); }
  },

  asignarFormatoMasivo: async (req, res, next) => {
    try {
      rechazarMarca(req.body);
      const r = await svc.asignarFormatoMasivo(req.body.cedulas, req.body.formato_codigo, req.user.correo);
      res.json(r);
    } catch (e) { next(e); }
  },
};
