# -*- coding: utf-8 -*-
"""
app/preentreno.py — Modelo PREENTRENADO para la base de demo (seed 'demo')
===========================================================================
La base de demo tiene 7 empleados evaluados, y entrenar exige >= 100
registros etiquetados (regla RF-08, modelo.entrenar). En vez de bajar ese
umbral, el seed entrena una vez con una COHORTE SINTÉTICA determinista
(~150 personas con trayectorias variadas) que NUNCA se inserta en la base:
solo existe en memoria durante el entrenamiento.

  - Mismas features, mismo weak labeling y mismo entrenamiento, validación y
    registro que modelo.entrenar (modelo.entrenar_con): nada se duplica.
  - La versión queda registrada con origen 'sintetico_preentrenado' y una
    nota en sus métricas; el Dashboard la muestra. La métrica es la real de
    la validación cruzada sobre la cohorte sintética, no una cifra puesta a
    mano.
  - Después clasifica a los colaboradores REALES de la base (los 7
    empleados) con modelo.clasificar_todos.

Un reentrenamiento desde el Dashboard sobre la base de demo falla con el
mensaje de RF-08 (7 < 100) ANTES de tocar nada, así que este modelo sigue
activo hasta que haya datos reales suficientes.

Uso:  python -m app.preentreno   (lo invoca db/seed/seed.py, perfil 'demo')
"""
import numpy as np
import pandas as pd

from . import modelo, periodo
from .features import features_por_colaborador, etiquetas_debiles

SEMILLA = 2026
N_PERSONAS = 150
N_PERIODOS = 5
NIVELES = ["Operativo", "Administrativo", "Analista", "Supervisor", "Leader", "Director"]
TRAYECTORIAS = ["mejora_sostenida", "estable", "declive", "volatil"]

NOTA = ("Preentrenado con una cohorte SINTÉTICA determinista de "
        f"{N_PERSONAS} personas (semilla {SEMILLA}) que no está en la base: "
        "sirve para la demostración, no describe a personas reales. "
        "Reentrena cuando haya al menos 100 colaboradores con historia real.")


def cohorte_sintetica(n=N_PERSONAS, semilla=SEMILLA):
    """Histórico sintético con las columnas de db.historico_evaluaciones()
    que usan las features (cedula, nivel, orden_periodo, puntaje_final).
    Determinista: misma semilla, mismos datos."""
    rng = np.random.default_rng(semilla)
    filas = []
    for i in range(n):
        trayectoria = TRAYECTORIAS[i % len(TRAYECTORIAS)]
        nivel = NIVELES[i % len(NIVELES)]
        base = rng.uniform(2.6, 4.2)
        paso = rng.uniform(0.18, 0.45)
        amplitud = rng.uniform(0.5, 1.0)
        signo = 1 if rng.random() < 0.5 else -1
        for t in range(N_PERIODOS):
            if trayectoria == "mejora_sostenida":
                v = base - 2 * paso + t * paso + rng.normal(0, 0.06)
            elif trayectoria == "declive":
                v = base + 2 * paso - t * paso + rng.normal(0, 0.06)
            elif trayectoria == "volatil":
                v = base + signo * amplitud * (1 if t % 2 == 0 else -1) + rng.normal(0, 0.12)
            else:
                v = base + rng.normal(0, 0.10)
            filas.append({"cedula": f"SINT{i:04d}", "nivel": nivel,
                          # Orden cronológico trimestral (anio + (n-1)/4), como
                          # periodo.orden_cronologico; solo importa el orden.
                          "orden_periodo": 2025.5 + t / 4,
                          "puntaje_final": round(float(np.clip(v, 0, 5)), 2)})
    return pd.DataFrame(filas)


def cumplimiento_sintetico(hist, semilla=SEMILLA):
    """Mejora B: cumplimiento de metas sintético, coherente con el puntaje de
    cada período (quien rinde más cumple más) y con ruido. Determinista."""
    rng = np.random.default_rng(semilla + 1)
    c = hist[["cedula", "orden_periodo"]].copy()
    c["cumplimiento"] = np.clip(0.35 + 0.17 * hist["puntaje_final"].to_numpy()
                                + rng.normal(0, 0.05, len(hist)), 0, 2).round(4)
    return c


def preentrenar():
    hist = cohorte_sintetica()
    X = features_por_colaborador(hist, periodo.min_periodos("trimestral"), cumplimiento_sintetico(hist))
    y = etiquetas_debiles(X)
    r = modelo.entrenar_con(X, y, origen="sintetico_preentrenado", metricas_extra={
        "datos_entrenamiento": "sinteticos",
        "nota": NOTA,
        "cohorte_sintetica": {"personas": N_PERSONAS, "periodos": N_PERIODOS, "semilla": SEMILLA,
                              "distribucion_etiquetas": {k: int(v) for k, v in y.value_counts().items()}},
    })
    if not r["apto_para_produccion"]:
        raise SystemExit(f"El modelo preentrenado no alcanzó el umbral de RF-08: {r['metricas']['accuracy']}")
    return r


def main():
    r = preentrenar()
    c = modelo.clasificar_todos()
    print(f"Modelo preentrenado v{r['modelo_version_id']}: accuracy {r['metricas']['accuracy']} "
          f"({r['n_registros']} registros sintéticos)")
    print(f"Clasificados {c['clasificados']}: {c['distribucion_tendencia']} · {c['distribucion_atencion']}")
    return r, c


if __name__ == "__main__":
    main()
