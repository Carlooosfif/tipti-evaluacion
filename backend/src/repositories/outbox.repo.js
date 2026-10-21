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
//
// CONSUMIDOR — reclamar / registrarExito / registrarError / recuperarAgotados.
//   Cada uno es una transacción CORTA. Ninguna transacción queda abierta
//   mientras se habla con el SMTP: se reclama (commit), se envía fuera, y el
//   resultado se registra en otra transacción. El reclamo lleva plazo y token:
//     * plazo (reclamado_hasta): si el proceso muere a mitad de un envío, la
//       fila vuelve a ser reclamable cuando vence. Garantía: al menos una vez.
//     * token (reclamo): el resultado solo se aplica si la fila sigue siendo
//       NUESTRA. Un consumidor tardío cuyo plazo venció no pisa a otro que la
//       reclamó de nuevo.
//   `intentos` se cuenta AL RECLAMAR, no al fallar: así un proceso que muere
//   siempre en el mismo correo también agota sus intentos, en vez de
//   reintentarlo para siempre.
// ============================================================================
const db = require('../config/db');
const { OUTBOX_MAX_INTENTOS } = require('../config/env');

const TIPOS = ['lanzamiento', 'evaluacion_lista', 'recordatorio'];

// Datos de la fila que acompañan a cada evento de bitácora del correo.
const resumen = (f) => ({ clave: f.clave_idempotencia, tipo: f.tipo, para: f.para,
                          asunto: f.asunto, intentos: f.intentos });

async function auditar(client, accion, detalle) {
  await client.query(
    `INSERT INTO bitacora (usuario, accion, detalle) VALUES ('sistema',$1,$2)`,
    [accion, JSON.stringify(detalle)]);
}

module.exports = {
  TIPOS,

  // Devuelve true si se encoló, false si esa clave ya existía.
  encolar: async (client, { clave, tipo, para, asunto, cuerpo }) => {
    if (!client || typeof client.query !== 'function') {
      throw new Error('outbox.encolar exige el client de la transacción de negocio');
    }
    if (!TIPOS.includes(tipo)) throw new Error(`Tipo de notificación desconocido: ${tipo}`);
    const { rowCount } = await client.query(
      `INSERT INTO notificaciones_outbox
         (clave_idempotencia, tipo, para, asunto, cuerpo, max_intentos)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (clave_idempotencia) DO NOTHING`,
      [clave, tipo, para, asunto, cuerpo, OUTBOX_MAX_INTENTOS]);
    return rowCount > 0;
  },

  // Reclama UNA fila: una pendiente cuyo turno llegó, o una 'enviando' cuyo
  // plazo venció (recuperación de atascadas). Una sola sentencia = una
  // transacción corta y atómica. Se reclama de una en una para que el plazo
  // cubra un solo envío, no un lote entero de envíos secuenciales.
  // SKIP LOCKED: dos consumidores nunca reclaman la misma fila.
  reclamar: async (plazoSegundos) => {
    const { rows } = await db.query(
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
  },

  // Atascadas que ya agotaron sus intentos: no se vuelven a reclamar (el
  // WHERE de reclamar las excluye), así que se cierran aquí como fallidas.
  recuperarAgotados: async () => db.tx(async (client) => {
    const { rows } = await client.query(
      `UPDATE notificaciones_outbox
          SET estado = 'fallido', reclamado_hasta = NULL, reclamo = NULL,
              ultimo_error = COALESCE(ultimo_error || ' | ', '') ||
                             'plazo de reclamo vencido sin resultado'
        WHERE estado = 'enviando' AND reclamado_hasta < now()
          AND intentos >= max_intentos
        RETURNING *`);
    for (const f of rows) {
      await auditar(client, 'correo_fallido', { ...resumen(f), error: f.ultimo_error });
    }
    return rows.length;
  }),

  // `modo` = 'smtp' | 'consola'. En consola el estado es 'simulado' y el
  // evento 'correo_simulado': un correo que no salió nunca figura como enviado.
  registrarExito: async (fila, modo) => db.tx(async (client) => {
    const simulado = modo !== 'smtp';
    const { rows } = await client.query(
      `UPDATE notificaciones_outbox
          SET estado = $3, enviado_en = now(), reclamado_hasta = NULL, reclamo = NULL,
              ultimo_error = NULL
        WHERE id = $1 AND reclamo = $2 AND estado = 'enviando'
        RETURNING *`,
      [fila.id, fila.reclamo, simulado ? 'simulado' : 'enviado']);
    if (!rows.length) return false; // el reclamo ya no es nuestro
    await auditar(client, simulado ? 'correo_simulado' : 'correo_enviado',
      { ...resumen(rows[0]), modo });
    return true;
  }),

  // Error de envío: vuelve a 'pendiente' con espera, o 'fallido' si era el
  // último intento permitido.
  registrarError: async (fila, mensaje, esperaSegundos) => db.tx(async (client) => {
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
