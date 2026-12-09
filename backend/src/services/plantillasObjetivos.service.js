// ============================================================================
// plantillasObjetivos.service.js — Objetivos por cargo y nivel (2026-12-02)
// ----------------------------------------------------------------------------
// Dentro del EQUIPO de un evaluador (2026-12-09: el jefe define, no RRHH),
// quienes comparten cargo y nivel (y área, si la plantilla la indica) se evalúan
// con los MISMOS objetivos. El evaluador define la plantilla una vez; al
// activar un período, cada evaluación nueva copia la de su cargo y nivel
// (snapshot, como el catálogo de competencias): editar la plantilla después no
// cambia evaluaciones ya creadas, salvo que el administrador la APLIQUE a las
// que siguen en definición sin confirmar.
//
// Búsqueda de la plantilla de una persona: la de SU evaluador actual, y entre
// ellas la de su área antes que la general (área NULL). Comparación sin mayúsculas ni espacios de los extremos, igual que
// el índice único de la base.
// ============================================================================
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const validacion = require('../utils/evaluacionValidacion.util');
const { calcularUmbrales } = require('../utils/umbrales.util');
const empresaRepo = require('../repositories/empresa.repo');

const texto = (v, max, campo, obligatorio = true) => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (!t) {
    if (obligatorio) throw new AppError(400, `El ${campo} es obligatorio`);
    return null;
  }
  if (t.length > max) throw new AppError(400, `El ${campo} admite hasta ${max} caracteres`);
  return t;
};

// Valida una plantilla completa: la misma regla de cada objetivo que el
// formulario (lote 1) y, además, meta obligatoria y pesos que suman 100.
function validarPlantilla(body, pcts) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError(400, 'Datos de plantilla inválidos');
  const cargo = texto(body.cargo, 120, 'cargo');
  const nivel = texto(body.nivel, 60, 'nivel');
  const area = texto(body.area, 80, 'área', false);
  if (!Array.isArray(body.objetivos) || !body.objetivos.length) {
    throw new AppError(400, 'La plantilla necesita al menos un objetivo');
  }
  if (body.objetivos.length > 20) throw new AppError(400, 'La plantilla admite hasta 20 objetivos');
  const objetivos = body.objetivos.map((o, i) => {
    const { resultado_alcanzado: _r, comentario: _c, puntaje: _p, puntaje_ponderado: _pp, id: _id, ...def } = o || {};
    const n = validacion.objetivo({ umbrales_modo: 'auto', ...def }, false, i + 1);
    if (n.cumplimiento_meta === null) {
      throw new AppError(400, `Objetivo ${i + 1}, campo cumplimiento_meta: la meta es obligatoria en una plantilla`,
        { objetivo: i + 1, campo: 'cumplimiento_meta' });
    }
    if (n.umbrales_modo === 'auto') {
      const r = calcularUmbrales(n.cumplimiento_meta, n.sentido, pcts);
      if (r.manual) {
        throw new AppError(400, `Objetivo ${i + 1}, campo cumplimiento_meta: ${r.mensaje}`,
          { objetivo: i + 1, campo: 'cumplimiento_meta', motivo: r.manual });
      }
      return { ...n, cumplimiento_minimo: null, cumplimiento_supera: null };
    }
    if (n.cumplimiento_minimo === null || n.cumplimiento_supera === null) {
      throw new AppError(400, `Objetivo ${i + 1}: en modo manual, el mínimo y el supera son obligatorios`,
        { objetivo: i + 1, campo: 'cumplimiento_minimo' });
    }
    return n;
  });
  if (!validacion.pesos(objetivos, true)) throw new AppError(400, 'Los pesos de la plantilla deben sumar exactamente 100%');
  return { cargo, nivel, area, objetivos };
}

// Personas del equipo del evaluador: las que tienen su correo como evaluador.
const DEL_EQUIPO = `c.activo_app AND NOT c.no_sujeto_evaluacion
  AND lower(btrim(c.correo_evaluador)) = lower(btrim($1))`;

