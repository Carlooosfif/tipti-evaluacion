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


def test_r02_cohorte_que_rinde_bien_no_genera_alertas_por_percentil():
    # Revisión 2026-11-30, R-02: 4,8 entre nueve 4,9 salía «prioritaria».
    X = _X([4.9] * 9 + [4.8])
    ctx = contexto_cohortes(X, pd.Series(['N1'] * 10, index=X.index))
    f = {'zscore': -3.0, 'declives': 0, 'ultimo': 4.8, **ctx.loc['P9'].to_dict()}
    assert ctx.loc['P9', 'percentil'] == 5.0
    assert calcular('estable', f, 80) == ('sin_alerta', 'sin alerta')
    # La misma posición con un puntaje bajo la meta sí alerta.
    assert calcular('estable', {**f, 'ultimo': 2.8}, 80)[0] == 'atencion_prioritaria'


def test_monitoreo_por_percentil_es_estrictamente_menor_al_25():
    X = _X([1.0 + i * 0.1 for i in range(10)])          # todos bajo la meta
    ctx = contexto_cohortes(X, pd.Series(['N1'] * 10, index=X.index))
    alertas = [calcular('estable', {'zscore': 0, 'declives': 0, 'ultimo': X.loc[c, 'ultimo'],
                                    **ctx.loc[c].to_dict()}, 80)[0] for c in X.index]
    assert alertas.count('atencion_prioritaria') == 1 and alertas.count('monitoreo') == 1


def test_r04_cumplimiento_de_un_periodo_viejo_no_se_usa_como_el_ultimo():
    hist = pd.DataFrame({'cedula': ['A'] * 6, 'nivel': ['N'] * 6,
                         'orden_periodo': [1, 2, 3, 4, 5, 6], 'puntaje_final': [3, 3, 3, 3, 3, 3]})
    cumpl = pd.DataFrame({'cedula': ['A'], 'orden_periodo': [1], 'cumplimiento': [0.5], 'pct_minimo_meta': [80.0]})
    X = features_por_colaborador(hist, 2, cumpl)
    assert X.loc['A', 'cumplimiento_metas'] == 1.0 and X.loc['A', 'cumplimiento_n'] == 0


def test_r16_el_minimo_viaja_con_la_evaluacion_juzgada():
    hist = pd.DataFrame({'cedula': ['A'] * 2, 'nivel': ['N'] * 2,
                         'orden_periodo': [1, 2], 'puntaje_final': [3, 3]})
    cumpl = pd.DataFrame({'cedula': ['A'], 'orden_periodo': [2], 'cumplimiento': [0.7], 'pct_minimo_meta': [60.0]})
    X = features_por_colaborador(hist, 2, cumpl)
    assert X.loc['A', 'cumplimiento_pct_minimo'] == 60.0
