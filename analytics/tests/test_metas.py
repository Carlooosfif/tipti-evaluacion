"""Mejora C: metas sugeridas según el histórico de la persona."""
from app.metas import sugerir, sugerencias, normalizar


def test_proyecta_con_los_tres_ultimos_resultados():
    s = sugerir([80, 90, 100, 110], meta_anterior=100)        # usa 90, 100, 110
    # promedio ponderado (90*1 + 100*2 + 110*3)/6 = 103,33 + pendiente 10 = 113,33
    assert s['meta_sugerida'] == 113 and 'Tus últimos 3 resultados fueron 90, 100, 110' in s['fundamento']


def test_acota_a_25_por_ciento_de_la_meta_anterior_y_lo_dice():
    s = sugerir([100, 200, 300], meta_anterior=100)
    assert s['meta_sugerida'] == 125 and '±25 % de la meta anterior (100)' in s['fundamento']


def test_indirecta_no_baja_de_cero_y_respeta_decimales():
    s = sugerir([1.5, 1.0, 0.5], meta_anterior=None, sentido='indirecta')
    assert s['meta_sugerida'] == 0.3 and 'menos es mejor' in s['fundamento']
    assert sugerir([0.4, 0.1], sentido='indirecta')['meta_sugerida'] >= 0


def test_sin_dos_resultados_no_sugiere():
    assert sugerir([90]) is None and sugerir([None, 80]) is None


def test_empareja_por_nombre_normalizado_y_devuelve_el_orden():
    historial = [{'objetivo': 'Ventas  Netas', 'resultado_alcanzado': 90, 'cumplimiento_meta': 100, 'sentido': 'directa'},
                 {'objetivo': 'ventas netas', 'resultado_alcanzado': 100, 'cumplimiento_meta': 100, 'sentido': 'directa'},
                 {'objetivo': 'Quejas', 'resultado_alcanzado': 3, 'cumplimiento_meta': 2, 'sentido': 'indirecta'}]
    out = sugerencias([{'orden': 1, 'objetivo': 'Ventas netas', 'meta': None},
                       {'orden': 2, 'objetivo': 'Nuevo objetivo', 'meta': 5}], historial)
    assert [o['orden'] for o in out] == [1] and out[0]['objetivo'] == 'Ventas netas'
    assert normalizar('Rotación  de Inventario ') == 'rotacion de inventario'
