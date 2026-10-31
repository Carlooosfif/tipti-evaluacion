-- ============================================================================
-- 2026-10-30 — Objetivos simplificados: umbrales calculados desde la meta
-- ----------------------------------------------------------------------------
-- Lleva una base EXISTENTE al estado que schema.sql ya describe. Plan:
-- docs/revisiones/2026-10-30-objetivos-simples-plan.md.
--   * config_empresa.pct_minimo_meta / pct_supera_meta (80 / 120): con qué
--     porcentajes de la meta se calculan el mínimo y el supera.
--   * evaluaciones.pct_minimo_meta / pct_supera_meta: la copia de esos
--     porcentajes al crear cada evaluación (snapshot).
--   * evaluaciones.objetivos_precargados: activar() la creó con los objetivos
--     de la evaluación anterior de la persona (el formulario lo avisa).
--   * detalle_objetivos.umbrales_modo ('auto' | 'manual').
--
-- NO toca umbrales ni puntajes: los objetivos existentes quedan 'manual' (el
-- DEFAULT) y conservan exactamente sus umbrales guardados; las evaluaciones
-- existentes reciben 80 / 120, que solo se usarían si alguien pasa uno de sus
-- objetivos a automático.
--
-- Idempotente: ADD COLUMN IF NOT EXISTS, y cada CHECK con nombre se añade solo
-- si no existe. Se puede aplicar dos veces sin error.
-- ============================================================================
BEGIN;

ALTER TABLE public.config_empresa
    ADD COLUMN IF NOT EXISTS pct_minimo_meta NUMERIC(5,2) NOT NULL DEFAULT 80,
    ADD COLUMN IF NOT EXISTS pct_supera_meta NUMERIC(5,2) NOT NULL DEFAULT 120;
ALTER TABLE public.evaluaciones
    ADD COLUMN IF NOT EXISTS pct_minimo_meta NUMERIC(5,2) NOT NULL DEFAULT 80,
    ADD COLUMN IF NOT EXISTS pct_supera_meta NUMERIC(5,2) NOT NULL DEFAULT 120,
    ADD COLUMN IF NOT EXISTS objetivos_precargados BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.detalle_objetivos
    ADD COLUMN IF NOT EXISTS umbrales_modo TEXT NOT NULL DEFAULT 'manual';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'config_empresa_pct_minimo_meta_check') THEN
        ALTER TABLE public.config_empresa ADD CONSTRAINT config_empresa_pct_minimo_meta_check
            CHECK (pct_minimo_meta > 0 AND pct_minimo_meta < 100);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'config_empresa_pct_supera_meta_check') THEN
        ALTER TABLE public.config_empresa ADD CONSTRAINT config_empresa_pct_supera_meta_check
            CHECK (pct_supera_meta > 100 AND pct_supera_meta <= 500);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evaluaciones_pct_minimo_meta_check') THEN
        ALTER TABLE public.evaluaciones ADD CONSTRAINT evaluaciones_pct_minimo_meta_check
            CHECK (pct_minimo_meta > 0 AND pct_minimo_meta < 100);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evaluaciones_pct_supera_meta_check') THEN
        ALTER TABLE public.evaluaciones ADD CONSTRAINT evaluaciones_pct_supera_meta_check
            CHECK (pct_supera_meta > 100 AND pct_supera_meta <= 500);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'detalle_objetivos_umbrales_modo_check') THEN
        ALTER TABLE public.detalle_objetivos ADD CONSTRAINT detalle_objetivos_umbrales_modo_check
            CHECK (umbrales_modo IN ('auto', 'manual'));
    END IF;
END $$;

COMMIT;
