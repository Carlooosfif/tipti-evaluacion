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

  // --- Catálogo de competencias por formato (edición del administrador) ---
  // GET agrupa por competencia -> { competencia, items: [descripcion,...] }
  // para que el frontend edite listas, no filas sueltas.
  competencias: async (req, res, next) => {
    try {
      const rows = await configRepo.catalogoCompetencias(req.params.codigo);
      const agrupado = [];
      const indice = new Map();
      for (const r of rows) {
        if (!indice.has(r.competencia)) {
          const nueva = { competencia: r.competencia, items: [] };
          indice.set(r.competencia, nueva);
          agrupado.push(nueva);
        }
        indice.get(r.competencia).items.push(r.descripcion);
      }
      res.json(agrupado);
    } catch (e) { next(e); }
  },
  editarCompetencias: async (req, res, next) => {
    try {
      const { competencias } = req.body;
      if (!Array.isArray(competencias) || !competencias.length) {
        throw new AppError(400, 'Debe enviar el arreglo de competencias');
      }
      for (const c of competencias) {
        if (!c.competencia || !Array.isArray(c.items) || !c.items.length) {
          throw new AppError(400, 'Cada competencia requiere un nombre y al menos un ítem');
        }
      }
      const ok = await configRepo.reemplazarCompetencias(req.params.codigo, competencias, req.user.correo);
      if (!ok) throw new AppError(404, `Formato ${req.params.codigo} no existe`);
      res.json({ formato: req.params.codigo, competencias });
    } catch (e) { next(e); }
  },
};
