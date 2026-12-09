"""Revisión 2026-11-30, R-01: la validación cruzada no mezcla a la misma
persona entre entrenamiento y prueba, y el mínimo de RF-08 cuenta personas."""
import numpy as np
import pandas as pd
import pytest
from sklearn.model_selection import StratifiedGroupKFold
from app import modelo
from app.features import FEATURE_COLS


def _X(n_personas, n_extra):
    rng = np.random.default_rng(0)
    idx = [f'P{i}' for i in range(n_personas)] + [f'P{i}@2025-Q{1 + i % 4}' for i in range(n_extra)]
    X = pd.DataFrame(rng.normal(size=(len(idx), len(FEATURE_COLS))), index=idx, columns=FEATURE_COLS)
    y = pd.Series(rng.choice(['estable', 'declive', 'volatil', 'mejora_sostenida'], len(idx)), index=idx)
    return X, y


def test_personas_de_agrupa_los_ejemplos_de_horizontes_anteriores():
    assert list(modelo.personas_de(['A', 'A@2025-Q1', 'B@2024-M07'])) == ['A', 'A', 'B']


def test_minimo_de_rf08_cuenta_personas_y_no_filas():
    X, y = _X(90, 40)          # 130 filas, solo 90 personas
    with pytest.raises(ValueError, match='>=100 personas'):
        modelo.entrenar_con(X, y)


def test_ningun_pliegue_reparte_a_una_persona():
    X, y = _X(120, 60)
    grupos = modelo.personas_de(X.index)
    for train, test in StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=42).split(X, y, grupos):
        assert not set(grupos.iloc[train]) & set(grupos.iloc[test])


def test_2026_12_09_el_dataset_de_entrenamiento_no_usa_correcciones(monkeypatch):
    """Las correcciones de RRHH no entrenan el modelo (evitar sesgo personal):
    el dataset sale solo de datos objetivos y etiquetas por reglas."""
    import inspect
    fuente = inspect.getsource(modelo._dataset)
    assert 'correcc' not in fuente.split('"""')[-1]
    assert not hasattr(modelo, 'combinar_correcciones')
    from app import db
    assert not hasattr(db, 'correcciones_admin')


def test_reentrena_solo_con_100_personas_y_datos_nuevos(monkeypatch):
    X, y = _X(120, 0)
    monkeypatch.setattr(modelo, '_dataset', lambda: (X, y))
    huella = modelo.huella_datos(X, y)
    monkeypatch.setattr(modelo.db, 'ejecutar', lambda *a, **k: [{'metricas': {'huella_datos': huella}}])
    assert modelo.reentrenar_si_cambio() == {'reentrenado': False, 'motivo': 'sin datos nuevos'}
    llamados = []
    monkeypatch.setattr(modelo.db, 'ejecutar', lambda *a, **k: [{'metricas': {'huella_datos': 'otra'}}])
    monkeypatch.setattr(modelo, 'entrenar_con', lambda X, y, **k: llamados.append(k) or
                        {'modelo_version_id': 5, 'apto_para_produccion': True, 'metricas': {'accuracy': 0.9}})
    r = modelo.reentrenar_si_cambio()
    assert r['reentrenado'] and r['modelo_version_id'] == 5
    assert llamados[0]['metricas_extra'] == {'huella_datos': huella, 'disparo': 'automatico'}
    monkeypatch.setattr(modelo, '_dataset', lambda: _X(80, 0))
    assert modelo.reentrenar_si_cambio()['reentrenado'] is False
