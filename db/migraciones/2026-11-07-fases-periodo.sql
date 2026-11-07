-- ============================================================================
-- 2026-11-07 — Fases del período y reapertura con plazo
-- ----------------------------------------------------------------------------
-- Lleva una base EXISTENTE al estado que schema.sql ya describe. Plan:
-- docs/revisiones/2026-11-07-fases-periodo-plan.md (secciones 3 y 9, D6).
--
-- APLICAR CON EL BACKEND DETENIDO: amplía los CHECK de la outbox, y el código
-- anterior reemplaza objetivos con DELETE + INSERT, cosa que el trigger nuevo
-- rechaza en una evaluación confirmada.
--
-- Datos existentes (solo la PRIMERA vez, la que añade config_periodo.fase):
--   * período en configuración: sin fase; activo o cerrado: fase 'evaluacion'
--     (los evaluadores de un período activo ya están trabajando en él);
--   * evaluación 'lista' o sellada, con objetivos: confirmada por 'migracion';
--   * en_progreso o reabierta con objetivos COMPLETOS: confirmada por 'migracion';
--   * con objetivos incompletos o sin ellos: sin confirmar, y lo dice un NOTICE;
--   * reabierta: plazo = hoy en America/Guayaquil + 3. No se envían correos: para
--     avisar al evaluador con la fecha, el administrador usa «Extender plazo».
-- NO toca umbrales, puntajes, resultados, sellos ni la bitácora previa.
--
-- Pensada para un runner CON registro (deploy_control.migrations): cada archivo se
-- aplica una vez. Reaplicar a mano una migración ANTERIOR que reinstala los CHECK
-- de la outbox (2026-10-28, 2026-10-29-outbox-…) sobre una base que ya usa los
-- tipos o el motivo nuevos fallaría con 23514 (FP-04, revisión 2026-11-06).
--
-- Idempotente: el relleno de datos solo corre si la columna `fase` no existía
-- (la transacción es atómica: si existe, el relleno ya se hizo). Si corriera
-- siempre, una segunda aplicación volvería a confirmar lo que el administrador
-- hubiera desbloqueado. Sobre una base creada con el schema.sql nuevo, no cambia
-- nada.
-- ============================================================================
BEGIN;

SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
                    WHERE n.nspname = 'public' AND t.typname = 'fase_periodo') THEN
        CREATE TYPE public.fase_periodo AS ENUM ('definicion_objetivos', 'evaluacion');
    END IF;
END $$;

ALTER TABLE public.config_empresa
    ADD COLUMN IF NOT EXISTS dias_plazo_reapertura SMALLINT NOT NULL DEFAULT 3;
ALTER TABLE public.evaluaciones
    ADD COLUMN IF NOT EXISTS objetivos_confirmados_en TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS objetivos_confirmados_por VARCHAR(160),
    ADD COLUMN IF NOT EXISTS plazo_edicion_hasta DATE;

