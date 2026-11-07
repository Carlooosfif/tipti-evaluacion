// ============================================================================
// repositories/outbox.repo.js — Outbox transaccional de notificaciones (M-15)
// ----------------------------------------------------------------------------
// Dos lados, con reglas distintas:
//
// PRODUCTOR — encolar(client, …). Exige el `client` de la transacción del
//   llamador, igual que asignaciones.service::aplicarEvaluador(client, …): no
//   hay forma de encolar fuera de la operación de negocio. Si la operación se
//   revierte, la notificación no existe; si se confirma, queda garantizada.
//   ON CONFLICT DO NOTHING sobre la clave de idempotencia: repetir la
//   operación (reactivar un período, reintentar una petición) no duplica.
//   Exige la CÉDULA del destinatario y el CONTEXTO del aviso (H3): el correo
//   es solo el contacto de ese momento.
//
// CONSUMIDOR — reclamar / destinatario / cancelar / registrarExito /
//   registrarError / recuperarAgotados. Cada uno es una transacción CORTA en
//   el pool PROPIO de la cola (config/dbOutbox.js), con plazo ABSOLUTO por
//   operación (OUTBOX_PLAZO_SQL_SEGUNDOS): ni un pool saturado, ni un
//   servidor que no responde, ni una fila bloqueada retienen el bucle. Ninguna
//   transacción queda abierta mientras se habla con el SMTP: se reclama
//   (commit), se revalida, se envía fuera, y el resultado se registra en otra
//   transacción. El reclamo lleva plazo y token:
//     * plazo (reclamado_hasta): si el proceso muere a mitad de un envío, la
//       fila vuelve a ser reclamable cuando vence. Garantía: al menos una vez.
//     * token (reclamo): el resultado solo se aplica si la fila sigue siendo
//       NUESTRA. Un consumidor tardío cuyo plazo venció no pisa a otro que la
//       reclamó de nuevo.
//   `intentos` se cuenta AL RECLAMAR, no al fallar: así un proceso que muere
//   siempre en el mismo correo también agota sus intentos, en vez de
//   reintentarlo para siempre.
// ============================================================================
const dbOutbox = require('../config/dbOutbox');
const env = require('../config/env');
const { ZONA_HORARIA } = require('../config/zona');
const { MOTIVOS_CANCELACION } = require('../utils/notificaciones.util');

const TIPOS = ['lanzamiento', 'evaluacion_lista', 'recordatorio', 'inicio_evaluacion',
               'objetivos_desbloqueados', 'reapertura_evaluacion', 'plazo_por_vencer'];

// Datos de la fila que acompañan a cada evento de bitácora del correo. Sin el
// correo ni el asunto (que lleva el nombre de un evaluado): la cédula y la
// clave bastan para auditar, y la bitácora no tiene por qué repartir buzones.
const resumen = (f) => ({ clave: f.clave_idempotencia, tipo: f.tipo,
                          cedula: f.cedula_destinatario ?? null, intentos: f.intentos });

async function auditar(client, accion, detalle) {
  await client.query(
    `INSERT INTO bitacora (usuario, accion, detalle) VALUES ('sistema',$1,$2)`,
    [accion, JSON.stringify(detalle)]);
}

// Toda operación del consumidor: transacción con plazo absoluto, en su pool.
const transaccionAcotada = (fn) => dbOutbox.tx(fn);

// Una reabierta de este evaluador y con ESTA fecha: si se extendió, los avisos de
// la fecha anterior ya no aplican.
const REABIERTA_CON_ESTE_PLAZO = `e.id = $1 AND e.estado = 'reabierta'
               AND e.cedula_evaluador_actual = $2 AND e.plazo_edicion_hasta = $3::date`;

