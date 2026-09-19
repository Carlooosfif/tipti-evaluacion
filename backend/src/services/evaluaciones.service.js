// ============================================================================
// services/evaluaciones.service.js — RF-02: edición, cierre y reapertura
// ----------------------------------------------------------------------------
// Ciclo de vida:  en_progreso ──marcar_lista──▶ lista ──reabrir(admin)──▶
//                 reabierta ──marcar_lista──▶ lista ...
// Reglas aplicadas aquí (no en el frontend):
//   * Solo el evaluador asignado (o el admin) edita; solo en estados editables.
//   * Cada guardado parcial RECALCULA los puntajes con el motor y deja delta
//     en bitácora. El guardado es transaccional: o persiste todo, o nada.
//   * marcar_lista exige completitud según las secciones del snapshot.
//   * reabrir es exclusivo del admin y exige motivo (queda en bitácora).
// ============================================================================
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const motor = require('./motor.service');

const EDITABLES = ['en_progreso', 'reabierta'];

async function cargarEvaluacion(client, id, forUpdate = false) {
  const { rows } = await client.query(
    `SELECT * FROM evaluaciones WHERE id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`, [id]);
  if (!rows.length) throw new AppError(404, 'Evaluación no encontrada');
  return rows[0];
}

function exigirAutoridad(user, ev) {
  const esAdmin = user.rol === 'administrador' || user.rol === 'superadministrador';
  // Por CÉDULA: identidad estable del evaluador (ver schema.sql).
  const esSuEvaluador = ev.cedula_evaluador_actual === user.cedula;
  if (!esAdmin && !esSuEvaluador) {
    throw new AppError(403, 'No es el evaluador asignado a esta evaluación');
  }
}

async function leerDetalles(client, id) {
  const [o, c] = await Promise.all([
    client.query(`SELECT * FROM detalle_objetivos WHERE evaluacion_id=$1 ORDER BY orden`, [id]),
    client.query(`SELECT * FROM detalle_competencias WHERE evaluacion_id=$1`, [id]),
  ]);
  return { objetivos: o.rows, competencias: c.rows };
}

async function recalcularYPersistir(client, ev, usuario) {
  const detalles = await leerDetalles(client, ev.id);
  const p = motor.calcular(ev, detalles);
  await client.query(
    `UPDATE evaluaciones
        SET puntaje_objetivos=$2, puntaje_competencias=$3,
            puntaje_final=$4,
            fecha_ultima_edicion=now(), editada_por=$5
      WHERE id=$1`,
    [ev.id, p.puntaje_objetivos, p.puntaje_competencias, p.puntaje_final, usuario]);
  return { ...p, detalles };
}