-- Relleno, ANTES de los CHECK y de los triggers.
DO $$
DECLARE
    v_periodos_evaluacion INT;
    v_confirmadas_cerradas INT;
    v_confirmadas_completas INT;
    v_sin_confirmar INT;
    v_reabiertas INT;
    v_fila RECORD;
    v_hoy DATE := (pg_catalog.now() AT TIME ZONE 'America/Guayaquil')::date;
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'config_periodo' AND column_name = 'fase') THEN
        RETURN;
    END IF;

    LOCK TABLE public.config_periodo, public.evaluaciones, public.detalle_objetivos,
               public.notificaciones_outbox, public.bitacora IN SHARE ROW EXCLUSIVE MODE;

    ALTER TABLE public.config_periodo ADD COLUMN fase public.fase_periodo;

    UPDATE public.config_periodo SET fase = 'evaluacion' WHERE estado <> 'configuracion';
    GET DIAGNOSTICS v_periodos_evaluacion = ROW_COUNT;

    UPDATE public.evaluaciones
       SET objetivos_confirmados_en = COALESCE(fecha_lista, pg_catalog.now()),
           objetivos_confirmados_por = 'migracion'
     WHERE usa_objetivos AND (estado = 'lista' OR cerrada_en IS NOT NULL);
    GET DIAGNOSTICS v_confirmadas_cerradas = ROW_COUNT;

    UPDATE public.evaluaciones e
       SET objetivos_confirmados_en = pg_catalog.now(),
           objetivos_confirmados_por = 'migracion'
     WHERE e.usa_objetivos AND e.objetivos_confirmados_en IS NULL
       AND EXISTS (SELECT 1 FROM public.detalle_objetivos o WHERE o.evaluacion_id = e.id)
       AND NOT EXISTS (SELECT 1 FROM public.detalle_objetivos o
                        WHERE o.evaluacion_id = e.id
                          AND (o.cumplimiento_minimo IS NULL OR o.cumplimiento_meta IS NULL
                               OR o.cumplimiento_supera IS NULL))
       AND (SELECT SUM(o.peso_objetivo) FROM public.detalle_objetivos o WHERE o.evaluacion_id = e.id) = 100;
    GET DIAGNOSTICS v_confirmadas_completas = ROW_COUNT;

    SELECT COUNT(*) INTO v_sin_confirmar
      FROM public.evaluaciones e JOIN public.config_periodo p ON p.id = e.periodo_id
     WHERE p.estado = 'activo' AND e.usa_objetivos AND e.objetivos_confirmados_en IS NULL;
    FOR v_fila IN
        SELECT e.id, e.nombre_colaborador, e.cedula_evaluador_actual
          FROM public.evaluaciones e JOIN public.config_periodo p ON p.id = e.periodo_id
         WHERE p.estado = 'activo' AND e.usa_objetivos AND e.objetivos_confirmados_en IS NULL
         ORDER BY e.id
    LOOP
        RAISE NOTICE 'Sin confirmar en el período activo: evaluación % (%), evaluador %',
            v_fila.id, v_fila.nombre_colaborador, v_fila.cedula_evaluador_actual;
    END LOOP;

    UPDATE public.evaluaciones SET plazo_edicion_hasta = v_hoy + 3 WHERE estado = 'reabierta';
    GET DIAGNOSTICS v_reabiertas = ROW_COUNT;
    FOR v_fila IN SELECT id, nombre_colaborador FROM public.evaluaciones WHERE estado = 'reabierta' ORDER BY id LOOP
        RAISE NOTICE 'Reabierta con plazo hasta %: evaluación % (%)', v_hoy + 3, v_fila.id, v_fila.nombre_colaborador;
    END LOOP;

    INSERT INTO public.bitacora (usuario, accion, detalle)
    VALUES ('sistema', 'migrar_fases_periodo', pg_catalog.jsonb_build_object(
        'periodos_en_evaluacion', v_periodos_evaluacion,
        'confirmadas_listas_o_selladas', v_confirmadas_cerradas,
        'confirmadas_completas', v_confirmadas_completas,
        'sin_confirmar_en_periodo_activo', v_sin_confirmar,
        'reabiertas_con_plazo', v_reabiertas,
        'plazo', v_hoy + 3));
END $$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'config_empresa_dias_plazo_reapertura_check') THEN
        ALTER TABLE public.config_empresa ADD CONSTRAINT config_empresa_dias_plazo_reapertura_check
            CHECK (dias_plazo_reapertura BETWEEN 1 AND 60);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'config_periodo_fase_check') THEN
        ALTER TABLE public.config_periodo ADD CONSTRAINT config_periodo_fase_check
            CHECK ((estado = 'configuracion' AND fase IS NULL)
                OR (estado = 'activo' AND fase IS NOT NULL)
                OR (estado = 'cerrado' AND fase IS NOT DISTINCT FROM 'evaluacion'::public.fase_periodo));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evaluaciones_confirmacion_check') THEN
        ALTER TABLE public.evaluaciones ADD CONSTRAINT evaluaciones_confirmacion_check
            CHECK ((objetivos_confirmados_en IS NULL) = (objetivos_confirmados_por IS NULL));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evaluaciones_confirmacion_aplica_check') THEN
        ALTER TABLE public.evaluaciones ADD CONSTRAINT evaluaciones_confirmacion_aplica_check
            CHECK (objetivos_confirmados_en IS NULL OR usa_objetivos);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evaluaciones_lista_confirmada_check') THEN
        ALTER TABLE public.evaluaciones ADD CONSTRAINT evaluaciones_lista_confirmada_check
            CHECK (estado <> 'lista' OR NOT usa_objetivos OR objetivos_confirmados_en IS NOT NULL);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evaluaciones_plazo_check') THEN
        ALTER TABLE public.evaluaciones ADD CONSTRAINT evaluaciones_plazo_check
            CHECK ((estado = 'reabierta') = (plazo_edicion_hasta IS NOT NULL));
    END IF;
