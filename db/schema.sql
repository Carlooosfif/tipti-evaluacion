-- ============================================================================
-- Sistema web de evaluación de desempeño con módulo analítico de IA
-- Tipti S.A. — Esquema PostgreSQL (Fase 1)
-- ============================================================================
-- Principios de diseño:
--  1. Motor dirigido por metadatos: la estructura, ponderaciones y catálogos
--     de cada formato viven en tablas de configuración, NO en código. Los
--     formatos los CREA el administrador (Fase 3) — Tipti (ED-1A2/3A4/5A6/
--     7A8) es un caso de uso cargado por "Generar datos de muestra", no algo
--     precargado. Agregar/modificar un formato = INSERT/UPDATE, vía la API.
--  2. Snapshot de configuración: cada evaluación COPIA los pesos vigentes al
--     instanciarse. Editar ponderaciones nunca altera evaluaciones históricas.
--  3. Auditoría append-only: la bitácora rechaza UPDATE y DELETE por trigger.
--  4. Separación de privilegios: el microservicio analítico usa el rol
--     analytics_ro (solo SELECT), replicando la restricción de la Alternativa B.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. Tipos enumerados
-- ----------------------------------------------------------------------------
-- Solo objetivos y competencias: comportamientos se retiró del modelo (se
-- consideraba redundante con competencias — decisión de People & Culture).
CREATE TYPE seccion_evaluacion AS ENUM ('objetivos', 'competencias');
CREATE TYPE estado_evaluacion  AS ENUM ('en_progreso', 'lista', 'reabierta');
CREATE TYPE estado_periodo     AS ENUM ('configuracion', 'activo', 'cerrado');
-- Dentro de un período activo: primero se definen los objetivos y después se
-- evalúa (plan docs/revisiones/2026-11-07-fases-periodo-plan.md).
CREATE TYPE fase_periodo       AS ENUM ('definicion_objetivos', 'evaluacion');
-- SEPARACIÓN DE FUNCIONES (ver backend/src/config/permisos.js):
--   'superadministrador' = Sistemas: configura la INSTALACIÓN (marca, dominios
--     de acceso, cuentas de administrador). No opera el proceso de evaluación
--     ni ve la auditoría. Se crea solo por seed: nadie puede crear un
--     superadministrador ni asignar ese rol a través de la API.
--   'administrador' = RRHH: OPERA el proceso de evaluación. Sus cuentas las
--     crea, edita y desactiva el superadministrador.
-- Ninguno de los dos hereda del otro.
CREATE TYPE rol_acceso         AS ENUM ('administrador', 'evaluador', 'lectura', 'superadministrador');
-- Fase 2 de generalización: el ciclo "trimestre 1-4" se generaliza a
-- "período N de M", donde M (periodos_por_anio) sale de la frecuencia
-- elegida por la empresa. Tipti usa 'trimestral' (M=4) — el mismo
-- comportamiento de siempre, ahora por configuración (ver config_empresa,
-- config_periodo) y no cableado en el código.
CREATE TYPE frecuencia_evaluacion AS ENUM
    ('anual', 'semestral', 'cuatrimestral', 'trimestral', 'bimensual', 'mensual');
CREATE TYPE etiqueta_tendencia AS ENUM ('mejora_sostenida', 'estable', 'declive', 'volatil');
CREATE TYPE nivel_atencion     AS ENUM ('atencion_prioritaria', 'monitoreo', 'sin_alerta');
CREATE TYPE tipo_intervencion  AS ENUM ('curso', 'mentoria', 'lectura', 'asignacion');
CREATE TYPE sentido_objetivo   AS ENUM ('directa', 'indirecta');
-- De dónde vino cada fila de colaboradores:
--   'manual'       creada a mano en la gestión de usuarios. Ni la
--                  sincronización ni la carga CSV la tocan.
--   'sincronizado' llegó de la base maestra corporativa (RF-03). Es la ÚNICA
--                  que las bajas implícitas de la sincronización alcanzan.
--   'csv'          la cargó el administrador desde un CSV. Su ausencia en la
--                  fuente no la da de baja; si la fuente la trae, pasa a
--                  'sincronizado' (desde entonces la fuente manda).
-- 'csv' va AL FINAL: es el orden en que ALTER TYPE ... ADD VALUE la deja en
-- una base migrada (db/migraciones/2026-10-29-origen-csv.sql), y el orden de
-- un enum es parte de su definición (ORDER BY, comparaciones).
CREATE TYPE origen_colaborador AS ENUM ('manual', 'sincronizado', 'csv');

-- ============================================================================
-- 1. CONFIGURACIÓN METADATA-DRIVEN (editable por el administrador)
-- ============================================================================

-- 0.1 Configuración de EMPRESA (Fase 1 de generalización del producto): fila
--     única con la marca del cliente actual. Tipti es el primer cliente, no
--     algo fijo en el código — todo lo que "sabe a Tipti" (nombre, color,
--     dominios de correo del login) sale de aquí. Se sembra con los valores
--     de Tipti para que nada cambie visualmente por defecto.
--     RESPONSABILIDADES SEPARADAS POR ENDPOINT:
--       * IDENTIDAD VISUAL (nombre_empresa, nombre_sistema, color_primario,
--         logo_texto, logo_imagen): PUT /config-empresa, 'superadministrador'.
--       * DOMINIOS DE ACCESO (dominios_correo): PUT /config-empresa/dominios,
--         'superadministrador', con validación propia.
--       * CICLO (frecuencia_evaluacion, dias_activacion_periodo): PUT
--         /config-empresa/frecuencia, exclusivo de 'administrador' (junto con
--         la creación de períodos y la matriz de secciones, que ya eran
--         suyas) — ver empresa.service.js::actualizarCiclo.
--     GET sigue público (el login la necesita sin sesión).
CREATE TABLE config_empresa (
    id                    SERIAL PRIMARY KEY,
    nombre_empresa        VARCHAR(160) NOT NULL,
    nombre_sistema        VARCHAR(160) NOT NULL,
    color_primario        VARCHAR(7) NOT NULL,   -- '#RRGGBB'
    -- Dominios de Google con los que se puede iniciar sesión (reemplaza al
    -- GOOGLE_ALLOWED_DOMAIN fijo). Lista y no un valor único: una instalación
    -- puede admitir filiales o estar a mitad de un cambio de dominio. Los edita
    -- SOLO el superadministrador, en su propio endpoint (PUT
    -- /config-empresa/dominios), que además impide guardar una lista que
    -- excluya a quien la guarda. Se guardan normalizados (minúsculas, sin '@').
    -- Los CHECK hacen imposible una instalación sin dominios o con un hueco.
    dominios_correo       TEXT[] NOT NULL
                          CHECK (cardinality(dominios_correo) >= 1)
                          CHECK (array_position(dominios_correo, NULL) IS NULL)
                          CHECK (array_position(dominios_correo, '') IS NULL),
    logo_texto            VARCHAR(20),           -- FALLBACK textual si no hay logo_imagen (ej. 'tipti')
    -- Logo como imagen (Fase 3): data URI completo ('data:image/png;base64,...')
    -- guardado tal cual en la columna — sin servir archivos ni tabla de
    -- adjuntos aparte: la fila de config_empresa ya es un singleton pequeño
    -- (RNF-05 no exige más), así que la forma más simple y robusta es que el
    -- dato viva ahí mismo, atómico con el resto de la marca (un solo SELECT/
    -- UPDATE, sin archivos huérfanos que limpiar). Si es NULL, se usa
    -- logo_texto como respaldo (header, login y PDF).
    logo_imagen           TEXT,
    -- Fase 2: frecuencia del ciclo de evaluación (períodos/año). El servicio
    -- (empresa.service.js) bloquea el cambio si el año EN CURSO ya tiene
    -- períodos creados — cada config_periodo ya generado conserva su propio
    -- snapshot de frecuencia (ver más abajo), así que nunca queda ambiguo
    -- bajo qué cadencia se creó un período histórico.
    frecuencia_evaluacion frecuencia_evaluacion NOT NULL DEFAULT 'trimestral',
    -- Regla de negocio (2026-10-29): un período solo puede ACTIVARSE (generar
    -- sus evaluaciones) hasta su fecha de inicio + estos días, en la zona de la
    -- empresa (backend/src/config/zona.js). Lo edita el administrador junto a
    -- la frecuencia. Se aplica el valor VIGENTE: activar es decidir sobre el
    -- presente, no describir el pasado.
    dias_activacion_periodo SMALLINT NOT NULL DEFAULT 30
                          CHECK (dias_activacion_periodo BETWEEN 0 AND 366),
    -- Objetivos simplificados (2026-10-30): el mínimo y el supera de un
    -- objetivo se CALCULAN desde su meta con estos porcentajes (más es mejor:
    -- meta × %; menos es mejor: el recíproco, meta × 100 / %). Los edita el
    -- administrador. Cada evaluación copia los vigentes al crearse (snapshot,
    -- columnas homónimas de evaluaciones). Ver backend/src/utils/umbrales.util.js.
    pct_minimo_meta       NUMERIC(5,2) NOT NULL DEFAULT 80
                          CONSTRAINT config_empresa_pct_minimo_meta_check
                          CHECK (pct_minimo_meta > 0 AND pct_minimo_meta < 100),
    pct_supera_meta       NUMERIC(5,2) NOT NULL DEFAULT 120
                          CONSTRAINT config_empresa_pct_supera_meta_check
                          CHECK (pct_supera_meta > 100 AND pct_supera_meta <= 500),
    -- Días que tiene el evaluador para editar una evaluación reabierta, si el
    -- administrador no indica otros al reabrirla (2026-11-07). Cada reapertura
    -- guarda su fecha en evaluaciones.plazo_edicion_hasta: cambiar este valor no
    -- mueve ningún plazo ya fijado.
    dias_plazo_reapertura SMALLINT NOT NULL DEFAULT 3
                          CONSTRAINT config_empresa_dias_plazo_reapertura_check
                          CHECK (dias_plazo_reapertura BETWEEN 1 AND 60),
    actualizado_en        TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizado_por       VARCHAR(160)
);
-- Garantiza una sola fila (mismo patrón que ux_periodo_activo/ux_modelo_activo)
CREATE UNIQUE INDEX ux_config_empresa_singleton ON config_empresa ((TRUE));

