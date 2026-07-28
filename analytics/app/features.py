# -*- coding: utf-8 -*-
"""
app/features.py — Extracción de features estadísticos por colaborador (RF-08)
==============================================================================
Cada colaborador con >= MIN_PERIODOS evaluaciones cerradas produce un vector
de features derivado de su serie temporal de puntajes finales:

  slope        pendiente de la regresión lineal (tendencia media por trimestre)
  mk_tau       tau de Mann-Kendall (dirección monótona, robusto a outliers)
  mk_pvalue    significancia de la tendencia de Mann-Kendall
  zscore       Z-score del ÚLTIMO puntaje respecto a su cohorte (mismo nivel)
  varianza     varianza de la serie (dispersión / volatilidad)
  diff_ult     diferencia entre los dos últimos trimestres
  declives     nº de períodos consecutivos en descenso al final de la serie
  ultimo       último puntaje final
  n_periodos   longitud de la serie

Estos features son la ENTRADA del clasificador Random Forest; los métodos
estadísticos no compiten con el modelo: lo alimentan (diseño del anteproyecto,
subsección 4.4).
"""
import numpy as np
import pandas as pd
import pymannkendall as mk
from scipy import stats

MIN_PERIODOS = 2  # regla del RF-08: mínimo 2 períodos cerrados por colaborador

FEATURE_COLS = ["slope", "mk_tau", "mk_pvalue", "zscore", "varianza",
                "diff_ult", "declives", "ultimo", "n_periodos"]


def _declives_consecutivos(serie: np.ndarray) -> int:
    """Cuenta cuántos descensos consecutivos hay al FINAL de la serie."""
    n = 0
    for i in range(len(serie) - 1, 0, -1):
        if serie[i] < serie[i - 1]:
            n += 1
        else:
            break
    return n


def features_por_colaborador(df_evals: pd.DataFrame) -> pd.DataFrame:
    """df_evals: columnas [cedula, nivel, orden_periodo, puntaje_final].
    Devuelve un DataFrame indexado por cédula con FEATURE_COLS."""
    # Z-score del último puntaje se calcula contra la cohorte del MISMO nivel
    ultimos = (df_evals.sort_values("orden_periodo")
               .groupby("cedula").tail(1)[["cedula", "nivel", "puntaje_final"]])
    stats_cohorte = ultimos.groupby("nivel")["puntaje_final"].agg(["mean", "std"])

    filas = []
    for cedula, g in df_evals.sort_values("orden_periodo").groupby("cedula"):
        serie = g["puntaje_final"].to_numpy(dtype=float)
        if len(serie) < MIN_PERIODOS:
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
        })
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
