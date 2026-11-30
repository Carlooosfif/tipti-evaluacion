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
import uuid
import hashlib
import time
import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import StratifiedGroupKFold, cross_val_predict
from sklearn.metrics import (accuracy_score, precision_recall_fscore_support,
                             confusion_matrix)

from . import db, periodo
from .atencion import calcular as calcular_atencion, contexto_cohortes
from .features import (features_por_colaborador, etiquetas_debiles,
                       FEATURE_COLS, FEATURE_COLS_BASE, NEUTRO_CUMPLIMIENTO, MIN_PERIODOS)

RUTA_MODELO = os.environ.get("MODELO_PATH",
    os.path.join(os.path.dirname(__file__), "..", "modelos", "rf_tendencia.joblib"))
UMBRAL_ACCURACY = 0.80   # regla de calidad del RF-08
ETIQUETAS = ["mejora_sostenida", "estable", "declive", "volatil"]

HIPERPARAMS = dict(n_estimators=200, max_depth=6, class_weight="balanced",
                   random_state=42, n_jobs=-1)


def _json(d):
    """Tipos numpy y NaN a JSON válido (NaN no es JSON)."""
    out = {}
    for k, v in d.items():
        if hasattr(v, 'item'):
            v = v.item()
        if isinstance(v, float) and v != v:
            v = None
        out[k] = v
    return out


def horizonte_actual(hist: pd.DataFrame) -> pd.Series:
    """Etiqueta REAL del último período de cada colaborador, según la
    frecuencia con la que SE GENERÓ: '2026-Q3' (trimestral), '2026-M07', etc.
    Es la clave `hasta_periodo` de clasificaciones_tendencia."""
    ultimo = hist.sort_values("orden_periodo").groupby("cedula").tail(1)
    return ultimo.set_index("cedula").apply(
        lambda r: periodo.etiqueta_periodo(r.anio, r.numero_periodo, r.frecuencia), axis=1)


def combinar_correcciones(X: pd.DataFrame, y: pd.Series, hasta: pd.Series, correcciones: pd.DataFrame):
    """A06: cada corrección humana etiqueta el ejemplo que la persona VIO.
    - Si se hizo sobre el horizonte actual de esa cédula, sustituye la etiqueta
      débil de la serie de hoy (es la misma serie).
    - Si se hizo sobre un horizonte anterior, NO se traslada a la serie de hoy:
      entra como ejemplo propio con el vector de features guardado al
      clasificar (columna `features`), índice '<cedula>@<horizonte>'.
    - Sin vector completo no hay ejemplo reconstruible: se omite.
    Devuelve (X, y, n_correcciones_usadas)."""
    if correcciones is None or not len(correcciones):
        return X, y, 0
    X, y = X.copy(), y.copy()
    extra_X, extra_y, usadas = [], [], 0
    for c in correcciones.itertuples(index=False):
        if c.cedula in X.index and hasta.get(c.cedula) == c.hasta_periodo:
            y.loc[c.cedula] = c.etiqueta
            usadas += 1
            continue
        vector = c.features if isinstance(c.features, dict) else json.loads(c.features or "{}")
        if not all(k in vector and vector[k] is not None for k in FEATURE_COLS_BASE):
            continue
        # Un vector guardado antes de la mejora B no trae cumplimiento: neutro.
        vector = {**NEUTRO_CUMPLIMIENTO, **{k: v for k, v in vector.items() if v is not None}}
        extra_X.append(pd.Series({k: float(vector[k]) for k in FEATURE_COLS}, name=f"{c.cedula}@{c.hasta_periodo}"))
        extra_y.append(pd.Series([c.etiqueta], index=[f"{c.cedula}@{c.hasta_periodo}"]))
        usadas += 1
    if extra_X:
        X = pd.concat([X, pd.DataFrame(extra_X)[FEATURE_COLS]])
        y = pd.concat([y] + extra_y)
    return X, y, usadas


def personas_de(indice) -> pd.Series:
    """Cédula de cada fila: '<cedula>@<horizonte>' pertenece a <cedula>."""
    return pd.Series([str(i).split("@", 1)[0] for i in indice], index=indice)


