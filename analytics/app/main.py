# -*- coding: utf-8 -*-
"""
app/main.py — Microservicio analítico de desempeño (FastAPI)
=============================================================
API interna consumida EXCLUSIVAMENTE por el backend principal (el frontend
nunca habla directo con este servicio). Autenticación entre servicios por
token compartido en cabecera X-Service-Token.
"""
import os
import re
from fastapi import FastAPI, HTTPException, Header, Depends, Query
from pydantic import BaseModel

from . import busqueda_cursos, db, metas, modelo, periodo, recomendador, semantica
from .serie import preparar_detalle, serie_cambio

SERVICE_TOKEN = os.environ.get("SERVICE_TOKEN", "dev-service-token")

app = FastAPI(title="Tipti — Microservicio analítico de desempeño",
              version="1.0.0")


def autenticar(x_service_token: str = Header(default="")):
    if x_service_token != SERVICE_TOKEN:
        raise HTTPException(401, "Token de servicio inválido")


@app.get("/salud")
def salud():
    return {"ok": True, "servicio": "analytics"}


@app.post("/entrenar", dependencies=[Depends(autenticar)])
def entrenar():
    try:
        return modelo.entrenar()
    except ValueError as e:
        raise HTTPException(422, str(e))


@app.post("/clasificar", dependencies=[Depends(autenticar)])
def clasificar():
    # 2026-12-09: sin botón de reentrenamiento. Antes de analizar, el modelo se
    # reentrena solo si cambiaron los datos objetivos (nunca con correcciones).
    try:
        reentreno = modelo.reentrenar_si_cambio()
    except ValueError as e:
        reentreno = {"reentrenado": False, "motivo": str(e)}
    try:
        return {**recomendador.ejecutar_analisis(), "reentrenamiento": reentreno}
    except ValueError as e:
        raise HTTPException(409, str(e))


@app.get("/modelo", dependencies=[Depends(autenticar)])
def modelo_activo():
    """Versión ACTIVA del clasificador, para que el Dashboard diga con qué
    modelo se clasificó: su métrica real y, si se preentrenó con datos
    sintéticos (app/preentreno.py), la nota que lo advierte. None si no hay."""
    filas = db.ejecutar("""
        SELECT id, entrenado_en, n_registros, origen,
               (metricas->>'accuracy')::float AS accuracy,
               (metricas->>'f1_macro')::float AS f1_macro,
               metricas->>'datos_entrenamiento' AS datos_entrenamiento,
               metricas->>'nota' AS nota
          FROM modelo_versiones WHERE activo""", fetch=True)
    return filas[0] if filas else None


@app.get("/tendencias", dependencies=[Depends(autenticar)])
def tendencias(atencion: str | None = None):
    if atencion not in (None, 'monitoreo', 'sin_alerta', 'atencion_prioritaria'):
        raise HTTPException(422, 'Filtro de atención inválido')
    filtro = "AND ct.atencion = %s::nivel_atencion" if atencion else ""
    filas = db.ejecutar(f"""
        SELECT ct.cedula, c.nombre_completo, c.area, c.nivel,
               ct.hasta_periodo, ct.etiqueta_modelo::text, ct.etiqueta_corregida::text,
               COALESCE(ct.etiqueta_corregida, ct.etiqueta_modelo)::text AS etiqueta_vigente,
               ct.probabilidad::float, ct.atencion::text, ct.razon_atencion,
               ct.features
          FROM clasificaciones_tendencia ct
          JOIN colaboradores c ON c.cedula = ct.cedula
         -- A04/CH-02: solo la clasificación VIGENTE (a lo sumo una por
         -- persona, índice único parcial), publicada por la última corrida.
         WHERE ct.vigente AND c.activo_app {filtro}
         ORDER BY ct.atencion, ct.probabilidad DESC""",
        (atencion,) if atencion else None, fetch=True)
    return filas


