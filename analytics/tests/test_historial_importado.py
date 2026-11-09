# -*- coding: utf-8 -*-
"""Historial importado en la serie (2026-11-09, plan
docs/revisiones/2026-11-09-csv-historial-plan.md, sección 8).

  1) Lo importado se ordena con la MISMA fórmula que lo real
     (periodo.orden_cronologico, con el periodos_por_anio de cada fila).
  2) No-regresión: las filas reales conservan exactamente su orden relativo con
     y sin importados, y sus features no cambian si no hay importados.
  3) Una serie real + importada da los mismos features que si todo fuera real:
     el marcado no es una feature.
  4) El detalle ordena por orden cronológico y no por (anio, numero_periodo):
     2024-M03 va antes que 2024-Q2.
"""
import random

import pandas as pd

from app.features import FEATURE_COLS, features_por_colaborador
from app.serie import ordenar_historico, preparar_detalle, serie_cambio


def _fila(cedula, anio, numero, puntaje, importado=False, por_anio=4, nivel="Operativo"):
    return {"cedula": cedula, "nivel": nivel, "anio": anio, "numero_periodo": numero,
            "periodos_por_anio": por_anio, "frecuencia": "trimestral" if por_anio == 4 else "mensual",
            "corregida_tras_cierre": False, "importado": importado, "puntaje_final": puntaje}


REALES = [_fila("A", 2025, 3, 2.4), _fila("A", 2025, 4, 2.9), _fila("A", 2026, 1, 3.3),
          _fila("B", 2025, 3, 3.6), _fila("B", 2025, 4, 3.5), _fila("B", 2026, 1, 3.7)]
IMPORTADOS = [_fila("A", 2024, 3, 1.6, True), _fila("A", 2025, 2, 2.2, True),
              _fila("B", 2025, 1, 3.5, True)]


class TestOrden:
    def test_importados_y_reales_en_orden_cronologico_aunque_lleguen_barajados(self):
        filas = REALES + IMPORTADOS
        random.Random(7).shuffle(filas)
        h = ordenar_historico(pd.DataFrame(filas))
        a = h[h.cedula == "A"]
        assert list(zip(a.anio, a.numero_periodo)) == [(2024, 3), (2025, 2), (2025, 3), (2025, 4), (2026, 1)]
        assert list(a.importado) == [True, True, False, False, False]

    def test_no_regresion_orden_relativo_de_las_reales(self):
        solo = ordenar_historico(pd.DataFrame(REALES))
        con = ordenar_historico(pd.DataFrame(REALES + IMPORTADOS))
        reales_con = con[~con.importado][["cedula", "anio", "numero_periodo"]].reset_index(drop=True)
        assert reales_con.equals(solo[["cedula", "anio", "numero_periodo"]].reset_index(drop=True))

    def test_mismo_orden_que_la_formula_trimestral_vieja(self):
        # Igual que test_periodo.py: con datos trimestrales, el orden nuevo es
        # el de (anio - 2024) * 4 + numero, ahora con importados incluidos.
        h = ordenar_historico(pd.DataFrame(REALES + IMPORTADOS))
        for _, g in h.groupby("cedula"):
            viejo = list((g.anio - 2024) * 4 + g.numero_periodo)
            assert viejo == sorted(viejo)


class TestFeatures:
    def test_sin_importados_los_features_no_cambian(self):
        h = ordenar_historico(pd.DataFrame(REALES))
        antes = features_por_colaborador(h)
        despues = features_por_colaborador(ordenar_historico(pd.DataFrame(REALES).assign(importado=False)))
        pd.testing.assert_frame_equal(antes, despues)

    def test_importado_cuenta_como_un_punto_mas_y_no_es_feature(self):
        mezcla = ordenar_historico(pd.DataFrame(REALES + IMPORTADOS))
        todo_real = ordenar_historico(pd.DataFrame(REALES + IMPORTADOS).assign(importado=False))
        pd.testing.assert_frame_equal(features_por_colaborador(mezcla), features_por_colaborador(todo_real))
        assert "importado" not in FEATURE_COLS
        assert features_por_colaborador(mezcla).loc["A", "n_periodos"] == 5


class TestDetalle:
    def test_m03_antes_que_q2_en_el_mismo_anio(self):
        filas = [_fila("A", 2024, 2, 3.0, por_anio=4), _fila("A", 2024, 3, 2.0, True, por_anio=12)]
        serie, importados = preparar_detalle(filas)
        assert [f["etiqueta"] for f in serie] == ["2024-M03", "2024-Q2"]
        assert importados == 1

    def test_cuenta_importados(self):
        serie, importados = preparar_detalle([dict(f) for f in REALES[:3] + IMPORTADOS[:2]])
        assert [f["etiqueta"] for f in serie] == ["2024-Q3", "2025-Q2", "2025-Q3", "2025-Q4", "2026-Q1"]
        assert importados == 2

    def test_serie_cambio(self):
        serie = [{}] * 5
        assert serie_cambio({"n_periodos": 5}, serie) is False
        assert serie_cambio({"n_periodos": 9}, serie) is True
        assert serie_cambio({"n_periodos": 5.0}, serie) is False
        assert serie_cambio({}, serie) is False