def _dataset():
    """Features + etiquetas de entrenamiento (débiles ∪ correcciones HITL).
    El mínimo de períodos para no excluir a un colaborador se adapta a la
    frecuencia VIGENTE de la empresa (periodo.min_periodos) — para Tipti
    (trimestral) es el mismo 2 de siempre, sin cambio de comportamiento.
    Las correcciones se aplican por horizonte (A06): ver combinar_correcciones."""
    hist = db.historico_evaluaciones()
    X = features_por_colaborador(hist, periodo.min_periodos(db.frecuencia_vigente()),
                                 db.cumplimiento_objetivos())
    y = etiquetas_debiles(X)
    hasta = horizonte_actual(hist) if not X.empty else pd.Series(dtype=object)
    return combinar_correcciones(X, y, hasta, db.correcciones_admin())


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
    # Revisión 2026-11-30, R-01: las correcciones de horizontes anteriores
    # entran como filas '<cedula>@<horizonte>' casi iguales a la serie de hoy
    # de la misma persona. Si la validación cruzada las reparte entre
    # entrenamiento y prueba, mide memoria y no generalización (con etiquetas
    # al azar daba 0,68 frente a 0,24). Por eso: pliegues AGRUPADOS por
    # persona y el mínimo de RF-08 se cuenta en personas, no en filas.
    grupos = personas_de(X.index)
    n_personas = int(grupos.nunique())
    if n_personas < 100:  # regla RF-08: mínimo 100 registros etiquetados (personas)
        raise ValueError(f"Se requieren >=100 personas con registros etiquetados; hay {n_personas}")

    clf = RandomForestClassifier(**HIPERPARAMS)
    cv = StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=42)
    y_pred = cross_val_predict(clf, X[FEATURE_COLS], y, cv=cv, groups=grupos)

    acc = accuracy_score(y, y_pred)
    prec, rec, f1, _ = precision_recall_fscore_support(
        y, y_pred, average="macro", zero_division=0)
    matriz = confusion_matrix(y, y_pred, labels=ETIQUETAS).tolist()
    importancias = None

    # Entrenamiento final con TODO el dataset y persistencia del artefacto
    clf.fit(X[FEATURE_COLS], y)
    importancias = dict(zip(FEATURE_COLS,
                            np.round(clf.feature_importances_, 4).tolist()))

    metricas = {
        "accuracy": round(acc, 4), "precision_macro": round(prec, 4),
        "recall_macro": round(rec, 4), "f1_macro": round(f1, 4),
        "confusion_matrix": matriz, "labels": ETIQUETAS,
        "feature_importances": importancias,
        "correcciones_hitl_usadas": n_corr,
        "personas": n_personas, "filas": int(len(X)),
        "validacion": "StratifiedGroupKFold(5) agrupado por persona",
        **(metricas_extra or {}),
    }
    apto = acc >= UMBRAL_ACCURACY

    # A01/A02: archivo inmutable publicado antes de la transacción de activación.
    ruta, sha = None, None
    if apto:
        os.makedirs(os.path.dirname(RUTA_MODELO), exist_ok=True)
        ruta = os.path.join(os.path.dirname(RUTA_MODELO), f'rf_{uuid.uuid4().hex}.joblib')
        temporal = ruta + '.tmp'
        joblib.dump(clf, temporal)
        with open(temporal, 'rb') as archivo:
            sha = hashlib.sha256(archivo.read()).hexdigest()
            os.fsync(archivo.fileno())
        os.replace(temporal, ruta)
    with db.conexion() as conn, conn.cursor() as cur:
        cur.execute('SELECT pg_advisory_xact_lock(9031109)')
        if apto:
            cur.execute('UPDATE modelo_versiones SET activo=FALSE WHERE activo')
        cur.execute('''INSERT INTO modelo_versiones
          (n_registros,metricas,hiperparams,origen,activo,artefacto,artefacto_sha256)
          VALUES (%s,%s,%s,%s,%s,%s,%s) RETURNING id''',
          (len(X),json.dumps(metricas),json.dumps(HIPERPARAMS),origen,apto,ruta,sha))
        version_id = cur.fetchone()[0]
    return {"modelo_version_id": version_id, "n_registros": len(X),
            "apto_para_produccion": apto, "umbral_accuracy": UMBRAL_ACCURACY,
            "metricas": metricas}


