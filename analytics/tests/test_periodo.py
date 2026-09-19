# -*- coding: utf-8 -*-
"""Pruebas del manejo de tiempo/cadencia configurable (Fase: analítica
independiente de frecuencia). Cubren:
  1) Ordenamiento cronológico SIN el "* 4" trimestral cableado, incluida la
     cadencia MIXTA entre años (permitida por el sistema).
  2) Mínimo adaptativo de períodos por frecuencia, y su efecto real sobre
     features_por_colaborador (quién queda incluido/excluido).
  3) Etiquetas legibles por frecuencia (paridad con el backend Node).
  4) No-regresión explícita: con datos trimestrales (caso Tipti), el
     ordenamiento y el mínimo deben comportarse EXACTAMENTE como antes.
"""
import pandas as pd
import pytest

from app.periodo import (etiqueta_periodo, min_periodos, orden_cronologico,
                         MIN_PERIODOS_POR_FRECUENCIA)
from app.features import features_por_colaborador, MIN_PERIODOS


class TestOrdenCronologico:
    def test_trimestral_mismo_orden_que_la_formula_vieja(self):
        # Antes: (anio - 2025) * 4 + trimestre. Lo que importa no es el
        # VALOR (nunca se usa como magnitud, solo para ordenar — ver
        # features.py), sino que el ORDEN RELATIVO coincida exactamente,
        # incluso barajando la entrada (no asumir que ya viene ordenada).
        periodos = [(2026, 2), (2025, 3), (2026, 1), (2025, 4)]
        orden_viejo = sorted(periodos, key=lambda p: (p[0] - 2025) * 4 + p[1])
        orden_nuevo = sorted(periodos, key=lambda p: orden_cronologico(p[0], p[1], 4))
        assert orden_viejo == orden_nuevo == [(2025, 3), (2025, 4), (2026, 1), (2026, 2)]

    def test_mensual_ordena_dentro_del_anio(self):
        valores = [orden_cronologico(2026, m, 12) for m in range(1, 13)]
        assert valores == sorted(valores)
        assert valores[0] < valores[-1]

    def test_cruza_anios_correctamente(self):
        # Diciembre de un año debe quedar ANTES que enero del siguiente,
        # cualquiera sea la frecuencia.
        dic_2025 = orden_cronologico(2025, 12, 12)
        ene_2026 = orden_cronologico(2026, 1, 12)
        assert dic_2025 < ene_2026

    def test_frecuencia_mixta_entre_anios(self):
        # La empresa era trimestral en 2025 (4/año) y pasó a mensual en 2026
        # (12/año) — permitido por el sistema (el cambio de frecuencia solo
        # se bloquea DENTRO del mismo año, ver empresa.service.js). Cada
        # período trae su PROPIO periodos_por_anio (snapshot real de
        # config_periodo), no uno global: el orden debe seguir siendo
        # cronológicamente correcto sin necesitar saber la frecuencia de
        # ningún otro año.
        trimestre_2025_q4 = orden_cronologico(2025, 4, 4)   # Q4 2025 (trimestral)
        mes_2026_01 = orden_cronologico(2026, 1, 12)        # enero 2026 (mensual)
        mes_2026_02 = orden_cronologico(2026, 2, 12)        # febrero 2026 (mensual)
        assert trimestre_2025_q4 < mes_2026_01 < mes_2026_02

    def test_vectorizado_sobre_series_de_pandas(self):
        # db.py aplica orden_cronologico sobre columnas completas de un
        # DataFrame (vectorizado), no valor por valor.
        df = pd.DataFrame({
            "anio": [2025, 2025, 2026, 2026],
            "numero_periodo": [3, 4, 1, 2],
            "periodos_por_anio": [4, 4, 4, 4],
        })
        orden = orden_cronologico(df["anio"], df["numero_periodo"], df["periodos_por_anio"])
        assert list(orden) == sorted(orden)


