-- ============================================================================
-- 2026-10-28 — Outbox: destinatario por cédula, contexto y cancelación (H3)
-- ----------------------------------------------------------------------------
-- H3 de docs/revisiones/2026-10-21-outbox-oauth.md: el consumidor enviaba
-- siempre a `para`, el correo congelado al encolar, sin volver a comprobar que
-- el destinatario seguía activo y autorizado. Lleva una base EXISTENTE al
-- estado que schema.sql ya describe:
--   * columnas cedula_destinatario, contexto y motivo_cancelacion;
--   * estado nuevo 'cancelado', con motivo de una lista cerrada;
--   * toda fila que todavía puede enviarse tiene destinatario y contexto.
--
-- APLICAR CON EL BACKEND DETENIDO: el consumidor no debe estar reclamando
-- filas mientras se reescriben.
--
-- QUÉ FILAS TOCA: solo las LEGADAS, las que tienen cedula_destinatario NULL al
-- ejecutarla (O2, revisión 2026-10-28). Toda fila encolada por el código nuevo
-- trae su cédula, así que aplicar esto sobre una base creada con schema.sql, o
-- reaplicarlo con la aplicación en marcha y avisos nuevos en cola, no los toca.
-- La versión anterior cancelaba TODO aviso de lista pendiente, también los
-- nuevos sin puntaje.
--
-- DE DÓNDE SALE LA CÉDULA: de la CLAVE de idempotencia, que los productores
-- anteriores ya construían con la cédula del destinatario (O3):
--     lanzamiento:<periodo>:<cédula>
--     recordatorio:<periodo>:<cédula>:<lote uuid>
--     lista:<evaluación>:<cédula>:<fecha ISO>
-- Se valida la estructura completa de la clave para su tipo y que la cédula
-- exista en colaboradores. NUNCA se deduce del correo: la versión anterior
-- unía `para` con el correo ACTUAL, y si ese buzón había pasado a otra
-- persona, el aviso de A quedaba atribuido a B.
--
-- Qué pasa con cada fila legada:
--   * recibe la cédula de su clave (si es válida) y el contexto de su clave;
--   * si está 'pendiente' / 'enviando':
--       - evaluacion_lista -> CANCELADA (plantilla_retirada): se encoló con el
--         puntaje en el cuerpo y no debe salir con esa plantilla, sea cual sea
--         su destinatario;
--       - sin cédula reconstruible -> CANCELADA (sin_destinatario);
--       - el resto sigue pendiente, con SU cédula, y el consumidor revalida esa
--         cuenta (activa, con permiso, aviso vigente) y su correo actual.
--   * las históricas (enviado, fallido, simulado, cancelado) no cambian de estado.
-- Cada cancelación deja su evento 'correo_cancelado' en la bitácora, en la
-- misma sentencia.
--
-- Idempotente: tras aplicarla, las filas legadas o tienen cédula (y ya no son
-- legadas) o están en un estado terminal; reaplicarla no cancela ni audita nada.
-- ============================================================================
BEGIN;

ALTER TABLE public.notificaciones_outbox
    ADD COLUMN IF NOT EXISTS cedula_destinatario VARCHAR(15)
        REFERENCES public.colaboradores(cedula) ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS contexto JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS motivo_cancelacion VARCHAR(30);

-- Estado 'cancelado'. El CHECK anterior era anónimo en línea; PostgreSQL lo
-- nombró notificaciones_outbox_estado_check, el mismo nombre que ahora lleva
-- explícito en schema.sql.
ALTER TABLE public.notificaciones_outbox DROP CONSTRAINT IF EXISTS notificaciones_outbox_estado_check;
ALTER TABLE public.notificaciones_outbox ADD CONSTRAINT notificaciones_outbox_estado_check
    CHECK (estado IN ('pendiente','enviando','enviado','fallido','simulado','cancelado'));

WITH legadas AS (
    SELECT o.id, o.tipo, o.estado AS estado_anterior,
           m.g[1]::bigint AS id_contexto,
           c.cedula
      FROM public.notificaciones_outbox o
      CROSS JOIN LATERAL (SELECT regexp_match(o.clave_idempotencia, CASE o.tipo
              WHEN 'lanzamiento'      THEN '^lanzamiento:([0-9]{1,18}):([^:]{1,15})$'
              WHEN 'recordatorio'     THEN '^recordatorio:([0-9]{1,18}):([^:]{1,15}):[0-9a-f-]{36}$'
              WHEN 'evaluacion_lista' THEN '^lista:([0-9]{1,18}):([^:]{1,15}):[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$'
           END) AS g) m
      LEFT JOIN public.colaboradores c ON c.cedula = m.g[2]
     WHERE o.cedula_destinatario IS NULL
),
decididas AS (
    SELECT l.*,
           (l.estado_anterior IN ('pendiente','enviando')
            AND (l.tipo = 'evaluacion_lista' OR l.cedula IS NULL)) AS cancelar
      FROM legadas l
),
actualizadas AS (
    UPDATE public.notificaciones_outbox o
       SET cedula_destinatario = d.cedula,
           contexto = CASE
               WHEN o.contexto <> '{}'::jsonb OR d.id_contexto IS NULL THEN o.contexto
               WHEN o.tipo = 'evaluacion_lista' THEN jsonb_build_object('evaluacion_id', d.id_contexto)
               ELSE jsonb_build_object('periodo_id', d.id_contexto) END,
           estado = CASE WHEN d.cancelar THEN 'cancelado' ELSE o.estado END,
           motivo_cancelacion = CASE
               WHEN NOT d.cancelar THEN o.motivo_cancelacion
               WHEN o.tipo = 'evaluacion_lista' THEN 'plantilla_retirada'
               ELSE 'sin_destinatario' END,
           reclamado_hasta = CASE WHEN d.cancelar THEN NULL ELSE o.reclamado_hasta END,
           reclamo = CASE WHEN d.cancelar THEN NULL ELSE o.reclamo END
      FROM decididas d
     WHERE o.id = d.id
    RETURNING o.clave_idempotencia, o.tipo, o.cedula_destinatario, o.motivo_cancelacion, d.cancelar
)
INSERT INTO public.bitacora (usuario, accion, detalle)
SELECT 'sistema', 'correo_cancelado',
       jsonb_build_object('clave', clave_idempotencia, 'tipo', tipo,
                          'cedula', cedula_destinatario, 'motivo', motivo_cancelacion,
                          'origen', 'migracion_2026-10-28')
  FROM actualizadas
 WHERE cancelar;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                    WHERE conname = 'notificaciones_outbox_cancelacion_check') THEN
        ALTER TABLE public.notificaciones_outbox ADD CONSTRAINT notificaciones_outbox_cancelacion_check
            CHECK ((estado = 'cancelado') = (motivo_cancelacion IS NOT NULL)
                   AND (motivo_cancelacion IS NULL OR motivo_cancelacion IN
                        ('cuenta_inexistente','cuenta_inactiva','sin_permiso','sin_pendientes',
                         'sin_asignaciones','ya_no_lista','plantilla_retirada','sin_destinatario')));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                    WHERE conname = 'notificaciones_outbox_enviable_check') THEN
        ALTER TABLE public.notificaciones_outbox ADD CONSTRAINT notificaciones_outbox_enviable_check
            CHECK (estado NOT IN ('pendiente','enviando')
                   OR (cedula_destinatario IS NOT NULL
                       AND CASE tipo WHEN 'evaluacion_lista' THEN contexto ? 'evaluacion_id'
                                     ELSE contexto ? 'periodo_id' END));
    END IF;
END $$;

COMMIT;
