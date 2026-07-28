// ============================================================================
// controllers/analitica.controller.js — Proxy al microservicio analítico
// ----------------------------------------------------------------------------
// El frontend NUNCA habla directo con el microservicio (diseño Alternativa B):
// este proxy inyecta el token de servicio, aplica el RBAC del backend y
// registra en bitácora las operaciones sensibles (entrenar, corregir).
// ============================================================================
const db = require('../config/db');
const { ANALYTICS_URL } = require('../config/env');
const { AppError } = require('../middleware/error');

const TOKEN = process.env.SERVICE_TOKEN || 'dev-service-token';

async function llamar(metodo, ruta, body) {
  let resp;
  try {
    resp = await fetch(`${ANALYTICS_URL}${ruta}`, {
      method: metodo,
      headers: { 'X-Service-Token': TOKEN, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new AppError(503, 'Microservicio analítico no disponible');
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new AppError(resp.status, data.detail || 'Error analítico');
  return data;
}

module.exports = {
  tendencias: async (req, res, next) => {
    try {
      const q = req.query.atencion ? `?atencion=${req.query.atencion}` : '';
      res.json(await llamar('GET', `/tendencias${q}`));
    } catch (e) { next(e); }
  },
  tendenciaDetalle: async (req, res, next) => {
    try { res.json(await llamar('GET', `/tendencias/${req.params.cedula}`)); }
    catch (e) { next(e); }
  },
  pdi: async (req, res, next) => {
    try { res.json(await llamar('GET', `/pdi/${req.params.cedula}?k=${req.query.k || 3}`)); }
    catch (e) { next(e); }
  },
  entrenar: async (req, res, next) => {
    try {
      const r = await llamar('POST', '/entrenar');
      await db.query(`INSERT INTO bitacora (usuario, accion, detalle)
                      VALUES ($1,'entrenar_modelo',$2)`,
        [req.user.correo, JSON.stringify({
          version: r.modelo_version_id, accuracy: r.metricas.accuracy })]);
      res.json(r);
    } catch (e) { next(e); }
  },
  clasificar: async (req, res, next) => {
    try { res.json(await llamar('POST', '/clasificar')); } catch (e) { next(e); }
  },
  corregir: async (req, res, next) => {
    try {
      const r = await llamar('POST', '/correccion',
        { ...req.body, usuario: req.user.correo });
      await db.query(`INSERT INTO bitacora (usuario, accion, detalle)
                      VALUES ($1,'corregir_clasificacion',$2)`,
        [req.user.correo, JSON.stringify(req.body)]);
      res.json(r);
    } catch (e) { next(e); }
  },
};
