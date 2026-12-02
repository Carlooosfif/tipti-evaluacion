# -*- coding: utf-8 -*-
"""
app/db.py — Acceso a datos del microservicio (rol analytics_ro)
================================================================
El microservicio se conecta con el rol de SOLO LECTURA analytics_ro:
puede consultar el histórico pero PostgreSQL le niega escribir en las
tablas transaccionales; sus únicas escrituras permitidas son sus propias
tablas de salida (clasificaciones_tendencia, modelo_versiones).
"""
import os
import psycopg2
import psycopg2.extras
import pandas as pd

from . import periodo, serie

DSN = os.environ.get(
    "ANALYTICS_DATABASE_URL",
    "postgresql://analytics_ro:analytics_ro_dev@127.0.0.1:5432/tipti_eval")


def conexion():
    return psycopg2.connect(DSN, connect_timeout=5,
                           options='-c statement_timeout=10000 -c lock_timeout=5000')


def df(sql, params=None):
    with conexion() as conn:
        return pd.read_sql(sql, conn, params=params)


def ejecutar(sql, params=None, fetch=False):
    with conexion() as conn, conn.cursor(
            cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute(sql, params)
        out = cur.fetchall() if fetch else None
        conn.commit()
        return out


# --- Consultas de dominio ---------------------------------------------------

def historico_evaluaciones():
    """Serie histórica de evaluaciones CERRADAS (estado lista) de
    colaboradores activos, ordenable cronológicamente SIN asumir una
    cadencia fija. JOIN a config_periodo por e.periodo_id: cada evaluación
    trae el periodos_por_anio y la frecuencia REALES del período que la
    generó (snapshoteados al crearse, ver schema.sql) — así el orden
    (calculado en Python con periodo.orden_cronologico, no aquí) es correcto
    incluso si la empresa cambió de frecuencia entre años.

    `corregida_tras_cierre` (H8) viaja con cada fila. Una evaluación corregida
    después del cierre SÍ entra en el histórico —excluirla distorsionaría la
    tendencia en silencio, y el valor corregido es el bueno— pero el hecho de
    que el dato se editó a posteriori tiene que ser auditable. NO es una feature
    del modelo: cambiar el vector de entrada del clasificador es otra decisión.
    Aquí solo se transporta para poder informarlo.

    `importado` (2026-11-09): la serie une también historial_importado
    (resultados de períodos anteriores cargados por CSV), con su propio
    periodos_por_anio y el nivel ACTUAL de la persona (no hay snapshot). Mismo
    criterio que H8: entra, marcado, y no es una feature. Ver app/serie.py."""
    hist = df("""
        SELECT e.cedula, e.nivel, e.anio, e.numero_periodo,
               p.periodos_por_anio, p.frecuencia,
               e.corregida_tras_cierre, FALSE AS importado,
               e.puntaje_final::float AS puntaje_final
          FROM evaluaciones e
          JOIN colaboradores c ON c.cedula = e.cedula
          JOIN config_periodo p ON p.id = e.periodo_id
         WHERE e.estado = 'lista' AND e.puntaje_final IS NOT NULL
           AND c.activo_app
        UNION ALL
        SELECT h.cedula, c.nivel, h.anio, h.numero_periodo,
               h.periodos_por_anio, h.frecuencia,
               FALSE, TRUE,
               h.puntaje_final::float
          FROM historial_importado h
          JOIN colaboradores c ON c.cedula = h.cedula
         WHERE c.activo_app""")
    return serie.ordenar_historico(hist)


def cumplimiento_objetivos():
    """Mejora B (2026-11-30): cumplimiento ponderado de los objetivos de cada
    evaluación CERRADA, 1,0 = meta cumplida. Cada objetivo vale
    1 + desvío/|meta|, con desvío = resultado − meta (directa) o
    meta − resultado (indirecta), acotado a [0, 2] antes de ponderar.
    Revisión R-03: la fórmula anterior (resultado/meta, meta/resultado) se
    invertía con metas negativas («reducir pérdida a −100»); medir el desvío
    contra |meta| no depende del signo y, con meta positiva y sentido
    directo, da lo mismo que resultado/meta. C-02 (revisión Codex): con meta 0
    la escala es la distancia meta–mínimo del propio objetivo (el motor exige
    mínimo ≠ meta), en vez de descartarlo; solo queda fuera un objetivo de
    meta 0 sin mínimo, que no tiene escala posible. Devuelve
    [cedula, orden_periodo, cumplimiento, pct_minimo_meta] — el mínimo es el
    que guardó CADA evaluación (snapshot, R-16), no el vigente."""
    filas = df("""
        SELECT e.cedula, e.anio, e.numero_periodo, p.periodos_por_anio,
               MAX(e.pct_minimo_meta)::float AS pct_minimo_meta,
               SUM(d.peso_objetivo * LEAST(2, GREATEST(0, 1 +
                   CASE WHEN d.sentido = 'indirecta'
                        THEN d.cumplimiento_meta - d.resultado_alcanzado
                        ELSE d.resultado_alcanzado - d.cumplimiento_meta END
                   / CASE WHEN d.cumplimiento_meta <> 0 THEN ABS(d.cumplimiento_meta)
                          ELSE ABS(d.cumplimiento_meta - d.cumplimiento_minimo) END)))::float
               / NULLIF(SUM(d.peso_objetivo), 0)::float AS cumplimiento
          FROM evaluaciones e
          JOIN colaboradores c ON c.cedula = e.cedula
          JOIN config_periodo p ON p.id = e.periodo_id
          JOIN detalle_objetivos d ON d.evaluacion_id = e.id
         WHERE e.estado = 'lista' AND c.activo_app
           AND d.resultado_alcanzado IS NOT NULL AND d.cumplimiento_meta IS NOT NULL
           AND (d.cumplimiento_meta <> 0
                OR (d.cumplimiento_minimo IS NOT NULL AND d.cumplimiento_minimo <> d.cumplimiento_meta))
           AND d.peso_objetivo > 0
         GROUP BY e.cedula, e.anio, e.numero_periodo, p.periodos_por_anio""")
    if filas.empty:
        return pd.DataFrame(columns=["cedula", "orden_periodo", "cumplimiento", "pct_minimo_meta"])
    filas = filas.dropna(subset=["cumplimiento"])
    filas["orden_periodo"] = periodo.orden_cronologico(
        filas["anio"], filas["numero_periodo"], filas["periodos_por_anio"])
    return filas[["cedula", "orden_periodo", "cumplimiento", "pct_minimo_meta"]]


def historial_objetivos(cedula, evaluador=None):
    """Mejora C: objetivos con resultado de las evaluaciones CERRADAS de una
    persona, en orden cronológico (para sugerir la meta siguiente).
    R-09: con `evaluador`, solo las evaluaciones que hizo ese evaluador."""
    filas = df("""
        SELECT d.objetivo, d.resultado_alcanzado::float AS resultado_alcanzado,
               d.cumplimiento_meta::float AS cumplimiento_meta, d.sentido::text AS sentido,
               e.anio, e.numero_periodo, p.periodos_por_anio
          FROM evaluaciones e
          JOIN config_periodo p ON p.id = e.periodo_id
          JOIN detalle_objetivos d ON d.evaluacion_id = e.id
         WHERE e.cedula = %(cedula)s AND e.estado = 'lista'
           AND (%(evaluador)s::text IS NULL OR e.cedula_evaluador_actual = %(evaluador)s::text)
           AND d.resultado_alcanzado IS NOT NULL""", {"cedula": cedula, "evaluador": evaluador})
    if filas.empty:
        return []
    filas["orden_periodo"] = periodo.orden_cronologico(
        filas["anio"], filas["numero_periodo"], filas["periodos_por_anio"])
    return filas.sort_values("orden_periodo", kind="mergesort").to_dict("records")


def pct_minimo_meta():
    """Mínimo de cumplimiento configurado por el administrador (O6/KAN-103)."""
    filas = ejecutar("SELECT pct_minimo_meta FROM config_empresa LIMIT 1", fetch=True)
    return float(filas[0]["pct_minimo_meta"]) if filas else 80.0


def frecuencia_vigente():
    """Frecuencia ACTUAL del ciclo de evaluación (config_empresa) — de aquí
    sale el mínimo adaptativo de períodos para calcular tendencia (ver
    periodo.min_periodos). 'trimestral' como respaldo defensivo si la tabla
    llegara vacía (no debería pasar tras el seed)."""
    filas = ejecutar("SELECT frecuencia_evaluacion FROM config_empresa LIMIT 1", fetch=True)
    return filas[0]["frecuencia_evaluacion"] if filas else periodo.FRECUENCIA_DEFECTO


def brechas_por_competencia():
    """Promedio por competencia del ÚLTIMO período cerrado de cada colaborador,
    junto con el promedio de su cohorte (mismo nivel) para el cálculo de
    brechas del PDI."""
    return df("""
        WITH ult AS (
          SELECT DISTINCT ON (e.cedula) e.id, e.cedula, e.nivel
            FROM evaluaciones e
            JOIN colaboradores c ON c.cedula = e.cedula
           WHERE e.estado='lista' AND e.usa_competencias AND c.activo_app
           ORDER BY e.cedula, e.anio DESC, e.numero_periodo DESC),
        prom AS (
          SELECT u.cedula, u.nivel, dc.competencia,
                 AVG(dc.puntaje)::float AS puntaje
            FROM ult u JOIN detalle_competencias dc ON dc.evaluacion_id = u.id
           WHERE dc.puntaje IS NOT NULL
           GROUP BY u.cedula, u.nivel, dc.competencia)
        SELECT p.*, AVG(p.puntaje) OVER (PARTITION BY p.nivel, p.competencia)
               AS promedio_cohorte
          FROM prom p""")


def catalogo_intervenciones():
    return df("""
        SELECT i.id, i.codigo, i.nombre, i.tipo,
               array_agg(ic.competencia) AS competencias
          FROM catalogo_intervenciones i
          JOIN intervencion_competencias ic ON ic.intervencion_id = i.id
         WHERE i.activo GROUP BY i.id""")


def correcciones_admin():
    """Ground truth acumulado por human-in-the-loop: la última corrección de
    la administradora por colaborador Y horizonte (A06), con el vector de
    features que tenía la clasificación que corrigió. R-07: ese vector es el
    guardado en ia_correcciones al corregir (lo que la persona vio); las
    correcciones anteriores a esa columna usan el de la clasificación."""
    return df("""
        SELECT DISTINCT ON (ct.cedula, ct.hasta_periodo) ct.cedula, ct.hasta_periodo,
               ct.etiqueta_corregida::text AS etiqueta,
               COALESCE(ic.features, ct.features) AS features
          FROM clasificaciones_tendencia ct
          LEFT JOIN LATERAL (SELECT features FROM ia_correcciones
                              WHERE clasificacion_id = ct.id
                              ORDER BY id DESC LIMIT 1) ic ON TRUE
         WHERE ct.etiqueta_corregida IS NOT NULL
         ORDER BY ct.cedula, ct.hasta_periodo, ct.corregido_en DESC""")


def competencias_con_brecha(limite=6):
    """Competencias con brecha (> 0) en el último análisis, de la que más
    personas tienen a la que menos: ahí conviene buscar cursos primero."""
    filas = ejecutar("SELECT resultado FROM ia_analisis ORDER BY id DESC LIMIT 1", fetch=True)
    if not filas:
        return []
    conteo = {}
    for plan in (filas[0]["resultado"] or {}).get("planes", []):
        for b in plan.get("brechas", []):
            if float(b.get("brecha") or 0) > 0:
                conteo[b["competencia"]] = conteo.get(b["competencia"], 0) + 1
    return [c for c, _ in sorted(conteo.items(), key=lambda x: (-x[1], x[0]))][:limite]


def enlaces_catalogo():
    """Enlaces de los cursos que ya están en el catálogo (para no repetirlos)."""
    return [f["enlace"] for f in ejecutar(
        "SELECT enlace FROM catalogo_intervenciones WHERE enlace IS NOT NULL", fetch=True)]

