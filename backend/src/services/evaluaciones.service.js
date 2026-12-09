// ============================================================================
// services/evaluaciones.service.js — RF-02: edición, cierre y reapertura
// ----------------------------------------------------------------------------
// Ciclo de vida:  en_progreso ──marcar_lista──▶ lista ──reabrir(admin)──▶
//                 reabierta ──marcar_lista──▶ lista ...
//
// FASES Y OBJETIVOS (2026-11-07). La definición de los objetivos se separó de los
// resultados: se guarda y se confirma aparte (guardarObjetivos, confirmarObjetivos)
// y, una vez confirmada, solo el admin la desbloquea (desbloquearObjetivos). Los
// resultados, las competencias y las observaciones solo se escriben con el período
// en fase de evaluación.
//
// PLAZO DE REAPERTURA. Una evaluación reabierta se edita hasta plazo_edicion_hasta,
// inclusive, con «hoy» en la zona de la empresa. Vencido, 409 también para el admin
// (D5): la salida es extenderPlazo, con motivo.
//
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
const empresaRepo = require('../repositories/empresa.repo');
const { etiquetaDesdeSnapshot, plazoEdicion, sumarDias, fechaLegible, fechaTexto,
        DIAS_PLAZO_DEFECTO, DIAS_PLAZO_MAXIMO } = require('../utils/periodo.util');
const zona = require('../config/zona');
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

// Motivo de desbloquear objetivos o extender un plazo: de 10 a 1000 caracteres.
function motivoLargo(motivo, accion) {
  const t = validacion.texto(typeof motivo === 'string' ? motivo : '', 1000);
  if (!t || [...t].length < 10) throw new AppError(400, `El motivo para ${accion} debe tener al menos 10 caracteres`);
  return t;
}

// Días de plazo: entero de 1 a 60, como número o como texto de dígitos. Un campo
// vacío no vale 0: Number('') y Number(null) lo serían sin este filtro.
function diasPlazo(valor) {
  const esNumero = typeof valor === 'number' || (typeof valor === 'string' && /^\s*\d+\s*$/.test(valor));
  const dias = esNumero ? Number(valor) : NaN;
  if (!Number.isInteger(dias) || dias < 1 || dias > DIAS_PLAZO_MAXIMO) {
    throw new AppError(400, `Los días de plazo deben ser un número entero entre 1 y ${DIAS_PLAZO_MAXIMO}`);
  }
  return dias;
}

// Lo que se exige para escribir en una evaluación, en cualquier fase: período no
// cerrado (salvo corrección de una sellada), estado editable y plazo vigente.
function exigirEditable(ev, mensajeEstado) {
  if (!estaCerrada(ev) && ev.periodo_estado === 'cerrado') throw new AppError(409, 'El período está cerrado; pide al administrador que lo reabra para completar esta evaluación');
  if (!EDITABLES.includes(ev.estado)) throw new AppError(409, mensajeEstado);
  const plazo = plazoEdicion(ev, zona.hoy());
  if (!plazo.vigente) {
    throw new AppError(409, `El plazo para editar esta evaluación venció el ${plazo.hasta ? fechaLegible(plazo.hasta) : '(sin fecha)'}; pide al administrador que lo extienda.`);
  }
}

// Resultados, competencias, observaciones y marcar lista: solo en evaluación.
function exigirFaseEvaluacion(ev) {
  if (ev.periodo_fase !== 'evaluacion') {
    throw new AppError(409, 'El período está en definición de objetivos: la evaluación todavía no ha comenzado');
  }
}

const objetivosConfirmados = (ev) => ev.objetivos_confirmados_en !== null && ev.objetivos_confirmados_en !== undefined;

// Qué le falta a una definición para poder confirmarse. Sin resultados: esos se
// exigen al marcar lista.
function faltantesDefinicion(objetivos) {
  const faltantes = [];
  if (!objetivos.length) faltantes.push('sin objetivos registrados');
  if (objetivos.some((o) => ['cumplimiento_minimo', 'cumplimiento_meta', 'cumplimiento_supera'].some((k) => o[k] === null))) {
    faltantes.push('objetivos con metas incompletas');
  }
  if (objetivos.length && !validacion.pesos(objetivos, true)) {
    const suma = objetivos.reduce((a, o) => a + Math.round(Number(o.peso_objetivo) * 100), 0) / 100;
    faltantes.push(`el peso de los objetivos suma ${suma}% (debe sumar 100%)`);
  }
  return faltantes;
}