-- 1.1 Formatos de evaluación (Fase 3: los CREA el administrador — Tipti ya
--     no viene precargado; los 4 formatos ED-1A2/3A4/5A6/7A8 son ahora un
--     caso de uso más, cargado por el botón "Generar datos de muestra").
--     Mecánica FIJA (no cambia): cada formato usa una o ambas de las dos
--     secciones que siempre existieron ('objetivos'/'competencias', ver
--     seccion_evaluacion) — eso se define en formato_periodo_secciones, no
--     aquí. `etiqueta_objetivos`/`etiqueta_competencias` son SOLO el nombre
--     visible de cada sección (ej. "Metas de Ventas" en vez de "Objetivos");
--     NULL = usa el nombre genérico de la sección. Puramente cosmético: el
--     motor de cálculo (motor.service.js) nunca los lee.
CREATE TABLE formatos (
    id                   SERIAL PRIMARY KEY,
    codigo               VARCHAR(10) NOT NULL UNIQUE,        -- 'ED-1A2', 'ED-3A4', ...
    nombre               VARCHAR(120) NOT NULL,
    descripcion          TEXT,                               -- libre, para contexto del formato
    niveles              VARCHAR(120),                       -- niveles organizacionales que abarca (etiqueta libre, opcional)
    etiqueta_objetivos   VARCHAR(60),                        -- nombre visible de la sección 'objetivos'
    etiqueta_competencias VARCHAR(60),                       -- nombre visible de la sección 'competencias'
    activo               BOOLEAN NOT NULL DEFAULT TRUE,
    -- TRUE si lo creó "Generar datos de muestra" (config completa de Tipti
    -- para demos), no el administrador real — mismo patrón que
    -- config_periodo.es_muestra / evaluaciones.es_muestra.
    es_muestra           BOOLEAN NOT NULL DEFAULT FALSE,
    creado_en            TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 1.2 Secciones y ponderaciones por PERÍODO DEL CICLO, por formato —
--     VERSIONADAS. Reemplaza la regla cableada "Q1/Q3 solo objetivos, Q2/Q4
--     objetivos+competencias": ahora es una MATRIZ configurable (formato ×
--     número de período del ciclo × sección), leída por periodos.service.js
--     al activar un período — sin ningún `if` de trimestre en el código.
--     Tipti queda igual (períodos 1 y 3: solo objetivos; 2 y 4: ambas), pero
--     como datos sembrados (ver seed.py), no como lógica.
--     Editar un peso = cerrar la vigencia de la fila actual (vigente_hasta)
--     e insertar una nueva. Así conservamos el historial completo de pesos,
--     auditable, y las evaluaciones futuras toman siempre la fila vigente.
CREATE TABLE formato_periodo_secciones (
    id             SERIAL PRIMARY KEY,
    formato_id     INT NOT NULL REFERENCES formatos(id),
    numero_periodo INT NOT NULL CHECK (numero_periodo BETWEEN 1 AND 12), -- 12 = tope de 'mensual'
    seccion        seccion_evaluacion NOT NULL,
    aplica         BOOLEAN NOT NULL DEFAULT FALSE,
    peso           NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (peso BETWEEN 0 AND 100),
    vigente_desde  TIMESTAMPTZ NOT NULL DEFAULT now(),
    vigente_hasta  TIMESTAMPTZ,                     -- NULL = configuración vigente
    modificado_por VARCHAR(120)                     -- correo del admin que la creó
);

-- Solo puede haber UNA fila vigente por (formato, número de período, sección)
CREATE UNIQUE INDEX ux_formato_periodo_seccion_vigente
    ON formato_periodo_secciones (formato_id, numero_periodo, seccion)
    WHERE vigente_hasta IS NULL;