async function pcts(ejecutor = db) {
  const e = await empresaRepo.obtener(ejecutor);
  return { pctMinimo: Number(e?.pct_minimo_meta ?? 80), pctSupera: Number(e?.pct_supera_meta ?? 120) };
}

async function itemsDe(ejecutor, ids) {
  if (!ids.length) return new Map();
  const { rows } = await ejecutor.query(
    `SELECT plantilla_id, orden, objetivo, palanca, unidad, sentido::text AS sentido,
            cumplimiento_minimo, cumplimiento_meta, cumplimiento_supera, peso_objetivo, umbrales_modo
       FROM plantilla_objetivos_items WHERE plantilla_id = ANY($1::int[]) ORDER BY plantilla_id, orden`, [ids]);
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.plantilla_id)) m.set(r.plantilla_id, []);
    m.get(r.plantilla_id).push(r);
  }
  return m;
}

// Copia los objetivos de la plantilla a cada evaluación nueva que la tenga.
// Devuelve el conjunto de ids de evaluación cubiertos (los demás siguen con la
// precarga desde su evaluación anterior). Con el client de la transacción.
async function aplicarAEvaluaciones(client, ids, { soloPlantilla = null } = {}) {
  if (!ids.length) return { cubiertas: new Set(), objetivos: 0 };
  const { rows: asignacion } = await client.query(
    `SELECT e.id AS evaluacion_id, e.pct_minimo_meta, e.pct_supera_meta, pl.id AS plantilla_id
       FROM evaluaciones e
       JOIN LATERAL (
         SELECT p.id FROM plantillas_objetivos p
          WHERE p.activa AND p.cedula_evaluador = e.cedula_evaluador_actual
            AND lower(btrim(p.cargo)) = lower(btrim(e.cargo))
            AND lower(btrim(p.nivel)) = lower(btrim(e.nivel))
            AND (p.area IS NULL OR lower(btrim(p.area)) = lower(btrim(coalesce(e.area, ''))))
          ORDER BY (p.area IS NULL), p.id
          LIMIT 1) pl ON TRUE
      WHERE e.id = ANY($1::bigint[]) AND e.usa_objetivos
        AND ($2::int IS NULL OR pl.id = $2)`, [ids, soloPlantilla]);
  const items = await itemsDe(client, [...new Set(asignacion.map((a) => a.plantilla_id))]);
  const cubiertas = new Set();
  let objetivos = 0;
  for (const a of asignacion) {
    const lista = items.get(a.plantilla_id) || [];
    if (!lista.length) continue;
    await client.query('DELETE FROM detalle_objetivos WHERE evaluacion_id = $1', [a.evaluacion_id]);
    for (const o of lista) {
      let { umbrales_modo: modo, cumplimiento_minimo: minimo, cumplimiento_supera: supera } = o;
      if (modo === 'auto') {
        // Con los porcentajes GUARDADOS en la evaluación, como guardarObjetivos.
        const r = calcularUmbrales(Number(o.cumplimiento_meta), o.sentido,
          { pctMinimo: Number(a.pct_minimo_meta), pctSupera: Number(a.pct_supera_meta) });
        if (r.manual) { modo = 'manual'; minimo = null; supera = null; } else { minimo = r.minimo; supera = r.supera; }
      }
      await client.query(
        `INSERT INTO detalle_objetivos
           (evaluacion_id, orden, objetivo, palanca, unidad, sentido,
            cumplimiento_minimo, cumplimiento_meta, cumplimiento_supera, peso_objetivo, umbrales_modo)
         VALUES ($1,$2,$3,$4,$5,$6::sentido_objetivo,$7,$8,$9,$10,$11)`,
        [a.evaluacion_id, o.orden, o.objetivo, o.palanca, o.unidad, o.sentido,
         minimo, o.cumplimiento_meta, supera, o.peso_objetivo, modo]);
      objetivos += 1;
    }
    await client.query(
      'UPDATE evaluaciones SET plantilla_objetivos_id = $2, objetivos_precargados = FALSE WHERE id = $1',
      [a.evaluacion_id, a.plantilla_id]);
    cubiertas.add(a.evaluacion_id);
  }
  return { cubiertas, objetivos };
}

