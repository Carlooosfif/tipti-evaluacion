-- Alcance aprobado: fórmula fija v1, sin cola, Ollama ni A06.
BEGIN;
ALTER TABLE public.modelo_versiones ADD COLUMN IF NOT EXISTS artefacto TEXT;
ALTER TABLE public.modelo_versiones ADD COLUMN IF NOT EXISTS artefacto_sha256 TEXT;
ALTER TABLE public.clasificaciones_tendencia ADD COLUMN IF NOT EXISTS motivo_correccion TEXT
    CHECK (motivo_correccion IS NULL OR char_length(btrim(motivo_correccion)) BETWEEN 20 AND 1000);

CREATE TABLE IF NOT EXISTS public.ia_configuracion (
    version TEXT PRIMARY KEY,
    parametros JSONB NOT NULL
);
INSERT INTO public.ia_configuracion VALUES ('v1',
 '{"meta":4,"pesos":"1/n","umbral":0.30,"k":3,"ventana_evaluaciones":3,"ventana_meses":24,"declive":0.30,"monitoreo":0.20,"prioritaria":0.40}')
 ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS public.ia_catalogo_versiones (
    id SERIAL PRIMARY KEY, creado_en TIMESTAMPTZ NOT NULL DEFAULT now(), usuario TEXT NOT NULL
);
ALTER TABLE public.catalogo_intervenciones ADD COLUMN IF NOT EXISTS proveedor VARCHAR(160);
ALTER TABLE public.catalogo_intervenciones ADD COLUMN IF NOT EXISTS enlace TEXT;
ALTER TABLE public.catalogo_intervenciones ADD COLUMN IF NOT EXISTS duracion_horas NUMERIC
    CHECK (duracion_horas IS NULL OR (duracion_horas > 0 AND duracion_horas <= 10000));
