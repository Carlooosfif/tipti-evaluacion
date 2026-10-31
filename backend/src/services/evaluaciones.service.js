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
//
// CORRECCIÓN POSTERIOR AL CIERRE (H8). Un resultado ya cerrado SÍ se puede
// corregir —un reclamo formal legítimo no puede quedarse sin salida, el mismo
// criterio con el que se resolvió la reapertura de período— pero nunca en
// silencio. Lo que decide si una edición es una corrección NO es el estado
// actual del período, sino el SELLO que la evaluación recibió al cerrarse
// (`cerrada_en`, ver schema.sql). Mirar `config_periodo.estado` sería un
// control que el propio administrador puede apagar: reabrir el período, editar
// sin marca y volver a cerrar. El sello no se puede apagar, así que los dos
// caminos hacia una reescritura quedan marcados igual.
// ============================================================================
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const motor = require('./motor.service');
const { puede, rolesCon } = require('../config/permisos');
const outboxRepo = require('../repositories/outbox.repo');
const { etiquetaDesdeSnapshot } = require('../utils/periodo.util');
const { PERMISO_POR_TIPO, plantillas } = require('../utils/notificaciones.util');
const { APP_URL_PUBLICA } = require('../config/env');

const validacion = require('../utils/evaluacionValidacion.util');
const { calcularUmbrales } = require('../utils/umbrales.util');
async function transaccion(trabajo) {
  try { return await db.tx(trabajo); }
  catch (error) {
    if (['40P01', '55P03'].includes(error.code)) throw new AppError(409, 'Hay otra operación en curso; intenta de nuevo');
    throw error;
  }
}
const EDITABLES = ['en_progreso', 'reabierta'];

// Una evaluación fue cerrada como resultado oficial si lleva el sello.
const estaCerrada = (ev) => ev.cerrada_en !== null && ev.cerrada_en !== undefined;

async function cargarEvaluacion(client, id, paraActualizar = false, bloquearColaboradores = false) {
  if (paraActualizar) {
    const { rows: vinculo } = await client.query('SELECT periodo_id FROM evaluaciones WHERE id=$1', [id]);
    if (!vinculo.length) throw new AppError(404, 'Evaluación no encontrada');
    const { rows: periodos } = await client.query('SELECT estado FROM config_periodo WHERE id=$1 FOR SHARE', [vinculo[0].periodo_id]);
    // La outbox referencia colaboradores: tomar su bloqueo antes de la evaluación.
    if (bloquearColaboradores) await client.query('LOCK TABLE public.colaboradores IN ROW SHARE MODE');
    const { rows: bloqueadas } = await client.query('SELECT * FROM evaluaciones WHERE id=$1 FOR UPDATE', [id]);
    if (!bloqueadas.length || bloqueadas[0].periodo_id !== vinculo[0].periodo_id) throw new AppError(409, 'La evaluación cambió de período');
    return { ...bloqueadas[0], periodo_estado: periodos[0]?.estado };
  }
  const { rows } = await client.query(
    `SELECT * FROM evaluaciones WHERE id = $1 ${paraActualizar ? 'FOR UPDATE' : ''}`, [id]);
  if (!rows.length) throw new AppError(404, 'Evaluación no encontrada');
  return rows[0];
}

