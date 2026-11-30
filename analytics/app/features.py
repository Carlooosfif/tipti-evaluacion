# -*- coding: utf-8 -*-
"""
app/features.py — Extracción de features estadísticos por colaborador (RF-08)
==============================================================================
Cada colaborador con >= min_periodos evaluaciones cerradas produce un vector
de features derivado de su serie temporal de puntajes finales, YA ORDENADA
cronológicamente (ver db.py::historico_evaluaciones + periodo.orden_cronologico
— sin asumir ninguna cadencia fija):

  slope        pendiente de la regresión lineal (tendencia media por período)
  mk_tau       tau de Mann-Kendall (dirección monótona, robusto a outliers)
  mk_pvalue    significancia de la tendencia de Mann-Kendall
  zscore       Z-score del ÚLTIMO puntaje respecto a su cohorte (mismo nivel)
  varianza     varianza de la serie (dispersión / volatilidad)
  diff_ult     diferencia entre los dos últimos períodos
  declives     nº de períodos consecutivos en descenso al final de la serie
  ultimo       último puntaje final
  n_periodos   longitud de la serie

Nota de diseño (cadencia configurable): `slope`, Mann-Kendall, varianza, etc.
se calculan sobre POSICIONES DE ÍNDICE (0..n-1) de la serie ya ordenada, NUNCA
sobre el valor de orden_periodo ni sobre calendario real — por eso ninguno de
estos cálculos necesita saber la frecuencia del colaborador; lo único sensible
a la cadencia es CUÁNTOS puntos hacen falta antes de confiar en el resultado
(min_periodos, ver periodo.py::MIN_PERIODOS_POR_FRECUENCIA), que ahora es un
parámetro en vez de una constante fija.

Estos features son la ENTRADA del clasificador Random Forest; los métodos
estadísticos no compiten con el modelo: lo alimentan (diseño del anteproyecto,
subsección 4.4).
"""
import numpy as np
import pandas as pd
import pymannkendall as mk
from scipy import stats

MIN_PERIODOS = 2  # mínimo por defecto (frecuencia trimestral) — RF-08. Para
                   # otras frecuencias, ver periodo.min_periodos(frecuencia).

FEATURE_COLS_BASE = ["slope", "mk_tau", "mk_pvalue", "zscore", "varianza",
                     "diff_ult", "declives", "ultimo", "n_periodos"]
# 2026-11-30 (mejora B): cumplimiento de metas. Proporción ponderada del
# resultado frente a la meta de los objetivos del último período con datos
# (1,0 = meta cumplida; acotada a [0, 2]) y su pendiente entre períodos.
# Sin objetivos registrados (p. ej. historial importado) se usa el valor
# neutro (1,0 y 0,0) y `cumplimiento_n` = 0, que NO es feature del modelo
# pero evita que la alerta use un dato inventado.
FEATURE_COLS_CUMPLIMIENTO = ["cumplimiento_metas", "tendencia_cumplimiento"]
NEUTRO_CUMPLIMIENTO = {"cumplimiento_metas": 1.0, "tendencia_cumplimiento": 0.0}
FEATURE_COLS = FEATURE_COLS_BASE + FEATURE_COLS_CUMPLIMIENTO


def _declives_consecutivos(serie: np.ndarray) -> int:
    """Cuenta cuántos descensos consecutivos hay al FINAL de la serie."""
    n = 0
    for i in range(len(serie) - 1, 0, -1):
        if serie[i] < serie[i - 1]:
            n += 1
        else:
            break
    return n


def _cumplimiento(g: pd.DataFrame | None, ultimo_orden=None) -> dict:
    """Features de cumplimiento de UNA persona (filas ordenadas por orden_periodo).
    Revisión R-04: solo cuenta si hay objetivos del MISMO último período de la
    serie de puntajes; un dato de hace años no describe «su último período»
    (texto de la alerta), así que en ese caso se usa el neutro."""
    if g is not None and ultimo_orden is not None:
        g = g[g["orden_periodo"] <= ultimo_orden]
        if g.empty or g["orden_periodo"].iloc[-1] != ultimo_orden:
            g = None
    if g is None or g.empty:
        return {**NEUTRO_CUMPLIMIENTO, "cumplimiento_n": 0}
    serie = g["cumplimiento"].to_numpy(dtype=float)
    pendiente = stats.linregress(np.arange(len(serie), dtype=float), serie).slope if len(serie) >= 2 else 0.0
    salida = {"cumplimiento_metas": round(float(serie[-1]), 4),
              "tendencia_cumplimiento": round(float(pendiente), 4),
              "cumplimiento_n": int(len(serie))}
    if "pct_minimo_meta" in g and pd.notna(g["pct_minimo_meta"].iloc[-1]):
        salida["cumplimiento_pct_minimo"] = float(g["pct_minimo_meta"].iloc[-1])   # R-16
    return salida


