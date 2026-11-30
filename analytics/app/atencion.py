"""Reglas de atención compartidas con backend/src/utils/atencion.util.js
(A05: mismas reglas y mismos textos). No alteran el Random Forest.

Umbrales AUTOMÁTICOS por cohorte (2026-11-30): en cada análisis se calcula
en qué percentil del último puntaje está cada persona dentro de su cohorte
(su nivel organizacional). No hay un Z fijo que alguien deba calibrar: los
límites salen de la distribución real de cada cohorte.
  - atención prioritaria: menos del 10 % más bajo de su cohorte, o declive
    sostenido;
  - monitoreo: menos del 25 % más bajo, o tendencia en declive, o
    cumplimiento de metas bajo el mínimo configurado (pct_minimo_meta).
PISO ABSOLUTO (revisión 2026-11-30, R-02): el percentil por sí solo es una
curva forzada — siempre marca a la cola de la cohorte aunque toda rinda bien
(4,8 entre nueve 4,9 salía «prioritaria»). Por eso la regla de percentil
solo alerta si además el último puntaje está por DEBAJO de la meta del motor
(NIVEL_META = 3: puntaje de un resultado igual a la meta, ver
motor.service.js::puntajeDesdeResultado). No se usa el z como piso porque en
cohortes muy homogéneas una diferencia de 0,1 da |z| ≥ 3.
Con menos de MIN_COHORTE personas en su nivel se compara contra toda la
empresa; si la empresa tampoco llega, se usan los Z fijos de siempre
(método 'fijo'), y la razón lo dice. El contexto usado queda guardado en
`features` de la clasificación para que el backend recalcule igual (A05)."""
import math
import pandas as pd

MIN_COHORTE = 10
P_PRIORITARIA = 10
P_MONITOREO = 25
NIVEL_META = 3.0


def contexto_cohortes(X: pd.DataFrame, nivel: pd.Series) -> pd.DataFrame:
    """Percentil (rango medio, 0–100) del último puntaje de cada persona en su
    cohorte. Devuelve columnas percentil, cohorte, cohorte_n, metodo."""
    ctx = pd.DataFrame(index=X.index)
    if X.empty:
        return ctx.assign(percentil=[], cohorte=[], cohorte_n=[], metodo=[])
    ultimo = X["ultimo"].astype(float)
    niv = nivel.reindex(X.index).fillna("SIN NIVEL").astype(str)

    def rango(valores: pd.Series) -> pd.Series:
        n = len(valores)
        menores = valores.apply(lambda v: (valores < v).sum())
        iguales = valores.apply(lambda v: (valores == v).sum())
        return ((menores + 0.5 * iguales) / n * 100).round(1)

    if len(X) < MIN_COHORTE:
        return ctx.assign(percentil=None, cohorte=None, cohorte_n=len(X), metodo="fijo")
    empresa = rango(ultimo)
    filas = []
    for cedula in X.index:
        grupo = ultimo[niv == niv[cedula]]
        if len(grupo) >= MIN_COHORTE:
            filas.append((rango(grupo)[cedula], niv[cedula], len(grupo)))
        else:
            filas.append((empresa[cedula], "toda la empresa", len(X)))
    ctx["percentil"] = [f[0] for f in filas]
    ctx["cohorte"] = [f[1] for f in filas]
    ctx["cohorte_n"] = [f[2] for f in filas]
    ctx["metodo"] = "percentil"
    return ctx


def _r(x):
    """Redondeo .5 hacia arriba, igual que Math.floor(x + 0.5) en JS."""
    return int(math.floor(float(x) + 0.5))


def _num(v, defecto=None):
    try:
        if v is None or v != v:   # None o NaN
            return defecto
        return float(v)
    except (TypeError, ValueError):
        return defecto


def _d2(x):
    """Dos decimales con el mismo redondeo que JS (R-12)."""
    return f"{_r(float(x) * 100) / 100:.2f}"


def _usa_percentil(f):
    return (f.get('metodo') == 'percentil' and _num(f.get('percentil')) is not None
            and _num(f.get('cohorte_n')) is not None)


def calcular(etiqueta, f, pct_minimo_meta=None):
    z, declives = _num(f.get('zscore'), 0.0), int(_num(f.get('declives'), 0))
    if pct_minimo_meta is None:   # por defecto, el que usó el análisis (snapshot)
        pct_minimo_meta = _num(f.get('pct_minimo_meta'))
    cumplimiento = _num(f.get('cumplimiento_metas'))
    bajo_minimo = (cumplimiento is not None and pct_minimo_meta is not None
                   and cumplimiento * 100 < float(pct_minimo_meta))
    if _usa_percentil(f):
        p = float(f['percentil'])
        donde = f"{f['cohorte']} (n={int(float(f['cohorte_n']))})"
        ultimo = _num(f.get('ultimo'))
        bajo_meta = ultimo is not None and ultimo < NIVEL_META
        piso = f', último puntaje {_d2(ultimo)} bajo la meta ({_d2(NIVEL_META)})' if bajo_meta else ''
        if p < P_PRIORITARIA and bajo_meta:
            return 'atencion_prioritaria', f'en el {P_PRIORITARIA} % más bajo de su cohorte {donde}, percentil {_r(p)}{piso}'
        if etiqueta == 'declive' and declives >= 2:
            return 'atencion_prioritaria', f'declive sostenido ({declives} períodos)'
        if p < P_MONITOREO and bajo_meta:
            return 'monitoreo', f'en el {P_MONITOREO} % más bajo de su cohorte {donde}, percentil {_r(p)}{piso}'
        if etiqueta == 'declive':
            return 'monitoreo', f'tendencia declive (percentil {_r(p)} de su cohorte)'
    else:
        if z <= -1.5 or (etiqueta == 'declive' and declives >= 2):
            return 'atencion_prioritaria', (f'outlier estadístico (z={_d2(z)})' if z <= -1.5
                                           else f'declive sostenido ({declives} períodos)')
        if etiqueta == 'declive' or z <= -1.0:
            return 'monitoreo', f'tendencia {etiqueta}, z={_d2(z)}'
    if bajo_minimo:
        return 'monitoreo', f'cumplimiento de metas {_r(cumplimiento * 100)} % (mínimo {_r(pct_minimo_meta)} %)'
    return 'sin_alerta', 'sin alerta'
