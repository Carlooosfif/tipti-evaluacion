const configRepo = require('../repositories/config.repo');
const { AppError } = require('../middleware/error');

module.exports = {
  listar: async (_req, res, next) => {
    try { res.json(await configRepo.listarFormatos()); } catch (e) { next(e); }
  },
  historial: async (req, res, next) => {
    try { res.json(await configRepo.historialPonderaciones(req.params.codigo)); }
    catch (e) { next(e); }
  },
  // PUT /formatos/:codigo/ponderaciones — edición versionada (requerimiento
  // del administrador). La validación suma=100 la hace el CONSTRAINT TRIGGER
  // de la BD; aquí se traduce su error a una respuesta 422 legible.
  editarPonderaciones: async (req, res, next) => {
    try {
      const { secciones } = req.body;
      if (!Array.isArray(secciones) || !secciones.length) {
        throw new AppError(400, 'Debe enviar el arreglo de secciones');
      }
      const ok = await configRepo.reemplazarPonderaciones(
        req.params.codigo, secciones, req.user.correo);
      if (!ok) throw new AppError(404, `Formato ${req.params.codigo} no existe`);
      res.json({ formato: req.params.codigo, secciones });
    } catch (e) {
      if (e.message && e.message.includes('deben sumar 100')) {
        return next(new AppError(422, 'Ponderaciones inválidas', e.message));
      }
      next(e);
    }
  },
};