def features_por_colaborador(df_evals: pd.DataFrame, min_periodos: int = MIN_PERIODOS,
                             df_cumplimiento: pd.DataFrame | None = None) -> pd.DataFrame:
    """df_evals: columnas [cedula, nivel, orden_periodo, puntaje_final].
    `df_cumplimiento` (opcional): [cedula, orden_periodo, cumplimiento].
    `min_periodos`: mínimo de puntos para no excluir al colaborador — por
    defecto el histórico de siempre (2, frecuencia trimestral); el llamador
    (modelo.py) pasa el valor adaptado a la frecuencia vigente
    (periodo.min_periodos). Devuelve un DataFrame indexado por cédula con
    FEATURE_COLS."""
    # Z-score del último puntaje se calcula contra la cohorte del MISMO nivel
    ultimos = (df_evals.sort_values("orden_periodo")
               .groupby("cedula").tail(1)[["cedula", "nivel", "puntaje_final"]])
    stats_cohorte = ultimos.groupby("nivel")["puntaje_final"].agg(["mean", "std"])

    cumpl = {}
    if df_cumplimiento is not None and len(df_cumplimiento):
        for ced, gc in df_cumplimiento.sort_values("orden_periodo").groupby("cedula"):
            cumpl[ced] = gc

    filas = []
    for cedula, g in df_evals.sort_values("orden_periodo").groupby("cedula"):
        serie = g["puntaje_final"].to_numpy(dtype=float)
        if len(serie) < min_periodos:
            continue
        x = np.arange(len(serie), dtype=float)

        slope = stats.linregress(x, serie).slope if len(serie) >= 2 else 0.0
        if len(serie) >= 3:
            r = mk.original_test(serie)
            tau, pval = float(r.Tau), float(r.p)
        else:  # Mann-Kendall necesita >=3 puntos; con 2 se usa el signo del delta
            tau, pval = float(np.sign(serie[-1] - serie[0])), 1.0

        nivel = g["nivel"].iloc[-1]
        mu = stats_cohorte.loc[nivel, "mean"]
        sd = stats_cohorte.loc[nivel, "std"] or 1.0
        z = (serie[-1] - mu) / (sd if sd > 1e-9 else 1.0)

        filas.append({
            "cedula": cedula,
            "slope": round(float(slope), 4),
            "mk_tau": round(tau, 4),
            "mk_pvalue": round(pval, 4),
            "zscore": round(float(z), 4),
            "varianza": round(float(np.var(serie)), 4),
            "diff_ult": round(float(serie[-1] - serie[-2]), 4),
            "declives": _declives_consecutivos(serie),
            "ultimo": round(float(serie[-1]), 2),
            "n_periodos": len(serie),
            **_cumplimiento(cumpl.get(cedula), g["orden_periodo"].iloc[-1]),
        })
    if not filas:
        # Nadie alcanzó min_periodos (posible con umbrales más exigentes —
        # ej. mensual recién adoptado, sin 6 meses de historia todavía): un
        # DataFrame vacío SIN la columna 'cedula' rompería set_index() más
        # abajo. Se devuelve vacío pero bien formado (mismas columnas,
        # índice 'cedula' vacío) para que el resto del pipeline (predict,
        # iterrows, value_counts) siga funcionando con "cero clasificados".
        return pd.DataFrame(columns=FEATURE_COLS).rename_axis("cedula")
    return pd.DataFrame(filas).set_index("cedula")


# ============================================================================
# Weak labeling — etiquetado inicial por reglas estadísticas (arranque en frío)
# ----------------------------------------------------------------------------
# Problema: al inicio no existen etiquetas humanas de tendencia. Estrategia del
# anteproyecto (Ratner et al., 2020): funciones de etiquetado basadas en los
# mismos estadísticos generan las etiquetas semilla; el modelo aprende de
# ellas y GENERALIZA; las correcciones de la administradora (human-in-the-
# loop) van sustituyendo estas etiquetas débiles como ground truth real.
# ============================================================================
UMBRAL_SLOPE = 0.15      # pendiente mínima para considerar tendencia
UMBRAL_VARIANZA = 0.18   # varianza mínima para considerar volatilidad


def etiqueta_debil(f: pd.Series) -> str:
    subiendo = f.slope > UMBRAL_SLOPE and f.mk_tau > 0
    bajando = f.slope < -UMBRAL_SLOPE and f.mk_tau < 0
    if f.varianza > UMBRAL_VARIANZA and not (subiendo or bajando):
        return "volatil"
    if subiendo:
        return "mejora_sostenida"
    if bajando:
        return "declive"
    return "estable"


def etiquetas_debiles(df_features: pd.DataFrame) -> pd.Series:
    return df_features.apply(etiqueta_debil, axis=1)