module.exports = {
  validarPlantilla,
  aplicarAEvaluaciones,

  // Plantillas DEL EVALUADOR con sus objetivos y cuántas personas de su equipo cubre cada una.
  listar: async (user) => {
    const { rows } = await db.query(
      `SELECT p.id, p.cargo, p.nivel, p.area, p.activa, p.actualizada_por, p.actualizada_en,
              (SELECT count(*)::int FROM colaboradores c
                WHERE ${DEL_EQUIPO}
                  AND lower(btrim(c.cargo)) = lower(btrim(p.cargo))
                  AND lower(btrim(c.nivel)) = lower(btrim(p.nivel))
                  AND (p.area IS NULL OR lower(btrim(c.area)) = lower(btrim(p.area)))) AS personas
         FROM plantillas_objetivos p WHERE p.cedula_evaluador = $2
        ORDER BY lower(p.cargo), lower(p.nivel), p.area NULLS FIRST`, [user.correo, user.cedula]);
    const items = await itemsDe(db, rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, objetivos: items.get(r.id) || [] }));
  },

  // Cargos, niveles y áreas de SU EQUIPO, con cuántas personas tiene cada
  // combinación y si ya tiene plantilla: la pantalla los ofrece como opciones.
  opciones: async (user) => {
    const { rows } = await db.query(
      `SELECT c.cargo, c.nivel, c.area, count(*)::int AS personas,
              EXISTS (SELECT 1 FROM plantillas_objetivos p
                       WHERE p.cedula_evaluador = $2 AND p.activa
                         AND lower(btrim(p.cargo)) = lower(btrim(c.cargo))
                         AND lower(btrim(p.nivel)) = lower(btrim(c.nivel))) AS con_plantilla
         FROM colaboradores c
        WHERE ${DEL_EQUIPO} AND c.cargo IS NOT NULL AND c.nivel IS NOT NULL
        GROUP BY c.cargo, c.nivel, c.area
        ORDER BY lower(c.cargo), lower(c.nivel), c.area NULLS FIRST`, [user.correo, user.cedula]);
    return rows;
  },

  // Crea o reemplaza la plantilla de un cargo + nivel (+ área) del equipo del
  // evaluador. Solo para cargos y niveles que hay en su equipo.
  guardar: async (body, user) => {
    const usuario = user.correo;
    const datos = validarPlantilla(body, await pcts());
    return db.tx(async (client) => {
      const { rows: equipo } = await client.query(
        `SELECT 1 FROM colaboradores c WHERE ${DEL_EQUIPO}
            AND lower(btrim(c.cargo)) = lower(btrim($2)) AND lower(btrim(c.nivel)) = lower(btrim($3)) LIMIT 1`,
        [user.correo, datos.cargo, datos.nivel]);
      if (!equipo.length) throw new AppError(400, 'En tu equipo no hay personas con ese cargo y nivel');
      const { rows } = await client.query(
        `SELECT p.id FROM plantillas_objetivos p
          WHERE p.cedula_evaluador = $4
            AND lower(btrim(p.cargo)) = lower(btrim($1)) AND lower(btrim(p.nivel)) = lower(btrim($2))
            AND lower(btrim(coalesce(p.area, ''))) = lower(btrim(coalesce($3, '')))
          FOR UPDATE`, [datos.cargo, datos.nivel, datos.area, user.cedula]);
      let id = rows[0]?.id;
      if (id) {
        await client.query(
          `UPDATE plantillas_objetivos SET cargo=$2, nivel=$3, area=$4, activa=TRUE,
                  actualizada_por=$5, actualizada_en=now() WHERE id=$1`,
          [id, datos.cargo, datos.nivel, datos.area, usuario]);
        await client.query('DELETE FROM plantilla_objetivos_items WHERE plantilla_id=$1', [id]);
      } else {
        id = (await client.query(
          `INSERT INTO plantillas_objetivos (cedula_evaluador, cargo, nivel, area, actualizada_por)
           VALUES ($1,$2,$3,$4,$5) RETURNING id`, [user.cedula, datos.cargo, datos.nivel, datos.area, usuario])).rows[0].id;
      }
      let orden = 0;
      for (const o of datos.objetivos) {
        orden += 1;
        await client.query(
          `INSERT INTO plantilla_objetivos_items
             (plantilla_id, orden, objetivo, palanca, unidad, sentido,
              cumplimiento_minimo, cumplimiento_meta, cumplimiento_supera, peso_objetivo, umbrales_modo)
           VALUES ($1,$2,$3,$4,$5,$6::sentido_objetivo,$7,$8,$9,$10,$11)`,
          [id, orden, o.objetivo, o.palanca || null, o.unidad || null, o.sentido,
           o.cumplimiento_minimo, o.cumplimiento_meta, o.cumplimiento_supera, o.peso_objetivo, o.umbrales_modo]);
      }
      await client.query(
        `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'guardar_plantilla_objetivos',$2)`,
        [usuario, JSON.stringify({ id, cargo: datos.cargo, nivel: datos.nivel, area: datos.area,
          objetivos: datos.objetivos.map((o) => ({ objetivo: o.objetivo, sentido: o.sentido,
            meta: o.cumplimiento_meta, peso: o.peso_objetivo })) })]);
      return { id };
    });
  },

  // Activar o desactivar: una plantilla inactiva no se usa en activaciones nuevas.
  cambiarEstado: async (id, activa, user) => {
    const usuario = user.correo;
    if (!Number.isInteger(id) || id <= 0 || id > 2147483647) throw new AppError(400, 'Plantilla inválida');
    if (typeof activa !== 'boolean') throw new AppError(400, 'Indica si la plantilla queda activa');
    return db.tx(async (client) => {
      const { rowCount } = await client.query(
        `UPDATE plantillas_objetivos SET activa=$2, actualizada_por=$3, actualizada_en=now()
          WHERE id=$1 AND cedula_evaluador=$4`, [id, activa, usuario, user.cedula]);
      if (!rowCount) throw new AppError(404, 'Plantilla inexistente');
      await client.query(
        `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'estado_plantilla_objetivos',$2)`,
        [usuario, JSON.stringify({ id, activa })]);
      return { id, activa };
    });
  },

  // Aplica la plantilla a las evaluaciones DEL EVALUADOR de su cargo y nivel que siguen en
  // DEFINICIÓN de objetivos y sin confirmar (las confirmadas no se tocan: su
  // definición ya está bloqueada). Útil si la plantilla se crea con el período
  // ya activo.
  aplicar: async (id, user) => {
    const usuario = user.correo;
    if (!Number.isInteger(id) || id <= 0 || id > 2147483647) throw new AppError(400, 'Plantilla inválida');
    return db.tx(async (client) => {
      const p = (await client.query('SELECT * FROM plantillas_objetivos WHERE id=$1 AND cedula_evaluador=$2 FOR UPDATE',
        [id, user.cedula])).rows[0];
      if (!p) throw new AppError(404, 'Plantilla inexistente');
      if (!p.activa) throw new AppError(409, 'La plantilla está inactiva');
      const { rows } = await client.query(
        `SELECT e.id FROM evaluaciones e JOIN config_periodo cp ON cp.id = e.periodo_id
          WHERE cp.estado = 'activo' AND cp.fase = 'definicion_objetivos'
            AND e.estado IN ('en_progreso', 'reabierta') AND e.objetivos_confirmados_en IS NULL
            AND e.usa_objetivos AND e.cedula_evaluador_actual = $3
            AND lower(btrim(e.cargo)) = lower(btrim($1)) AND lower(btrim(e.nivel)) = lower(btrim($2))
          FOR UPDATE OF e`, [p.cargo, p.nivel, user.cedula]);
      const { cubiertas, objetivos } = await aplicarAEvaluaciones(client, rows.map((r) => r.id), { soloPlantilla: id });
      await client.query(
        `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'aplicar_plantilla_objetivos',$2)`,
        [usuario, JSON.stringify({ id, evaluaciones: [...cubiertas], objetivos })]);
      return { id, evaluaciones: cubiertas.size, objetivos };
    });
  },
};
