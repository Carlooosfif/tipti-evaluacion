-- ============================================================================
-- 2026-10-27 — Generación de sesión por cuenta (H1/H2, revisión 2026-10-21)
-- ----------------------------------------------------------------------------
-- Lleva una base EXISTENTE al estado que schema.sql ya describe: secuencia
-- seq_sesion_generacion, columna colaboradores.sesion_generacion y el trigger
-- que la incrementa. Idempotente: aplicarla dos veces no cambia nada.
-- Efecto al aplicarla: cada fila recibe una generación nueva y TODOS los JWT
-- emitidos antes dejan de valer (no traen el claim `gen`): todo el mundo
-- vuelve a iniciar sesión una vez. Es lo esperado.
--
-- Todo va calificado con esquema y la función fija su search_path (S1,
-- revisión 2026-10-28): ver el comentario de fn_revocar_sesiones en schema.sql.
-- Una base que aplicó la versión anterior de este archivo queda corregida al
-- volver a aplicarlo (CREATE OR REPLACE y SET DEFAULT).
-- ============================================================================
BEGIN;

CREATE SEQUENCE IF NOT EXISTS public.seq_sesion_generacion AS integer START 1;

-- Con un DEFAULT volátil, PostgreSQL numera cada fila existente al añadirla.
ALTER TABLE public.colaboradores
    ADD COLUMN IF NOT EXISTS sesion_generacion INTEGER NOT NULL
        DEFAULT pg_catalog.nextval('public.seq_sesion_generacion'::regclass);
-- Si la columna ya existía, ADD COLUMN IF NOT EXISTS no toca su DEFAULT.
ALTER TABLE public.colaboradores
    ALTER COLUMN sesion_generacion
        SET DEFAULT pg_catalog.nextval('public.seq_sesion_generacion'::regclass);

CREATE OR REPLACE FUNCTION public.fn_revocar_sesiones() RETURNS TRIGGER
    LANGUAGE plpgsql
    SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.sesion_generacion := pg_catalog.nextval('public.seq_sesion_generacion'::regclass);
    ELSIF (OLD.activo_app AND NOT NEW.activo_app)
       OR NEW.rol IS DISTINCT FROM OLD.rol
       OR NEW.correo IS DISTINCT FROM OLD.correo
       OR (OLD.google_sub IS NOT NULL AND NEW.google_sub IS DISTINCT FROM OLD.google_sub) THEN
        NEW.sesion_generacion := pg_catalog.nextval('public.seq_sesion_generacion'::regclass);
    ELSE
        NEW.sesion_generacion := OLD.sesion_generacion;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_colaboradores_revocar_sesiones ON public.colaboradores;
CREATE TRIGGER trg_colaboradores_revocar_sesiones BEFORE INSERT OR UPDATE ON public.colaboradores
    FOR EACH ROW EXECUTE FUNCTION public.fn_revocar_sesiones();

-- schema.sql lo cubre con su GRANT ... ON ALL SEQUENCES, que solo alcanza a
-- las secuencias que existían al ejecutarlo.
GRANT USAGE, SELECT ON SEQUENCE public.seq_sesion_generacion TO app_rw, analytics_ro;

COMMIT;