module.exports = {
  // Guardado parcial (autosave). Payload:
  //   { observaciones?, objetivos?: [...reemplazo completo...],
  //     competencias?: [{competencia, orden_item, puntaje, comentario}] }
  guardarParcial: async (id, payload, user) => {
    return db.tx(async (client) => {
      const ev = await cargarEvaluacion(client, id, true);
      exigirAutoridad(user, ev);
      if (!EDITABLES.includes(ev.estado)) {
        throw new AppError(409,
          `La evaluación está en estado '${ev.estado}' y no admite edición`);
      }

      // Objetivos: semántica de reemplazo (el evaluador define sus KPIs).
      // El evaluador SOLO ingresa metas, sentido, peso y resultado_alcanzado;
      // puntaje y puntaje_ponderado los deriva SIEMPRE el motor (RB-08) — el
      // cliente nunca envía un puntaje.
      if (payload.objetivos) {
        await client.query(
          `DELETE FROM detalle_objetivos WHERE evaluacion_id=$1`, [id]);
        let orden = 0;
        for (const o of payload.objetivos) {
          orden += 1;
          const peso = o.peso_objetivo ?? 100;
          const puntaje = motor.puntajeDesdeResultado({
            resultado_alcanzado: o.resultado_alcanzado ?? null,
            cumplimiento_minimo: o.cumplimiento_minimo ?? null,
            cumplimiento_meta: o.cumplimiento_meta ?? null,
            cumplimiento_supera: o.cumplimiento_supera ?? null,
            sentido: o.sentido || 'directa',
          });
          const puntajePonderado = puntaje !== null ? motor.round2(puntaje * peso / 100) : null;
          await client.query(
            `INSERT INTO detalle_objetivos
               (evaluacion_id, orden, objetivo, palanca, cumplimiento_minimo,
                cumplimiento_meta, cumplimiento_supera, unidad, sentido,
                peso_objetivo, resultado_alcanzado, puntaje, puntaje_ponderado, comentario)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
            [id, orden, o.objetivo, o.palanca || null,
             o.cumplimiento_minimo ?? null, o.cumplimiento_meta ?? null, o.cumplimiento_supera ?? null,
             o.unidad || null, o.sentido || 'directa', peso,
             o.resultado_alcanzado ?? null, puntaje, puntajePonderado, o.comentario || null]);
        }
      }

      if (payload.competencias) {
        for (const c of payload.competencias) {
          await client.query(
            `UPDATE detalle_competencias SET puntaje=$4, comentario=$5
              WHERE evaluacion_id=$1 AND competencia=$2 AND orden_item=$3`,
            [id, c.competencia, c.orden_item, c.puntaje ?? null, c.comentario || null]);
        }
      }

      if (payload.observaciones !== undefined) {
        await client.query(
          `UPDATE evaluaciones SET observaciones=$2 WHERE id=$1`,
          [id, payload.observaciones]);
      }

      const { detalles, ...puntajes } = await recalcularYPersistir(client, ev, user.correo);
      await client.query(
        `INSERT INTO bitacora (evaluacion_id, usuario, accion, detalle)
         VALUES ($1,$2,'editar',$3)`,
        [id, user.correo, JSON.stringify({
          secciones: Object.keys(payload), puntajes })]);
      // Se devuelven los objetivos recalculados (puntaje/puntaje_ponderado)
      // para que la tabla del evaluador se refresque sin recargar la página.
      return { id, estado: ev.estado, ...puntajes, objetivos: detalles.objetivos };
    });
  },

  // Cierre RF-02: valida completitud, congela y notifica al administrador
  marcarLista: async (id, user) => {
    return db.tx(async (client) => {
      const ev = await cargarEvaluacion(client, id, true);
      exigirAutoridad(user, ev);
      if (!EDITABLES.includes(ev.estado)) {
        throw new AppError(409, `La evaluación ya está en estado '${ev.estado}'`);
      }

      const d = await leerDetalles(client, ev.id);
      const faltantes = [];
      if (ev.usa_objetivos) {
        if (!d.objetivos.length) faltantes.push('sin objetivos registrados');
        if (d.objetivos.some((o) => o.puntaje === null))
          faltantes.push('objetivos sin resultado alcanzado (o con metas incompletas)');
        const sumaPeso = d.objetivos.reduce((a, o) => a + Number(o.peso_objetivo), 0);
        if (d.objetivos.length && Math.abs(sumaPeso - 100) > 0.5)
          faltantes.push(`el peso de los objetivos suma ${sumaPeso}% (debe sumar 100%)`);
      }
      if (ev.usa_competencias && (!d.competencias.length || d.competencias.some((c) => c.puntaje === null)))
        faltantes.push(!d.competencias.length
          ? 'la sección de competencias está habilitada pero el formato no tiene catálogo definido'
          : 'ítems de competencias sin calificar');
      if (faltantes.length) {
        throw new AppError(422, 'La evaluación no está completa', faltantes);
      }

      const { detalles: _detalles, ...puntajes } = await recalcularYPersistir(client, ev, user.correo);
      await client.query(
        `UPDATE evaluaciones
            SET estado='lista', fecha_lista=now(), marcada_lista_por=$2
          WHERE id=$1`, [id, user.correo]);
      await client.query(
        `INSERT INTO bitacora (evaluacion_id, usuario, accion, detalle)
         VALUES ($1,$2,'marcar_lista',$3),
                ($1,'sistema','notificar_admin',$4)`,
        [id, user.correo, JSON.stringify(puntajes),
         JSON.stringify({ evento: 'evaluacion_lista', colaborador: ev.nombre_colaborador })]);
      return { id, estado: 'lista', ...puntajes };
    });
  },

  // Reapertura RF-02: exclusiva del administrador (y superadministrador), con motivo obligatorio
  reabrir: async (id, motivo, user) => {
    if (user.rol !== 'administrador' && user.rol !== 'superadministrador') {
      throw new AppError(403, 'Solo el administrador puede reabrir evaluaciones');
    }
    if (!motivo || !motivo.trim()) {
      throw new AppError(400, 'El motivo de reapertura es obligatorio');
    }
    return db.tx(async (client) => {
      const ev = await cargarEvaluacion(client, id, true);
      if (ev.estado !== 'lista') {
        throw new AppError(409, 'Solo se reabren evaluaciones en estado lista');
      }
      await client.query(
        `UPDATE evaluaciones SET estado='reabierta' WHERE id=$1`, [id]);
      await client.query(
        `INSERT INTO bitacora (evaluacion_id, usuario, accion, detalle)
         VALUES ($1,$2,'reabrir',$3)`,
        [id, user.correo, JSON.stringify({ motivo })]);
      return { id, estado: 'reabierta' };
    });
  },
};
