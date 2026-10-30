# -*- coding: utf-8 -*-
"""
app/modelo.py — Clasificador de tendencia (Random Forest) con ciclo HITL
==========================================================================
Ciclo de entrenamiento (subsección 4.4 del anteproyecto):

  1. Extraer features estadísticos del histórico de evaluaciones cerradas.
  2. Etiquetas de entrenamiento = weak labeling por reglas, SUSTITUIDAS por
     las correcciones de la administradora donde existan (human-in-the-loop).
  3. Entrenar Random Forest y evaluarlo con validación cruzada estratificada
     (accuracy, precision, recall, F1 macro y matriz de confusión).
  4. Regla del RF-08: el modelo solo se marca ACTIVO si accuracy >= 0.80 en
     validación cruzada; toda versión queda registrada en modelo_versiones.
"""
import json
import os
import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import StratifiedKFold, cross_val_predict
from sklearn.metrics import (accuracy_score, precision_recall_fscore_support,
                             confusion_matrix)

from . import db, periodo
from .features import (features_por_colaborador, etiquetas_debiles,
                       FEATURE_COLS, MIN_PERIODOS)

RUTA_MODELO = os.environ.get("MODELO_PATH",
    os.path.join(os.path.dirname(__file__), "..", "modelos", "rf_tendencia.joblib"))
UMBRAL_ACCURACY = 0.80   # regla de calidad del RF-08
ETIQUETAS = ["mejora_sostenida", "estable", "declive", "volatil"]

HIPERPARAMS = dict(n_estimators=200, max_depth=6, class_weight="balanced",
                   random_state=42, n_jobs=-1)


def _dataset():
    """Features + etiquetas de entrenamiento (débiles ∪ correcciones HITL).
    El mínimo de períodos para no excluir a un colaborador se adapta a la
    frecuencia VIGENTE de la empresa (periodo.min_periodos) — para Tipti
    (trimestral) es el mismo 2 de siempre, sin cambio de comportamiento."""
    hist = db.historico_evaluaciones()
    X = features_por_colaborador(hist, periodo.min_periodos(db.frecuencia_vigente()))
    y = etiquetas_debiles(X)
    correcciones = db.correcciones_admin()
    n_corr = 0
    if len(correcciones):
        corr = correcciones.set_index("cedula")["etiqueta"]
        aplicables = corr.index.intersection(X.index)
        y.loc[aplicables] = corr.loc[aplicables]   # HITL: la humana manda
        n_corr = len(aplicables)
    return X, y, n_corr


def entrenar():
    X, y, n_corr = _dataset()
    return entrenar_con(X, y, n_corr=n_corr,
                        origen="hitl_reentrenamiento" if n_corr else "weak_labeling")


def entrenar_con(X, y, n_corr=0, origen="weak_labeling", metricas_extra=None):
    """Mismo entrenamiento, validación y registro que entrenar(), sobre un
    dataset dado. Existe para el modelo PREENTRENADO de la base de demo
    (app/preentreno.py, cohorte sintética), sin duplicar esta lógica.
    `metricas_extra` se añade a las métricas registradas (p. ej. la nota de
    que los datos de entrenamiento son sintéticos)."""
    if len(X) < 100:  # regla RF-08: mínimo 100 registros etiquetados
        raise ValueError(f"Se requieren >=100 registros etiquetados; hay {len(X)}")

    clf = RandomForestClassifier(**HIPERPARAMS)
    cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)
    y_pred = cross_val_predict(clf, X[FEATURE_COLS], y, cv=cv)

    acc = accuracy_score(y, y_pred)
    prec, rec, f1, _ = precision_recall_fscore_support(
        y, y_pred, average="macro", zero_division=0)
    matriz = confusion_matrix(y, y_pred, labels=ETIQUETAS).tolist()
    importancias = None

    # Entrenamiento final con TODO el dataset y persistencia del artefacto
    clf.fit(X[FEATURE_COLS], y)
    importancias = dict(zip(FEATURE_COLS,
                            np.round(clf.feature_importances_, 4).tolist()))
    os.makedirs(os.path.dirname(RUTA_MODELO), exist_ok=True)
    joblib.dump(clf, RUTA_MODELO)

    metricas = {
        "accuracy": round(acc, 4), "precision_macro": round(prec, 4),
        "recall_macro": round(rec, 4), "f1_macro": round(f1, 4),
        "confusion_matrix": matriz, "labels": ETIQUETAS,
        "feature_importances": importancias,
        "correcciones_hitl_usadas": n_corr,
        **(metricas_extra or {}),
    }
    apto = acc >= UMBRAL_ACCURACY

    # Registro de la versión (desactivando la anterior si esta queda activa)
    if apto:
        db.ejecutar("UPDATE modelo_versiones SET activo = FALSE WHERE activo")
    filas = db.ejecutar(
        """INSERT INTO modelo_versiones
             (n_registros, metricas, hiperparams, origen, activo)
           VALUES (%s, %s, %s, %s, %s) RETURNING id""",
        (len(X), json.dumps(metricas), json.dumps(HIPERPARAMS), origen, apto),
        fetch=True)
    return {"modelo_version_id": filas[0]["id"], "n_registros": len(X),
            "apto_para_produccion": apto, "umbral_accuracy": UMBRAL_ACCURACY,
            "metricas": metricas}


