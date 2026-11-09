-- ============================================================================
-- 2026-11-09 — Historial importado (resultados de períodos anteriores por CSV)
-- ----------------------------------------------------------------------------
-- Lleva una base EXISTENTE al estado que schema.sql ya describe (sección 2.5).
-- Plan: docs/revisiones/2026-11-09-csv-historial-plan.md (secciones 0, 5 y 11).
--
-- Crea historial_lotes e historial_importado, el trigger que las valida y el
-- que impide una evaluación en un período ya importado para esa persona.
-- No toca datos: no hay historial previo, así que ninguna evaluación existente
-- puede violar el trigger nuevo. No hace falta detener el backend.
--
-- Idempotente: tablas e índices con IF NOT EXISTS, funciones con CREATE OR
-- REPLACE y triggers con DROP IF EXISTS + CREATE. Sobre una base creada con el
-- schema.sql nuevo no cambia nada.
-- ============================================================================
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.historial_lotes (
    id           SERIAL PRIMARY KEY,
    archivo      VARCHAR(200) NOT NULL CHECK (char_length(btrim(archivo)) > 0),
    sha256       CHAR(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    filas        INT NOT NULL CHECK (filas > 0),
    cargado_por  VARCHAR(160) NOT NULL,
    cargado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.historial_importado (
    id                    SERIAL PRIMARY KEY,
    lote_id               INT NOT NULL REFERENCES public.historial_lotes(id) ON DELETE RESTRICT,
    cedula                VARCHAR(15) NOT NULL REFERENCES public.colaboradores(cedula) ON DELETE RESTRICT,
    anio                  INT NOT NULL CHECK (anio BETWEEN 2000 AND 2100),
    numero_periodo        INT NOT NULL,
    frecuencia            public.frecuencia_evaluacion NOT NULL DEFAULT 'trimestral',
    periodos_por_anio     SMALLINT NOT NULL DEFAULT 4,
    puntaje_objetivos     NUMERIC(4,2),
    puntaje_competencias  NUMERIC(4,2),
    puntaje_final         NUMERIC(4,2) NOT NULL,
    importado_en          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT historial_importado_trimestral_check
        CHECK (frecuencia = 'trimestral' AND periodos_por_anio = 4),
    CONSTRAINT historial_importado_numero_check
        CHECK (numero_periodo BETWEEN 1 AND periodos_por_anio),
    CONSTRAINT historial_importado_puntajes_check
        CHECK (puntaje_final BETWEEN 0 AND 5 AND puntaje_final <> 'NaN'::numeric
           AND (puntaje_objetivos IS NULL
                OR (puntaje_objetivos BETWEEN 0 AND 5 AND puntaje_objetivos <> 'NaN'::numeric))
           AND (puntaje_competencias IS NULL
                OR (puntaje_competencias BETWEEN 0 AND 5 AND puntaje_competencias <> 'NaN'::numeric))),
    CONSTRAINT historial_importado_periodo_unico UNIQUE (cedula, anio, numero_periodo)
);
CREATE INDEX IF NOT EXISTS ix_historial_importado_lote ON public.historial_importado (lote_id);

CREATE OR REPLACE FUNCTION public.fn_historial_importado_valido() RETURNS TRIGGER
    LANGUAGE plpgsql
    SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_rol public.rol_acceso;
    v_no_sujeto BOOLEAN;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'El historial importado no se modifica: se borra el lote y se vuelve a cargar'
            USING ERRCODE = '23514';
    END IF;
    -- CH-01 (revisión 2026-11-08): las dos tablas se comprueban entre sí, así
    -- que dos escritores concurrentes (un historial y una evaluación de la misma
    -- persona y trimestre) no se verían sin confirmar. Un bloqueo por cédula,
    -- COMÚN a los dos triggers, los pone en fila; y en READ COMMITTED cada
    -- sentencia toma una foto nueva, así que el segundo ve lo que confirmó el
    -- primero. Con otro aislamiento la foto podría ser anterior: no se admite.
    IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'El historial importado y las evaluaciones solo se escriben en READ COMMITTED'
            USING ERRCODE = '0A000';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(173027, pg_catalog.hashtext(NEW.cedula));
    SELECT c.rol, c.no_sujeto_evaluacion INTO v_rol, v_no_sujeto
      FROM public.colaboradores c WHERE c.cedula = NEW.cedula;
    IF v_rol IN ('administrador'::public.rol_acceso, 'superadministrador'::public.rol_acceso) THEN
        RAISE EXCEPTION 'La cédula % es una cuenta de sistema, no un sujeto de evaluación', NEW.cedula
            USING ERRCODE = '23514';
    END IF;
    IF v_no_sujeto THEN
        RAISE EXCEPTION 'La cédula % está marcada como no sujeta a evaluación', NEW.cedula
            USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.evaluaciones e
                 JOIN public.config_periodo p ON p.id = e.periodo_id
                WHERE e.cedula = NEW.cedula AND e.anio = NEW.anio
                  AND e.numero_periodo = NEW.numero_periodo
                  AND p.periodos_por_anio = NEW.periodos_por_anio) THEN
        RAISE EXCEPTION 'La cédula % ya tiene una evaluación en el sistema para ese período', NEW.cedula
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_historial_importado_valido ON public.historial_importado;
CREATE TRIGGER trg_historial_importado_valido BEFORE INSERT OR UPDATE ON public.historial_importado
    FOR EACH ROW EXECUTE FUNCTION public.fn_historial_importado_valido();

CREATE OR REPLACE FUNCTION public.fn_evaluacion_sin_historial() RETURNS TRIGGER
    LANGUAGE plpgsql
    SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    -- CH-01: el mismo bloqueo por cédula que fn_historial_importado_valido.
    IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'El historial importado y las evaluaciones solo se escriben en READ COMMITTED'
            USING ERRCODE = '0A000';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(173027, pg_catalog.hashtext(NEW.cedula));
    IF EXISTS (SELECT 1 FROM public.historial_importado h
                 JOIN public.config_periodo p ON p.id = NEW.periodo_id
                WHERE h.cedula = NEW.cedula AND h.anio = NEW.anio
                  AND h.numero_periodo = NEW.numero_periodo
                  AND h.periodos_por_anio = p.periodos_por_anio) THEN
        RAISE EXCEPTION 'La cédula % ya tiene un resultado importado para ese período', NEW.cedula
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_evaluacion_sin_historial ON public.evaluaciones;
CREATE TRIGGER trg_evaluacion_sin_historial
    BEFORE INSERT OR UPDATE OF cedula, periodo_id, anio, numero_periodo ON public.evaluaciones
    FOR EACH ROW EXECUTE FUNCTION public.fn_evaluacion_sin_historial();

-- Borrar historial solo por el camino auditado: la fila con su lote completo y
-- el lote con su evento de bitácora en la misma transacción (ver schema.sql).
CREATE OR REPLACE FUNCTION public.fn_historial_lote_borrado_auditado() RETURNS TRIGGER
    LANGUAGE plpgsql
    SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.bitacora b
                    WHERE b.accion = 'eliminar_lote_historial'
                      AND b.creado_en = pg_catalog.now()
                      AND b.detalle ->> 'lote_id' = OLD.id::text) THEN
        RAISE EXCEPTION 'El lote de historial % solo se borra con su evento en la bitácora (eliminar_lote_historial)', OLD.id
            USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS trg_historial_lote_borrado_auditado ON public.historial_lotes;
