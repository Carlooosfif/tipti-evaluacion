# -*- coding: utf-8 -*-
"""
app/periodo.py — Ciclo de evaluación configurable (frecuencia/período)
========================================================================
El microservicio fue construido asumiendo una cadencia TRIMESTRAL fija (4
períodos/año). Ahora la frecuencia es configurable (anual/semestral/
cuatrimestral/trimestral/bimensual/mensual — ver config_empresa.frecuencia_evaluacion
y frecuencia_evaluacion en db/schema.sql). Este módulo concentra TODO el
manejo de tiempo/cadencia en funciones PURAS (sin acceso a base de datos),
para poder testearlas sin mocks — igual que backend/src/utils/periodo.util.js
en el backend principal, cuyo mismo vocabulario (periodos_por_anio, etiqueta,
prefijos Q/M/S/C/B) se replica aquí a propósito.

NADA de la mecánica del Random Forest, del PDI o de la detección de atención
cambia: este módulo solo resuelve CÓMO ORDENAR y CÓMO ETIQUETAR períodos, y
CUÁNTOS se necesitan como mínimo — nunca cómo se calculan los features.
"""

# Mínimo de períodos cerrados para calcular una tendencia, por frecuencia.
# Principio: exigir aproximadamente el equivalente a ~1 año de datos (o al
# menos varios meses) antes de afirmar una tendencia, PERO con dos límites
# que priman sobre ese principio:
#   1) El piso matemático es 2: con 1 solo punto no existe pendiente posible,
#      cualquiera sea la frecuencia.
#   2) 'trimestral' se mantiene en 2 (su valor de SIEMPRE, ver
#      features.MIN_PERIODOS) para no alterar el comportamiento ya
#      verificado de Tipti — subirlo a 3 excluiría de golpe a colaboradores
#      con exactamente 2 trimestres de historial que HOY sí se clasifican
#      (regresión). Es la única frecuencia donde el mínimo no sigue
#      estrictamente el principio de "~1 año": ya estaba en producción con
#      medio año de historia y cambiarlo sería una regresión de negocio, no
#      solo de código.
# Para el resto, el mínimo crece con la granularidad (más puntos = Mann-
# Kendall más robusto, que necesita >=3), pero el TIEMPO REAL de espera baja
# a medida que la cadencia es más fina: cuatrimestral y semestral piden
# exactamente 1 año (3 y 2 períodos respectivamente); bimensual y mensual
# piden menos de un año en calendario (8 y 6 meses) porque exigirles un año
# completo anularía la ventaja de haber elegido una cadencia rápida — el
# incentivo de "reportar seguido" sería reportar seguido y esperar igual.
MIN_PERIODOS_POR_FRECUENCIA = {
    "anual": 2,          # piso matemático (= 2 años; 1 año es, por definición, un solo punto)
    "semestral": 2,       # = 1 año exacto
    "cuatrimestral": 3,   # = 1 año exacto, y ya cubre el mínimo de Mann-Kendall (>=3)
    "trimestral": 2,      # SIN CAMBIO — ver nota arriba (no-regresión de Tipti)
    "bimensual": 4,       # = 8 meses: >=3 (Mann-Kendall) sin exigir el año completo
    "mensual": 6,         # = 6 meses: compromiso entre robustez y no esperar un año
}
FRECUENCIA_DEFECTO = "trimestral"

# Prefijo de la etiqueta legible por frecuencia — mismo esquema que
# backend/src/utils/periodo.util.js::etiquetaPeriodo.
PREFIJO_ETIQUETA = {
    "semestral": "S", "cuatrimestral": "C", "trimestral": "Q",
    "bimensual": "B", "mensual": "M",
}


def min_periodos(frecuencia: str) -> int:
    """Mínimo de períodos cerrados para calcular tendencia bajo esta
    frecuencia. Frecuencia desconocida -> se asume trimestral (respaldo
    defensivo; no debería ocurrir, frecuencia_evaluacion es un ENUM en BD)."""
    return MIN_PERIODOS_POR_FRECUENCIA.get(frecuencia, MIN_PERIODOS_POR_FRECUENCIA[FRECUENCIA_DEFECTO])


def orden_cronologico(anio, numero_periodo, periodos_por_anio):
    """Posición cronológica de un período, SIN asumir una cadencia fija:
    año + fracción del año que representa (numero_periodo-1)/periodos_por_anio.
    Es un número real MONÓTONO CRECIENTE en el tiempo, usado SOLO para
    ordenar (nunca como magnitud: la regresión de tendencia usa posiciones
    de índice 0..n-1, ver features.py) — así que basta con que el ORDEN
    relativo sea correcto, no hace falta que el valor tenga significado
    aritmético propio.

    Acepta tanto escalares como pandas.Series/numpy arrays (los operadores
    aritméticos de Python ya vectorizan sobre Series) — así sirve igual para
    ordenar un DataFrame completo (ver db.py::historico_evaluaciones) que
    para un test unitario con valores sueltos.

    Robusto a frecuencia MIXTA entre años (permitida por el sistema: la
    empresa puede cambiar de frecuencia de un año a otro): cada período trae
    su PROPIO periodos_por_anio, snapshoteado en config_periodo al crearse
    (ver schema.sql) — nunca se asume la frecuencia de ningún otro año, cada
    período se ubica proporcionalmente DENTRO de su propio año.
    """
    return anio + (numero_periodo - 1) / periodos_por_anio


def etiqueta_periodo(anio, numero_periodo, frecuencia: str) -> str:
    """Etiqueta legible del período: '2026-Q3' (trimestral), '2026-M07'
    (mensual, con cero a la izquierda), '2026-S1' (semestral), '2026'
    (anual: un solo período/año, nada útil que subdividir). Mismo esquema
    que backend/src/utils/periodo.util.js::etiquetaPeriodo — se mantienen
    ambos en paridad a propósito, es la misma etiqueta en todo el producto."""
    anio = int(anio)
    numero_periodo = int(numero_periodo)
    if frecuencia == "anual":
        return str(anio)
    prefijo = PREFIJO_ETIQUETA.get(frecuencia, "P")
    numero = f"{numero_periodo:02d}" if frecuencia == "mensual" else str(numero_periodo)
    return f"{anio}-{prefijo}{numero}"
