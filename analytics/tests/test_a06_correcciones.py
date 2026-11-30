"""A06: una corrección humana etiqueta el ejemplo que la persona vio, no la
serie de hoy de esa cédula."""
import json
import pandas as pd
from app.modelo import combinar_correcciones
from app.features import FEATURE_COLS


def _vector(v):
    return {k: v for k in FEATURE_COLS}


def _base():
    X = pd.DataFrame([[0.1] * len(FEATURE_COLS), [0.2] * len(FEATURE_COLS)],
                     index=pd.Index(["A", "B"], name="cedula"), columns=FEATURE_COLS)
    y = pd.Series(["declive", "estable"], index=X.index)
    hasta = pd.Series({"A": "2026-Q2", "B": "2026-Q2"})
    return X, y, hasta


def test_correccion_del_horizonte_actual_sustituye_la_etiqueta_debil():
    X, y, hasta = _base()
    corr = pd.DataFrame([{"cedula": "A", "hasta_periodo": "2026-Q2", "etiqueta": "estable",
                          "features": json.dumps(_vector(0.1))}])
    X2, y2, n = combinar_correcciones(X, y, hasta, corr)
    assert n == 1 and len(X2) == 2 and y2.loc["A"] == "estable"


def test_correccion_antigua_no_se_traslada_a_la_serie_de_hoy():
    X, y, hasta = _base()
    corr = pd.DataFrame([{"cedula": "A", "hasta_periodo": "2025-Q4", "etiqueta": "estable",
                          "features": _vector(0.7)}])
    X2, y2, n = combinar_correcciones(X, y, hasta, corr)
    assert y2.loc["A"] == "declive"                 # la serie de hoy conserva su etiqueta
    assert y2.loc["A@2025-Q4"] == "estable"         # la corrección entra como su propio ejemplo
    assert list(X2.loc["A@2025-Q4"]) == [0.7] * len(FEATURE_COLS)
    assert n == 1 and len(X2) == 3


def test_sin_vector_completo_la_correccion_antigua_se_omite():
    X, y, hasta = _base()
    incompleto = _vector(0.5); incompleto.pop(FEATURE_COLS[0])
    corr = pd.DataFrame([{"cedula": "B", "hasta_periodo": "2025-Q1", "etiqueta": "volatil",
                          "features": incompleto}])
    X2, y2, n = combinar_correcciones(X, y, hasta, corr)
    assert n == 0 and len(X2) == 2 and y2.loc["B"] == "estable"


def test_sin_correcciones_no_cambia_nada():
    X, y, hasta = _base()
    X2, y2, n = combinar_correcciones(X, y, hasta, pd.DataFrame())
    assert n == 0 and X2.equals(X) and y2.equals(y)
