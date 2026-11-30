const db = require('../config/db');
const { AppError } = require('../middleware/error');
const { atencion } = require('../utils/atencion.util');
const ETIQUETAS = ['mejora_sostenida', 'estable', 'declive', 'volatil'];
const PENDIENTES = ['cola durable', 'pesos/metas editables', 'Ollama', 'huellas exhaustivas',
  'token de confirmacion temporal'];  // A06 resuelto el 2026-11-30 (combinar_correcciones)
function motivoDe(body) {
  const motivo = typeof body?.motivo === 'string' ? body.motivo.trim() : '';
  // Se cuenta en puntos de código, como char_length() en el CHECK de la base:
  // con .length un emoji vale 2 y diez emojis pasaban aquí y daban 500 allí.
  const largo = [...motivo].length;
  if (largo < 20 || largo > 1000) throw new AppError(400, 'El motivo debe tener entre 20 y 1000 caracteres');
  return motivo;
}
function kDe(value = '3') {
  if (!/^(?:[1-9]|10)$/.test(String(value))) throw new AppError(400, 'k debe ser entero entre 1 y 10');
  return Number(value);
}
async function corregir(body, usuario) {
  const motivo = motivoDe(body);
  if (!ETIQUETAS.includes(body.etiqueta) || !Number.isInteger(body.id) || !body.generado_en) {
    throw new AppError(400, 'Selecciona una clasificación y etiqueta válidas');
  }
  return db.tx(async c => {
    await c.query('SELECT pg_advisory_xact_lock(9031110)');
    const { rows } = await c.query('SELECT * FROM clasificaciones_tendencia WHERE id=$1 FOR UPDATE', [body.id]);
    const r = rows[0];
    if (!r) throw new AppError(404, 'Clasificación inexistente');
    // CH-02: solo se corrige lo que se muestra. Una fila no vigente es historial.
    if (!r.vigente) throw new AppError(409, 'La clasificación ya no está vigente: vuelve a abrirla');
    const anterior = r.etiqueta_corregida || r.etiqueta_modelo;
    if (new Date(r.generado_en).toISOString() !== body.generado_en || (r.etiqueta_corregida || null) !== (body.etiqueta_anterior || null)) {
      throw new AppError(409, 'La clasificación cambió: vuelve a abrirla');
    }
    if (anterior === body.etiqueta) return { ok: true, sin_cambios: true };
    const a = atencion(body.etiqueta, r.features);
    await c.query(`UPDATE clasificaciones_tendencia SET etiqueta_corregida=$2,corregido_por=$3,
      corregido_en=now(),motivo_correccion=$4,atencion=$5,razon_atencion=$6 WHERE id=$1`,
    [r.id, body.etiqueta, usuario, motivo, a.atencion, a.razon]);
    // R-07: se guarda el vector que se vio; el análisis siguiente reescribe el de la fila.
    await c.query(`INSERT INTO ia_correcciones(clasificacion_id,anterior,etiqueta,motivo,usuario,features)
      VALUES ($1,$2,$3,$4,$5,$6)`, [r.id, anterior, body.etiqueta, motivo, usuario, r.features ? JSON.stringify(r.features) : null]);
    await c.query(`INSERT INTO bitacora(usuario,accion,detalle) VALUES ($1,'corregir_clasificacion',$2)`,
      [usuario, JSON.stringify({ id:r.id, anterior, etiqueta:body.etiqueta, motivo, pendientes:PENDIENTES })]);
    return { ok:true };
  });
}
async function decidir(id, body, usuario) {
  const motivo = motivoDe(body);
  // id dentro de INTEGER: fuera de rango PostgreSQL respondía 500 (como CH-03).
  if (!/^[1-9]\d{0,9}$/.test(String(id)) || Number(id) > 2147483647
    || !['aprobado','descartado'].includes(body.decision) || !Number.isInteger(body.revision)) {
    throw new AppError(400, 'Decisión o revisión inválida');
  }
  return db.tx(async c => {
    // Un único bloqueo de decisiones evita duplicados entre corridas/persona/curso.
    await c.query('SELECT pg_advisory_xact_lock(9031111)');
    const r = (await c.query('SELECT * FROM ia_recomendaciones WHERE id=$1', [id])).rows[0];
    if (!r) throw new AppError(404, 'Recomendación inexistente');
    const anterior = (await c.query('SELECT * FROM ia_decisiones WHERE recomendacion_id=$1 ORDER BY id DESC LIMIT 1', [id])).rows[0];
    if (anterior && anterior.decision === body.decision && anterior.motivo === motivo) return { ok:true, sin_cambios:true };
    if ((anterior?.id || 0) !== body.revision) throw new AppError(409, 'La decisión cambió: actualiza el plan');
    const existente = (await c.query('SELECT * FROM ia_plan WHERE cedula=$1 AND curso_id=$2', [r.cedula,r.curso_id])).rows[0];
    if (body.decision === 'aprobado' && existente && existente.decision_id !== anterior?.id) {
      throw new AppError(409, 'El curso ya está aprobado en otro análisis');
    }
    const d = (await c.query(`INSERT INTO ia_decisiones(recomendacion_id,decision,motivo,usuario)
      VALUES ($1,$2,$3,$4) RETURNING id`, [id,body.decision,motivo,usuario])).rows[0];
    if (body.decision === 'aprobado') await c.query(`INSERT INTO ia_plan(cedula,curso_id,decision_id)
      VALUES ($1,$2,$3) ON CONFLICT(cedula,curso_id) DO UPDATE SET decision_id=EXCLUDED.decision_id`, [r.cedula,r.curso_id,d.id]);
    else if (existente && existente.decision_id === anterior?.id) {
      await c.query('DELETE FROM ia_plan WHERE cedula=$1 AND curso_id=$2', [r.cedula,r.curso_id]);
    }
    await c.query(`INSERT INTO bitacora(usuario,accion,detalle) VALUES ($1,'decidir_curso',$2)`,
      [usuario,JSON.stringify({recomendacion_id:r.id, anterior:anterior?.decision || 'pendiente',
        decision:body.decision,motivo,decision_id:d.id})]);
    return {ok:true,revision:d.id};
  });
}
module.exports = { corregir, decidir, motivoDe, kDe, PENDIENTES };
