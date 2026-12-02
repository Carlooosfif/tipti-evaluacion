-- ============================================================================
-- 2026-12-02 — Plantillas de objetivos por cargo y nivel
-- ----------------------------------------------------------------------------
-- Lleva una base EXISTENTE al estado que schema.sql describe (último bloque).
-- Quienes comparten cargo y nivel (y área, si se indica) se evalúan con los
-- mismos objetivos, definidos una vez por el administrador. Crea las dos tablas
-- y evaluaciones.plantilla_objetivos_id (NULL en las existentes: ninguna vino de
-- una plantilla). No toca datos.
-- Idempotente: IF NOT EXISTS en tablas, índice y columna; los GRANT se repiten
-- sin efecto.
-- ============================================================================
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.plantillas_objetivos (
    id              SERIAL PRIMARY KEY,
    cargo           VARCHAR(120) NOT NULL CHECK (btrim(cargo) <> ''),
    nivel           VARCHAR(60)  NOT NULL CHECK (btrim(nivel) <> ''),
    area            VARCHAR(80)  CHECK (area IS NULL OR btrim(area) <> ''),  -- NULL = cualquier área
    activa          BOOLEAN NOT NULL DEFAULT TRUE,
    actualizada_por VARCHAR(160) NOT NULL,
    actualizada_en  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Una sola plantilla por cargo + nivel + área, sin distinguir mayúsculas ni
-- espacios de los extremos (así la busca la activación).
CREATE UNIQUE INDEX IF NOT EXISTS ux_plantillas_objetivos_clave ON public.plantillas_objetivos
    (lower(btrim(cargo)), lower(btrim(nivel)), lower(btrim(coalesce(area, ''))));
CREATE TABLE IF NOT EXISTS public.plantilla_objetivos_items (
    plantilla_id        INT NOT NULL REFERENCES public.plantillas_objetivos(id) ON DELETE CASCADE,
    orden               INT NOT NULL CHECK (orden > 0),
    objetivo            VARCHAR(200) NOT NULL CHECK (btrim(objetivo) <> ''),
    palanca             VARCHAR(200),
    unidad              VARCHAR(40),
    sentido             sentido_objetivo NOT NULL DEFAULT 'directa',
    cumplimiento_minimo NUMERIC(12,2) CHECK (cumplimiento_minimo IS NULL OR cumplimiento_minimo <> 'NaN'::numeric),
    cumplimiento_meta   NUMERIC(12,2) NOT NULL CHECK (cumplimiento_meta <> 'NaN'::numeric),
    cumplimiento_supera NUMERIC(12,2) CHECK (cumplimiento_supera IS NULL OR cumplimiento_supera <> 'NaN'::numeric),
    peso_objetivo       NUMERIC(5,2) NOT NULL CHECK (peso_objetivo > 0 AND peso_objetivo <= 100),
    umbrales_modo       TEXT NOT NULL DEFAULT 'auto' CHECK (umbrales_modo IN ('auto', 'manual')),
    PRIMARY KEY (plantilla_id, orden),
    -- En manual, los tres umbrales existen y están en orden según el sentido.
    CONSTRAINT plantilla_umbrales_manuales CHECK (umbrales_modo = 'auto' OR (
        cumplimiento_minimo IS NOT NULL AND cumplimiento_supera IS NOT NULL AND
        CASE WHEN sentido = 'directa'
             THEN cumplimiento_minimo < cumplimiento_meta AND cumplimiento_meta < cumplimiento_supera
             ELSE cumplimiento_minimo > cumplimiento_meta AND cumplimiento_meta > cumplimiento_supera END))
);
ALTER TABLE public.evaluaciones ADD COLUMN IF NOT EXISTS plantilla_objetivos_id INT
    REFERENCES public.plantillas_objetivos(id) ON DELETE RESTRICT;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.plantillas_objetivos, public.plantilla_objetivos_items TO app_rw;
GRANT USAGE, SELECT ON SEQUENCE public.plantillas_objetivos_id_seq TO app_rw;
GRANT SELECT ON public.plantillas_objetivos, public.plantilla_objetivos_items TO analytics_ro;

COMMIT;