END $$;

-- Las mismas funciones que schema.sql (S1: nombres calificados y search_path propio).
CREATE OR REPLACE FUNCTION public.fn_periodo_transicion() RETURNS TRIGGER
    LANGUAGE plpgsql
    SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF NEW.estado IS NOT DISTINCT FROM OLD.estado AND NEW.fase IS NOT DISTINCT FROM OLD.fase THEN
        RETURN NEW;
    END IF;
    IF (OLD.estado = 'configuracion' AND NEW.estado = 'activo' AND NEW.fase = 'definicion_objetivos')
       OR (OLD.estado = 'activo' AND OLD.fase = 'definicion_objetivos'
           AND NEW.estado = 'activo' AND NEW.fase = 'evaluacion')
       OR (OLD.estado = 'activo' AND OLD.fase = 'evaluacion'
           AND NEW.estado = 'cerrado' AND NEW.fase = 'evaluacion')
       OR (OLD.estado = 'cerrado' AND NEW.estado = 'activo' AND NEW.fase = 'evaluacion') THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Transición de período no válida: %/% -> %/%',
        OLD.estado, OLD.fase, NEW.estado, NEW.fase USING ERRCODE = '23514';
END;
$$;
DROP TRIGGER IF EXISTS trg_periodo_transicion ON public.config_periodo;
CREATE TRIGGER trg_periodo_transicion BEFORE UPDATE ON public.config_periodo
    FOR EACH ROW EXECUTE FUNCTION public.fn_periodo_transicion();

CREATE OR REPLACE FUNCTION public.fn_evaluacion_transicion() RETURNS TRIGGER
    LANGUAGE plpgsql
    SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_fase public.fase_periodo;
BEGIN
    IF NEW.estado IS NOT DISTINCT FROM OLD.estado THEN
        RETURN NEW;
    END IF;
    IF NOT ((OLD.estado = 'en_progreso' AND NEW.estado = 'lista')
         OR (OLD.estado = 'lista' AND NEW.estado = 'reabierta')
         OR (OLD.estado = 'reabierta' AND NEW.estado = 'lista')) THEN
        RAISE EXCEPTION 'Transición de evaluación no válida: % -> %', OLD.estado, NEW.estado
            USING ERRCODE = '23514';
    END IF;
    IF NEW.estado = 'lista' THEN
        SELECT p.fase INTO v_fase FROM public.config_periodo p WHERE p.id = NEW.periodo_id;
        IF v_fase IS DISTINCT FROM 'evaluacion'::public.fase_periodo THEN
            RAISE EXCEPTION 'Una evaluación solo se marca lista con el período en fase de evaluación'
                USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_evaluacion_transicion ON public.evaluaciones;
CREATE TRIGGER trg_evaluacion_transicion BEFORE UPDATE OF estado ON public.evaluaciones
    FOR EACH ROW EXECUTE FUNCTION public.fn_evaluacion_transicion();

CREATE OR REPLACE FUNCTION public.fn_detalle_objetivos_bloqueo() RETURNS TRIGGER
    LANGUAGE plpgsql
    SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_evaluacion INT;
    v_confirmados TIMESTAMPTZ;
