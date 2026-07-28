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

DSN = os.environ.get(
    "ANALYTICS_DATABASE_URL",
    "postgresql://analytics_ro:analytics_ro_dev@127.0.0.1:5432/tipti_eval")


def conexion():
    return psycopg2.connect(DSN)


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
    colaboradores activos, ordenable por período."""
    return df("""
        SELECT e.cedula, e.nivel, e.anio, e.trimestre,
               (e.anio - 2025) * 4 + e.trimestre AS orden_periodo,
               e.puntaje_final::float AS puntaje_final
          FROM evaluaciones e
          JOIN colaboradores c ON c.cedula = e.cedula
         WHERE e.estado = 'lista' AND e.puntaje_final IS NOT NULL
           AND c.activo_app
         ORDER BY e.cedula, orden_periodo""")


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
           ORDER BY e.cedula, e.anio DESC, e.trimestre DESC),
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
    """Ground truth acumulado por human-in-the-loop: la última corrección
    registrada por la administradora para cada colaborador."""
    return df("""
        SELECT DISTINCT ON (cedula) cedula, etiqueta_corregida::text AS etiqueta
          FROM clasificaciones_tendencia
         WHERE etiqueta_corregida IS NOT NULL
         ORDER BY cedula, corregido_en DESC""")
