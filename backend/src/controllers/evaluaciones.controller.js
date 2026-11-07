const repo = require('../repositories/evaluaciones.repo');
const configRepo = require('../repositories/config.repo');
const { AppError } = require('../middleware/error');
const { puede } = require('../config/permisos');
const { plazoEdicion } = require('../utils/periodo.util');
const zona = require('../config/zona');

// El vencimiento lo calcula el backend: la interfaz no duplica la regla.
const conPlazo = (ev) => {
  const p = plazoEdicion(ev, zona.hoy());
  return { ...ev, plazo_vencido: p.aplica && !p.vigente };
};

// Autorización a nivel de RECURSO: además del permiso de la ruta, se verifica
// que el usuario tenga derecho sobre ESTA evaluación concreta (RF-04).
// 'lectura' es un observador de solo consulta con visibilidad TOTAL (como el
// administrador, pero sin poder editar nada).
// Se compara por CÉDULA, no por correo: es la identidad estable del evaluador
// (ver schema.sql, nota de identidad vs contacto). `user.cedula` viene del
// estado vivo de la cuenta que resuelve requireAuth contra la base.
//
// DENEGADO POR DEFECTO: antes era "si es evaluador, solo las suyas; si no,
// todas", así que cualquier rol nuevo heredaba visibilidad total. Ahora ver
// todas es una capacidad explícita, y quien no la tiene solo ve las suyas.
function puedeVer(user, ev) {
  if (puede(user, 'evaluaciones.verTodas')) return true;
  return ev.cedula_evaluador_actual === user.cedula;
}

module.exports = {
  listar: async (req, res, next) => {
    try {
      const { anio, numero_periodo, estado, area, formato, evaluador, q, objetivos } = req.query;
      const filas = await repo.listarSegunRol(req.user, { anio, numero_periodo, estado, area, formato, evaluador, q, objetivos });
      res.json(filas.map(conPlazo));
    } catch (e) { next(e); }
  },

  detalle: async (req, res, next) => {
    try {
      const ev = await repo.porId(parseInt(req.params.id, 10));
      if (!ev) throw new AppError(404, 'Evaluación no encontrada');
      if (!puedeVer(req.user, ev)) throw new AppError(403, 'Sin acceso a esta evaluación');
      const [detalles, escala_referencia] = await Promise.all([
        repo.detalles(ev.id), configRepo.escala(ev.formato_codigo)]);
      res.json({ ...conPlazo(ev), ...detalles, escala_referencia });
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
  try {
    res.json(await evalService.reabrir(parseInt(req.params.id, 10), req.body?.motivo, req.user,
      { dias_plazo: req.body?.dias_plazo }));
  } catch (e) { next(e); }
};
module.exports.extenderPlazo = async (req, res, next) => {
  try {
    res.json(await evalService.extenderPlazo(parseInt(req.params.id, 10),
      { motivo: req.body?.motivo, dias_plazo: req.body?.dias_plazo }, req.user));
  } catch (e) { next(e); }
};
module.exports.guardarObjetivos = async (req, res, next) => {
  try { res.json(await evalService.guardarObjetivos(parseInt(req.params.id, 10), req.body, req.user)); }
  catch (e) { next(e); }
};
module.exports.confirmarObjetivos = async (req, res, next) => {
  try { res.json(await evalService.confirmarObjetivos(parseInt(req.params.id, 10), req.user)); }
  catch (e) { next(e); }
};
module.exports.desbloquearObjetivos = async (req, res, next) => {
  try { res.json(await evalService.desbloquearObjetivos(parseInt(req.params.id, 10), req.body?.motivo, req.user)); }
  catch (e) { next(e); }
};