class TestMinPeriodosAdaptativo:
    def test_todas_las_frecuencias_tienen_minimo(self):
        for frecuencia in ["anual", "semestral", "cuatrimestral",
                            "trimestral", "bimensual", "mensual"]:
            assert min_periodos(frecuencia) >= 2  # piso matemático (>=2 puntos para una pendiente)

    def test_trimestral_no_cambia_el_valor_historico(self):
        # No-regresión explícita: Tipti (trimestral) debe seguir exigiendo
        # el mismo mínimo de SIEMPRE (features.MIN_PERIODOS).
        assert min_periodos("trimestral") == MIN_PERIODOS == 2

    def test_frecuencias_mas_finas_piden_mas_puntos(self):
        # A mayor granularidad (más períodos/año), más puntos mínimos —
        # mismo criterio de robustez estadística (Mann-Kendall >= 3).
        assert min_periodos("semestral") <= min_periodos("cuatrimestral")
        assert min_periodos("bimensual") <= min_periodos("mensual")

    def test_frecuencia_desconocida_usa_respaldo_trimestral(self):
        assert min_periodos("quincenal") == min_periodos("trimestral")

    def test_tabla_completa_documentada(self):
        assert MIN_PERIODOS_POR_FRECUENCIA == {
            "anual": 2, "semestral": 2, "cuatrimestral": 3,
            "trimestral": 2, "bimensual": 4, "mensual": 6,
        }


class TestFeaturesConMinimoAdaptativo:
    def _df_dos_periodos(self, cedula="A"):
        filas = []
        for i, p in enumerate([2.0, 3.0], 1):
            filas.append({"cedula": cedula, "nivel": "Operativo",
                          "orden_periodo": i, "puntaje_final": p})
        return pd.DataFrame(filas)

    def test_con_minimo_trimestral_2_periodos_se_incluye(self):
        # No-regresión: exactamente lo que pasa HOY con Tipti (min=2).
        X = features_por_colaborador(self._df_dos_periodos(), min_periodos(  # noqa: E501
            "trimestral"))
        assert "A" in X.index

    def test_con_minimo_mensual_2_periodos_no_alcanzan(self):
        # Bajo una frecuencia más exigente (mensual, mínimo 6), la MISMA
        # serie de 2 puntos queda excluida — el mínimo es lo único que
        # cambia con la frecuencia, no el cálculo de los features.
        X = features_por_colaborador(self._df_dos_periodos(), min_periodos("mensual"))
        assert "A" not in X.index
        assert len(X) == 0

    def test_default_sin_min_periodos_preserva_comportamiento_historico(self):
        # Si no se pasa min_periodos (como hacía el código antes de esta
        # fase), el comportamiento es IDÉNTICO al histórico.
        X = features_por_colaborador(self._df_dos_periodos())
        assert "A" in X.index


class TestEtiquetaPeriodo:
    @pytest.mark.parametrize("anio,numero,frecuencia,esperado", [
        (2026, 3, "trimestral", "2026-Q3"),
        (2026, 7, "mensual", "2026-M07"),
        (2026, 1, "semestral", "2026-S1"),
        (2026, 2, "cuatrimestral", "2026-C2"),
        (2026, 4, "bimensual", "2026-B4"),
        (2026, 1, "anual", "2026"),
    ])
    def test_formato_por_frecuencia(self, anio, numero, frecuencia, esperado):
        assert etiqueta_periodo(anio, numero, frecuencia) == esperado

    def test_mismo_esquema_que_el_backend_node(self):
        # Paridad explícita con backend/src/utils/periodo.util.js::etiquetaPeriodo
        # (mismos prefijos Q/S/C/B/M, mismo cero a la izquierda en mensual,
        # mismo caso especial "solo el año" para anual).
        assert etiqueta_periodo(2026, 12, "mensual") == "2026-M12"
        assert etiqueta_periodo(2026, 1, "mensual") == "2026-M01"