// ¿Sigue teniendo sentido el aviso? (decisión 4 del plan, H3)
const VIGENCIA = {
  evaluacion_lista: {
    sql: `SELECT EXISTS (SELECT 1 FROM evaluaciones WHERE id = $1 AND estado = 'lista') AS vigente`,
    params: (f) => [f.contexto.evaluacion_id],
  },
  lanzamiento: {
    sql: `SELECT EXISTS (
            SELECT 1 FROM evaluaciones e JOIN config_periodo p ON p.id = e.periodo_id
             WHERE e.periodo_id = $1 AND p.estado = 'activo'
               AND e.cedula_evaluador_actual = $2) AS vigente`,
    params: (f) => [f.contexto.periodo_id, f.cedula_destinatario],
  },
  recordatorio: {
    sql: `SELECT EXISTS (
            SELECT 1 FROM evaluaciones e JOIN config_periodo p ON p.id = e.periodo_id
             WHERE e.periodo_id = $1 AND p.estado = 'activo'
               AND e.cedula_evaluador_actual = $2
               AND ((p.fase = 'definicion_objetivos' AND e.usa_objetivos
                     AND e.objetivos_confirmados_en IS NULL)
                 OR (p.fase = 'evaluacion' AND e.estado IN ('en_progreso','reabierta')
                     AND (e.plazo_edicion_hasta IS NULL
                          OR e.plazo_edicion_hasta >= (now() AT TIME ZONE $3)::date)))) AS vigente`,
    params: (f) => [f.contexto.periodo_id, f.cedula_destinatario, ZONA_HORARIA],
  },
  inicio_evaluacion: {
    sql: `SELECT EXISTS (
            SELECT 1 FROM evaluaciones e JOIN config_periodo p ON p.id = e.periodo_id
             WHERE e.periodo_id = $1 AND p.estado = 'activo' AND p.fase = 'evaluacion'
               AND e.cedula_evaluador_actual = $2
               AND e.estado IN ('en_progreso','reabierta')) AS vigente`,
    params: (f) => [f.contexto.periodo_id, f.cedula_destinatario],
  },
  objetivos_desbloqueados: {
    sql: `SELECT EXISTS (
            SELECT 1 FROM evaluaciones e
             WHERE e.id = $1 AND e.cedula_evaluador_actual = $2
               AND e.objetivos_confirmados_en IS NULL) AS vigente`,
    params: (f) => [f.contexto.evaluacion_id, f.cedula_destinatario],
  },
  reapertura_evaluacion: {
    sql: `SELECT EXISTS (SELECT 1 FROM evaluaciones e WHERE ${REABIERTA_CON_ESTE_PLAZO}) AS vigente`,
    params: (f) => [f.contexto.evaluacion_id, f.cedula_destinatario, f.contexto.plazo],
  },
  plazo_por_vencer: {
    sql: `SELECT EXISTS (SELECT 1 FROM evaluaciones e WHERE ${REABIERTA_CON_ESTE_PLAZO}
               AND e.plazo_edicion_hasta >= (now() AT TIME ZONE $4)::date) AS vigente`,
    params: (f) => [f.contexto.evaluacion_id, f.cedula_destinatario, f.contexto.plazo, ZONA_HORARIA],
  },
};