CREATE TRIGGER trg_historial_lote_borrado_auditado BEFORE DELETE ON public.historial_lotes
    FOR EACH ROW EXECUTE FUNCTION public.fn_historial_lote_borrado_auditado();

CREATE OR REPLACE FUNCTION public.fn_historial_fila_borrada_con_lote() RETURNS TRIGGER
    LANGUAGE plpgsql
    SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.historial_lotes l WHERE l.id = OLD.lote_id) THEN
        RAISE EXCEPTION 'Una fila de historial importado solo se borra con su lote completo (lote %)', OLD.lote_id
            USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_historial_fila_borrada_con_lote ON public.historial_importado;
CREATE CONSTRAINT TRIGGER trg_historial_fila_borrada_con_lote AFTER DELETE ON public.historial_importado
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION public.fn_historial_fila_borrada_con_lote();

-- Privilegios: los mismos que schema.sql deja tras sus GRANT ON ALL TABLES y
-- ON ALL SEQUENCES (también USAGE/SELECT de las secuencias para analytics_ro,
-- verificación manual 2026-11-09).
GRANT SELECT, INSERT, DELETE ON public.historial_lotes, public.historial_importado TO app_rw;
REVOKE UPDATE ON public.historial_lotes, public.historial_importado FROM app_rw;
GRANT USAGE, SELECT ON SEQUENCE public.historial_lotes_id_seq, public.historial_importado_id_seq TO app_rw;
GRANT SELECT ON public.historial_lotes, public.historial_importado TO analytics_ro;
GRANT USAGE, SELECT ON SEQUENCE public.historial_lotes_id_seq, public.historial_importado_id_seq TO analytics_ro;

COMMIT;
