"""Mejoras A (umbrales automáticos por cohorte) y B (cumplimiento de metas)."""
import json
from pathlib import Path
import pandas as pd
from app.atencion import calcular, contexto_cohortes, MIN_COHORTE
from app.features import features_por_colaborador, FEATURE_COLS

FIXTURE = Path(__file__).resolve().parents[2] / 'backend' / 'tests' / 'fixtures' / 'atencion-paridad.json'


def test_paridad_con_el_backend():
    # El mismo archivo lo comprueba backend/tests/atencionParidad.test.js.
    for caso in json.loads(FIXTURE.read_text(encoding='utf-8')):
        assert calcular(caso['etiqueta'], caso['f'], caso['pct']) == (caso['atencion'], caso['razon'])


def _X(ultimos):
    return pd.DataFrame({'ultimo': ultimos}, index=pd.Index([f'P{i}' for i in range(len(ultimos))], name='cedula'))


def test_percentil_dentro_de_la_cohorte():
    X = _X([float(i) for i in range(1, 21)])           # 20 personas, puntajes 1..20
    nivel = pd.Series(['A'] * 10 + ['B'] * 10, index=X.index)
    ctx = contexto_cohortes(X, nivel)
    assert (ctx['metodo'] == 'percentil').all()
    assert ctx.loc['P0', 'cohorte'] == 'A' and ctx.loc['P0', 'percentil'] == 5.0   # el más bajo de 10
    assert ctx.loc['P10', 'cohorte'] == 'B' and ctx.loc['P10', 'percentil'] == 5.0 # comparado solo con B


def test_cohorte_chica_usa_toda_la_empresa_y_muy_pocos_datos_usan_z_fijo():
    X = _X([float(i) for i in range(1, 13)])           # 12 personas
    nivel = pd.Series(['A'] * 11 + ['B'], index=X.index)
    ctx = contexto_cohortes(X, nivel)
    assert ctx.loc['P11', 'cohorte'] == 'toda la empresa' and ctx.loc['P11', 'cohorte_n'] == 12
    pocos = contexto_cohortes(_X([1.0, 2.0, 3.0]), pd.Series(['A'] * 3, index=['P0', 'P1', 'P2']))
    assert (pocos['metodo'] == 'fijo').all() and len(pocos) == 3 < MIN_COHORTE


def test_cumplimiento_como_feature_y_neutro_sin_datos():
    hist = pd.DataFrame({'cedula': ['A'] * 3 + ['B'] * 3, 'nivel': ['N'] * 6,
                         'orden_periodo': [1, 2, 3] * 2, 'puntaje_final': [3, 3.2, 3.1, 4, 4, 4]})
    cumpl = pd.DataFrame({'cedula': ['A', 'A'], 'orden_periodo': [2, 3], 'cumplimiento': [0.9, 0.7]})
    X = features_por_colaborador(hist, 2, cumpl)
    assert set(FEATURE_COLS) <= set(X.columns)
    assert X.loc['A', 'cumplimiento_metas'] == 0.7 and X.loc['A', 'tendencia_cumplimiento'] == -0.2
    assert X.loc['A', 'cumplimiento_n'] == 2
    assert X.loc['B', 'cumplimiento_metas'] == 1.0 and X.loc['B', 'cumplimiento_n'] == 0