module.exports = {
  TIPOS,
  VIGENCIA,

  // Devuelve true si se encoló, false si esa clave ya existía. `proximoIntento`
  // (opcional) programa el envío: el consumidor no la reclama antes, y al llegar
  // su hora revalida VIGENCIA. Por eso un recordatorio no necesita planificador.
  encolar: async (client, { clave, tipo, cedula, contexto, para, asunto, cuerpo, proximoIntento = null }) => {
    if (!client || typeof client.query !== 'function') {
      throw new Error('outbox.encolar exige el client de la transacción de negocio');
    }
    if (!TIPOS.includes(tipo)) throw new Error(`Tipo de notificación desconocido: ${tipo}`);
    if (!cedula) throw new Error('outbox.encolar exige la cédula del destinatario');
    const { rowCount } = await client.query(
      `INSERT INTO notificaciones_outbox
         (clave_idempotencia, tipo, cedula_destinatario, contexto, para, asunto, cuerpo, max_intentos,
          proximo_intento)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9::timestamptz, now()))
       ON CONFLICT (clave_idempotencia) DO NOTHING`,
      [clave, tipo, cedula, JSON.stringify(contexto || {}), para, asunto, cuerpo, env.OUTBOX_MAX_INTENTOS,
       proximoIntento]);
    return rowCount > 0;
  },

  // Reclama UNA fila: una pendiente cuyo turno llegó, o una 'enviando' cuyo
  // plazo venció (recuperación de atascadas). Una sola sentencia en una
  // transacción corta. Se reclama de una en una para que el plazo cubra un
  // solo envío, no un lote entero de envíos secuenciales.
  // SKIP LOCKED: dos consumidores nunca reclaman la misma fila.
  reclamar: async (plazoSegundos) => transaccionAcotada(async (client) => {
    const { rows } = await client.query(
      `UPDATE notificaciones_outbox o
          SET estado = 'enviando',
              intentos = o.intentos + 1,
              reclamado_hasta = now() + make_interval(secs => $1),
              reclamo = gen_random_uuid()
        WHERE o.id = (
          SELECT id FROM notificaciones_outbox
           WHERE intentos < max_intentos
             AND ((estado = 'pendiente' AND proximo_intento <= now())
               OR (estado = 'enviando' AND reclamado_hasta < now()))
           ORDER BY id
           LIMIT 1
           FOR UPDATE SKIP LOCKED)
       RETURNING o.*`, [plazoSegundos]);
    return rows[0] || null;
  }),

  // H3 — el destinatario TAL COMO ESTÁ AHORA, y si el aviso sigue aplicando.
  // Lo decide utils/notificaciones.util.js::motivoCancelacion.
  destinatario: async (fila) => transaccionAcotada(async (client) => {
    const { rows } = await client.query(
      `SELECT cedula, correo, rol, activo_app FROM colaboradores WHERE cedula = $1`,
      [fila.cedula_destinatario]);
    const v = VIGENCIA[fila.tipo];
    const { rows: [r] } = await client.query(v.sql, v.params(fila));
    return { cuenta: rows[0] || null, avisoVigente: r.vigente === true };
  }),

  // Atascadas que ya agotaron sus intentos: no se vuelven a reclamar (el
  // WHERE de reclamar las excluye), así que se cierran aquí como fallidas.
  // UNA sentencia, cierre y auditoría juntos: antes era un INSERT por fila, y
  // con muchas atascadas la operación no tenía una duración acotada (O1).
  recuperarAgotados: async () => transaccionAcotada(async (client) => {
    const { rows } = await client.query(
      `WITH agotadas AS (
         UPDATE notificaciones_outbox
            SET estado = 'fallido', reclamado_hasta = NULL, reclamo = NULL,
                ultimo_error = COALESCE(ultimo_error || ' | ', '') ||
                               'plazo de reclamo vencido sin resultado'
          WHERE estado = 'enviando' AND reclamado_hasta < now()
            AND intentos >= max_intentos
          RETURNING clave_idempotencia, tipo, cedula_destinatario, intentos, ultimo_error),
       auditadas AS (
         INSERT INTO bitacora (usuario, accion, detalle)
         SELECT 'sistema', 'correo_fallido',
                jsonb_build_object('clave', clave_idempotencia, 'tipo', tipo,
                                   'cedula', cedula_destinatario, 'intentos', intentos,
                                   'error', ultimo_error)
           FROM agotadas
         RETURNING 1)
       SELECT count(*)::int AS n FROM auditadas`);
    return rows[0].n;
  }),

  // H3 — el aviso NO sale: su destinatario ya no está autorizado o el aviso
  // dejó de aplicar. Con el token de reclamo, como los demás resultados.
  cancelar: async (fila, motivo) => {
    if (!MOTIVOS_CANCELACION.includes(motivo)) throw new Error(`Motivo de cancelación desconocido: ${motivo}`);
    return transaccionAcotada(async (client) => {
      const { rows } = await client.query(
        `UPDATE notificaciones_outbox
            SET estado = 'cancelado', motivo_cancelacion = $3,
                reclamado_hasta = NULL, reclamo = NULL
          WHERE id = $1 AND reclamo = $2 AND estado = 'enviando'
          RETURNING *`,
        [fila.id, fila.reclamo, motivo]);
      if (!rows.length) return false; // el reclamo ya no es nuestro
      await auditar(client, 'correo_cancelado', { ...resumen(rows[0]), motivo });
      return true;
    });
  },

  // `modo` = 'smtp' | 'consola'. En consola el estado es 'simulado' y el
  // evento 'correo_simulado': un correo que no salió nunca figura como enviado.
  // `para` = el correo al que de verdad salió (el VIGENTE al despachar).
  registrarExito: async (fila, modo, para = fila.para) => transaccionAcotada(async (client) => {
    const simulado = modo !== 'smtp';
    const { rows } = await client.query(
      `UPDATE notificaciones_outbox
          SET estado = $3, enviado_en = now(), reclamado_hasta = NULL, reclamo = NULL,
              ultimo_error = NULL, para = $4
        WHERE id = $1 AND reclamo = $2 AND estado = 'enviando'
        RETURNING *`,
      [fila.id, fila.reclamo, simulado ? 'simulado' : 'enviado', para]);
    if (!rows.length) return false; // el reclamo ya no es nuestro
    await auditar(client, simulado ? 'correo_simulado' : 'correo_enviado',
      { ...resumen(rows[0]), modo });
    return true;
  }),

  // Error de envío: vuelve a 'pendiente' con espera, o 'fallido' si era el
  // último intento permitido.
  registrarError: async (fila, mensaje, esperaSegundos) => transaccionAcotada(async (client) => {
    const agotado = fila.intentos >= fila.max_intentos;
    const { rows } = await client.query(
      `UPDATE notificaciones_outbox
          SET estado = $3::varchar, ultimo_error = $4, reclamado_hasta = NULL, reclamo = NULL,
              proximo_intento = CASE WHEN $3::varchar = 'pendiente'
                                     THEN now() + make_interval(secs => $5)
                                     ELSE proximo_intento END
        WHERE id = $1 AND reclamo = $2 AND estado = 'enviando'
        RETURNING *`,
      [fila.id, fila.reclamo, agotado ? 'fallido' : 'pendiente',
       String(mensaje).slice(0, 2000), esperaSegundos]);
    if (!rows.length) return null;
    if (agotado) await auditar(client, 'correo_fallido', { ...resumen(rows[0]), error: rows[0].ultimo_error });
    return rows[0].estado;
  }),
};
