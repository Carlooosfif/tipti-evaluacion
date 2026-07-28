const repo = require('../repositories/evaluaciones.repo');
const { AppError } = require('../middleware/error');

// Autorización a nivel de RECURSO: además del rol, se verifica que el
// usuario tenga derecho sobre ESTA evaluación concreta (RF-04).
function puedeVer(user, ev) {
  if (user.rol === 'administrador') return true;
  if (user.rol === 'evaluador') {
    return ev.correo_evaluador_actual.toLowerCase() === user.correo.toLowerCase();
  }
  return ev.cedula === user.cedula; // lectura: solo su propia evaluación
}

module.exports = {
  listar: async (req, res, next) => {
    try {
      const { anio, trimestre, estado } = req.query;
      res.json(await repo.listarSegunRol(req.user, { anio, trimestre, estado }));
    } catch (e) { next(e); }
  },

  detalle: async (req, res, next) => {
    try {
      const ev = await repo.porId(parseInt(req.params.id, 10));
      if (!ev) throw new AppError(404, 'Evaluación no encontrada');
      if (!puedeVer(req.user, ev)) throw new AppError(403, 'Sin acceso a esta evaluación');
      const detalles = await repo.detalles(ev.id);
      res.json({ ...ev, ...detalles });
    } catch (e) { next(e); }
  },
};

// --- Ciclo de vida (Fase 3) ---
const evalService = require('../services/evaluaciones.service');

module.exports.guardarParcial = async (req, res, next) => {
  try { res.json(await evalService.guardarParcial(parseInt(req.params.id, 10), req.body, req.user)); }
  catch (e) { next(e); }
};
module.exports.marcarLista = async (req, res, next) => {
  try { res.json(await evalService.marcarLista(parseInt(req.params.id, 10), req.user)); }
  catch (e) { next(e); }
};
module.exports.reabrir = async (req, res, next) => {
  try { res.json(await evalService.reabrir(parseInt(req.params.id, 10), req.body.motivo, req.user)); }
  catch (e) { next(e); }
};
