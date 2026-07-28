-- ============================================================================
-- Sistema web de evaluación de desempeño con módulo analítico de IA
-- Tipti S.A. — Esquema PostgreSQL (Fase 1)
-- ============================================================================
-- Principios de diseño:
--  1. Motor dirigido por metadatos: la estructura, ponderaciones y catálogos
--     de cada formato (ED-1A2, ED-3A4, ED-5A6, ED-7A8) viven en tablas de
--     configuración, NO en código. Agregar/modificar un formato = INSERT/UPDATE.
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
CREATE TYPE rol_acceso         AS ENUM ('administrador', 'evaluador', 'lectura');
CREATE TYPE etiqueta_tendencia AS ENUM ('mejora_sostenida', 'estable', 'declive', 'volatil');
CREATE TYPE nivel_atencion     AS ENUM ('atencion_prioritaria', 'monitoreo', 'sin_alerta');
CREATE TYPE tipo_intervencion  AS ENUM ('curso', 'mentoria', 'lectura', 'asignacion');
CREATE TYPE sentido_objetivo   AS ENUM ('directa', 'indirecta');
-- Distingue usuarios creados a mano por el administrador (gestión de
-- usuarios) de los que llegan por la sincronización con la base maestra
-- corporativa (RF-03). Los 'manual' nunca son tocados por la sincronización.
CREATE TYPE origen_colaborador AS ENUM ('manual', 'sincronizado');

-- ============================================================================
-- 1. CONFIGURACIÓN METADATA-DRIVEN (editable por el administrador)
-- ============================================================================

