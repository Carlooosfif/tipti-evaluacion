-- No sanea datos ni recalcula resultados históricos. Ejecutar con ON_ERROR_STOP.
BEGIN;
LOCK TABLE public.config_periodo, public.evaluaciones, public.detalle_objetivos, public.detalle_competencias IN ACCESS EXCLUSIVE MODE;
DO $lote1$
DECLARE violaciones text;
BEGIN
SELECT string_agg(tabla || ':' || id || ' [' || regla || ']', E'\n' ORDER BY tabla,id,regla) INTO violaciones FROM (
SELECT 'config_periodo' AS tabla, id, 'lote1_cadencia' AS regla FROM public.config_periodo WHERE NOT (periodos_por_anio = CASE frecuencia WHEN 'anual' THEN 1 WHEN 'semestral' THEN 2 WHEN 'cuatrimestral' THEN 3 WHEN 'trimestral' THEN 4 WHEN 'bimensual' THEN 6 WHEN 'mensual' THEN 12 END)
UNION ALL
SELECT 'evaluaciones' AS tabla, id, 'lote1_pesos' AS regla FROM public.evaluaciones WHERE NOT (peso_objetivos BETWEEN 0 AND 100 AND peso_competencias BETWEEN 0 AND 100 AND peso_objetivos + peso_competencias = 100 AND usa_objetivos = (peso_objetivos > 0) AND usa_competencias = (peso_competencias > 0))
UNION ALL
SELECT 'evaluaciones' AS tabla, id, 'lote1_puntaje_objetivos' AS regla FROM public.evaluaciones WHERE NOT ((puntaje_objetivos IS NULL OR (puntaje_objetivos BETWEEN 0 AND 5 AND (puntaje_objetivos IS NULL OR puntaje_objetivos <> 'NaN'::numeric))))
UNION ALL
SELECT 'evaluaciones' AS tabla, id, 'lote1_puntaje_competencias' AS regla FROM public.evaluaciones WHERE NOT ((puntaje_competencias IS NULL OR (puntaje_competencias BETWEEN 0 AND 5 AND (puntaje_competencias IS NULL OR puntaje_competencias <> 'NaN'::numeric))))
UNION ALL
SELECT 'evaluaciones' AS tabla, id, 'lote1_puntaje_final' AS regla FROM public.evaluaciones WHERE NOT ((puntaje_final IS NULL OR (puntaje_final BETWEEN 0 AND 5 AND (puntaje_final IS NULL OR puntaje_final <> 'NaN'::numeric))))
UNION ALL
SELECT 'evaluaciones' AS tabla, id, 'lote1_puntaje_al_cierre' AS regla FROM public.evaluaciones WHERE NOT ((puntaje_al_cierre IS NULL OR (puntaje_al_cierre BETWEEN 0 AND 5 AND (puntaje_al_cierre IS NULL OR puntaje_al_cierre <> 'NaN'::numeric))))
UNION ALL
SELECT 'evaluaciones' AS tabla, id, 'lote1_lista' AS regla FROM public.evaluaciones WHERE NOT (estado <> 'lista' OR (puntaje_final IS NOT NULL AND fecha_lista IS NOT NULL AND (NOT usa_objetivos OR puntaje_objetivos IS NOT NULL) AND (NOT usa_competencias OR puntaje_competencias IS NOT NULL)))
UNION ALL
SELECT 'evaluaciones' AS tabla, id, 'lote1_textos' AS regla FROM public.evaluaciones WHERE NOT ((observaciones IS NULL OR char_length(observaciones) <= 5000) AND (ultima_correccion_motivo IS NULL OR char_length(ultima_correccion_motivo) <= 1000))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_peso' AS regla FROM public.detalle_objetivos WHERE NOT (peso_objetivo > 0 AND peso_objetivo <= 100)
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_cumplimiento_minimo' AS regla FROM public.detalle_objetivos WHERE NOT ((cumplimiento_minimo IS NULL OR cumplimiento_minimo <> 'NaN'::numeric))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_cumplimiento_meta' AS regla FROM public.detalle_objetivos WHERE NOT ((cumplimiento_meta IS NULL OR cumplimiento_meta <> 'NaN'::numeric))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_cumplimiento_supera' AS regla FROM public.detalle_objetivos WHERE NOT ((cumplimiento_supera IS NULL OR cumplimiento_supera <> 'NaN'::numeric))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_resultado_alcanzado' AS regla FROM public.detalle_objetivos WHERE NOT ((resultado_alcanzado IS NULL OR resultado_alcanzado <> 'NaN'::numeric))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_puntaje' AS regla FROM public.detalle_objetivos WHERE NOT ((puntaje IS NULL OR (puntaje BETWEEN 0 AND 5 AND (puntaje IS NULL OR puntaje <> 'NaN'::numeric))))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_puntaje_ponderado' AS regla FROM public.detalle_objetivos WHERE NOT ((puntaje_ponderado IS NULL OR (puntaje_ponderado BETWEEN 0 AND 5 AND (puntaje_ponderado IS NULL OR puntaje_ponderado <> 'NaN'::numeric))))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_textos' AS regla FROM public.detalle_objetivos WHERE NOT (char_length(btrim(objetivo, chr(9) || chr(10) || chr(11) || chr(12) || chr(13) || chr(32) || chr(160) || chr(5760) || chr(8192) || chr(8193) || chr(8194) || chr(8195) || chr(8196) || chr(8197) || chr(8198) || chr(8199) || chr(8200) || chr(8201) || chr(8202) || chr(8232) || chr(8233) || chr(8239) || chr(8287) || chr(12288) || chr(65279))) > 0 AND (comentario IS NULL OR char_length(comentario) <= 2000))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_metas' AS regla FROM public.detalle_objetivos WHERE NOT ((cumplimiento_minimo IS NULL OR cumplimiento_meta IS NULL OR (sentido = 'directa' AND cumplimiento_minimo < cumplimiento_meta) OR (sentido = 'indirecta' AND cumplimiento_minimo > cumplimiento_meta)) AND (cumplimiento_meta IS NULL OR cumplimiento_supera IS NULL OR (sentido = 'directa' AND cumplimiento_meta < cumplimiento_supera) OR (sentido = 'indirecta' AND cumplimiento_meta > cumplimiento_supera)) AND (cumplimiento_minimo IS NULL OR cumplimiento_supera IS NULL OR (sentido = 'directa' AND cumplimiento_minimo < cumplimiento_supera) OR (sentido = 'indirecta' AND cumplimiento_minimo > cumplimiento_supera)))
UNION ALL
SELECT 'detalle_competencias' AS tabla, id, 'lote1_textos' AS regla FROM public.detalle_competencias WHERE NOT (comentario IS NULL OR char_length(comentario) <= 2000)
UNION ALL
SELECT 'detalle_competencias' AS tabla, id, 'lote1_finito' AS regla FROM public.detalle_competencias WHERE NOT ((puntaje IS NULL OR puntaje <> 'NaN'::numeric))
UNION ALL
SELECT 'evaluaciones', e.id, 'lote1_periodo_snapshot' FROM public.evaluaciones e JOIN public.config_periodo p ON p.id=e.periodo_id WHERE (e.anio,e.numero_periodo) IS DISTINCT FROM (p.anio,p.numero_periodo)
) invalidos;
IF violaciones IS NOT NULL THEN RAISE EXCEPTION 'LOTE 1: datos incompatibles:%', E'\n' || violaciones; END IF;
END
$lote1$;
ALTER TABLE public.detalle_objetivos ALTER COLUMN puntaje_ponderado TYPE numeric(8,4);
DO $lote1$
BEGIN
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.config_periodo'::regclass AND conname='lote1_cadencia') THEN
ALTER TABLE public.config_periodo ADD CONSTRAINT lote1_cadencia CHECK (periodos_por_anio = CASE frecuencia WHEN 'anual' THEN 1 WHEN 'semestral' THEN 2 WHEN 'cuatrimestral' THEN 3 WHEN 'trimestral' THEN 4 WHEN 'bimensual' THEN 6 WHEN 'mensual' THEN 12 END);
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.evaluaciones'::regclass AND conname='lote1_pesos') THEN
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_pesos CHECK (peso_objetivos BETWEEN 0 AND 100 AND peso_competencias BETWEEN 0 AND 100 AND peso_objetivos + peso_competencias = 100 AND usa_objetivos = (peso_objetivos > 0) AND usa_competencias = (peso_competencias > 0));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.evaluaciones'::regclass AND conname='lote1_puntaje_objetivos') THEN
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_puntaje_objetivos CHECK ((puntaje_objetivos IS NULL OR (puntaje_objetivos BETWEEN 0 AND 5 AND (puntaje_objetivos IS NULL OR puntaje_objetivos <> 'NaN'::numeric))));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.evaluaciones'::regclass AND conname='lote1_puntaje_competencias') THEN
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_puntaje_competencias CHECK ((puntaje_competencias IS NULL OR (puntaje_competencias BETWEEN 0 AND 5 AND (puntaje_competencias IS NULL OR puntaje_competencias <> 'NaN'::numeric))));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.evaluaciones'::regclass AND conname='lote1_puntaje_final') THEN
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_puntaje_final CHECK ((puntaje_final IS NULL OR (puntaje_final BETWEEN 0 AND 5 AND (puntaje_final IS NULL OR puntaje_final <> 'NaN'::numeric))));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.evaluaciones'::regclass AND conname='lote1_puntaje_al_cierre') THEN
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_puntaje_al_cierre CHECK ((puntaje_al_cierre IS NULL OR (puntaje_al_cierre BETWEEN 0 AND 5 AND (puntaje_al_cierre IS NULL OR puntaje_al_cierre <> 'NaN'::numeric))));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.evaluaciones'::regclass AND conname='lote1_lista') THEN
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_lista CHECK (estado <> 'lista' OR (puntaje_final IS NOT NULL AND fecha_lista IS NOT NULL AND (NOT usa_objetivos OR puntaje_objetivos IS NOT NULL) AND (NOT usa_competencias OR puntaje_competencias IS NOT NULL)));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.evaluaciones'::regclass AND conname='lote1_textos') THEN
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_textos CHECK ((observaciones IS NULL OR char_length(observaciones) <= 5000) AND (ultima_correccion_motivo IS NULL OR char_length(ultima_correccion_motivo) <= 1000));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.detalle_objetivos'::regclass AND conname='lote1_peso') THEN
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_peso CHECK (peso_objetivo > 0 AND peso_objetivo <= 100);
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.detalle_objetivos'::regclass AND conname='lote1_cumplimiento_minimo') THEN
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_cumplimiento_minimo CHECK ((cumplimiento_minimo IS NULL OR cumplimiento_minimo <> 'NaN'::numeric));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.detalle_objetivos'::regclass AND conname='lote1_cumplimiento_meta') THEN
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_cumplimiento_meta CHECK ((cumplimiento_meta IS NULL OR cumplimiento_meta <> 'NaN'::numeric));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.detalle_objetivos'::regclass AND conname='lote1_cumplimiento_supera') THEN
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_cumplimiento_supera CHECK ((cumplimiento_supera IS NULL OR cumplimiento_supera <> 'NaN'::numeric));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.detalle_objetivos'::regclass AND conname='lote1_resultado_alcanzado') THEN
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_resultado_alcanzado CHECK ((resultado_alcanzado IS NULL OR resultado_alcanzado <> 'NaN'::numeric));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.detalle_objetivos'::regclass AND conname='lote1_puntaje') THEN
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_puntaje CHECK ((puntaje IS NULL OR (puntaje BETWEEN 0 AND 5 AND (puntaje IS NULL OR puntaje <> 'NaN'::numeric))));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.detalle_objetivos'::regclass AND conname='lote1_puntaje_ponderado') THEN
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_puntaje_ponderado CHECK ((puntaje_ponderado IS NULL OR (puntaje_ponderado BETWEEN 0 AND 5 AND (puntaje_ponderado IS NULL OR puntaje_ponderado <> 'NaN'::numeric))));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.detalle_objetivos'::regclass AND conname='lote1_textos') THEN
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_textos CHECK (char_length(btrim(objetivo, chr(9) || chr(10) || chr(11) || chr(12) || chr(13) || chr(32) || chr(160) || chr(5760) || chr(8192) || chr(8193) || chr(8194) || chr(8195) || chr(8196) || chr(8197) || chr(8198) || chr(8199) || chr(8200) || chr(8201) || chr(8202) || chr(8232) || chr(8233) || chr(8239) || chr(8287) || chr(12288) || chr(65279))) > 0 AND (comentario IS NULL OR char_length(comentario) <= 2000));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.detalle_objetivos'::regclass AND conname='lote1_metas') THEN
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_metas CHECK ((cumplimiento_minimo IS NULL OR cumplimiento_meta IS NULL OR (sentido = 'directa' AND cumplimiento_minimo < cumplimiento_meta) OR (sentido = 'indirecta' AND cumplimiento_minimo > cumplimiento_meta)) AND (cumplimiento_meta IS NULL OR cumplimiento_supera IS NULL OR (sentido = 'directa' AND cumplimiento_meta < cumplimiento_supera) OR (sentido = 'indirecta' AND cumplimiento_meta > cumplimiento_supera)) AND (cumplimiento_minimo IS NULL OR cumplimiento_supera IS NULL OR (sentido = 'directa' AND cumplimiento_minimo < cumplimiento_supera) OR (sentido = 'indirecta' AND cumplimiento_minimo > cumplimiento_supera)));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.detalle_competencias'::regclass AND conname='lote1_textos') THEN
ALTER TABLE public.detalle_competencias ADD CONSTRAINT lote1_textos CHECK (comentario IS NULL OR char_length(comentario) <= 2000);
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.detalle_competencias'::regclass AND conname='lote1_finito') THEN
ALTER TABLE public.detalle_competencias ADD CONSTRAINT lote1_finito CHECK ((puntaje IS NULL OR puntaje <> 'NaN'::numeric));
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.config_periodo'::regclass AND conname='lote1_periodo_identidad') THEN
ALTER TABLE public.config_periodo ADD CONSTRAINT lote1_periodo_identidad UNIQUE (id, anio, numero_periodo);
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.evaluaciones'::regclass AND conname='lote1_periodo_snapshot') THEN
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_periodo_snapshot FOREIGN KEY (periodo_id, anio, numero_periodo) REFERENCES public.config_periodo (id, anio, numero_periodo);
END IF;
END
$lote1$;
COMMIT;
