# -*- coding: utf-8 -*-
"""
app/serie.py — Orden de la serie de desempeño, con historial importado
=======================================================================
La serie de cada persona une dos fuentes (2026-11-09, plan
docs/revisiones/2026-11-09-csv-historial-plan.md, sección 8):

  * evaluaciones del sistema en estado 'lista' (importado = False);
  * historial_importado, resultados de períodos ANTERIORES cargados por CSV
    (importado = True).

Lo importado entra en la serie igual que una evaluación real —excluirlo
distorsionaría la tendencia—, pero viaja marcado para poder informarlo, igual
que `corregida_tras_cierre` (H8). NO es una feature del modelo: FEATURE_COLS no
cambia.

El orden lo pone SIEMPRE periodo.orden_cronologico con el periodos_por_anio de
CADA fila (snapshot), nunca un ORDER BY anio, numero_periodo: con dos
frecuencias en un mismo año (2024-M03 y 2024-Q2) ese ORDER BY ponía el
trimestre antes que el mes. Funciones puras: se prueban sin base de datos.
"""
from . import periodo


def ordenar_historico(hist):
    """DataFrame con [cedula, anio, numero_periodo, periodos_por_anio, ...] ->
    el mismo con `orden_periodo`, ordenado por cédula y orden cronológico.
    Orden estable: dos filas con el mismo orden conservan su posición de
    entrada (no ocurre con datos válidos: un período no se importa si ya
    tiene evaluación)."""
    hist = hist.copy()
    hist["orden_periodo"] = periodo.orden_cronologico(
        hist["anio"], hist["numero_periodo"], hist["periodos_por_anio"])
    return hist.sort_values(["cedula", "orden_periodo"], kind="mergesort").reset_index(drop=True)


def preparar_detalle(filas):
    """Filas de la serie de UNA persona (dicts con anio, numero_periodo,
    frecuencia, periodos_por_anio e importado) -> (serie ordenada y con
    `etiqueta`, cuántos puntos son importados)."""
    serie = sorted(filas, key=lambda f: periodo.orden_cronologico(
        f["anio"], f["numero_periodo"], f["periodos_por_anio"]))
    for f in serie:
        f["etiqueta"] = periodo.etiqueta_periodo(f["anio"], f["numero_periodo"], f["frecuencia"])
    return serie, sum(1 for f in serie if f.get("importado"))


def serie_cambio(features, serie):
    """True si la serie que se muestra ya no tiene el largo con que se
    clasificó (p. ej. se cargó o se borró un lote de historial después): la
    clasificación guardada describe otra serie hasta reclasificar."""
    try:
        return int(features.get("n_periodos")) != len(serie)
    except (AttributeError, TypeError, ValueError):
        return False
