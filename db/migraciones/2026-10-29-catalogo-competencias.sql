-- ============================================================================
-- 2026-10-29 — Catálogo de competencias: nombre único y nada vacío
-- ----------------------------------------------------------------------------
-- Bug «al agregar una competencia a un formato, no se guarda» (bitácora
-- técnica, 2026-10-29). Lleva una base EXISTENTE al estado que schema.sql ya
-- describe:
--   * función public.recortar_blancos(): la ÚNICA definición de «blanco»
--     (la de String.trim() de JavaScript: espacio, tabulaciones, saltos de
--     línea, NBSP y demás espacios Unicode). btrim() a secas solo quitaba el
--     espacio ordinario (revisión 2026-10-28-competencias, C1);
--   * índice único (formato_id, lower(recortar_blancos(competencia))): no hay
--     dos competencias con el mismo nombre en un formato, sin distinguir
--     mayúsculas ni blancos de los extremos;
--   * CHECK: ni el nombre de una competencia ni un ítem pueden estar vacíos o
--     ser solo blancos.
--
-- NO CORRIGE DATOS. Si la base ya tiene duplicados o vacíos, la migración
-- FALLA con un mensaje que dice cuáles son, y no cambia nada: decidir qué
-- competencia sobra, o qué texto lleva un ítem vacío, es una decisión del
-- administrador, no de un script. Se corrigen desde «Formatos > Catálogo de
-- competencias» (o a mano) y se vuelve a aplicar.
--
-- Idempotente: el índice y los CHECK se RECREAN siempre (tras el diagnóstico)
-- con la definición de arriba. Así una base que aplicó la primera versión de
-- este archivo, con btrim() a secas, queda corregida, y aplicarlo otra vez
-- deja exactamente el mismo estado. No toca filas.
-- ============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.recortar_blancos(texto text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT pg_catalog.btrim(texto, E' \t\n\u000B\f\r                 　﻿')
$$;

DO $$
DECLARE
    problemas TEXT;
BEGIN
    SELECT string_agg(linea, E'\n' ORDER BY linea) INTO problemas FROM (
        SELECT format('  - formato %s: competencia repetida «%s» (%s veces, órdenes %s)',
                      f.codigo, min(public.recortar_blancos(cc.competencia)), count(*),
                      string_agg(cc.orden::text, ', ' ORDER BY cc.orden)) AS linea
          FROM public.catalogo_competencias cc
          JOIN public.formatos f ON f.id = cc.formato_id
         -- Los nombres vacíos tienen su propia línea («sin nombre»): no se
         -- agrupan entre sí como una «repetida «»».
         WHERE public.recortar_blancos(cc.competencia) <> ''
         GROUP BY f.codigo, cc.formato_id, lower(public.recortar_blancos(cc.competencia))
        HAVING count(*) > 1
        UNION ALL
        SELECT format('  - formato %s: competencia de orden %s sin nombre', f.codigo, cc.orden)
          FROM public.catalogo_competencias cc
          JOIN public.formatos f ON f.id = cc.formato_id
         WHERE public.recortar_blancos(cc.competencia) = ''
        UNION ALL
        SELECT format('  - formato %s: competencia «%s», ítem %s vacío', f.codigo, cc.competencia, ci.orden)
          FROM public.catalogo_competencia_items ci
          JOIN public.catalogo_competencias cc ON cc.id = ci.competencia_id
          JOIN public.formatos f ON f.id = cc.formato_id
         WHERE public.recortar_blancos(ci.descripcion) = ''
    ) t;
    IF problemas IS NOT NULL THEN
        RAISE EXCEPTION E'El catálogo de competencias tiene datos que esta migración no puede corregir sola:\n%\nCorrígelos desde Formatos > Catálogo de competencias y vuelve a aplicar la migración. No se ha cambiado nada.',
            problemas;
    END IF;
END $$;

ALTER TABLE public.catalogo_competencias DROP CONSTRAINT IF EXISTS catalogo_competencias_nombre_no_vacio;
ALTER TABLE public.catalogo_competencias ADD CONSTRAINT catalogo_competencias_nombre_no_vacio
    CHECK (public.recortar_blancos(competencia) <> '');
ALTER TABLE public.catalogo_competencia_items DROP CONSTRAINT IF EXISTS catalogo_competencia_items_no_vacio;
ALTER TABLE public.catalogo_competencia_items ADD CONSTRAINT catalogo_competencia_items_no_vacio
    CHECK (public.recortar_blancos(descripcion) <> '');
DROP INDEX IF EXISTS public.ux_catalogo_competencias_nombre;
CREATE UNIQUE INDEX ux_catalogo_competencias_nombre
    ON public.catalogo_competencias (formato_id, lower(public.recortar_blancos(competencia)));

COMMIT;