def clasificar_todos():
    """Aplica el modelo ACTIVO a todos los colaboradores con histórico
    suficiente y hace upsert de los resultados en clasificaciones_tendencia."""
    version = db.ejecutar(
        "SELECT id FROM modelo_versiones WHERE activo", fetch=True)
    if not version:
        raise ValueError("No hay modelo activo: entrene primero (accuracy >= 0.80)")
    clf = joblib.load(RUTA_MODELO)

    hist = db.historico_evaluaciones()
    X = features_por_colaborador(hist, periodo.min_periodos(db.frecuencia_vigente()))
    pred = clf.predict(X[FEATURE_COLS])
    proba = clf.predict_proba(X[FEATURE_COLS]).max(axis=1)

    # Etiqueta REAL del último período de cada colaborador, según la
    # frecuencia con la que SE GENERÓ (frecuencia por fila, no la vigente
    # hoy): '2026-Q3' (trimestral), '2026-M07' (mensual), etc. — ya no un
    # formato "-Q" cableado.
    ultimo = hist.sort_values("orden_periodo").groupby("cedula").tail(1)
    hasta = ultimo.set_index("cedula").apply(
        lambda r: periodo.etiqueta_periodo(r.anio, r.numero_periodo, r.frecuencia), axis=1)

    # Detección de atención: combinación de Z-score y salida del clasificador
    n = {"atencion_prioritaria": 0, "monitoreo": 0, "sin_alerta": 0}
    for i, (cedula, f) in enumerate(X.iterrows()):
        etiqueta = pred[i]
        if f.zscore <= -1.5 or (etiqueta == "declive" and f.declives >= 2):
            atencion, razon = "atencion_prioritaria", (
                f"outlier estadístico (z={f.zscore:.2f})" if f.zscore <= -1.5
                else f"declive sostenido ({int(f.declives)} períodos)")
        elif etiqueta == "declive" or f.zscore <= -1.0:
            atencion, razon = "monitoreo", f"tendencia {etiqueta}, z={f.zscore:.2f}"
        else:
            atencion, razon = "sin_alerta", "sin alerta"
        n[atencion] += 1

        db.ejecutar(
            """INSERT INTO clasificaciones_tendencia
                 (cedula, modelo_version_id, hasta_periodo, etiqueta_modelo,
                  probabilidad, features, atencion, razon_atencion)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
               ON CONFLICT (cedula, hasta_periodo) DO UPDATE
                 SET modelo_version_id = EXCLUDED.modelo_version_id,
                     etiqueta_modelo = EXCLUDED.etiqueta_modelo,
                     probabilidad = EXCLUDED.probabilidad,
                     features = EXCLUDED.features,
                     atencion = EXCLUDED.atencion,
                     razon_atencion = EXCLUDED.razon_atencion,
                     generado_en = now()""",
            (cedula, version[0]["id"], hasta.loc[cedula], etiqueta,
             round(float(proba[i]), 3), json.dumps(f.to_dict()),
             atencion, razon))
    dist = pd.Series(pred).value_counts().to_dict()
    return {"clasificados": len(X), "distribucion_tendencia": dist,
            "distribucion_atencion": n}
