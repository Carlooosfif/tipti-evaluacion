// ============================================================================
// controllers/analitica.controller.js — Proxy al microservicio analítico
// ----------------------------------------------------------------------------
// El frontend NUNCA habla directo con el microservicio (diseño Alternativa B):
// este proxy inyecta el token de servicio, aplica el RBAC del backend y
// registra en bitácora las operaciones sensibles (entrenar, corregir).
// ============================================================================
const db = require('../config/db');
const { ANALYTICS_URL, SERVICE_TOKEN } = require('../config/env');
const { AppError } = require('../middleware/error');

// H3: antes se leía aquí con su propio valor por defecto
// (`process.env.SERVICE_TOKEN || 'dev-service-token'`), fuera de config/env.js
// y por tanto fuera del alcance de la validación de arranque. Ahora es un
// secreto más: en producción, sin él el backend no levanta.
const TOKEN = SERVICE_TOKEN;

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
  modelo: async (_req, res, next) => {
    try { res.json(await llamar('GET', '/modelo')); } catch (e) { next(e); }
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
