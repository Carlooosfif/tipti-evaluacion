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
const ia = require('../services/ia.service');
const evaluacionesRepo = require('../repositories/evaluaciones.repo');
const { puede } = require('../config/permisos');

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
      signal: AbortSignal.timeout(ruta === '/clasificar' ? 110000 : ruta === '/entrenar' ? 180000 : 90000),
    });
  } catch {
    throw new AppError(503, 'Microservicio analítico no disponible');
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new AppError(resp.status, typeof data.detail === 'string' ? data.detail : 'Solicitud analítica inválida');
  return data;
}

module.exports = {
  tendencias: async (req, res, next) => {
    try {
      const q = req.query.atencion ? `?atencion=${encodeURIComponent(req.query.atencion)}` : '';
      res.json(await llamar('GET', `/tendencias${q}`));
    } catch (e) { next(e); }
  },
  tendenciaDetalle: async (req, res, next) => {
    try {
      // A04: alinear la clasificación con el listado cronológico, sin tocar la
      // serie ni tendencia_detalle (reservadas a feat/historial).
      // CH-02: la ficha muestra la clasificación VIGENTE (la misma del
      // listado). Sin vigente, la persona ya no tiene serie suficiente: 404,
      // nunca una conclusión vieja sin respaldo.
      const detalle = await llamar('GET', `/tendencias/${encodeURIComponent(req.params.cedula)}`);
      const { rows } = await db.query(`SELECT * FROM clasificaciones_tendencia
        WHERE cedula=$1 AND vigente`,[req.params.cedula]);
      if (!rows[0]) throw new AppError(404, 'Sin clasificación vigente para este colaborador');
      // serie_cambio (feat/historial) se recalcula con la fila VIGENTE, la que se
      // muestra: la analítica lo calcula con la última por fecha de generación.
      const n = Number(rows[0].features?.n_periodos);
      res.json({ ...detalle, ...rows[0],
        probabilidad: rows[0].probabilidad == null ? detalle.probabilidad : Number(rows[0].probabilidad),
        serie_cambio: Array.isArray(detalle.serie) && Number.isInteger(n) ? n !== detalle.serie.length : !!detalle.serie_cambio });
    }
    catch (e) { next(e); }
  },
  modelo: async (_req, res, next) => {
    try { res.json(await llamar('GET', '/modelo')); } catch (e) { next(e); }
  },
  pdi: async (req, res, next) => {
    try { res.json(await llamar('GET', `/pdi/${encodeURIComponent(req.params.cedula)}?k=${ia.kDe(req.query.k)}`)); }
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
    try {
      const r = await llamar('POST', '/clasificar');
      await db.query(`INSERT INTO bitacora(usuario,accion,detalle) VALUES ($1,'analisis_recomendaciones',$2)`,
        [req.user.correo,JSON.stringify({...r,pendientes:ia.PENDIENTES})]);
      res.json(r);
    } catch (e) { next(e); }
  },
  corregir: async (req, res, next) => {
    try {
      res.json(await ia.corregir(req.body,req.user.correo));
    } catch (e) { next(e); }
  },
  decidir: async (req,res,next) => {
    try { res.json(await ia.decidir(req.params.id,req.body,req.user.correo)); } catch(e) { next(e); }
  },
  llamar,
  // Mejora C: metas sugeridas para los objetivos de una evaluación en
  // definición. Mismo filtrado que ver la evaluación (evaluador asignado o
  // quien ve todas). El microservicio solo propone; nada se guarda aquí.
  // Búsqueda de cursos en Coursera y Udemy (2026-12-02): devuelve CANDIDATOS
  // verificados; nada entra al catálogo sin pasar por el importador.
  buscarCursos: async (req, res, next) => {
    try {
      const competencias = req.body?.competencias ?? [];
      if (!Array.isArray(competencias) || competencias.length > 10
        || competencias.some((c) => typeof c !== 'string' || !c.trim() || c.length > 120)) {
        throw new AppError(400, 'Competencias: hasta 10 textos de 120 caracteres');
      }
      res.json(await llamar('POST', '/cursos/buscar', { competencias: competencias.map((c) => c.trim()) }));
    } catch (e) { next(e); }
  },
  sugerenciasMeta: async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0 || id > 2147483647) throw new AppError(400, 'Evaluación inválida');
      const ev = await evaluacionesRepo.porId(id);
      if (!ev) throw new AppError(404, 'Evaluación no encontrada');
      if (!puede(req.user, 'evaluaciones.verTodas') && ev.cedula_evaluador_actual !== req.user.cedula) {
        throw new AppError(403, 'Sin acceso a esta evaluación');
      }
      const { objetivos } = await evaluacionesRepo.detalles(id);
      const pedido = (objetivos || []).filter((o) => o.objetivo).map((o) => ({ orden: o.orden, objetivo: o.objetivo,
        meta: o.cumplimiento_meta === null || o.cumplimiento_meta === undefined ? null : Number(o.cumplimiento_meta) }));
      if (!pedido.length) return res.json({ sugerencias: [] });
      // R-09: el evaluador solo ve el historial de las evaluaciones que él hizo.
      const evaluador = puede(req.user, 'evaluaciones.verTodas') ? null : req.user.cedula;
      res.json(await llamar('POST', '/sugerencia-meta', { cedula: ev.cedula, objetivos: pedido, evaluador }));
    } catch (e) { next(e); }
  },
};