def clasificar_todos(deadline=None):
    """Aplica el modelo ACTIVO a todos los colaboradores con histórico
    suficiente y hace upsert de los resultados en clasificaciones_tendencia."""
    version = db.ejecutar(
        "SELECT id,artefacto,artefacto_sha256 FROM modelo_versiones WHERE activo", fetch=True)
    if not version:
        raise ValueError("No hay modelo activo: entrene primero (accuracy >= 0.80)")
    ruta = version[0]['artefacto']
    if not ruta:
        raise ValueError('Modelo legado sin artefacto verificable: requiere regeneración')
    with open(ruta, 'rb') as archivo:
        if hashlib.sha256(archivo.read()).hexdigest() != version[0]['artefacto_sha256']:
            raise ValueError('Artefacto del modelo no coincide con su versión')
    clf = joblib.load(ruta)

    hist = db.historico_evaluaciones()
    X = features_por_colaborador(hist, periodo.min_periodos(db.frecuencia_vigente()),
                                 db.cumplimiento_objetivos() if not hist.empty else None)
    # Un modelo entrenado antes de la mejora B espera solo las features que
    # vio al entrenarse: se le pasan esas, hasta que se reentrene.
    columnas = list(getattr(clf, "feature_names_in_", FEATURE_COLS))
    # Umbrales automáticos (mejora A): percentil de cada persona en su cohorte.
    nivel = hist.sort_values("orden_periodo").groupby("cedula")["nivel"].last() if not hist.empty else pd.Series(dtype=object)
    contexto = contexto_cohortes(X, nivel)
    pct_min = db.pct_minimo_meta() if not X.empty else None
    # A03/CH-02: sin candidatos no se invoca predict (sklearn falla con cero
    # muestras), pero la corrida SÍ se publica: retira la vigencia anterior.
    pred, proba, hasta = [], [], {}
    if not X.empty:
        pred = clf.predict(X[columnas])
        proba = clf.predict_proba(X[columnas]).max(axis=1)
        hasta = horizonte_actual(hist)

    # Detección de atención: combinación de Z-score y salida del clasificador
    n = {"atencion_prioritaria": 0, "monitoreo": 0, "sin_alerta": 0}
    with db.conexion() as conn, conn.cursor() as cur:
      cur.execute('SELECT pg_advisory_xact_lock(9031110)')
      # CH-02: la corrida es la única fuente de vigencia. Se retira toda la
      # anterior y solo quien tiene serie suficiente HOY vuelve a ser vigente,
      # en su horizonte actual (aunque haya retrocedido tras borrar datos).
      # Las filas anteriores se conservan como historial (HITL, auditoría).
      # ux_clasificacion_vigente impide dos vigentes por persona.
      cur.execute('UPDATE clasificaciones_tendencia SET vigente=FALSE WHERE vigente RETURNING cedula')
      antes = {fila[0] for fila in cur.fetchall()}
      for i, (cedula, f) in enumerate(X.iterrows()):
        if deadline is not None and time.monotonic() > deadline:
            raise ValueError('Clasificación excedió el presupuesto de cálculo; lote revertido')
        etiqueta = pred[i]
        cur.execute('''SELECT etiqueta_corregida FROM clasificaciones_tendencia
            WHERE cedula=%s AND hasta_periodo=%s FOR UPDATE''', (cedula,hasta.loc[cedula]))
        existente = cur.fetchone()
        vigente = existente[0] if existente and existente[0] else etiqueta
        # El contexto y el mínimo usados viajan en `features` (A05, snapshot):
        # el backend recalcula igual al corregir, aunque luego cambie la config.
        # R-16: el mínimo es el que guardó la evaluación juzgada; el vigente
        # solo si no hay (sin objetivos, el cumplimiento es neutro igual).
        pct = f.get('cumplimiento_pct_minimo')
        pct = pct_min if pct is None or pd.isna(pct) else float(pct)
        f = pd.concat([f.drop(labels=['cumplimiento_pct_minimo'], errors='ignore'),
                       contexto.loc[cedula], pd.Series({'pct_minimo_meta': pct})])
        atencion, razon = calcular_atencion(vigente, f, pct)
        n[atencion] += 1

        # generado_en se renueva siempre: es la revisión que la corrección
        # HITL compara (409 si la fila se reescribió mientras estaba abierta).
        cur.execute(
            """INSERT INTO clasificaciones_tendencia
                 (cedula, modelo_version_id, hasta_periodo, etiqueta_modelo,
                  probabilidad, features, atencion, razon_atencion, vigente)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,TRUE)
               ON CONFLICT (cedula, hasta_periodo) DO UPDATE
                 SET modelo_version_id = EXCLUDED.modelo_version_id,
                     etiqueta_modelo = EXCLUDED.etiqueta_modelo,
                     probabilidad = EXCLUDED.probabilidad,
                     features = EXCLUDED.features,
                     atencion = EXCLUDED.atencion,
                     razon_atencion = EXCLUDED.razon_atencion,
                     vigente = TRUE,
                     generado_en = now()""",
            (cedula, version[0]["id"], hasta.loc[cedula], etiqueta,
             round(float(proba[i]), 3), json.dumps(_json(f.to_dict())),
             atencion, razon))
    resultado = {"clasificados": len(X),
                 "distribucion_tendencia": pd.Series(pred, dtype=object).value_counts().to_dict(),
                 "distribucion_atencion": n, 'modelo_version_id': version[0]['id'],
                 # Personas que tenían clasificación vigente y ya no tienen serie
                 # suficiente: dejan de mostrarse, su historial se conserva.
                 'vigencias_retiradas': len(antes - set(X.index))}
    if X.empty:
        resultado['motivo'] = 'Histórico insuficiente'
    return resultado