-- 1.1 Formatos de evaluación
CREATE TABLE formatos (
    id          SERIAL PRIMARY KEY,
    codigo      VARCHAR(10) NOT NULL UNIQUE,        -- 'ED-1A2', 'ED-3A4', ...
    nombre      VARCHAR(120) NOT NULL,
    niveles     VARCHAR(120) NOT NULL,              -- niveles organizacionales que abarca
    activo      BOOLEAN NOT NULL DEFAULT TRUE,
    creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 1.2 Secciones y ponderaciones por formato — VERSIONADAS.
--     Editar un peso = cerrar la vigencia de la fila actual (vigente_hasta)
--     e insertar una nueva. Así conservamos el historial completo de pesos,
--     auditable, y las evaluaciones futuras toman siempre la fila vigente.
CREATE TABLE formato_secciones (
    id             SERIAL PRIMARY KEY,
    formato_id     INT NOT NULL REFERENCES formatos(id),
    seccion        seccion_evaluacion NOT NULL,
    aplica_q1_q3   BOOLEAN NOT NULL DEFAULT FALSE,
    aplica_q2_q4   BOOLEAN NOT NULL DEFAULT FALSE,
    peso_q1_q3     NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (peso_q1_q3 BETWEEN 0 AND 100),
    peso_q2_q4     NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (peso_q2_q4 BETWEEN 0 AND 100),
    vigente_desde  TIMESTAMPTZ NOT NULL DEFAULT now(),
    vigente_hasta  TIMESTAMPTZ,                     -- NULL = configuración vigente
    modificado_por VARCHAR(120)                     -- correo del admin que la creó
);

-- Solo puede haber UNA fila vigente por (formato, sección)
CREATE UNIQUE INDEX ux_formato_seccion_vigente
    ON formato_secciones (formato_id, seccion)
    WHERE vigente_hasta IS NULL;

-- Validación de consistencia: los pesos vigentes de las secciones que aplican
-- deben sumar exactamente 100 por lógica trimestral. Se implementa como
-- CONSTRAINT TRIGGER diferido para permitir la edición transaccional
-- (cerrar fila vieja + insertar nueva) sin falsos positivos intermedios.
CREATE OR REPLACE FUNCTION fn_validar_suma_pesos() RETURNS TRIGGER AS $$
DECLARE
    v_formato INT;
    v_suma_q13 NUMERIC;
    v_suma_q24 NUMERIC;
BEGIN
    v_formato := COALESCE(NEW.formato_id, OLD.formato_id);

    SELECT COALESCE(SUM(peso_q1_q3) FILTER (WHERE aplica_q1_q3), 0),
           COALESCE(SUM(peso_q2_q4) FILTER (WHERE aplica_q2_q4), 0)
      INTO v_suma_q13, v_suma_q24
      FROM formato_secciones
     WHERE formato_id = v_formato AND vigente_hasta IS NULL;

    IF v_suma_q13 <> 100 THEN
        RAISE EXCEPTION 'Ponderaciones Q1/Q3 del formato % suman %%% (deben sumar 100)', v_formato, v_suma_q13;
    END IF;
    IF v_suma_q24 <> 100 THEN
        RAISE EXCEPTION 'Ponderaciones Q2/Q4 del formato % suman %%% (deben sumar 100)', v_formato, v_suma_q24;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trg_validar_suma_pesos
    AFTER INSERT OR UPDATE OR DELETE ON formato_secciones
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION fn_validar_suma_pesos();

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
CREATE TABLE catalogo_competencias (
    id          SERIAL PRIMARY KEY,
    formato_id  INT NOT NULL REFERENCES formatos(id),
    orden       INT NOT NULL,
    competencia VARCHAR(80) NOT NULL,
    UNIQUE (formato_id, orden)
);

CREATE TABLE catalogo_competencia_items (
    id             SERIAL PRIMARY KEY,
    competencia_id INT NOT NULL REFERENCES catalogo_competencias(id),
    orden          INT NOT NULL,
    descripcion    TEXT NOT NULL,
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
--     Además funciona como tabla de USUARIOS: correo + rol es lo que valida
--     el login (Google OAuth autentica identidad, esta tabla autoriza acceso).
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
    formato_codigo   VARCHAR(10) REFERENCES formatos(codigo),
    rol              rol_acceso NOT NULL DEFAULT 'lectura',
    fecha_ingreso    DATE,
    activo_app       BOOLEAN NOT NULL DEFAULT TRUE,
    origen           origen_colaborador NOT NULL DEFAULT 'sincronizado',
    sincronizado_en  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_colab_evaluador ON colaboradores (correo_evaluador);

-- Cédulas sintéticas para usuarios creados A MANO desde la gestión de
-- usuarios (nunca tienen cédula real todavía). Prefijo 'M' + secuencia:
-- estructuralmente no puede chocar con las cédulas numéricas reales de la
-- fuente corporativa, así que la sincronización jamás las confunde.
CREATE SEQUENCE seq_cedula_manual START 1;

-- 2.2 Períodos de evaluación (RF-05)
CREATE TABLE config_periodo (
    id                    SERIAL PRIMARY KEY,
    anio                  INT NOT NULL,
    trimestre             INT NOT NULL CHECK (trimestre BETWEEN 1 AND 4),
    fecha_inicio          DATE NOT NULL,
    fecha_fin             DATE NOT NULL,
    estado                estado_periodo NOT NULL DEFAULT 'configuracion',
    mensaje_lanzamiento   TEXT,
    mensaje_recordatorio  TEXT,
    creado_en             TIMESTAMPTZ NOT NULL DEFAULT now(),
    cerrado_en            TIMESTAMPTZ,
    UNIQUE (anio, trimestre),
    CHECK (fecha_fin >= fecha_inicio)
);
-- Regla de negocio: solo un período activo a la vez
CREATE UNIQUE INDEX ux_periodo_activo ON config_periodo ((TRUE)) WHERE estado = 'activo';

-- 2.3 Evaluaciones (RF-01, RF-02). Nota sobre desnormalización deliberada:
--     los datos del colaborador y los PESOS se copian aquí (snapshot) porque
--     una evaluación histórica debe conservar exactamente el contexto con el
--     que fue calculada, aunque la base maestra o la configuración cambien.
CREATE TABLE evaluaciones (
    id                        SERIAL PRIMARY KEY,
    periodo_id                INT NOT NULL REFERENCES config_periodo(id),
    anio                      INT NOT NULL,
    trimestre                 INT NOT NULL,
    cedula                    VARCHAR(15) NOT NULL REFERENCES colaboradores(cedula),
    -- snapshot del colaborador al instanciar
    nombre_colaborador        VARCHAR(160) NOT NULL,
    correo_colaborador        VARCHAR(160),
    cargo                     VARCHAR(120),
    area                      VARCHAR(80),
    nivel                     VARCHAR(60),
    formato_codigo            VARCHAR(10) NOT NULL REFERENCES formatos(codigo),
    -- evaluador original (histórico intangible) y actual (reasignable, RF-03)
    jefe_original             VARCHAR(160),
    correo_evaluador_original VARCHAR(160) NOT NULL,
    jefe_actual               VARCHAR(160),
    correo_evaluador_actual   VARCHAR(160) NOT NULL,
    -- snapshot de configuración del formato al instanciar (Q del período)
    usa_objetivos             BOOLEAN NOT NULL,
    usa_competencias          BOOLEAN NOT NULL,
    peso_objetivos            NUMERIC(5,2) NOT NULL,
    peso_competencias         NUMERIC(5,2) NOT NULL,
    -- ciclo de vida
    estado                    estado_evaluacion NOT NULL DEFAULT 'en_progreso',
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
    UNIQUE (anio, trimestre, cedula),           -- RB-02: una evaluación por colaborador/trimestre
    CHECK (peso_objetivos + peso_competencias = 100)
);
CREATE INDEX ix_eval_evaluador ON evaluaciones (correo_evaluador_actual, estado);
CREATE INDEX ix_eval_cedula_periodo ON evaluaciones (cedula, anio, trimestre);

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
    puntaje_ponderado     NUMERIC(6,2),                    -- calculado: puntaje * peso_objetivo / 100
    comentario            TEXT,
    UNIQUE (evaluacion_id, orden)
);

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
CREATE INDEX ix_detcomp_eval ON detalle_competencias (evaluacion_id);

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

CREATE TABLE historial_reasignacion (
    id                 SERIAL PRIMARY KEY,
    evaluacion_id      INT NOT NULL REFERENCES evaluaciones(id),
    evaluador_anterior VARCHAR(160) NOT NULL,
    evaluador_nuevo    VARCHAR(160) NOT NULL,
    motivo             TEXT,
    usuario_admin      VARCHAR(160) NOT NULL,
    fecha_cambio       TIMESTAMPTZ NOT NULL DEFAULT now()
);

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

COMMIT;