@app.get("/tendencias/{cedula}", dependencies=[Depends(autenticar)])
def tendencia_detalle(cedula: str):
    filas = db.ejecutar("""
        SELECT ct.*, ct.etiqueta_modelo::text AS etiqueta_modelo,
               ct.etiqueta_corregida::text AS etiqueta_corregida,
               ct.atencion::text AS atencion
          FROM clasificaciones_tendencia ct WHERE ct.cedula = %s
         ORDER BY ct.generado_en DESC LIMIT 1""", (cedula,), fetch=True)
    if not filas:
        raise HTTPException(404, "Sin clasificación para este colaborador")
    # La serie une las evaluaciones 'lista' y el historial importado
    # (2026-11-09), y la ordena app/serie.py con el periodos_por_anio de CADA
    # punto. Antes se ordenaba con ORDER BY anio, numero_periodo, que falla con
    # dos frecuencias en un mismo año (2024-M03 quedaba después de 2024-Q2).
    # `corregida_tras_cierre` y `puntaje_al_cierre` (H8) e `importado` acompañan
    # a cada punto: quien mire la serie debe ver en el propio punto que el dato
    # se editó tras el cierre o que no lo generó el sistema.
    # `serie_cambio`: la clasificación guardada se calculó con otra serie (se
    # cargó o se borró un lote después); hay que reclasificar.
    filas_serie = db.ejecutar("""
        SELECT e.anio, e.numero_periodo, p.frecuencia::text AS frecuencia, p.periodos_por_anio,
               e.puntaje_final::float AS puntaje_final,
               e.corregida_tras_cierre, e.puntaje_al_cierre::float AS puntaje_al_cierre,
               FALSE AS importado
          FROM evaluaciones e JOIN config_periodo p ON p.id = e.periodo_id
         WHERE e.cedula=%s AND e.estado='lista'
        UNION ALL
        SELECT h.anio, h.numero_periodo, h.frecuencia::text, h.periodos_por_anio,
               h.puntaje_final::float, FALSE, NULL::float, TRUE
          FROM historial_importado h
         WHERE h.cedula=%s""", (cedula, cedula), fetch=True)
    serie, importados = preparar_detalle(filas_serie)
    return {**filas[0], "serie": serie,
            "corregidas_tras_cierre": sum(1 for f in serie if f["corregida_tras_cierre"]),
            "periodos_importados": importados,
            "serie_cambio": serie_cambio(filas[0].get("features") or {}, serie)}


@app.get("/pdi/{cedula}", dependencies=[Depends(autenticar)])
def pdi(cedula: str, k: str = Query(default='3', pattern=r'^(?:[1-9]|10)$')):
    # A07: texto exacto 1..10. Con `int`, Pydantic aceptaba '3.0' como 3
    # (reinterpretar un decimal es lo que el plan prohíbe).
    plan = recomendador.plan_para(cedula, int(k))
    if plan is None:
        raise HTTPException(404,
            "El colaborador no tiene período cerrado con competencias")
    return plan


class Cursos(BaseModel):
    cursos: list[dict]


@app.post('/catalogo/embeddings', dependencies=[Depends(autenticar)])
def embeddings(c: Cursos):
    if not c.cursos or len(c.cursos) > 5000:
        raise HTTPException(422, 'Catálogo vacío o demasiado grande')
    return semantica.preparar(c.cursos)


class ObjetivoMeta(BaseModel):
    orden: int
    objetivo: str
    meta: float | None = None


class PedidoMetas(BaseModel):
    cedula: str
    objetivos: list[ObjetivoMeta]
    # R-09: si viene, solo se usa el historial de las evaluaciones de ese
    # evaluador (no ve resultados de evaluaciones ajenas). Null = administrador.
    evaluador: str | None = None


@app.post('/sugerencia-meta', dependencies=[Depends(autenticar)])
def sugerencia_meta(p: PedidoMetas):
    """Mejora C: metas sugeridas por objetivo según el histórico de la persona.
    Solo lee; nunca cambia una meta."""
    if len(p.objetivos) > 50 or not p.cedula or len(p.cedula) > 15 or len(p.evaluador or '') > 15:
        raise HTTPException(422, 'Pedido de sugerencias inválido')
    return {"sugerencias": metas.sugerencias([o.model_dump() for o in p.objetivos],
                                             db.historial_objetivos(p.cedula, p.evaluador))}


@app.get('/cursos/persona/{cedula}', dependencies=[Depends(autenticar)])
def cursos_persona(cedula: str, refrescar: bool = False, cursos: bool = True):
    """Ficha de competencias y cursos de una persona para RRHH (2026-12-10):
    todas sus competencias, cuáles reforzar según brecha y tendencia, cursos
    internos primero y luego Coursera y Udemy. `refrescar` = «Buscar de nuevo»."""
    if not re.fullmatch(r'[0-9A-Za-z-]{1,15}', cedula):
        raise HTTPException(422, 'Cédula inválida')
    return {'cedula': cedula, **busqueda_cursos.cursos_para_persona(
        recomendador.perfil_competencias(cedula), recomendador.situacion_persona(cedula),
        catalogo=recomendador.catalogo_semantico() if cursos else (), refrescar=refrescar, con_cursos=cursos)}