BEGIN
    -- FP-02 (revisión 2026-11-06): un objetivo no cambia de evaluación. Si pudiera,
    -- moverlo DESDE una sin confirmar metería un objetivo en una confirmada.
    IF TG_OP = 'UPDATE' AND NEW.evaluacion_id IS DISTINCT FROM OLD.evaluacion_id THEN
        RAISE EXCEPTION 'Un objetivo no se traslada de una evaluación a otra' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'UPDATE'
       AND NEW.orden IS NOT DISTINCT FROM OLD.orden
       AND NEW.objetivo IS NOT DISTINCT FROM OLD.objetivo
       AND NEW.palanca IS NOT DISTINCT FROM OLD.palanca
       AND NEW.cumplimiento_minimo IS NOT DISTINCT FROM OLD.cumplimiento_minimo
       AND NEW.cumplimiento_meta IS NOT DISTINCT FROM OLD.cumplimiento_meta
       AND NEW.cumplimiento_supera IS NOT DISTINCT FROM OLD.cumplimiento_supera
       AND NEW.unidad IS NOT DISTINCT FROM OLD.unidad
       AND NEW.sentido IS NOT DISTINCT FROM OLD.sentido
       AND NEW.peso_objetivo IS NOT DISTINCT FROM OLD.peso_objetivo
       AND NEW.umbrales_modo IS NOT DISTINCT FROM OLD.umbrales_modo THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' THEN v_evaluacion := NEW.evaluacion_id; ELSE v_evaluacion := OLD.evaluacion_id; END IF;
    SELECT e.objetivos_confirmados_en INTO v_confirmados
      FROM public.evaluaciones e WHERE e.id = v_evaluacion FOR SHARE;
    IF v_confirmados IS NOT NULL THEN
        RAISE EXCEPTION 'Los objetivos de la evaluación % están confirmados; solo el administrador puede desbloquearlos',
            v_evaluacion USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_detalle_objetivos_bloqueo ON public.detalle_objetivos;
CREATE TRIGGER trg_detalle_objetivos_bloqueo BEFORE INSERT OR UPDATE OR DELETE ON public.detalle_objetivos
    FOR EACH ROW EXECUTE FUNCTION public.fn_detalle_objetivos_bloqueo();

-- Outbox: las listas solo CRECEN, así que ninguna fila existente deja de cumplirlas.
ALTER TABLE public.notificaciones_outbox DROP CONSTRAINT IF EXISTS notificaciones_outbox_tipo_check;
ALTER TABLE public.notificaciones_outbox ADD CONSTRAINT notificaciones_outbox_tipo_check
    CHECK (tipo IN ('lanzamiento','evaluacion_lista','recordatorio',
                    'inicio_evaluacion','objetivos_desbloqueados',
                    'reapertura_evaluacion','plazo_por_vencer'));
ALTER TABLE public.notificaciones_outbox DROP CONSTRAINT IF EXISTS notificaciones_outbox_cancelacion_check;
ALTER TABLE public.notificaciones_outbox ADD CONSTRAINT notificaciones_outbox_cancelacion_check
    CHECK ((estado = 'cancelado') = (motivo_cancelacion IS NOT NULL)
           AND (motivo_cancelacion IS NULL OR motivo_cancelacion IN
                ('cuenta_inexistente','cuenta_inactiva','sin_permiso','sin_pendientes',
                 'sin_asignaciones','ya_no_lista','plantilla_retirada','sin_destinatario',
                 'destinatario_no_permitido','plazo_cambiado')));
ALTER TABLE public.notificaciones_outbox DROP CONSTRAINT IF EXISTS notificaciones_outbox_enviable_check;
ALTER TABLE public.notificaciones_outbox ADD CONSTRAINT notificaciones_outbox_enviable_check
    CHECK (estado NOT IN ('pendiente','enviando')
           OR (cedula_destinatario IS NOT NULL
               AND CASE WHEN tipo IN ('evaluacion_lista','objetivos_desbloqueados',
                                      'reapertura_evaluacion','plazo_por_vencer')
                        THEN contexto ? 'evaluacion_id'
                        ELSE contexto ? 'periodo_id' END));

COMMIT;
