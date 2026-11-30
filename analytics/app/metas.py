"""Sugerencia de metas (mejora C, 2026-11-30; contrato del plan
2026-10-30-objetivos-simples, sección 7).

Para cada objetivo que la persona ya tuvo en períodos CERRADOS (mismo nombre
normalizado), se proyecta su siguiente resultado con los últimos tres:
promedio ponderado (el más reciente pesa más) más su pendiente, acotado a
±25 % de la meta anterior. Solo PROPONE: el evaluador decide y la meta
nunca cambia sola. Funciones puras: se prueban sin base."""
import re
import unicodedata

import numpy as np

VENTANA = 3
MARGEN = 0.25


def normalizar(texto: str) -> str:
    t = unicodedata.normalize("NFKD", str(texto or "")).encode("ascii", "ignore").decode()
    return re.sub(r"\s+", " ", t).strip().lower()


def _decimales(*valores) -> int:
    d = 0
    for v in valores:
        if v is None:
            continue
        s = f"{float(v):.4f}".rstrip("0").rstrip(".")
        d = max(d, len(s.split(".")[1]) if "." in s else 0)
    return min(d, 2)


def _fmt(v, dec):
    return f"{v:.{dec}f}".replace(".", ",")


def sugerir(resultados, meta_anterior=None, sentido="directa"):
    """resultados: resultados reales en orden cronológico. Devuelve
    {meta_sugerida, fundamento} o None si no hay al menos dos."""
    r = [float(x) for x in resultados if x is not None][-VENTANA:]
    if len(r) < 2:
        return None
    pesos = np.arange(1, len(r) + 1, dtype=float)
    base = float(np.average(r, weights=pesos))
    pendiente = float(np.polyfit(np.arange(len(r), dtype=float), r, 1)[0])
    proyeccion = base + pendiente
    dec = _decimales(meta_anterior, *r)
    acotada = False
    if meta_anterior not in (None, 0):
        m = float(meta_anterior)
        lo, hi = sorted((m * (1 - MARGEN), m * (1 + MARGEN)))
        if not lo <= proyeccion <= hi:
            proyeccion, acotada = min(max(proyeccion, lo), hi), True
    if sentido == "indirecta":
        proyeccion = max(proyeccion, 0.0)
    meta = round(proyeccion, dec)
    if dec == 0:
        meta = int(meta)
    sentido_txt = "más es mejor" if sentido != "indirecta" else "menos es mejor"
    fundamento = (f"Tus últimos {len(r)} resultados fueron {', '.join(_fmt(x, dec) for x in r)} "
                  f"(tendencia {'+' if pendiente >= 0 else '−'}{_fmt(abs(pendiente), max(dec, 2))} por período; {sentido_txt}).")
    if acotada:
        fundamento += f" La proyección se limitó a ±25 % de la meta anterior ({_fmt(float(meta_anterior), dec)})."
    return {"meta_sugerida": meta, "fundamento": fundamento}


def sugerencias(objetivos, historial):
    """objetivos: [{orden, objetivo, meta}] de la evaluación que se define.
    historial: filas cronológicas [{objetivo, resultado_alcanzado, cumplimiento_meta, sentido}]
    de las evaluaciones cerradas de la misma persona."""
    por_nombre = {}
    for h in historial:
        por_nombre.setdefault(normalizar(h["objetivo"]), []).append(h)
    salida = []
    for o in objetivos:
        filas = por_nombre.get(normalizar(o.get("objetivo")), [])
        if not filas:
            continue
        ultima = filas[-1]
        s = sugerir([f["resultado_alcanzado"] for f in filas],
                    o.get("meta") if o.get("meta") is not None else ultima["cumplimiento_meta"],
                    ultima.get("sentido") or "directa")
        if s:
            salida.append({"orden": o["orden"], "objetivo": o.get("objetivo"), **s})
    return salida
