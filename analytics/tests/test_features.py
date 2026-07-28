# -*- coding: utf-8 -*-
"""Pruebas unitarias de features estadísticos y weak labeling (módulo crítico
del RF-08: los features alimentan al clasificador y su corrección determina
la calidad de todo el módulo analítico)."""
import pandas as pd
import pytest

from app.features import (_declives_consecutivos, etiqueta_debil,
                          features_por_colaborador, MIN_PERIODOS)
import numpy as np


class TestDeclivesConsecutivos:
    @pytest.mark.parametrize("serie,esperado", [
        ([3.0, 2.0, 1.0], 2),   # descenso sostenido completo
        ([1.0, 2.0, 3.0], 0),   # ascenso: cero declives finales
        ([3.0, 4.0, 2.0], 1),   # solo cuenta el tramo FINAL
        ([4.0, 2.0, 3.0], 0),   # declive antiguo no cuenta si al final sube
    ])
    def test_casos(self, serie, esperado):
        assert _declives_consecutivos(np.array(serie)) == esperado


class TestEtiquetaDebil:
    def _f(self, **kw):
        base = dict(slope=0, mk_tau=0, mk_pvalue=1, zscore=0,
                    varianza=0.05, diff_ult=0, declives=0, ultimo=3.5, n_periodos=4)
        base.update(kw)
        return pd.Series(base)

    def test_mejora(self):
        assert etiqueta_debil(self._f(slope=0.3, mk_tau=0.8)) == "mejora_sostenida"

    def test_declive(self):
        assert etiqueta_debil(self._f(slope=-0.3, mk_tau=-0.8)) == "declive"

    def test_volatil_prima_sobre_estable(self):
        assert etiqueta_debil(self._f(slope=0.05, varianza=0.5)) == "volatil"

    def test_estable_por_defecto(self):
        assert etiqueta_debil(self._f()) == "estable"

    def test_tendencia_clara_no_es_volatil(self):
        # Pendiente fuerte + varianza alta: la tendencia manda sobre la varianza
        assert etiqueta_debil(self._f(slope=0.4, mk_tau=0.9, varianza=0.5)) == "mejora_sostenida"


class TestFeaturesPorColaborador:
    def _df(self):
        filas = []
        # Colaborador en ascenso claro (4 períodos)
        for i, p in enumerate([2.0, 2.5, 3.0, 3.5], 1):
            filas.append({"cedula": "A", "nivel": "Operativo",
                          "orden_periodo": i, "puntaje_final": p})
        # Colaborador estable de la misma cohorte
        for i, p in enumerate([3.0, 3.1, 3.0, 3.1], 1):
            filas.append({"cedula": "B", "nivel": "Operativo",
                          "orden_periodo": i, "puntaje_final": p})
        # Colaborador con UN solo período: debe quedar excluido (regla RF-08)
        filas.append({"cedula": "C", "nivel": "Operativo",
                      "orden_periodo": 4, "puntaje_final": 4.0})
        return pd.DataFrame(filas)

    def test_excluye_historico_insuficiente(self):
        X = features_por_colaborador(self._df())
        assert "C" not in X.index and len(X) == 2

    def test_signo_de_pendiente(self):
        X = features_por_colaborador(self._df())
        assert X.loc["A", "slope"] > 0.4          # 0.5/trimestre exacto
        assert abs(X.loc["B", "slope"]) < 0.1

    def test_zscore_contra_cohorte(self):
        X = features_por_colaborador(self._df())
        # Nota de diseño: la cohorte incluye a TODOS los del nivel (incluso C,
        # que por historial corto no se clasifica pero sí aporta a la línea
        # base). Se verifica la propiedad robusta: el último puntaje de A (3.5)
        # supera al de B (3.1), por lo tanto z(A) > z(B).
        assert X.loc["A", "zscore"] > X.loc["B", "zscore"]

    def test_min_periodos_es_dos(self):
        assert MIN_PERIODOS == 2
