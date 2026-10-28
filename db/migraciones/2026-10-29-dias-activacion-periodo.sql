-- ============================================================================
-- 2026-10-29 — Días para activar un período (regla de negocio)
-- ----------------------------------------------------------------------------
-- Un período solo puede activarse (generar sus evaluaciones) hasta su fecha de
-- inicio + config_empresa.dias_activacion_periodo, en la zona de la empresa.
-- Lleva una base EXISTENTE al estado que schema.sql ya describe: la columna,
-- con 30 por defecto y un CHECK de 0 a 366.
--
-- No toca config_periodo: las fechas de los períodos ya creados no se
-- reescriben (son historia); la regla deriva la fecha de inicio de
-- (anio, numero_periodo, periodos_por_anio), no de la columna fecha_inicio.
--
-- Idempotente: aplicarla dos veces, o sobre una base creada con el
-- schema.sql que ya la incluye, no cambia nada.
-- ============================================================================
BEGIN;

ALTER TABLE public.config_empresa
    ADD COLUMN IF NOT EXISTS dias_activacion_periodo SMALLINT NOT NULL DEFAULT 30;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                    WHERE conname = 'config_empresa_dias_activacion_periodo_check') THEN
        ALTER TABLE public.config_empresa ADD CONSTRAINT config_empresa_dias_activacion_periodo_check
            CHECK (dias_activacion_periodo BETWEEN 0 AND 366);
    END IF;
END $$;

COMMIT;
