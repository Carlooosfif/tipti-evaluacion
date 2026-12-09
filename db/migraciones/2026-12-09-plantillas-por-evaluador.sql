-- ============================================================================
-- 2026-12-09 — Plantillas de objetivos por EQUIPO del evaluador
-- ----------------------------------------------------------------------------
-- Lleva una base EXISTENTE al estado que schema.sql describe (último bloque).
-- Las plantillas pasan a ser del evaluador (el jefe define los objetivos de su
-- equipo, no RRHH): columna cedula_evaluador y clave única por evaluador +
-- cargo + nivel + área. Las plantillas creadas antes por el administrador no
-- tienen dueño: quedan INACTIVAS (no se borran; la activación ya no las usa).
-- Idempotente: ADD COLUMN IF NOT EXISTS, DROP/CREATE de índice y restricción.
-- ============================================================================
BEGIN;

SET LOCAL lock_timeout = '10s';

ALTER TABLE public.plantillas_objetivos ADD COLUMN IF NOT EXISTS cedula_evaluador VARCHAR(15)
    REFERENCES public.colaboradores(cedula) ON DELETE RESTRICT;
UPDATE public.plantillas_objetivos SET activa = FALSE WHERE cedula_evaluador IS NULL AND activa;
ALTER TABLE public.plantillas_objetivos DROP CONSTRAINT IF EXISTS plantillas_con_evaluador;
ALTER TABLE public.plantillas_objetivos ADD CONSTRAINT plantillas_con_evaluador
    CHECK (NOT activa OR cedula_evaluador IS NOT NULL);
DROP INDEX IF EXISTS public.ux_plantillas_objetivos_clave;
CREATE UNIQUE INDEX IF NOT EXISTS ux_plantillas_objetivos_equipo ON public.plantillas_objetivos
    (cedula_evaluador, lower(btrim(cargo)), lower(btrim(nivel)), lower(btrim(coalesce(area, ''))));

COMMIT;