// La definición, para la bitácora: comparar dos confirmaciones da el antes y el
// después. Sin resultados, puntajes ni comentarios.
const definicionParaBitacora = (objetivos) => objetivos.map((o) => ({
  orden: o.orden, objetivo: o.objetivo, sentido: o.sentido, unidad: o.unidad ?? null, palanca: o.palanca ?? null,
  minimo: o.cumplimiento_minimo === null ? null : Number(o.cumplimiento_minimo),
  meta: o.cumplimiento_meta === null ? null : Number(o.cumplimiento_meta),
  supera: o.cumplimiento_supera === null ? null : Number(o.cumplimiento_supera),
  peso: Number(o.peso_objetivo), modo: o.umbrales_modo,
}));

// El evaluador actual, tal como está AHORA, si puede recibir un aviso de evaluación
// (el mismo permiso que el consumidor revalida al enviar: H3).
async function evaluadorNotificable(client, ev, tipo) {
  const { rows } = await client.query(
    `SELECT cedula, correo, rol, activo_app FROM colaboradores WHERE cedula = $1`, [ev.cedula_evaluador_actual]);
  const c = rows[0];
  if (!c || !c.activo_app || !c.correo || !puede({ rol: c.rol }, PERMISO_POR_TIPO[tipo])) return null;
  return c;
}

async function etiquetaDe(client, ev) {
  const { rows } = await client.query(
    `SELECT anio, numero_periodo, frecuencia FROM config_periodo WHERE id=$1`, [ev.periodo_id]);
  return etiquetaDesdeSnapshot(rows[0] || ev);
}

// Aviso de reapertura o extensión con la fecha límite, y su recordatorio programado
// para el día anterior a las 08:00 (D4). Si esa hora ya pasó, no se programa: el
// aviso de ahora ya lleva la fecha. Ver VIGENCIA en outbox.repo.js: extender deja
// obsoleto el recordatorio anterior, que al llegar su hora se cancela.
async function notificarPlazo(client, ev, hasta, { extension = false, ahora = new Date() } = {}) {
  const evaluador = await evaluadorNotificable(client, ev, 'reapertura_evaluacion');
  if (!evaluador) return false;
  const etiqueta = await etiquetaDe(client, ev);
  const fecha = fechaLegible(hasta);
  const comunes = { cedula: evaluador.cedula, contexto: { evaluacion_id: ev.id, plazo: hasta }, para: evaluador.correo };
  const marca = ahora.toISOString();
  await outboxRepo.encolar(client, { ...comunes,
    clave: `reapertura:${ev.id}:${evaluador.cedula}:${marca}`,
    tipo: 'reapertura_evaluacion',
    ...plantillas.reaperturaEvaluacion({ nombre: ev.nombre_colaborador, etiqueta, fecha, extension, url: APP_URL_PUBLICA }),
  });
  const momento = zona.instanteLocal(sumarDias(hasta, -1), '08:00');
  if (momento > ahora) {
    await outboxRepo.encolar(client, { ...comunes,
      clave: `plazo_por_vencer:${ev.id}:${evaluador.cedula}:${marca}`,
      tipo: 'plazo_por_vencer',
      proximoIntento: momento,
      ...plantillas.plazoPorVencer({ nombre: ev.nombre_colaborador, etiqueta, fecha, url: APP_URL_PUBLICA }),
    });
  }
  return true;
}

// Una evaluación fue cerrada como resultado oficial si lleva el sello.
const estaCerrada = (ev) => ev.cerrada_en !== null && ev.cerrada_en !== undefined;