ALTER TABLE public.catalogo_intervenciones ADD COLUMN IF NOT EXISTS idioma VARCHAR(12);
ALTER TABLE public.catalogo_intervenciones ADD COLUMN IF NOT EXISTS clave_csv TEXT;
ALTER TABLE public.catalogo_intervenciones ADD COLUMN IF NOT EXISTS semantica JSONB;
ALTER TABLE public.catalogo_intervenciones ADD COLUMN IF NOT EXISTS catalogo_version INT REFERENCES public.ia_catalogo_versiones(id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_curso_clave_csv ON public.catalogo_intervenciones(clave_csv) WHERE clave_csv IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.ia_analisis (
    id SERIAL PRIMARY KEY, creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    modelo_version_id INT REFERENCES public.modelo_versiones(id),
    formula TEXT NOT NULL REFERENCES public.ia_configuracion(version),
    catalogo_version INT REFERENCES public.ia_catalogo_versiones(id),
    resultado JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS public.ia_recomendaciones (
    id SERIAL PRIMARY KEY, analisis_id INT NOT NULL REFERENCES public.ia_analisis(id),
    cedula VARCHAR(15) NOT NULL REFERENCES public.colaboradores(cedula),
    curso_id INT NOT NULL REFERENCES public.catalogo_intervenciones(id),
    posicion INT NOT NULL CHECK (posicion BETWEEN 1 AND 10), evidencia JSONB NOT NULL,
    UNIQUE (analisis_id, cedula, curso_id)
);
CREATE INDEX IF NOT EXISTS ix_ia_reco_persona ON public.ia_recomendaciones(cedula, analisis_id DESC);
CREATE TABLE IF NOT EXISTS public.ia_decisiones (
    id SERIAL PRIMARY KEY, recomendacion_id INT NOT NULL REFERENCES public.ia_recomendaciones(id),
    decision TEXT NOT NULL CHECK (decision IN ('aprobado','descartado')),
    motivo TEXT NOT NULL CHECK (char_length(btrim(motivo)) BETWEEN 20 AND 1000),
    usuario TEXT NOT NULL, creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_ia_decision_reco ON public.ia_decisiones(recomendacion_id,id DESC);
-- Proyección del plan: la evidencia aprobada permanece en la recomendación inmutable.
CREATE TABLE IF NOT EXISTS public.ia_plan (
    cedula VARCHAR(15) NOT NULL REFERENCES public.colaboradores(cedula),
    curso_id INT NOT NULL REFERENCES public.catalogo_intervenciones(id),
    decision_id INT NOT NULL REFERENCES public.ia_decisiones(id),
    PRIMARY KEY (cedula, curso_id)
);
CREATE TABLE IF NOT EXISTS public.ia_correcciones (
    id SERIAL PRIMARY KEY, clasificacion_id INT NOT NULL REFERENCES public.clasificaciones_tendencia(id),
    anterior TEXT NOT NULL, etiqueta TEXT NOT NULL, motivo TEXT NOT NULL
       CHECK (char_length(btrim(motivo)) BETWEEN 20 AND 1000),
    usuario TEXT NOT NULL, creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION public.ia_no_modificar_evento() RETURNS trigger LANGUAGE plpgsql
 SET search_path = pg_catalog, public, pg_temp AS $$
 BEGIN RAISE EXCEPTION 'Registro IA inmutable'; END; $$;
DO $$ DECLARE t TEXT; BEGIN
 FOREACH t IN ARRAY ARRAY['ia_configuracion','ia_catalogo_versiones','ia_analisis','ia_recomendaciones','ia_decisiones','ia_correcciones'] LOOP
   IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname='trg_'||t||'_inmutable'
                  AND tgrelid=('public.'||t)::regclass) THEN
     EXECUTE pg_catalog.format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.ia_no_modificar_evento()', 'trg_'||t||'_inmutable',t);
   END IF;
 END LOOP;
END $$;
GRANT SELECT ON public.ia_configuracion, public.ia_catalogo_versiones, public.ia_analisis,
 public.ia_recomendaciones, public.ia_decisiones, public.ia_plan, public.ia_correcciones TO app_rw, analytics_ro;
GRANT INSERT ON public.ia_catalogo_versiones, public.ia_decisiones, public.ia_correcciones TO app_rw;
GRANT INSERT,UPDATE,DELETE ON public.ia_plan TO app_rw;
GRANT INSERT ON public.ia_analisis, public.ia_recomendaciones TO analytics_ro;
GRANT UPDATE (motivo_correccion) ON public.clasificaciones_tendencia TO app_rw;
GRANT USAGE,SELECT ON SEQUENCE public.ia_catalogo_versiones_id_seq, public.ia_decisiones_id_seq,
 public.ia_correcciones_id_seq TO app_rw;
GRANT USAGE,SELECT ON SEQUENCE public.ia_analisis_id_seq, public.ia_recomendaciones_id_seq TO analytics_ro;
GRANT INSERT (artefacto,artefacto_sha256) ON public.modelo_versiones TO analytics_ro;
REVOKE UPDATE (etiqueta_corregida,corregido_por,corregido_en) ON public.clasificaciones_tendencia FROM analytics_ro;
-- CH-02 (revisión 2026-11-09): una sola clasificación VIGENTE por persona.
-- La publica cada corrida de clasificar_todos: retira toda la vigencia anterior
-- y marca solo a quien hoy tiene serie suficiente, en su horizonte actual (aunque
-- haya retrocedido tras borrar datos). Las filas no vigentes son historial.
-- Respaldo inicial (solo al crear la columna, para no resucitar vigencias en una
-- segunda pasada): el horizonte más reciente de cada persona, que es lo que el
-- listado mostraba hasta ahora. La próxima corrida de análisis lo recalcula.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
                  WHERE attrelid = 'public.clasificaciones_tendencia'::regclass
                    AND attname = 'vigente' AND NOT attisdropped) THEN
    ALTER TABLE public.clasificaciones_tendencia ADD COLUMN vigente BOOLEAN NOT NULL DEFAULT FALSE;
    UPDATE public.clasificaciones_tendencia ct SET vigente = TRUE
     WHERE ct.id IN (SELECT DISTINCT ON (cedula) id FROM public.clasificaciones_tendencia
                      ORDER BY cedula, hasta_periodo DESC, id DESC);
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS ux_clasificacion_vigente
    ON public.clasificaciones_tendencia(cedula) WHERE vigente;

-- La analítica escribe solo sus SALIDAS: el INSERT a nivel de tabla le dejaba
-- crear filas con etiqueta_corregida/corregido_por/motivo_correccion, es decir,
-- fabricar una corrección humana. Revocar la tabla revoca también sus columnas.
REVOKE INSERT ON public.clasificaciones_tendencia FROM analytics_ro;
GRANT INSERT (cedula, modelo_version_id, hasta_periodo, etiqueta_modelo, probabilidad,
              features, atencion, razon_atencion, generado_en, vigente)
   ON public.clasificaciones_tendencia TO analytics_ro;
GRANT UPDATE (vigente) ON public.clasificaciones_tendencia TO analytics_ro;

-- El plan solo contiene cursos APROBADOS de esa persona, y cada recomendación
-- solo sostiene una entrada mientras su última decisión sea esa aprobación.
CREATE OR REPLACE FUNCTION public.ia_plan_solo_aprobados() RETURNS trigger LANGUAGE plpgsql
 SET search_path = pg_catalog, public, pg_temp AS $$
 BEGIN
   IF NOT EXISTS (SELECT 1 FROM public.ia_decisiones d
                    JOIN public.ia_recomendaciones r ON r.id = d.recomendacion_id
                   WHERE d.id = NEW.decision_id AND d.decision = 'aprobado'
                     AND r.cedula = NEW.cedula AND r.curso_id = NEW.curso_id) THEN
     RAISE EXCEPTION 'El plan solo admite cursos aprobados de esa persona'
       USING ERRCODE = 'check_violation';
   END IF;
   RETURN NEW;
 END; $$;
CREATE OR REPLACE FUNCTION public.ia_decision_coherente_con_plan() RETURNS trigger LANGUAGE plpgsql
 SET search_path = pg_catalog, public, pg_temp AS $$
 BEGIN
   -- Diferido al COMMIT: el servicio inserta la decisión y después ajusta el plan.
   IF EXISTS (SELECT 1 FROM public.ia_plan p
                JOIN public.ia_decisiones d ON d.id = p.decision_id
               WHERE d.recomendacion_id = NEW.recomendacion_id AND p.decision_id <> NEW.id
                 AND NEW.id = (SELECT pg_catalog.max(d2.id) FROM public.ia_decisiones d2
                                WHERE d2.recomendacion_id = NEW.recomendacion_id)) THEN
     RAISE EXCEPTION 'El plan conserva una decisión ya rectificada'
       USING ERRCODE = 'check_violation';
   END IF;
   RETURN NULL;
 END; $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'trg_ia_plan_solo_aprobados'
                   AND tgrelid = 'public.ia_plan'::regclass) THEN
    CREATE TRIGGER trg_ia_plan_solo_aprobados BEFORE INSERT OR UPDATE ON public.ia_plan
      FOR EACH ROW EXECUTE FUNCTION public.ia_plan_solo_aprobados();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'trg_ia_decision_coherente_con_plan'
                   AND tgrelid = 'public.ia_decisiones'::regclass) THEN
    CREATE CONSTRAINT TRIGGER trg_ia_decision_coherente_con_plan AFTER INSERT ON public.ia_decisiones
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
      EXECUTE FUNCTION public.ia_decision_coherente_con_plan();
  END IF;
END $$;
COMMIT;
