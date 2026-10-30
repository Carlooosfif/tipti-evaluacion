-- ============================================================================
-- 2026-10-29 — Códigos de acceso por correo (AUTH_MODE=correo)
-- ----------------------------------------------------------------------------
-- Lleva una base EXISTENTE al estado que schema.sql ya describe: la tabla
-- codigos_acceso, su índice de un código vigente por cuenta, los permisos de
-- app_rw y la exclusión de analytics_ro. Plan:
-- docs/revisiones/2026-10-29-login-correo-plan.md.
--
-- Idempotente: CREATE ... IF NOT EXISTS, y GRANT/REVOKE son repetibles.
-- No toca datos: la tabla nace vacía.
-- ============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.codigos_acceso (
    id             BIGSERIAL PRIMARY KEY,
    cedula         VARCHAR(15) NOT NULL REFERENCES public.colaboradores(cedula),
    hash           BYTEA NOT NULL CONSTRAINT codigos_acceso_hash_check CHECK (octet_length(hash) = 32),
    creado_en      TIMESTAMPTZ NOT NULL DEFAULT now(),
    expira_en      TIMESTAMPTZ NOT NULL,
    intentos       SMALLINT NOT NULL DEFAULT 0
                   CONSTRAINT codigos_acceso_intentos_check CHECK (intentos BETWEEN 0 AND 5),
    usado_en       TIMESTAMPTZ,
    invalidado_en  TIMESTAMPTZ,
    CONSTRAINT codigos_acceso_vigencia_check
        CHECK (expira_en > creado_en AND expira_en <= creado_en + interval '10 minutes'),
    CONSTRAINT codigos_acceso_final_check CHECK (usado_en IS NULL OR invalidado_en IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_codigo_acceso_vigente ON public.codigos_acceso (cedula)
    WHERE usado_en IS NULL AND invalidado_en IS NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.codigos_acceso TO app_rw;
GRANT USAGE, SELECT ON SEQUENCE public.codigos_acceso_id_seq TO app_rw;
REVOKE ALL ON public.codigos_acceso FROM analytics_ro;
REVOKE ALL ON SEQUENCE public.codigos_acceso_id_seq FROM analytics_ro;

COMMIT;
