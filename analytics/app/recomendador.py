# -*- coding: utf-8 -*-
"""
app/recomendador.py — Plan de Desarrollo Individual (PDI) por brechas
======================================================================
Recomendador basado en CONTENIDO (subsección del RF-08):
  1. Brecha por competencia = promedio del colaborador (último período con
     competencias) − promedio de su cohorte del mismo nivel organizacional.
  2. Se priorizan las brechas NEGATIVAS (competencias bajo la cohorte).
  3. Cada intervención del catálogo se puntúa por cobertura: suma de |brecha|
     de las competencias que aborda; se recomiendan las K mejores.
Cada recomendación queda vinculada explícitamente a sus brechas (regla RF-08).
"""
import pandas as pd
from . import db

K_DEFAULT = 3


def plan_para(cedula: str, k: int = K_DEFAULT):
    brechas = db.brechas_por_competencia()
    mias = brechas[brechas.cedula == cedula].copy()
    if mias.empty:
        return None
    mias["brecha"] = (mias.puntaje - mias.promedio_cohorte).round(3)
    negativas = mias[mias.brecha < 0].sort_values("brecha")
    detalle_brechas = [
        {"competencia": r.competencia, "puntaje": round(r.puntaje, 2),
         "promedio_cohorte": round(r.promedio_cohorte, 2), "brecha": r.brecha}
        for r in negativas.itertuples()]
    if negativas.empty:
        return {"cedula": cedula, "brechas": [], "recomendaciones": [],
                "mensaje": "Sin brechas negativas frente a su cohorte"}

    peso = dict(zip(negativas.competencia, negativas.brecha.abs()))
    catalogo = db.catalogo_intervenciones()
    puntuadas = []
    for it in catalogo.itertuples():
        cubiertas = [c for c in it.competencias if c in peso]
        if not cubiertas:
            continue
        puntuadas.append({
            "codigo": it.codigo, "nombre": it.nombre, "tipo": it.tipo,
            "competencias_cubiertas": cubiertas,
            "score_cobertura": round(sum(peso[c] for c in cubiertas), 3)})
    puntuadas.sort(key=lambda x: -x["score_cobertura"])
    return {"cedula": cedula, "brechas": detalle_brechas,
            "recomendaciones": puntuadas[:k]}
