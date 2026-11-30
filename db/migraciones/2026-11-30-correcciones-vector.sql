-- ============================================================================
-- 2026-11-30 — Vector de features de cada corrección humana (revisión R-07)
-- ----------------------------------------------------------------------------
-- Lleva una base EXISTENTE al estado que schema.sql ya describe (bloque IA).
-- ia_correcciones guarda el vector que la administradora VIO al corregir.
-- Antes el reentrenamiento (A06) leía clasificaciones_tendencia.features, que
-- cada análisis reescribe: el ejemplo humano no era reproducible.
-- Las correcciones anteriores quedan con features NULL y el reentrenamiento
-- usa el vector de la clasificación, como hasta hoy (no se inventa historia).
-- Idempotente: ADD COLUMN IF NOT EXISTS. No toca datos.
-- ============================================================================
BEGIN;

SET LOCAL lock_timeout = '10s';

ALTER TABLE public.ia_correcciones ADD COLUMN IF NOT EXISTS features JSONB;

COMMIT;