function exigirAutoridad(user, ev) {
  // Capacidad, no nombre de rol (config/permisos.js). Antes era
  // `rol === 'administrador' || rol === 'superadministrador'` escrito aquí.
  const puedeCualquiera = puede(user, 'evaluaciones.editarCualquiera');
  // Por CÉDULA: identidad estable del evaluador (ver schema.sql).
  const esSuEvaluador = ev.cedula_evaluador_actual === user.cedula;
  if (!puedeCualquiera && !esSuEvaluador) {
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
  for (const original of detalles.objetivos) {
    const o = validacion.objetivo(original, true, original.orden);
    Object.assign(original, o, { puntaje: motor.puntajeDesdeResultado(o) });
    original.puntaje_ponderado = original.puntaje === null ? null : validacion.decimal(original.puntaje * o.peso_objetivo / 100, 4);
    await client.query('UPDATE detalle_objetivos SET puntaje=$2, puntaje_ponderado=$3 WHERE evaluacion_id=$1 AND orden=$4', [ev.id, original.puntaje, original.puntaje_ponderado, original.orden]);
  }
  validacion.pesos(detalles.objetivos);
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

// M-15 — aviso de "evaluación lista" a quien puede reabrirla, ENCOLADO en la
// transacción de marcarLista: si el cierre se revierte, no hay aviso. Los
// destinatarios salen del RBAC con el MISMO permiso que el consumidor
// revalida al enviar (utils/notificaciones.util.js::PERMISO_POR_TIPO), y se
// excluye a quien la marcó, por cédula (un admin no necesita que le avisen de
// lo que acaba de hacer). La clave incluye fecha_lista: un reintento no
// duplica, pero reabrir y volver a marcar lista sí vuelve a avisar.
// H3: el aviso ya no lleva el puntaje ni el correo del autor; nombre y enlace.
async function notificarLista(client, ev, fechaLista, autor) {
  const { rows: destinatarios } = await client.query(
    `SELECT cedula, correo FROM colaboradores
      WHERE activo_app AND rol::text = ANY($1::text[]) AND cedula IS DISTINCT FROM $2
      ORDER BY cedula`,
    [rolesCon(PERMISO_POR_TIPO.evaluacion_lista), autor?.cedula ?? null]);
  if (!destinatarios.length) return 0;
  // El pasado se describe con el snapshot del período (CLAUDE.md).
  const { rows: p } = await client.query(
    `SELECT anio, numero_periodo, frecuencia FROM config_periodo WHERE id=$1`, [ev.periodo_id]);
  const etiqueta = etiquetaDesdeSnapshot(p[0] || ev);
  const marca = new Date(fechaLista || Date.now()).toISOString();
  const { asunto, cuerpo } = plantillas.evaluacionLista(
    { nombre: ev.nombre_colaborador, etiqueta, url: APP_URL_PUBLICA });
  let encoladas = 0;
  for (const d of destinatarios) {
    const ok = await outboxRepo.encolar(client, {
      clave: `lista:${ev.id}:${d.cedula}:${marca}`,
      tipo: 'evaluacion_lista',
      cedula: d.cedula,
      contexto: { evaluacion_id: ev.id },
      para: d.correo,
      asunto,
      cuerpo,
    });
    if (ok) encoladas += 1;
  }
  return encoladas;
}

// Marca la evaluación como corregida tras su cierre y deja en bitácora el
// puntaje ANTERIOR y el NUEVO — no solo el hecho de que hubo corrección: sin
// los dos números, saber que algo cambió no dice si cambió de 4.9 a 4.8 o de
// 2.1 a 4.9. La marca es persistente en la fila (la ve el PDF y el consolidado
// sin consultar la bitácora); la bitácora conserva la secuencia completa.
async function registrarCorreccion(client, ev, puntajesNuevos, usuario) {
  const { rows } = await client.query(
    `UPDATE evaluaciones
        SET corregida_tras_cierre = TRUE,
            correcciones = correcciones + 1,
            ultima_correccion_en = now(),
            ultima_correccion_por = $2
      WHERE id = $1
      RETURNING correcciones, ultima_correccion_motivo`, [ev.id, usuario]);
  const { correcciones, ultima_correccion_motivo: motivo } = rows[0];
  const anterior = ev.puntaje_final === null ? null : Number(ev.puntaje_final);
  const nuevo = puntajesNuevos.puntaje_final === null ? null : Number(puntajesNuevos.puntaje_final);
  await client.query(
    `INSERT INTO bitacora (evaluacion_id, usuario, accion, detalle)
     VALUES ($1,$2,'corregir_tras_cierre',$3)`,
    [ev.id, usuario, JSON.stringify({
      motivo,
      correccion_numero: correcciones,
      cerrada_en: ev.cerrada_en,
      // El oficial congelado al cierre: el ancla que no se mueve por muchas
      // correcciones que haya. `puntaje_anterior` es el de ESTA edición.
      puntaje_al_cierre: ev.puntaje_al_cierre === null ? null : Number(ev.puntaje_al_cierre),
      puntaje_anterior: anterior,
      puntaje_nuevo: nuevo,
      vario: anterior !== nuevo,
    })]);
  return { correcciones, motivo, puntaje_anterior: anterior };
}

module.exports = {
  // Guardado parcial (autosave). Payload:
  //   { observaciones?, objetivos?: [...reemplazo completo...],
  //     competencias?: [{competencia, orden_item, puntaje, comentario}] }
  guardarParcial: async (id, payload, user) => {
    payload = validacion.validarParcial(payload);
    return transaccion(async (client) => {
      const ev = await cargarEvaluacion(client, id, true);
      exigirAutoridad(user, ev);
      if (!estaCerrada(ev) && ev.periodo_estado === 'cerrado') throw new AppError(409, 'El período está cerrado; pide al administrador que lo reabra para completar esta evaluación');
      if (!EDITABLES.includes(ev.estado)) {
        throw new AppError(409,
          `La evaluación está en estado '${ev.estado}' y no admite edición`);
      }

      // Objetivos: semántica de reemplazo (el evaluador define sus KPIs).
      // El evaluador SOLO ingresa metas, sentido, peso y resultado_alcanzado;
      // puntaje y puntaje_ponderado los deriva SIEMPRE el motor (RB-08) — el
      // cliente nunca envía un puntaje.
      if (payload.objetivos) {
        // Umbrales automáticos (2026-10-30): el mínimo y el supera salen de la
        // meta con los porcentajes GUARDADOS en la evaluación, no con los
        // vigentes. Con una meta que no admite cálculo (0 o negativa, colapso,
        // fuera de rango), 400: el evaluador tiene que definirlos a mano.
        const pcts = { pctMinimo: Number(ev.pct_minimo_meta), pctSupera: Number(ev.pct_supera_meta) };
        payload.objetivos = payload.objetivos.map((o, i) => {
          if (o.umbrales_modo !== 'auto') return o;
          const r = calcularUmbrales(o.cumplimiento_meta, o.sentido, pcts);
          if (r.manual) {
            throw new AppError(400, `Objetivo ${i + 1}, campo cumplimiento_meta: ${r.mensaje}`,
              { objetivo: i + 1, campo: 'cumplimiento_meta', motivo: r.manual });
          }
          return { ...o, cumplimiento_minimo: r.minimo, cumplimiento_supera: r.supera };
        });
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
          const puntajePonderado = puntaje !== null ? validacion.decimal(puntaje * peso / 100, 4) : null;
          await client.query(
            `INSERT INTO detalle_objetivos
               (evaluacion_id, orden, objetivo, palanca, cumplimiento_minimo,
                cumplimiento_meta, cumplimiento_supera, unidad, sentido,
                peso_objetivo, resultado_alcanzado, puntaje, puntaje_ponderado, comentario, umbrales_modo)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
            [id, orden, o.objetivo, o.palanca || null,
             o.cumplimiento_minimo ?? null, o.cumplimiento_meta ?? null, o.cumplimiento_supera ?? null,
             o.unidad || null, o.sentido || 'directa', peso,
             o.resultado_alcanzado ?? null, puntaje, puntajePonderado, o.comentario || null,
             o.umbrales_modo || 'manual']);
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

      // H8: si la evaluación ya había sido cerrada como resultado oficial, esta
      // edición es una corrección posterior al cierre y queda marcada. Da igual
      // cómo se llegó hasta aquí (con el período cerrado o tras reabrirlo): lo
      // que manda es el sello, no el estado del período.
      let correccion = null;
      if (estaCerrada(ev)) {
        correccion = await registrarCorreccion(client, ev, puntajes, user.correo);
      }

      // Se devuelven los objetivos recalculados (puntaje/puntaje_ponderado)
      // para que la tabla del evaluador se refresque sin recargar la página.
      return { id, estado: ev.estado, ...puntajes, objetivos: detalles.objetivos,
               ...(correccion ? { corregida_tras_cierre: true, ...correccion } : {}) };
    });
  },

  // Cierre RF-02: valida completitud, congela y notifica al administrador
  marcarLista: async (id, user) => {
    return transaccion(async (client) => {
      const ev = await cargarEvaluacion(client, id, true, true);
      exigirAutoridad(user, ev);
      if (!estaCerrada(ev) && ev.periodo_estado === 'cerrado') throw new AppError(409, 'El período está cerrado; pide al administrador que lo reabra para completar esta evaluación');
      if (!EDITABLES.includes(ev.estado)) {
        throw new AppError(409, `La evaluación ya está en estado '${ev.estado}'`);
      }

      const d = await leerDetalles(client, ev.id);
      const faltantes = [];
      d.objetivos = d.objetivos.map((o, i) => validacion.objetivo(o, true, i + 1));
      for (const c of d.competencias) { validacion.numero(c.puntaje, { almacenado: true, decimales: 1, min: 1, max: 5 }); validacion.texto(c.comentario, 2000); }
      validacion.texto(ev.observaciones, 5000);
      if (ev.usa_objetivos) {
        if (!d.objetivos.length) faltantes.push('sin objetivos registrados');
        if (d.objetivos.some((o) => ['cumplimiento_minimo', 'cumplimiento_meta', 'cumplimiento_supera', 'resultado_alcanzado'].some(k => o[k] === null)))
          faltantes.push('objetivos sin resultado alcanzado (o con metas incompletas)');
        const sumaPeso = d.objetivos.reduce((a, o) => a + Number(o.peso_objetivo), 0);
        if (d.objetivos.length && !validacion.pesos(d.objetivos, true))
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
      const { rows: marcada } = await client.query(
        `UPDATE evaluaciones
            SET estado='lista', fecha_lista=now(), marcada_lista_por=$2
          WHERE id=$1 RETURNING fecha_lista`, [id, user.correo]);
      const encoladas = await notificarLista(client, ev, marcada[0]?.fecha_lista, user);
      await client.query(
        `INSERT INTO bitacora (evaluacion_id, usuario, accion, detalle)
         VALUES ($1,$2,'marcar_lista',$3),
                ($1,'sistema','notificar_admin',$4)`,
        [id, user.correo, JSON.stringify(puntajes),
         JSON.stringify({ evento: 'evaluacion_lista', colaborador: ev.nombre_colaborador,
                          notificaciones_encoladas: encoladas })]);
      return { id, estado: 'lista', ...puntajes };
    });
  },

  // Reapertura RF-02: exclusiva del administrador, con motivo obligatorio. La
  // ruta ya la protege con el mismo permiso; esto es defensa en profundidad
  // para quien invoque el servicio por otro camino.
  reabrir: async (id, motivo, user) => {
    if (!puede(user, 'evaluaciones.reabrir')) {
      throw new AppError(403, 'Solo el administrador puede reabrir evaluaciones');
    }
    if (typeof motivo !== 'string' || !motivo.trim()) throw new AppError(400, 'El motivo de reapertura es obligatorio');
    motivo = validacion.texto(motivo, 1000, true);
    if (!motivo) {
      throw new AppError(400, 'El motivo de reapertura es obligatorio');
    }
    return transaccion(async (client) => {
      const ev = await cargarEvaluacion(client, id, true);
      if (ev.estado !== 'lista') {
        throw new AppError(409, 'Solo se reabren evaluaciones en estado lista');
      }
      // H8: el motivo de la reapertura SE GUARDA en la fila, no solo en la
      // bitácora. Toda edición pasa por aquí (EDITABLES excluye 'lista'), así
      // que esto garantiza que ninguna corrección posterior al cierre pueda
      // quedar sin motivo: el motivo ya es obligatorio arriba, y desde aquí
      // acompaña a la marca que verá el PDF.
      const tras = estaCerrada(ev);
      await client.query(
        `UPDATE evaluaciones
            SET estado='reabierta',
                ultima_correccion_motivo = CASE WHEN $2 THEN $3 ELSE ultima_correccion_motivo END
          WHERE id=$1`, [id, tras, motivo.trim()]);
      await client.query(
        `INSERT INTO bitacora (evaluacion_id, usuario, accion, detalle)
         VALUES ($1,$2,'reabrir',$3)`,
        [id, user.correo, JSON.stringify({
          motivo: motivo.trim(),
          // Deja explícito en la auditoría que esta reapertura toca un
          // resultado YA CERRADO, que es el caso delicado.
          tras_cierre: tras,
          ...(tras ? { cerrada_en: ev.cerrada_en,
                       puntaje_al_cierre: ev.puntaje_al_cierre === null
                         ? null : Number(ev.puntaje_al_cierre) } : {}),
        })]);
      return { id, estado: 'reabierta', tras_cierre: tras };
    });
  },
};