async function cargarEvaluacion(client, id, paraActualizar = false, bloquearColaboradores = false) {
  if (paraActualizar) {
    await client.query("SET LOCAL lock_timeout = '5s'");
    const { rows: vinculo } = await client.query('SELECT periodo_id FROM evaluaciones WHERE id=$1', [id]);
    if (!vinculo.length) throw new AppError(404, 'Evaluación no encontrada');
    const { rows: periodos } = await client.query('SELECT estado, fase FROM config_periodo WHERE id=$1 FOR SHARE', [vinculo[0].periodo_id]);
    // La outbox referencia colaboradores: tomar su bloqueo antes de la evaluación.
    if (bloquearColaboradores) await client.query('LOCK TABLE public.colaboradores IN ROW SHARE MODE');
    const { rows: bloqueadas } = await client.query('SELECT * FROM evaluaciones WHERE id=$1 FOR UPDATE', [id]);
    if (!bloqueadas.length || bloqueadas[0].periodo_id !== vinculo[0].periodo_id) throw new AppError(409, 'La evaluación cambió de período');
    return { ...bloqueadas[0], periodo_estado: periodos[0]?.estado, periodo_fase: periodos[0]?.fase };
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
  // Guardado parcial (autosave) del formulario. Payload:
  //   { observaciones?, objetivos?: [{orden, resultado_alcanzado?, comentario?}],
  //     competencias?: [{competencia, orden_item, puntaje, comentario}] }
  // La definición de los objetivos NO entra por aquí: ver guardarObjetivos.
  guardarParcial: async (id, payload, user) => {
    payload = validacion.validarParcial(payload);
    return transaccion(async (client) => {
      const ev = await cargarEvaluacion(client, id, true);
      exigirAutoridad(user, ev);
      exigirEditable(ev, `La evaluación está en estado '${ev.estado}' y no admite edición`);
      exigirFaseEvaluacion(ev);

      // Solo el resultado y el comentario de cada objetivo, y con los objetivos
      // ya confirmados. Puntaje y ponderado los deriva SIEMPRE el motor (RB-08)
      // en recalcularYPersistir: el cliente nunca envía un puntaje.
      if (payload.objetivos) {
        if (ev.usa_objetivos && !objetivosConfirmados(ev)) {
          throw new AppError(409, 'Confirma los objetivos antes de ingresar los resultados');
        }
        for (const o of payload.objetivos) {
          const campos = [];
          const valores = [id, o.orden];
          if ('resultado_alcanzado' in o) { valores.push(o.resultado_alcanzado); campos.push(`resultado_alcanzado=$${valores.length}`); }
          if ('comentario' in o) { valores.push(o.comentario); campos.push(`comentario=$${valores.length}`); }
          if (!campos.length) continue;
          const { rowCount } = await client.query(
            `UPDATE detalle_objetivos SET ${campos.join(', ')} WHERE evaluacion_id=$1 AND orden=$2`, valores);
          if (!rowCount) throw new AppError(400, `No existe el objetivo número ${o.orden} en esta evaluación`);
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
      exigirEditable(ev, `La evaluación ya está en estado '${ev.estado}'`);
      exigirFaseEvaluacion(ev);

      const d = await leerDetalles(client, ev.id);
      const faltantes = [];
      d.objetivos = d.objetivos.map((o, i) => validacion.objetivo(o, true, i + 1));
      for (const c of d.competencias) { validacion.numero(c.puntaje, { almacenado: true, decimales: 1, min: 1, max: 5 }); validacion.texto(c.comentario, 2000); }
      validacion.texto(ev.observaciones, 5000);
      if (ev.usa_objetivos) {
        if (!objetivosConfirmados(ev)) faltantes.push('objetivos sin confirmar');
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
            SET estado='lista', fecha_lista=now(), marcada_lista_por=$2, plazo_edicion_hasta=NULL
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
  // Fija el plazo de edición (D3): `dias_plazo` o, sin él, los vigentes de la
  // configuración. La fecha queda guardada en la evaluación y se avisa al evaluador.
  reabrir: async (id, motivo, user, { dias_plazo } = {}) => {
    if (!puede(user, 'evaluaciones.reabrir')) {
      throw new AppError(403, 'Solo el administrador puede reabrir evaluaciones');
    }
    if (typeof motivo !== 'string' || !motivo.trim()) throw new AppError(400, 'El motivo de reapertura es obligatorio');
    motivo = validacion.texto(motivo, 1000, true);
    if (!motivo) {
      throw new AppError(400, 'El motivo de reapertura es obligatorio');
    }
    const diasPedidos = dias_plazo === undefined ? null : diasPlazo(dias_plazo);
    return transaccion(async (client) => {
      // La outbox referencia colaboradores: su bloqueo antes del de la evaluación.
      const ev = await cargarEvaluacion(client, id, true, true);
      if (ev.estado !== 'lista') {
        throw new AppError(409, 'Solo se reabren evaluaciones en estado lista');
      }
      // H8: el motivo de la reapertura SE GUARDA en la fila, no solo en la
      // bitácora. Toda edición pasa por aquí (EDITABLES excluye 'lista'), así
      // que esto garantiza que ninguna corrección posterior al cierre pueda
      // quedar sin motivo: el motivo ya es obligatorio arriba, y desde aquí
      // acompaña a la marca que verá el PDF.
      const tras = estaCerrada(ev);
      const empresa = diasPedidos === null ? await empresaRepo.obtener(client) : null;
      const dias = diasPedidos ?? empresa?.dias_plazo_reapertura ?? DIAS_PLAZO_DEFECTO;
      const hasta = sumarDias(zona.hoy(), dias);
      await client.query(
        `UPDATE evaluaciones
            SET estado='reabierta',
                ultima_correccion_motivo = CASE WHEN $2 THEN $3 ELSE ultima_correccion_motivo END,
                plazo_edicion_hasta = $4::date
          WHERE id=$1`, [id, tras, motivo.trim(), hasta]);
      await client.query(
        `INSERT INTO bitacora (evaluacion_id, usuario, accion, detalle)
         VALUES ($1,$2,'reabrir',$3)`,
        [id, user.correo, JSON.stringify({
          motivo: motivo.trim(),
          plazo_edicion_hasta: hasta,
          // Deja explícito en la auditoría que esta reapertura toca un
          // resultado YA CERRADO, que es el caso delicado.
          tras_cierre: tras,
          ...(tras ? { cerrada_en: ev.cerrada_en,
                       puntaje_al_cierre: ev.puntaje_al_cierre === null
                         ? null : Number(ev.puntaje_al_cierre) } : {}),
        })]);
      const notificado = await notificarPlazo(client, ev, hasta);
      return { id, estado: 'reabierta', tras_cierre: tras, plazo_edicion_hasta: hasta, evaluador_notificado: notificado };
    });
  },

  // Extiende el plazo de una reabierta, también si ya venció (D5: es la salida).
  // No sirve para acortar: la fecha nueva debe ser posterior a la actual.
  extenderPlazo: async (id, { motivo, dias_plazo } = {}, user) => {
    if (!puede(user, 'evaluaciones.reabrir')) {
      throw new AppError(403, 'Solo el administrador puede extender el plazo');
    }
    const motivoLimpio = motivoLargo(motivo, 'extender el plazo');
    const dias = diasPlazo(dias_plazo);
    return transaccion(async (client) => {
      const ev = await cargarEvaluacion(client, id, true, true);
      if (ev.estado !== 'reabierta') throw new AppError(409, 'Solo se extiende el plazo de una evaluación reabierta');
      const anterior = fechaTexto(ev.plazo_edicion_hasta);
      const hasta = sumarDias(zona.hoy(), dias);
      if (anterior && hasta <= anterior) {
        throw new AppError(409, `La fecha nueva (${fechaLegible(hasta)}) debe ser posterior a la actual (${fechaLegible(anterior)})`);
      }
      await client.query(`UPDATE evaluaciones SET plazo_edicion_hasta = $2::date WHERE id=$1`, [id, hasta]);
      await client.query(
        `INSERT INTO bitacora (evaluacion_id, usuario, accion, detalle)
         VALUES ($1,$2,'extender_plazo',$3)`,
        [id, user.correo, JSON.stringify({ motivo: motivoLimpio, plazo_anterior: anterior, plazo_nuevo: hasta })]);
      const notificado = await notificarPlazo(client, ev, hasta, { extension: true });
      return { id, estado: 'reabierta', plazo_edicion_hasta: hasta, evaluador_notificado: notificado };
    });
  },

  // Definición de los objetivos: reemplazo completo, en cualquier fase, mientras no
  // estén confirmados. Las filas que sobreviven se ACTUALIZAN, emparejadas por `id`:
  // conservan su resultado y su comentario (si no, desbloquear en plena evaluación
  // los borraría) y su id, así que seguir escribiendo mientras llega la respuesta de
  // un autoguardado no da un conflicto falso. El evaluador SOLO ingresa metas,
  // sentido y peso; puntaje y puntaje_ponderado los deriva SIEMPRE el motor (RB-08)
  // en recalcularYPersistir.
  guardarObjetivos: async (id, payload, user) => {
    const { objetivos: entrada } = validacion.validarDefinicion(payload);
    return transaccion(async (client) => {
      const ev = await cargarEvaluacion(client, id, true);
      exigirAutoridad(user, ev);
      if (!ev.usa_objetivos) throw new AppError(409, 'Esta evaluación no usa objetivos');
      exigirEditable(ev, `La evaluación está en estado '${ev.estado}' y no admite edición`);
      if (objetivosConfirmados(ev)) {
        throw new AppError(409, 'Los objetivos ya están confirmados; solo el administrador puede desbloquearlos');
      }
      // Plantilla por cargo y nivel (2026-12-02): con plantilla, la definición es
      // común al cargo dentro del equipo; el evaluador cambia la PLANTILLA, no
      // a una persona. El administrador sí puede, como excepción individual, y
      // queda marcada en la bitácora.
      const excepcionPlantilla = ev.plantilla_objetivos_id !== null && ev.plantilla_objetivos_id !== undefined;
      if (excepcionPlantilla && !puede(user, 'objetivos.desbloquear')) {
        throw new AppError(403, 'Los objetivos de esta evaluación son los comunes de su cargo y nivel en tu equipo: cámbialos en «Objetivos de mi equipo»');
      }
      // Umbrales automáticos (2026-10-30): el mínimo y el supera salen de la meta
      // con los porcentajes GUARDADOS en la evaluación, no con los vigentes. Con
      // una meta que no admite cálculo (0 o negativa, colapso, fuera de rango),
      // 400: el evaluador tiene que definirlos a mano.
      const pcts = { pctMinimo: Number(ev.pct_minimo_meta), pctSupera: Number(ev.pct_supera_meta) };
      const objetivos = entrada.map((o, i) => {
        if (o.umbrales_modo !== 'auto') return o;
        const r = calcularUmbrales(o.cumplimiento_meta, o.sentido, pcts);
        if (r.manual) {
          throw new AppError(400, `Objetivo ${i + 1}, campo cumplimiento_meta: ${r.mensaje}`,
            { objetivo: i + 1, campo: 'cumplimiento_meta', motivo: r.manual });
        }
        return { ...o, cumplimiento_minimo: r.minimo, cumplimiento_supera: r.supera };
      });
      const { rows: actuales } = await client.query(
        `SELECT id FROM detalle_objetivos WHERE evaluacion_id=$1`, [id]);
      const existentes = new Set(actuales.map((a) => a.id));
      const usados = new Set();
      for (const o of objetivos) {
        if (o.id === undefined || o.id === null) continue;
        if (!existentes.has(o.id) || usados.has(o.id)) {
          throw new AppError(409, 'La definición cambió desde que abriste esta pantalla; recarga la página');
        }
        usados.add(o.id);
      }
      await client.query(
        `DELETE FROM detalle_objetivos WHERE evaluacion_id=$1 AND NOT (id = ANY($2::int[]))`, [id, [...usados]]);
      // El orden es único: se aparta antes de reasignarlo, por si quitar un objetivo
      // desplaza a los siguientes.
      await client.query(`UPDATE detalle_objetivos SET orden = -orden WHERE evaluacion_id=$1`, [id]);
      let orden = 0;
      for (const o of objetivos) {
        orden += 1;
        const definicion = [orden, o.objetivo, o.palanca || null,
          o.cumplimiento_minimo ?? null, o.cumplimiento_meta ?? null, o.cumplimiento_supera ?? null,
          o.unidad || null, o.sentido || 'directa', o.peso_objetivo, o.umbrales_modo || 'manual'];
        if (o.id !== undefined && o.id !== null) {
          await client.query(
            `UPDATE detalle_objetivos
                SET orden=$3, objetivo=$4, palanca=$5, cumplimiento_minimo=$6, cumplimiento_meta=$7,
                    cumplimiento_supera=$8, unidad=$9, sentido=$10, peso_objetivo=$11, umbrales_modo=$12
              WHERE evaluacion_id=$1 AND id=$2`, [id, o.id, ...definicion]);
        } else {
          await client.query(
            `INSERT INTO detalle_objetivos
               (evaluacion_id, orden, objetivo, palanca, cumplimiento_minimo,
                cumplimiento_meta, cumplimiento_supera, unidad, sentido, peso_objetivo, umbrales_modo)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [id, ...definicion]);
        }
      }
      const { detalles, ...puntajes } = await recalcularYPersistir(client, ev, user.correo);
      await client.query(
        `INSERT INTO bitacora (evaluacion_id, usuario, accion, detalle)
         VALUES ($1,$2,'editar_objetivos',$3)`,
        [id, user.correo, JSON.stringify({ objetivos: definicionParaBitacora(detalles.objetivos), puntajes,
          ...(excepcionPlantilla ? { excepcion_plantilla: ev.plantilla_objetivos_id } : {}) })]);
      // H8: cambiar la definición de un resultado ya cerrado también es corregirlo.
      let correccion = null;
      if (estaCerrada(ev)) correccion = await registrarCorreccion(client, ev, puntajes, user.correo);
      return { id, estado: ev.estado, ...puntajes, objetivos: detalles.objetivos,
               ...(correccion ? { corregida_tras_cierre: true, ...correccion } : {}) };
    });
  },

  // Confirma la definición: al terminar, queda bloqueada para el evaluador.
  confirmarObjetivos: async (id, user) => transaccion(async (client) => {
    const ev = await cargarEvaluacion(client, id, true);
    exigirAutoridad(user, ev);
    if (!ev.usa_objetivos) throw new AppError(409, 'Esta evaluación no usa objetivos');
    exigirEditable(ev, `La evaluación está en estado '${ev.estado}' y no admite edición`);
    if (objetivosConfirmados(ev)) throw new AppError(409, 'Los objetivos ya están confirmados');
    const { objetivos: guardados } = await leerDetalles(client, ev.id);
    const objetivos = guardados.map((o, i) => validacion.objetivo(o, true, i + 1));
    const faltantes = faltantesDefinicion(objetivos);
    if (faltantes.length) throw new AppError(422, 'Los objetivos no están completos', faltantes);
    const { rows } = await client.query(
      `UPDATE evaluaciones SET objetivos_confirmados_en=now(), objetivos_confirmados_por=$2
        WHERE id=$1 RETURNING objetivos_confirmados_en, objetivos_confirmados_por`, [id, user.correo]);
    await client.query(
      `INSERT INTO bitacora (evaluacion_id, usuario, accion, detalle)
       VALUES ($1,$2,'confirmar_objetivos',$3)`,
      [id, user.correo, JSON.stringify({ objetivos: definicionParaBitacora(objetivos) })]);
    return { id, objetivos_confirmados_en: rows[0]?.objetivos_confirmados_en,
             objetivos_confirmados_por: rows[0]?.objetivos_confirmados_por };
  }),

  // Solo el admin, con motivo y bitácora. Una evaluación 'lista' se reabre antes:
  // la base no admite una lista sin confirmar.
  desbloquearObjetivos: async (id, motivo, user) => {
    if (!puede(user, 'objetivos.desbloquear')) {
      throw new AppError(403, 'Solo el administrador puede desbloquear los objetivos');
    }
    const motivoLimpio = motivoLargo(motivo, 'desbloquear los objetivos');
    return transaccion(async (client) => {
      const ev = await cargarEvaluacion(client, id, true, true);
      if (!ev.usa_objetivos) throw new AppError(409, 'Esta evaluación no usa objetivos');
      if (!objetivosConfirmados(ev)) throw new AppError(409, 'Los objetivos no están confirmados');
      if (ev.estado === 'lista') throw new AppError(409, 'La evaluación está lista: reábrela antes de desbloquear sus objetivos');
      if (!estaCerrada(ev) && ev.periodo_estado === 'cerrado') {
        throw new AppError(409, 'El período está cerrado; pide al administrador que lo reabra para completar esta evaluación');
      }
      const { objetivos } = await leerDetalles(client, ev.id);
      await client.query(
        `UPDATE evaluaciones SET objetivos_confirmados_en=NULL, objetivos_confirmados_por=NULL WHERE id=$1`, [id]);
      await client.query(
        `INSERT INTO bitacora (evaluacion_id, usuario, accion, detalle)
         VALUES ($1,$2,'desbloquear_objetivos',$3)`,
        [id, user.correo, JSON.stringify({ motivo: motivoLimpio, confirmados_en: ev.objetivos_confirmados_en,
          confirmados_por: ev.objetivos_confirmados_por, objetivos: definicionParaBitacora(objetivos) })]);
      let notificado = false;
      const evaluador = await evaluadorNotificable(client, ev, 'objetivos_desbloqueados');
      if (evaluador) {
        const etiqueta = await etiquetaDe(client, ev);
        await outboxRepo.encolar(client, {
          clave: `objetivos_desbloqueados:${ev.id}:${evaluador.cedula}:${new Date().toISOString()}`,
          tipo: 'objetivos_desbloqueados',
          cedula: evaluador.cedula,
          contexto: { evaluacion_id: ev.id },
          para: evaluador.correo,
          ...plantillas.objetivosDesbloqueados({ nombre: ev.nombre_colaborador, etiqueta, url: APP_URL_PUBLICA }),
        });
        notificado = true;
      }
      return { id, objetivos_confirmados_en: null, evaluador_notificado: notificado };
    });
  },
};