-- Validación de consistencia: para cada número de período que tenga
-- configuración vigente, los pesos de las secciones que aplican deben sumar
-- exactamente 100 (antes era "por trimestre Q1/Q3 o Q2/Q4"; ahora es "por
-- cada período del ciclo", generalizado a M períodos en vez de 4 fijos).
-- CONSTRAINT TRIGGER diferido para permitir la edición transaccional (cerrar
-- filas viejas + insertar el set nuevo completo) sin falsos positivos.
CREATE OR REPLACE FUNCTION fn_validar_suma_pesos_periodo() RETURNS TRIGGER AS $$
DECLARE
    v_formato INT;
    r RECORD;
BEGIN
    v_formato := COALESCE(NEW.formato_id, OLD.formato_id);

    FOR r IN
        SELECT numero_periodo, COALESCE(SUM(peso) FILTER (WHERE aplica), 0) AS suma
          FROM formato_periodo_secciones
         WHERE formato_id = v_formato AND vigente_hasta IS NULL
         GROUP BY numero_periodo
    LOOP
        IF r.suma <> 100 THEN
            RAISE EXCEPTION 'Ponderaciones del período % (formato %) suman %%% (deben sumar 100)',
                r.numero_periodo, v_formato, r.suma;
        END IF;
    END LOOP;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trg_validar_suma_pesos_periodo
    AFTER INSERT OR UPDATE OR DELETE ON formato_periodo_secciones
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION fn_validar_suma_pesos_periodo();

-- 1.3 Escala de conversión 0..5 (tabla REFERENCIAL, por formato): documenta el
--     % de pago variable asociado a cada puntaje. El motor de cálculo YA NO
--     deriva el puntaje de un objetivo desde esta tabla — cada objetivo tiene
--     sus propios 3 umbrales (mínimo/meta/supera) y un sentido (directa/
--     indirecta); ver motor.service.js::puntajeDesdeResultado. Esta tabla solo
--     alimenta la tabla de referencia que ve el evaluador y el PDF (RB-08).
CREATE TABLE escalas_cumplimiento (
    id                 SERIAL PRIMARY KEY,
    formato_id         INT NOT NULL REFERENCES formatos(id),
    orden              INT NOT NULL,          -- puntaje 0..5 (mismo valor que la columna puntaje)
    descripcion        VARCHAR(120) NOT NULL,
    pct_pago_variable  NUMERIC(5,1) NOT NULL, -- % de pago variable — SOLO REFERENCIAL, no entra en cálculos
    puntaje             NUMERIC(3,1) NOT NULL CHECK (puntaje BETWEEN 0 AND 5),
    UNIQUE (formato_id, orden)
);

-- 1.4 Catálogo de competencias organizacionales e ítems, por formato
-- Una competencia se identifica por su NOMBRE dentro del formato: así la lee
-- el editor (agrupa por nombre) y así la copia la activación de un período a
-- detalle_competencias, cuya unicidad es (evaluacion_id, competencia,
-- orden_item). Antes la tabla solo impedía repetir el ORDEN: dos competencias
-- con el mismo nombre se guardaban, el editor las mostraba fundidas en una y
-- la activación perdía en silencio los ítems de la segunda. Ahora es
-- imposible: único por nombre sin distinguir mayúsculas ni espacios de los
-- extremos, y ni nombres ni ítems vacíos (ver el editor en
-- formatos.controller.js, que da el error con el campo exacto antes de llegar
-- aquí).
--
-- «Blanco» tiene UNA definición, explícita (revisión 2026-10-28-competencias,
-- C1): btrim() a secas solo quita el espacio ordinario, y String.trim() de
-- JavaScript quita además tabulaciones, saltos de línea, NBSP y el resto de
-- espacios Unicode. Con dos definiciones, un nombre de solo tabuladores pasaba
-- el CHECK, y dos nombres que solo difieren en un NBSP pasaban el índice.
-- Esta lista es la de String.trim(); el backend
-- (utils/catalogoCompetencias.util.js) y el frontend (competencias.js) usan
-- la misma, y un test comprueba que las tres coinciden.
CREATE OR REPLACE FUNCTION public.recortar_blancos(texto text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT pg_catalog.btrim(texto, E' \t\n\u000B\f\r                 　﻿')
$$;

CREATE TABLE catalogo_competencias (
    id          SERIAL PRIMARY KEY,
    formato_id  INT NOT NULL REFERENCES formatos(id),
    orden       INT NOT NULL,
    competencia VARCHAR(80) NOT NULL
                CONSTRAINT catalogo_competencias_nombre_no_vacio
                CHECK (public.recortar_blancos(competencia) <> ''),
    UNIQUE (formato_id, orden)
);
CREATE UNIQUE INDEX ux_catalogo_competencias_nombre
    ON catalogo_competencias (formato_id, lower(public.recortar_blancos(competencia)));

CREATE TABLE catalogo_competencia_items (
    id             SERIAL PRIMARY KEY,
    competencia_id INT NOT NULL REFERENCES catalogo_competencias(id),
    orden          INT NOT NULL,
    descripcion    TEXT NOT NULL
                   CONSTRAINT catalogo_competencia_items_no_vacio
                   CHECK (public.recortar_blancos(descripcion) <> ''),
    UNIQUE (competencia_id, orden)
);

-- 1.5 Catálogo institucional de intervenciones de desarrollo (insumo del
--     recomendador basado en contenido del microservicio analítico)
CREATE TABLE catalogo_intervenciones (
    id          SERIAL PRIMARY KEY,
    codigo      VARCHAR(15) NOT NULL UNIQUE,
    nombre      VARCHAR(160) NOT NULL,
    tipo        tipo_intervencion NOT NULL,
    descripcion TEXT,
    activo      BOOLEAN NOT NULL DEFAULT TRUE
);

-- Etiquetas: qué competencias aborda cada intervención (relación N:M)
CREATE TABLE intervencion_competencias (
    intervencion_id INT NOT NULL REFERENCES catalogo_intervenciones(id),
    competencia     VARCHAR(80) NOT NULL,
    PRIMARY KEY (intervencion_id, competencia)
);

-- ============================================================================
-- 2. NÚCLEO TRANSACCIONAL
-- ============================================================================

-- 2.1 Réplica local de la base maestra corporativa (RF-03, solo lectura desde
--     la fuente; esta tabla ES la réplica que el sistema mantiene sincronizada)
--
--     MODELO DE ACCESO (corregido): esta tabla mezcla dos conceptos que NO son
--     lo mismo — "colaborador evaluado" (sujeto de evaluación, un dato) y
--     "usuario" (quien inicia sesión). rol = NULL significa "es un colaborador
--     evaluado común, NO es usuario": no inicia sesión, no aparece en la
--     gestión de usuarios. Solo las filas con rol IN ('administrador',
--     'evaluador','lectura') son cuentas reales — la inmensa mayoría de los
--     ~292 colaboradores (los evaluados) tienen rol NULL. Se eligió "rol
--     nullable" en vez de una columna separada "es_usuario" porque así es
--     estructuralmente imposible tener un estado inconsistente (usuario sin
--     rol, o rol sin ser usuario): tener rol ES ser usuario, un solo campo
--     basta. Ver auth.service.js (login rechaza rol NULL) y
--     usuarios.service.js (gestión de usuarios solo opera sobre rol NOT NULL).

-- Generaciones de sesión (H1, revisión 2026-10-21). GLOBAL y no por fila a
-- propósito: un valor nunca se reutiliza, ni siquiera si una fila se borra y
-- se recrea con la misma cédula (con un DEFAULT 0, el token anterior
-- reviviría). AS integer: pg devuelve BIGINT como cadena y la comparación con
-- el número del JWT fallaría. Ver fn_revocar_sesiones más abajo.
-- Todo el DDL de la revocación va calificado con esquema (S1, revisión
-- 2026-10-28): un nombre sin esquema se resuelve por search_path, y ahí un rol
-- puede interponer objetos propios en pg_temp.
CREATE SEQUENCE public.seq_sesion_generacion AS integer START 1;

CREATE TABLE colaboradores (
    cedula           VARCHAR(15) PRIMARY KEY,
    nombre_completo  VARCHAR(160) NOT NULL,
    correo           VARCHAR(160) NOT NULL UNIQUE,
    cargo            VARCHAR(120),
    area             VARCHAR(80),
    nivel            VARCHAR(60),
    region           VARCHAR(40),
    ciudad           VARCHAR(60),
    jefe_reporte     VARCHAR(160),
    correo_evaluador VARCHAR(160),
    -- Excepción administrativa explícita: puede evaluar a otros sin recibir
    -- evaluaciones nuevas. Cambio exclusivo del admin, con bitácora.
    no_sujeto_evaluacion BOOLEAN NOT NULL DEFAULT FALSE,
    -- FK real a formatos(codigo), NULLABLE a propósito: NULL = "todavía sin
    -- formato", un estado LEGÍTIMO y transitorio (colaborador recién
    -- sincronizado desde la fuente corporativa, o cuenta de sistema que no se
    -- evalúa), no un error. El admin lo asigna desde la pantalla de
    -- Asignaciones, junto con el evaluador: los colaboradores son solo data y
    -- no tienen perfil editable propio.
    -- ON DELETE RESTRICT explícito: el default NO ACTION ya bloqueaba igual,
    -- pero dejarlo escrito documenta la intención en el propio esquema en vez
    -- de depender de conocer el default de PostgreSQL.
    -- EVALUABLE = este campo NO NULL + su formato activo + correo_evaluador
    -- NO NULL (ver utils/evaluabilidad.util.js): quien no cumpla las tres
    -- queda fuera de la generación de período CON AVISO, nunca en silencio.
    formato_codigo   VARCHAR(10) REFERENCES formatos(codigo) ON DELETE RESTRICT,
    rol              rol_acceso,              -- NULL = colaborador evaluado, NO usuario
    fecha_ingreso    DATE,
    activo_app       BOOLEAN NOT NULL DEFAULT TRUE,
    origen           origen_colaborador NOT NULL DEFAULT 'sincronizado',
    -- TRUE si lo creó "Generar datos de muestra" (los 292 colaboradores de
    -- ejemplo de Tipti), no la sincronización real ni un usuario manual del
    -- admin — mismo patrón que formatos.es_muestra.
    es_muestra       BOOLEAN NOT NULL DEFAULT FALSE,
    sincronizado_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Identificador INMUTABLE de la cuenta de Google (claim `sub`) que entra
    -- como esta cuenta. NULL = todavía no ha entrado con Google. El correo
    -- vincula la PRIMERA vez; después manda el sub: si el correo pasa a otra
    -- persona (o a otra cuenta de Google), esa otra cuenta no hereda el acceso.
    -- UNIQUE: una cuenta de Google no puede ser dos cuentas del sistema.
    -- Ningún camino de la API lo escribe salvo el login (que lo fija) y la
    -- desvinculación del superadministrador (que lo vacía, con bitácora).
    google_sub       VARCHAR(255) UNIQUE,
    -- Generación de sesión: viaja en el JWT (claim `gen`) y requireAuth exige
    -- que coincida. NO la escribe ningún código: la mantiene el trigger
    -- trg_colaboradores_revocar_sesiones.
    sesion_generacion INTEGER NOT NULL
        DEFAULT pg_catalog.nextval('public.seq_sesion_generacion'::regclass)
);
CREATE INDEX ix_colab_evaluador ON colaboradores (correo_evaluador);

-- REVOCACIÓN DE SESIONES (H1): toda sesión emitida antes de un cambio que
-- decide acceso queda inútil, y NO revive aunque el cambio se deshaga
-- (reactivar, restaurar el rol). Lo hace la BASE, en la misma sentencia que el
-- cambio: es atómico por construcción, cubre todos los caminos —gestión de
-- usuarios y de administradores, sincronización, desvinculación— y también un
-- UPDATE a mano en psql. Mismo principio que la bitácora append-only: la
-- integridad no depende de que el código se porte bien.
--   * INSERT: siempre una generación nueva (ignora cualquier valor dado).
--   * UPDATE que revoca: baja (activo_app TRUE -> FALSE), rol distinto, correo
--     distinto, o google_sub que cambia cuando YA tenía valor (desvincular).
--     El primer vínculo (NULL -> sub) no revoca: no hay sesión ajena que
--     cortar, y el login emite la suya con la generación releída.
--   * Cualquier otro UPDATE conserva la de antes: nadie la baja ni la fija a
--     mano, así que "nunca disminuye" es un hecho del motor.
-- S1 (revisión 2026-10-28): la secuencia se nombra con esquema y como
-- regclass. Antes era nextval('seq_sesion_generacion'), resuelto por el
-- search_path de quien ejecuta: app_rw creaba pg_temp.seq_sesion_generacion,
-- le hacía setval a una generación vieja y resucitaba un JWT revocado. El
-- search_path propio de la función es una segunda barrera: pg_temp va
-- EXPLÍCITO y al FINAL (si se omite, PostgreSQL lo busca PRIMERO). La tercera
-- es que ningún rol de la aplicación puede crear objetos temporales (REVOKE
-- TEMPORARY, al final de este archivo).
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

CREATE TRIGGER trg_colaboradores_revocar_sesiones BEFORE INSERT OR UPDATE ON public.colaboradores
    FOR EACH ROW EXECUTE FUNCTION public.fn_revocar_sesiones();

-- Unicidad de correo SIN distinguir mayúsculas. La restricción UNIQUE de la
-- columna es sensible a mayúsculas, así que 'Ana@x.com' y 'ana@x.com' podían
-- coexistir como dos cuentas distintas aunque el login las trate como una sola
-- (todas las búsquedas comparan con lower()). Este índice funcional lo impide
-- y además es el que esas búsquedas pueden usar.
CREATE UNIQUE INDEX ux_colab_correo_lower ON colaboradores (lower(correo));

-- Cédulas sintéticas para usuarios creados A MANO desde la gestión de
-- usuarios (nunca tienen cédula real todavía). Prefijo 'M' + secuencia:
-- estructuralmente no puede chocar con las cédulas numéricas reales de la
-- fuente corporativa, así que la sincronización jamás las confunde.
CREATE SEQUENCE seq_cedula_manual START 1;

-- 2.2 Períodos de evaluación (RF-05). `numero_periodo` generaliza el antiguo
--     `trimestre` (1-4 fijo) a "período N de M": M = periodos_por_anio, que
--     junto con `frecuencia` se SNAPSHOTEA de config_empresa al crear el
--     período (mismo principio que el resto del sistema: una vez creado, un
--     período conserva su propio contexto para siempre, aunque la empresa
--     cambie de frecuencia en un año posterior — ver periodos.service.js).
--     Por eso el CHECK de rango usa la propia columna periodos_por_anio y no
--     una consulta a config_empresa (que además Postgres no permite en un
--     CHECK). Para Tipti: frecuencia='trimestral', periodos_por_anio=4,
--     numero_periodo 1-4 = los trimestres de siempre.
--     `es_muestra` (Fase 3 — base limpia + datos de muestra): el seed base ya
--     NO crea períodos ni evaluaciones (deja solo estructura y usuarios). Este
--     flag distingue los períodos que sí crea el botón "Generar datos de
--     muestra" (demo/analítica) de los períodos REALES creados por el admin
--     — ver datosMuestra.service.js, que nunca pisa un (anio,numero_periodo)
--     que ya exista, sea real o de una corrida anterior (idempotencia).
CREATE TABLE config_periodo (
    id                    SERIAL PRIMARY KEY,
    anio                  INT NOT NULL,
    numero_periodo        INT NOT NULL,
    frecuencia            frecuencia_evaluacion NOT NULL,
    periodos_por_anio     SMALLINT NOT NULL,
    fecha_inicio          DATE NOT NULL,
    fecha_fin             DATE NOT NULL,
    estado                estado_periodo NOT NULL DEFAULT 'configuracion',
    -- Fase dentro del período (2026-11-07). Una columna y no más valores de
    -- `estado`: 'activo' significa «el período en curso» en las dos fases, y es
    -- lo que consultan ux_periodo_activo, la reasignación y la outbox.
    fase                  fase_periodo,
    mensaje_lanzamiento   TEXT,
    mensaje_recordatorio  TEXT,
    es_muestra            BOOLEAN NOT NULL DEFAULT FALSE,
    creado_en             TIMESTAMPTZ NOT NULL DEFAULT now(),
    cerrado_en            TIMESTAMPTZ,
    UNIQUE (anio, numero_periodo),
    CHECK (fecha_fin >= fecha_inicio),
    CHECK (numero_periodo BETWEEN 1 AND periodos_por_anio)
);
-- La cantidad de períodos debe corresponder a la frecuencia snapshoteada.
ALTER TABLE public.config_periodo ADD CONSTRAINT lote1_cadencia
    CHECK (periodos_por_anio = CASE frecuencia WHEN 'anual' THEN 1 WHEN 'semestral' THEN 2 WHEN 'cuatrimestral' THEN 3 WHEN 'trimestral' THEN 4 WHEN 'bimensual' THEN 6 WHEN 'mensual' THEN 12 END);
-- Clave de referencia para impedir snapshots con año o número ajenos al período.
ALTER TABLE public.config_periodo ADD CONSTRAINT lote1_periodo_identidad UNIQUE (id, anio, numero_periodo);

-- Solo las combinaciones del ciclo de vida. El CHECK dice cuáles existen; el
-- trigger de abajo, de cuál se puede pasar a cuál. FP-03 (revisión 2026-11-06):
-- con `fase = 'evaluacion'`, cerrado/NULL daba NULL, y un CHECK acepta NULL; IS NOT
-- DISTINCT FROM da siempre verdadero o falso.
ALTER TABLE public.config_periodo ADD CONSTRAINT config_periodo_fase_check
    CHECK ((estado = 'configuracion' AND fase IS NULL)
        OR (estado = 'activo' AND fase IS NOT NULL)
        OR (estado = 'cerrado' AND fase IS NOT DISTINCT FROM 'evaluacion'::fase_periodo));

-- configuracion/NULL -> activo/definicion -> activo/evaluacion <-> cerrado/evaluacion.
-- S1: nombres calificados y search_path propio con pg_temp explícito y al final.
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

CREATE TRIGGER trg_periodo_transicion BEFORE UPDATE ON public.config_periodo
    FOR EACH ROW EXECUTE FUNCTION public.fn_periodo_transicion();

-- Regla de negocio: solo un período activo a la vez
CREATE UNIQUE INDEX ux_periodo_activo ON config_periodo ((TRUE)) WHERE estado = 'activo';

-- 2.3 Evaluaciones (RF-01, RF-02). Nota sobre desnormalización deliberada:
--     los datos del colaborador y los PESOS se copian aquí (snapshot) porque
--     una evaluación histórica debe conservar exactamente el contexto con el
--     que fue calculada, aunque la base maestra o la configuración cambien.
--     `numero_periodo` guarda el mismo valor que config_periodo.numero_periodo
--     al instanciarse (el periodo_id ya liga a la fila completa, con su
--     frecuencia). Se llamó `trimestre` hasta la Fase 2, cuando el ciclo dejó
--     de ser trimestral fijo: un sistema que soporta cadencias de anual a
--     mensual no puede tener una columna que afirme que todo es un trimestre.
CREATE TABLE evaluaciones (
    id                        SERIAL PRIMARY KEY,
    periodo_id                INT NOT NULL REFERENCES config_periodo(id),
    anio                      INT NOT NULL,
    numero_periodo            INT NOT NULL, -- = config_periodo.numero_periodo al generarse
    cedula                    VARCHAR(15) NOT NULL REFERENCES colaboradores(cedula),
    -- snapshot del colaborador al instanciar
    nombre_colaborador        VARCHAR(160) NOT NULL,
    correo_colaborador        VARCHAR(160),
    cargo                     VARCHAR(120),
    area                      VARCHAR(80),
    nivel                     VARCHAR(60),
    formato_codigo            VARCHAR(10) NOT NULL REFERENCES formatos(codigo),
    -- Evaluador original (histórico intangible) y actual (reasignable, RF-03).
    --
    -- IDENTIDAD vs CONTACTO: la CÉDULA identifica a la persona; nombre y correo
    -- son el SNAPSHOT de contacto del momento de la asignación. Antes el
    -- evaluador se identificaba por correo y el filtrado del evaluador
    -- ("¿qué evaluaciones son mías?") comparaba ese correo: al cambiarlo desde
    -- la gestión de usuarios, la persona perdía el acceso a TODAS sus
    -- asignaciones y estas quedaban apuntando a un correo inexistente. La
    -- cédula es el identificador único del colaborador (regla de dominio del
    -- proyecto) y es lo único estable: el correo cambia, la persona no.
    --
    -- Por eso el correo aquí YA NO se reescribe nunca por un cambio de correo;
    -- solo cambia cuando cambia la PERSONA (una reasignación real, que mueve
    -- cédula y correo a la vez). El PDF, el consolidado y la bitácora siguen
    -- mostrando el correo al que se asignó, que es lo correcto.
    jefe_original             VARCHAR(160),
    correo_evaluador_original VARCHAR(160) NOT NULL,
    cedula_evaluador_original VARCHAR(15) NOT NULL REFERENCES colaboradores(cedula) ON DELETE RESTRICT,
    jefe_actual               VARCHAR(160),
    correo_evaluador_actual   VARCHAR(160) NOT NULL,
    cedula_evaluador_actual   VARCHAR(15) NOT NULL REFERENCES colaboradores(cedula) ON DELETE RESTRICT,
    -- snapshot de configuración del formato al instanciar (según el número de
    -- período: la matriz formato × período × sección, no una regla trimestral)
    usa_objetivos             BOOLEAN NOT NULL,
    usa_competencias          BOOLEAN NOT NULL,
    peso_objetivos            NUMERIC(5,2) NOT NULL,
    peso_competencias         NUMERIC(5,2) NOT NULL,
    -- Porcentajes de los umbrales automáticos, copiados de config_empresa al
    -- crear la evaluación (2026-10-30): un cambio del admin a mitad de período
    -- no mueve los umbrales de las evaluaciones ya creadas.
    pct_minimo_meta           NUMERIC(5,2) NOT NULL DEFAULT 80
                              CONSTRAINT evaluaciones_pct_minimo_meta_check
                              CHECK (pct_minimo_meta > 0 AND pct_minimo_meta < 100),
    pct_supera_meta           NUMERIC(5,2) NOT NULL DEFAULT 120
                              CONSTRAINT evaluaciones_pct_supera_meta_check
                              CHECK (pct_supera_meta > 100 AND pct_supera_meta <= 500),
    -- TRUE si activar() la creó con los objetivos de la evaluación anterior de
    -- la persona: el formulario avisa de revisar metas y pesos.
    objetivos_precargados     BOOLEAN NOT NULL DEFAULT FALSE,
    -- Confirmación de los objetivos (2026-11-07). NULL = sin confirmar. Una vez
    -- confirmados, su definición queda bloqueada (trg_detalle_objetivos_bloqueo)
    -- y solo el administrador los desbloquea. 'migracion' en objetivos_confirmados_por
    -- marca las que confirmó la migración 2026-11-07-fases-periodo.sql.
    objetivos_confirmados_en  TIMESTAMPTZ,
    objetivos_confirmados_por VARCHAR(160),
    -- ciclo de vida
    estado                    estado_evaluacion NOT NULL DEFAULT 'en_progreso',
    -- Último día (inclusive, en America/Guayaquil) en que se puede editar una
    -- evaluación reabierta. Es el SNAPSHOT del plazo: cambiar la configuración no
    -- lo mueve. Un CHECK no puede depender del reloj: el vencimiento lo impone el
    -- backend (periodo.util.js::plazoEdicion) bajo el FOR UPDATE de la evaluación.
    plazo_edicion_hasta       DATE,
    fecha_creacion            TIMESTAMPTZ NOT NULL DEFAULT now(),
    fecha_ultima_edicion      TIMESTAMPTZ,
    editada_por               VARCHAR(160),
    fecha_lista               TIMESTAMPTZ,
    marcada_lista_por         VARCHAR(160),
    -- resultados (calculados por el motor; nunca ingresados a mano)
    puntaje_objetivos         NUMERIC(4,2),
    puntaje_competencias      NUMERIC(4,2),
    puntaje_final             NUMERIC(4,2),
    observaciones             TEXT,
    url_pdf                   VARCHAR(300),
    -- Fase 3: TRUE si la generó el botón "Generar datos de muestra" (demo/
    -- analítica) y no un período real activado por el admin — así nunca se
    -- confunde con datos reales en reportes/auditoría (ver PanelEvaluador.jsx).
    es_muestra                BOOLEAN NOT NULL DEFAULT FALSE,
    -- ---- Corrección posterior al cierre (H8) -------------------------------
    -- Decisión: un resultado cerrado SÍ se puede corregir, pero nunca en
    -- silencio. Es el mismo criterio con el que se resolvió la reapertura de
    -- período: la irreversibilidad no es integridad, la trazabilidad sí.
    --
    -- El patrón snapshot aplicado al cierre. Al CERRAR un período, cada
    -- evaluación que estaba 'lista' recibe aquí el sello de su cierre: cuándo
    -- se cerró y con qué puntaje quedó. Ese sello ES el resultado oficial, y es
    -- lo que convierte cualquier edición posterior en una CORRECCIÓN.
    --
    -- POR QUÉ EL SELLO Y NO `config_periodo.estado`: desde que un período
    -- cerrado se puede reabrir, mirar el estado del período al editar sería un
    -- predicado que el propio administrador puede apagar — reabrir el período,
    -- editar sin marca y volver a cerrar. El sello vive en la evaluación y no
    -- se borra al reabrir, así que los dos caminos quedan marcados igual.
    --
    -- Solo se sellan las que estaban 'lista': una que quedó 'en_progreso' al
    -- cerrar (permitido, ver periodos.service::cerrar) nunca produjo un
    -- resultado oficial. Terminarla después es completarla, no reescribir el
    -- pasado, y marcarla de corregida sería una acusación falsa.
    cerrada_en                TIMESTAMPTZ,      -- NULL = nunca se cerró estando lista
    puntaje_al_cierre         NUMERIC(4,2),     -- el resultado oficial congelado
    corregida_tras_cierre     BOOLEAN NOT NULL DEFAULT FALSE,
    correcciones              SMALLINT NOT NULL DEFAULT 0,
    ultima_correccion_en      TIMESTAMPTZ,
    ultima_correccion_por     VARCHAR(160),
    ultima_correccion_motivo  TEXT,             -- el motivo de la reapertura que la habilitó
    UNIQUE (anio, numero_periodo, cedula),      -- RB-02: una evaluación por colaborador y período
    CHECK (peso_objetivos + peso_competencias = 100),
    -- Estructuralmente imposible: no se puede estar "corregida tras el cierre"
    -- sin haberse cerrado nunca. La marca no puede existir sin su causa.
    CHECK (NOT corregida_tras_cierre OR cerrada_en IS NOT NULL),
    CHECK (correcciones >= 0),
    -- Si hay correcciones, la marca está puesta; y al revés. Impide que un
    -- camino nuevo incremente el contador olvidando la bandera que se muestra
    -- en el PDF, que es justo el fallo silencioso que H8 vino a cerrar.
    CHECK ((correcciones > 0) = corregida_tras_cierre)
);
-- Las secciones habilitadas tienen peso positivo; las deshabilitadas cero, y el total es 100.
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_pesos
    CHECK (peso_objetivos BETWEEN 0
        AND 100
        AND peso_competencias BETWEEN 0
        AND 100
        AND peso_objetivos + peso_competencias = 100
        AND usa_objetivos = (peso_objetivos > 0)
        AND usa_competencias = (peso_competencias > 0));
-- Los puntajes pueden ser NULL en borrador; los presentes son finitos y están en [0,5].
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_puntaje_objetivos
    CHECK ((puntaje_objetivos IS NULL OR (puntaje_objetivos BETWEEN 0
        AND 5
        AND (puntaje_objetivos IS NULL OR puntaje_objetivos <> 'NaN'::numeric))));
-- Los puntajes pueden ser NULL en borrador; los presentes son finitos y están en [0,5].
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_puntaje_competencias
    CHECK ((puntaje_competencias IS NULL OR (puntaje_competencias BETWEEN 0
        AND 5
        AND (puntaje_competencias IS NULL OR puntaje_competencias <> 'NaN'::numeric))));
-- Los puntajes pueden ser NULL en borrador; los presentes son finitos y están en [0,5].
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_puntaje_final
    CHECK ((puntaje_final IS NULL OR (puntaje_final BETWEEN 0
        AND 5
        AND (puntaje_final IS NULL OR puntaje_final <> 'NaN'::numeric))));
-- Los puntajes pueden ser NULL en borrador; los presentes son finitos y están en [0,5].
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_puntaje_al_cierre
    CHECK ((puntaje_al_cierre IS NULL OR (puntaje_al_cierre BETWEEN 0
        AND 5
        AND (puntaje_al_cierre IS NULL OR puntaje_al_cierre <> 'NaN'::numeric))));
-- Una evaluación lista necesita fecha y puntajes de todas las secciones habilitadas.
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_lista
    CHECK (estado <> 'lista' OR (puntaje_final IS NOT NULL
        AND fecha_lista IS NOT NULL
        AND (NOT usa_objetivos OR puntaje_objetivos IS NOT NULL)
        AND (NOT usa_competencias OR puntaje_competencias IS NOT NULL)));
-- Evitar nombres vacíos y textos por encima de los límites funcionales aprobados.
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_textos
    CHECK ((observaciones IS NULL OR char_length(observaciones) <= 5000)
        AND (ultima_correccion_motivo IS NULL OR char_length(ultima_correccion_motivo) <= 1000));
-- El año y número duplicados deben pertenecer al período referenciado.
ALTER TABLE public.evaluaciones ADD CONSTRAINT lote1_periodo_snapshot FOREIGN KEY (periodo_id, anio, numero_periodo) REFERENCES public.config_periodo (id, anio, numero_periodo);

-- Confirmación y plazo de reapertura (2026-11-07): lo que se puede expresar sin reloj.
ALTER TABLE public.evaluaciones ADD CONSTRAINT evaluaciones_confirmacion_check
    CHECK ((objetivos_confirmados_en IS NULL) = (objetivos_confirmados_por IS NULL));
ALTER TABLE public.evaluaciones ADD CONSTRAINT evaluaciones_confirmacion_aplica_check
    CHECK (objetivos_confirmados_en IS NULL OR usa_objetivos);
ALTER TABLE public.evaluaciones ADD CONSTRAINT evaluaciones_lista_confirmada_check
    CHECK (estado <> 'lista' OR NOT usa_objetivos OR objetivos_confirmados_en IS NOT NULL);
ALTER TABLE public.evaluaciones ADD CONSTRAINT evaluaciones_plazo_check
    CHECK ((estado = 'reabierta') = (plazo_edicion_hasta IS NOT NULL));

-- en_progreso -> lista <-> reabierta, y a 'lista' solo con el período en evaluación.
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

CREATE TRIGGER trg_evaluacion_transicion BEFORE UPDATE OF estado ON public.evaluaciones
    FOR EACH ROW EXECUTE FUNCTION public.fn_evaluacion_transicion();

-- El filtrado "mis evaluaciones" del evaluador va por CÉDULA (ver la nota de
-- identidad vs contacto más arriba); este es el índice que lo sirve.
CREATE INDEX ix_eval_evaluador ON evaluaciones (cedula_evaluador_actual, estado);
CREATE INDEX ix_eval_cedula_periodo ON evaluaciones (cedula, anio, numero_periodo);

-- 2.4 Detalles por sección
-- Objetivos: fiel a la estructura real de Tipti. El evaluador ingresa
-- objetivo, palanca, los 3 niveles de meta, unidad, sentido, peso y el
-- resultado alcanzado; puntaje y puntaje_ponderado los calcula SIEMPRE el
-- motor (motor.service.js::puntajeDesdeResultado) — nunca se ingresan a mano.
CREATE TABLE detalle_objetivos (
    id                    SERIAL PRIMARY KEY,
    evaluacion_id         INT NOT NULL REFERENCES evaluaciones(id) ON DELETE CASCADE,
    orden                 INT NOT NULL,
    objetivo              VARCHAR(200) NOT NULL,
    palanca               VARCHAR(200),                    -- iniciativa/acción que impulsa el objetivo
    cumplimiento_minimo   NUMERIC(12,2),                   -- meta mínima (valor real, no fracción)
    cumplimiento_meta     NUMERIC(12,2),                   -- meta objetivo
    cumplimiento_supera   NUMERIC(12,2),                   -- meta máxima / supera expectativas
    unidad                VARCHAR(40),                     -- '$', '%', 'unidades', 'días', ...
    sentido               sentido_objetivo NOT NULL DEFAULT 'directa',
    peso_objetivo         NUMERIC(5,2) NOT NULL DEFAULT 100, -- peso del objetivo dentro de la sección
    resultado_alcanzado   NUMERIC(12,2),                   -- valor real alcanzado, ingresado por el evaluador
    puntaje               NUMERIC(3,1) CHECK (puntaje BETWEEN 0 AND 5),  -- calculado por sentido
    puntaje_ponderado     NUMERIC(8,4),                    -- calculado: puntaje * peso_objetivo / 100
    comentario            TEXT,
    -- 'auto': mínimo y supera calculados desde la meta con los porcentajes de
    -- la evaluación (el backend los recalcula siempre); 'manual': los fijó el
    -- evaluador. Los objetivos anteriores a 2026-10-30 son 'manual' y conservan
    -- sus umbrales (el DEFAULT).
    umbrales_modo         TEXT NOT NULL DEFAULT 'manual'
                          CONSTRAINT detalle_objetivos_umbrales_modo_check
                          CHECK (umbrales_modo IN ('auto', 'manual')),
    UNIQUE (evaluacion_id, orden)
);
-- Cada objetivo aporta un peso positivo de hasta 100; el backend valida la suma exacta.
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_peso
    CHECK (peso_objetivo > 0
        AND peso_objetivo <= 100);
-- Los valores crudos admiten negativos y NULL en borrador, pero nunca NaN.
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_cumplimiento_minimo
    CHECK ((cumplimiento_minimo IS NULL OR cumplimiento_minimo <> 'NaN'::numeric));
-- Los valores crudos admiten negativos y NULL en borrador, pero nunca NaN.
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_cumplimiento_meta
    CHECK ((cumplimiento_meta IS NULL OR cumplimiento_meta <> 'NaN'::numeric));
-- Los valores crudos admiten negativos y NULL en borrador, pero nunca NaN.
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_cumplimiento_supera
    CHECK ((cumplimiento_supera IS NULL OR cumplimiento_supera <> 'NaN'::numeric));
-- Los valores crudos admiten negativos y NULL en borrador, pero nunca NaN.
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_resultado_alcanzado
    CHECK ((resultado_alcanzado IS NULL OR resultado_alcanzado <> 'NaN'::numeric));
-- Los puntajes pueden ser NULL en borrador; los presentes son finitos y están en [0,5].
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_puntaje
    CHECK ((puntaje IS NULL OR (puntaje BETWEEN 0
        AND 5
        AND (puntaje IS NULL OR puntaje <> 'NaN'::numeric))));
-- Los puntajes pueden ser NULL en borrador; los presentes son finitos y están en [0,5].
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_puntaje_ponderado
    CHECK ((puntaje_ponderado IS NULL OR (puntaje_ponderado BETWEEN 0
        AND 5
        AND (puntaje_ponderado IS NULL OR puntaje_ponderado <> 'NaN'::numeric))));
-- Evitar nombres vacíos y textos por encima de los límites funcionales aprobados.
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_textos
    CHECK (char_length(btrim(objetivo, chr(9) || chr(10) || chr(11) || chr(12) || chr(13) || chr(32) || chr(160) || chr(5760) || chr(8192) || chr(8193) || chr(8194) || chr(8195) || chr(8196) || chr(8197) || chr(8198) || chr(8199) || chr(8200) || chr(8201) || chr(8202) || chr(8232) || chr(8233) || chr(8239) || chr(8287) || chr(12288) || chr(65279))) > 0
        AND (comentario IS NULL OR char_length(comentario) <= 2000));
-- Los umbrales presentes respetan orden estricto; los borradores pueden estar incompletos.
ALTER TABLE public.detalle_objetivos ADD CONSTRAINT lote1_metas
    CHECK ((cumplimiento_minimo IS NULL OR cumplimiento_meta IS NULL OR (sentido = 'directa'
        AND cumplimiento_minimo < cumplimiento_meta) OR (sentido = 'indirecta'
        AND cumplimiento_minimo > cumplimiento_meta))
        AND (cumplimiento_meta IS NULL OR cumplimiento_supera IS NULL OR (sentido = 'directa'
        AND cumplimiento_meta < cumplimiento_supera) OR (sentido = 'indirecta'
        AND cumplimiento_meta > cumplimiento_supera))
        AND (cumplimiento_minimo IS NULL OR cumplimiento_supera IS NULL OR (sentido = 'directa'
        AND cumplimiento_minimo < cumplimiento_supera) OR (sentido = 'indirecta'
        AND cumplimiento_minimo > cumplimiento_supera)));


-- Objetivos confirmados (2026-11-07): la DEFINICIÓN no cambia, y tampoco cuántos
-- hay; el resultado, el puntaje y el comentario sí. Lo impone la base para que
-- ningún camino nuevo pueda saltárselo. FOR SHARE espera a un confirmar o
-- desbloquear en curso. Si la evaluación ya no existe (borrado en cascada) no hay
-- nada que proteger.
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

CREATE TRIGGER trg_detalle_objetivos_bloqueo BEFORE INSERT OR UPDATE OR DELETE ON public.detalle_objetivos
    FOR EACH ROW EXECUTE FUNCTION public.fn_detalle_objetivos_bloqueo();

CREATE TABLE detalle_competencias (
    id             SERIAL PRIMARY KEY,
    evaluacion_id  INT NOT NULL REFERENCES evaluaciones(id) ON DELETE CASCADE,
    competencia    VARCHAR(80) NOT NULL,
    orden_item     INT NOT NULL,
    descripcion    TEXT NOT NULL,
    puntaje        NUMERIC(3,1) CHECK (puntaje BETWEEN 1 AND 5),
    comentario     TEXT,
    UNIQUE (evaluacion_id, competencia, orden_item)
);
-- Evitar nombres vacíos y textos por encima de los límites funcionales aprobados.
ALTER TABLE public.detalle_competencias ADD CONSTRAINT lote1_textos
    CHECK (comentario IS NULL OR char_length(comentario) <= 2000);
-- NaN no representa una calificación válida, incluso en escritura SQL directa.
ALTER TABLE public.detalle_competencias ADD CONSTRAINT lote1_finito
    CHECK ((puntaje IS NULL OR puntaje <> 'NaN'::numeric));

CREATE INDEX ix_detcomp_eval ON detalle_competencias (evaluacion_id);

-- 2.5 Historial importado (2026-11-09; plan docs/revisiones/2026-11-09-csv-
-- historial-plan.md). Resultados de períodos ANTERIORES al sistema, cargados por
-- CSV en lotes. Tabla propia y no filas en `evaluaciones`: lo importado no tiene
-- formato, evaluador, objetivos ni sello, y no debe parecer que los tuvo.
-- El sistema es solo trimestral (2026-11-09): cada fila guarda igualmente su
-- frecuencia y periodos_por_anio (snapshot), fijados por CHECK, y la analítica
-- los lee fila a fila como los de config_periodo.
-- Un dato importado no se edita: se borra el lote (con todas sus filas en la
-- bitácora) y se vuelve a cargar.
CREATE TABLE historial_lotes (
    id           SERIAL PRIMARY KEY,
    archivo      VARCHAR(200) NOT NULL CHECK (char_length(btrim(archivo)) > 0),
    sha256       CHAR(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    filas        INT NOT NULL CHECK (filas > 0),
    cargado_por  VARCHAR(160) NOT NULL,
    cargado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE historial_importado (
    id                    SERIAL PRIMARY KEY,
    lote_id               INT NOT NULL REFERENCES historial_lotes(id) ON DELETE RESTRICT,
    cedula                VARCHAR(15) NOT NULL REFERENCES colaboradores(cedula) ON DELETE RESTRICT,
    anio                  INT NOT NULL CHECK (anio BETWEEN 2000 AND 2100),
    numero_periodo        INT NOT NULL,
    frecuencia            frecuencia_evaluacion NOT NULL DEFAULT 'trimestral',
    periodos_por_anio     SMALLINT NOT NULL DEFAULT 4,
    puntaje_objetivos     NUMERIC(4,2),
    puntaje_competencias  NUMERIC(4,2),
    puntaje_final         NUMERIC(4,2) NOT NULL,
    importado_en          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT historial_importado_trimestral_check
        CHECK (frecuencia = 'trimestral' AND periodos_por_anio = 4),
    CONSTRAINT historial_importado_numero_check
        CHECK (numero_periodo BETWEEN 1 AND periodos_por_anio),
    -- Misma escala y precisión que lote1_puntaje_* de evaluaciones.
    CONSTRAINT historial_importado_puntajes_check
        CHECK (puntaje_final BETWEEN 0 AND 5 AND puntaje_final <> 'NaN'::numeric
           AND (puntaje_objetivos IS NULL
                OR (puntaje_objetivos BETWEEN 0 AND 5 AND puntaje_objetivos <> 'NaN'::numeric))
           AND (puntaje_competencias IS NULL
                OR (puntaje_competencias BETWEEN 0 AND 5 AND puntaje_competencias <> 'NaN'::numeric))),
    -- D1 (sistema solo trimestral): el mismo período es el mismo (anio, trimestre).
    CONSTRAINT historial_importado_periodo_unico UNIQUE (cedula, anio, numero_periodo)
);
CREATE INDEX ix_historial_importado_lote ON historial_importado (lote_id);

-- Lo que la tabla no puede expresar con un CHECK: no se modifica una fila; no
-- se importa para una cuenta de sistema ni para un no sujeto; no se importa un
-- período en el que la persona ya tiene una evaluación real. El «período
-- futuro» no va aquí: depende del reloj y lo impone el backend con zona.hoy().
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
CREATE TRIGGER trg_historial_importado_valido BEFORE INSERT OR UPDATE ON public.historial_importado
    FOR EACH ROW EXECUTE FUNCTION public.fn_historial_importado_valido();

-- Y al revés: no nace una evaluación en un período que la persona ya tiene
-- importado. activar() excluye antes a esas personas (D2) y lo informa; esto
-- cubre cualquier otro camino.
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
CREATE TRIGGER trg_evaluacion_sin_historial
    BEFORE INSERT OR UPDATE OF cedula, periodo_id, anio, numero_periodo ON public.evaluaciones
    FOR EACH ROW EXECUTE FUNCTION public.fn_evaluacion_sin_historial();

-- Borrar historial solo por el camino auditado (verificación manual 2026-11-09):
-- una fila importada solo desaparece con su lote COMPLETO, y el lote solo se
-- borra si en la MISMA transacción quedó su evento eliminar_lote_historial en la
-- bitácora (cargaHistorial.service::eliminarLote lo escribe antes de borrar).
--   * Fila: constraint trigger diferido; al confirmar, su lote ya no debe
--     existir. Como la FK es RESTRICT, eso exige que se borraran TODAS sus filas.
--   * Lote: antes de borrarlo, su evento de bitácora de esta transacción
--     (creado_en = now(), que es el inicio de la transacción, y el lote_id).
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
CREATE CONSTRAINT TRIGGER trg_historial_fila_borrada_con_lote AFTER DELETE ON public.historial_importado
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION public.fn_historial_fila_borrada_con_lote();

-- ============================================================================
-- 3. AUDITORÍA (RF-07) — bitácora append-only e historial de reasignaciones
-- ============================================================================

CREATE TABLE bitacora (
    id            BIGSERIAL PRIMARY KEY,
    evaluacion_id INT REFERENCES evaluaciones(id),
    usuario       VARCHAR(160) NOT NULL,
    accion        VARCHAR(60) NOT NULL,     -- 'crear_eval', 'editar', 'marcar_lista', 'reabrir',
                                            -- 'reasignar', 'sincronizar', 'editar_ponderacion', ...
    detalle       JSONB,                    -- delta de cambios / contexto
    creado_en     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_bitacora_eval ON bitacora (evaluacion_id);
CREATE INDEX ix_bitacora_accion ON bitacora (accion, creado_en);

-- Trigger append-only: la bitácora no admite UPDATE ni DELETE (RNF de auditoría)
CREATE OR REPLACE FUNCTION fn_bitacora_inmutable() RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'La bitácora de auditoría es append-only: % no permitido', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_bitacora_no_update BEFORE UPDATE ON bitacora
    FOR EACH ROW EXECUTE FUNCTION fn_bitacora_inmutable();
CREATE TRIGGER trg_bitacora_no_delete BEFORE DELETE ON bitacora
    FOR EACH ROW EXECUTE FUNCTION fn_bitacora_inmutable();

-- Mismo criterio que evaluaciones: la CÉDULA identifica a cada evaluador y los
-- correos se conservan como dato histórico de contacto (quién era y con qué
-- correo figuraba en ese momento).
CREATE TABLE historial_reasignacion (
    id                 SERIAL PRIMARY KEY,
    evaluacion_id      INT NOT NULL REFERENCES evaluaciones(id),
    evaluador_anterior VARCHAR(160) NOT NULL,
    evaluador_nuevo    VARCHAR(160) NOT NULL,
    cedula_anterior    VARCHAR(15) NOT NULL,
    cedula_nueva       VARCHAR(15) NOT NULL,
    motivo             TEXT,
    usuario_admin      VARCHAR(160) NOT NULL,
    fecha_cambio       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3.3 Outbox de notificaciones por correo (M-15). La operación de negocio
--     (activar período, marcar lista, pedir recordatorio) INSERTA aquí dentro
--     de su propia transacción: si se revierte, la notificación no existe; si
--     se confirma, el correo queda garantizado aunque el SMTP esté caído en ese
--     momento. Un consumidor (services/outbox.consumidor.js) la procesa aparte.
--     Ciclo:  pendiente ──reclamo──▶ enviando ──▶ enviado | simulado
--                 ▲                     │
--                 └──── error ◀─────────┤──▶ fallido (agotó max_intentos)
--     'simulado' = modo consola (sin SMTP_HOST): NUNCA se confunde con enviado.
--     'enviando' lleva un plazo de reclamo (reclamado_hasta) y un token
--     (reclamo): si el proceso muere a mitad, la fila se recupera al vencer el
--     plazo, y el token impide que un consumidor tardío pise el resultado de
--     otro que ya la reclamó de nuevo.
CREATE TABLE notificaciones_outbox (
    id                 BIGSERIAL PRIMARY KEY,
    clave_idempotencia TEXT NOT NULL UNIQUE,   -- evita encolar dos veces lo mismo
    tipo               VARCHAR(30) NOT NULL
                       CONSTRAINT notificaciones_outbox_tipo_check
                       CHECK (tipo IN ('lanzamiento','evaluacion_lista','recordatorio',
                                       'inicio_evaluacion','objetivos_desbloqueados',
                                       'reapertura_evaluacion','plazo_por_vencer')),
    -- H3 (revisión 2026-10-21): el destinatario es una CUENTA, no un buzón.
    -- `para` es el correo al encolar y, una vez enviado, el correo al que de
    -- verdad salió; el consumidor lo resuelve de nuevo por cédula al despachar
    -- y comprueba que esa cuenta sigue activa y autorizada para el aviso.
    -- NULLABLE solo para filas históricas anteriores a esta columna: una fila
    -- que todavía puede enviarse no puede carecer de ella (CHECK de abajo).
    cedula_destinatario VARCHAR(15) REFERENCES colaboradores(cedula) ON DELETE RESTRICT,
    -- Lo mínimo para decidir si el aviso SIGUE teniendo sentido al enviarlo:
    -- {periodo_id} para los avisos de período; {evaluacion_id} (y {plazo} los de
    -- reapertura) para los de una evaluación concreta.
    contexto           JSONB NOT NULL DEFAULT '{}'::jsonb,
    para               VARCHAR(160) NOT NULL,
    asunto             TEXT NOT NULL,
    cuerpo             TEXT NOT NULL,
    estado             VARCHAR(12) NOT NULL DEFAULT 'pendiente',
    -- Por qué no se envió (estado 'cancelado'). Lista cerrada.
    motivo_cancelacion VARCHAR(30),
    intentos           INT NOT NULL DEFAULT 0,
    max_intentos       INT NOT NULL DEFAULT 5 CHECK (max_intentos > 0),
    proximo_intento    TIMESTAMPTZ NOT NULL DEFAULT now(),
    reclamado_hasta    TIMESTAMPTZ,
    reclamo            UUID,
    ultimo_error       TEXT,
    creado_en          TIMESTAMPTZ NOT NULL DEFAULT now(),
    enviado_en         TIMESTAMPTZ,
    -- Un reclamo vivo siempre tiene plazo y token; fuera de 'enviando', ninguno.
    CHECK ((estado = 'enviando') = (reclamado_hasta IS NOT NULL AND reclamo IS NOT NULL)),
    CONSTRAINT notificaciones_outbox_estado_check
        CHECK (estado IN ('pendiente','enviando','enviado','fallido','simulado','cancelado')),
    -- Cancelada <=> con motivo, y el motivo es de la lista cerrada (la misma
    -- que utils/notificaciones.util.js::MOTIVOS_CANCELACION).
    -- 'destinatario_no_permitido': fuera de producción, el correo vigente no
    -- está en SMTP_DESTINATARIOS_PERMITIDOS (migración 2026-10-29).
    CONSTRAINT notificaciones_outbox_cancelacion_check
        CHECK ((estado = 'cancelado') = (motivo_cancelacion IS NOT NULL)
               AND (motivo_cancelacion IS NULL OR motivo_cancelacion IN
                    ('cuenta_inexistente','cuenta_inactiva','sin_permiso','sin_pendientes',
                     'sin_asignaciones','ya_no_lista','plantilla_retirada','sin_destinatario',
                     'destinatario_no_permitido','plazo_cambiado'))),
    -- Lo que todavía puede salir tiene destinatario y el contexto de su tipo:
    -- el consumidor nunca encuentra una fila que no sepa revalidar.
    CONSTRAINT notificaciones_outbox_enviable_check
        CHECK (estado NOT IN ('pendiente','enviando')
               OR (cedula_destinatario IS NOT NULL
                   AND CASE WHEN tipo IN ('evaluacion_lista','objetivos_desbloqueados',
                                          'reapertura_evaluacion','plazo_por_vencer')
                            THEN contexto ? 'evaluacion_id'
                            ELSE contexto ? 'periodo_id' END))
);
CREATE INDEX ix_outbox_pendientes ON notificaciones_outbox (proximo_intento)
    WHERE estado = 'pendiente';
CREATE INDEX ix_outbox_enviando ON notificaciones_outbox (reclamado_hasta)
    WHERE estado = 'enviando';

-- 3.3 Códigos de acceso por correo (AUTH_MODE=correo, 2026-10-29). Estado de
--     CORTA vida, no auditoría: la auditoría va en la bitácora
--     (codigo_acceso_*, login_correo*). Plan:
--     docs/revisiones/2026-10-29-login-correo-plan.md.
--   * El código NUNCA se guarda: solo HMAC-SHA256(cédula, correo, código) con
--     una clave derivada de JWT_SECRET (utils/codigoAcceso.util.js). Con un
--     millón de códigos posibles, un hash sin clave se rompería sin conexión.
--   * Vence a los 10 minutos (CHECK), admite 5 intentos (CHECK) y es de un
--     solo uso (usado_en).
--   * Uno VIGENTE por cuenta (índice único parcial): pedir otro invalida el
--     anterior (invalidado_en) en la misma transacción.
--   * analytics_ro no la lee (REVOKE al final del archivo).
CREATE TABLE codigos_acceso (
    id             BIGSERIAL PRIMARY KEY,
    cedula         VARCHAR(15) NOT NULL REFERENCES colaboradores(cedula),
    hash           BYTEA NOT NULL CONSTRAINT codigos_acceso_hash_check CHECK (octet_length(hash) = 32),
    creado_en      TIMESTAMPTZ NOT NULL DEFAULT now(),
    expira_en      TIMESTAMPTZ NOT NULL,
    intentos       SMALLINT NOT NULL DEFAULT 0
                   CONSTRAINT codigos_acceso_intentos_check CHECK (intentos BETWEEN 0 AND 5),
    usado_en       TIMESTAMPTZ,
    invalidado_en  TIMESTAMPTZ,
    CONSTRAINT codigos_acceso_vigencia_check
        CHECK (expira_en > creado_en AND expira_en <= creado_en + interval '10 minutes'),
    -- Un código usado no se invalida después, ni al revés: termina de UNA forma.
    CONSTRAINT codigos_acceso_final_check CHECK (usado_en IS NULL OR invalidado_en IS NULL)
);
CREATE UNIQUE INDEX ux_codigo_acceso_vigente ON codigos_acceso (cedula)
    WHERE usado_en IS NULL AND invalidado_en IS NULL;

-- ============================================================================
-- 4. ANALÍTICA (RF-08) — salidas del microservicio y human-in-the-loop
-- ============================================================================

-- 4.1 Versionado de modelos entrenados (trazabilidad del ciclo ML)
CREATE TABLE modelo_versiones (
    id            SERIAL PRIMARY KEY,
    entrenado_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    n_registros   INT NOT NULL,
    metricas      JSONB NOT NULL,           -- accuracy, precision, recall, f1, confusion_matrix
    hiperparams   JSONB,
    origen        VARCHAR(30) NOT NULL DEFAULT 'weak_labeling',  -- o 'hitl_reentrenamiento'
    activo        BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE UNIQUE INDEX ux_modelo_activo ON modelo_versiones ((TRUE)) WHERE activo;

-- 4.2 Clasificaciones de tendencia por colaborador + corrección del admin (HITL).
--     etiqueta_corregida NULL = el admin no ha intervenido; cuando corrige,
--     esa fila se convierte en ground truth para el reentrenamiento.
CREATE TABLE clasificaciones_tendencia (
    id                 SERIAL PRIMARY KEY,
    cedula             VARCHAR(15) NOT NULL REFERENCES colaboradores(cedula),
    modelo_version_id  INT REFERENCES modelo_versiones(id),
    generado_en        TIMESTAMPTZ NOT NULL DEFAULT now(),
    hasta_periodo      VARCHAR(10) NOT NULL,       -- '2025-Q4': último período considerado
    etiqueta_modelo    etiqueta_tendencia NOT NULL,
    probabilidad       NUMERIC(4,3),
    features           JSONB NOT NULL,             -- slope, mk_tau, mk_pvalue, zscore, varianza, declives
    atencion           nivel_atencion NOT NULL,
    razon_atencion     VARCHAR(200),
    etiqueta_corregida etiqueta_tendencia,         -- HITL: corrección del administrador
    corregido_por      VARCHAR(160),
    corregido_en       TIMESTAMPTZ,
    UNIQUE (cedula, hasta_periodo)
);

-- ============================================================================
-- 5. ROLES DE BASE DE DATOS — separación de privilegios
-- ============================================================================
-- app_rw: backend principal (lectura/escritura sobre el dominio).
-- analytics_ro: microservicio analítico. SOLO SELECT sobre datos históricos,
--   más escritura EXCLUSIVA en sus propias tablas de salida. Así el
--   "modo solo lectura" de la Alternativa B es un permiso del motor, no una
--   convención de código.
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_rw') THEN
        CREATE ROLE app_rw LOGIN PASSWORD 'app_rw_dev';
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'analytics_ro') THEN
        CREATE ROLE analytics_ro LOGIN PASSWORD 'analytics_ro_dev';
    END IF;
END $$;

GRANT USAGE ON SCHEMA public TO app_rw, analytics_ro;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_rw;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_rw;
-- La bitácora sigue protegida para app_rw por los triggers append-only.
-- El historial importado se inserta y se borra por lotes; nunca se modifica.
REVOKE UPDATE ON historial_lotes, historial_importado FROM app_rw;

GRANT SELECT ON ALL TABLES IN SCHEMA public TO analytics_ro;
GRANT INSERT ON clasificaciones_tendencia, modelo_versiones TO analytics_ro;
-- UPDATE por columnas: el microservicio puede actualizar sus SALIDAS y las
-- columnas de corrección HITL, pero no la identidad (cedula, hasta_periodo).
GRANT UPDATE (modelo_version_id, etiqueta_modelo, probabilidad, features,
              atencion, razon_atencion, generado_en,
              etiqueta_corregida, corregido_por, corregido_en)
   ON clasificaciones_tendencia TO analytics_ro;
GRANT UPDATE (activo) ON modelo_versiones TO analytics_ro;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO analytics_ro;
-- Los códigos de acceso (hash) no son datos de desempeño: la analítica no los lee.
REVOKE ALL ON codigos_acceso FROM analytics_ro;
REVOKE ALL ON SEQUENCE codigos_acceso_id_seq FROM analytics_ro;

-- Ningún rol de la aplicación crea objetos temporales (S1, revisión
-- 2026-10-28). Ni el backend ni la analítica los usan, y un objeto en pg_temp
-- puede interponerse en la resolución de nombres de cualquier función que no
-- los califique. Es defensa adicional: fn_revocar_sesiones ya no depende de
-- ella. PostgreSQL concede TEMPORARY a PUBLIC por defecto. El nombre de la
-- base varía entre entornos (tipti_eval, tipti_eval_e2e), de ahí el DO.
DO $$
BEGIN
    EXECUTE pg_catalog.format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC, app_rw, analytics_ro',
                              pg_catalog.current_database());
END $$;



COMMIT;

-- === IA RECOMENDACIONES (bloque independiente de feat/historial) ===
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
-- R-07 (2026-11-30): vector que la persona vio al corregir; el reentrenamiento
-- lo usa en vez del de la clasificación, que cada análisis reescribe.
ALTER TABLE public.ia_correcciones ADD COLUMN IF NOT EXISTS features JSONB;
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

BEGIN;
-- ============================================================================
-- PLANTILLAS DE OBJETIVOS POR CARGO Y NIVEL (2026-12-02; por equipo 2026-12-09)
-- ----------------------------------------------------------------------------
-- Quienes ocupan el mismo cargo en el mismo nivel (y, si se indica, la misma
-- área) DENTRO DEL EQUIPO de un evaluador se evalúan con los MISMOS objetivos:
-- nombre, sentido, meta y peso los define ese evaluador (el jefe, no RRHH) una
-- vez, en la plantilla. Al activar un período, cada
-- evaluación nueva toma los objetivos de su plantilla (la de su área antes que
-- la general); sin plantilla, se conserva la precarga desde la evaluación
-- anterior de la persona. La evaluación guarda una COPIA (snapshot) y el id de
-- la plantilla de origen: editar la plantilla no cambia evaluaciones creadas.
-- Con plantilla, la definición individual no se edita: el evaluador cambia la
-- plantilla de su equipo; una excepción individual la hace el administrador y
-- queda en la bitácora.
CREATE TABLE IF NOT EXISTS public.plantillas_objetivos (
    id              SERIAL PRIMARY KEY,
    -- Dueño: el evaluador de ese equipo. NULL solo en plantillas anteriores al
    -- 2026-12-09 (las definía el administrador), que quedan inactivas.
    cedula_evaluador VARCHAR(15) REFERENCES public.colaboradores(cedula) ON DELETE RESTRICT,
    cargo           VARCHAR(120) NOT NULL CHECK (btrim(cargo) <> ''),
    nivel           VARCHAR(60)  NOT NULL CHECK (btrim(nivel) <> ''),
    area            VARCHAR(80)  CHECK (area IS NULL OR btrim(area) <> ''),  -- NULL = cualquier área
    activa          BOOLEAN NOT NULL DEFAULT TRUE,
    actualizada_por VARCHAR(160) NOT NULL,
    actualizada_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT plantillas_con_evaluador CHECK (NOT activa OR cedula_evaluador IS NOT NULL)
);
-- Una sola plantilla por evaluador + cargo + nivel + área, sin distinguir
-- mayúsculas ni espacios de los extremos (así la busca la activación).
CREATE UNIQUE INDEX IF NOT EXISTS ux_plantillas_objetivos_equipo ON public.plantillas_objetivos
    (cedula_evaluador, lower(btrim(cargo)), lower(btrim(nivel)), lower(btrim(coalesce(area, ''))));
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
