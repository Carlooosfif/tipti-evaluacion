-- ============================================================================
-- 2026-10-29 — Motivo de cancelación 'destinatario_no_permitido' en la outbox
-- ----------------------------------------------------------------------------
-- Fuera de producción, el consumidor cancela un aviso cuyo correo vigente no
-- está en SMTP_DESTINATARIOS_PERMITIDOS. Lleva una base EXISTENTE al CHECK que
-- schema.sql ya describe: la lista cerrada de motivos, más el nuevo.
--
-- Se reemplaza la restricción entera (DROP IF EXISTS + ADD) en una sola
-- transacción: la lista solo CRECE, así que ninguna fila existente puede
-- dejar de cumplirla, y entre el DROP y el ADD nadie ve la tabla sin CHECK.
--
-- Idempotente: aplicarla dos veces, o sobre una base creada con el
-- schema.sql que ya la incluye, deja la misma restricción.
-- ============================================================================
BEGIN;

ALTER TABLE public.notificaciones_outbox
    DROP CONSTRAINT IF EXISTS notificaciones_outbox_cancelacion_check;

ALTER TABLE public.notificaciones_outbox
    ADD CONSTRAINT notificaciones_outbox_cancelacion_check
        CHECK ((estado = 'cancelado') = (motivo_cancelacion IS NOT NULL)
               AND (motivo_cancelacion IS NULL OR motivo_cancelacion IN
                    ('cuenta_inexistente','cuenta_inactiva','sin_permiso','sin_pendientes',
                     'sin_asignaciones','ya_no_lista','plantilla_retirada','sin_destinatario',
                     'destinatario_no_permitido')));

COMMIT;
