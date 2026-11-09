# -*- coding: utf-8 -*-
"""
app/main.py — Microservicio analítico de desempeño (FastAPI)
=============================================================
API interna consumida EXCLUSIVAMENTE por el backend principal (el frontend
nunca habla directo con este servicio). Autenticación entre servicios por
token compartido en cabecera X-Service-Token.
"""
import os
from fastapi import FastAPI, HTTPException, Header, Depends
from pydantic import BaseModel

from . import db, modelo, periodo, recomendador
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
    try:
        return modelo.clasificar_todos()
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
               metricas->>'datos_entrenamiento' AS datos_entrenamiento,
               metricas->>'nota' AS nota
          FROM modelo_versiones WHERE activo""", fetch=True)
    return filas[0] if filas else None


@app.get("/tendencias", dependencies=[Depends(autenticar)])
def tendencias(atencion: str | None = None):
    filtro = "AND ct.atencion = %s::nivel_atencion" if atencion else ""
    filas = db.ejecutar(f"""
        SELECT ct.cedula, c.nombre_completo, c.area, c.nivel,
               ct.hasta_periodo, ct.etiqueta_modelo::text, ct.etiqueta_corregida::text,
               COALESCE(ct.etiqueta_corregida, ct.etiqueta_modelo)::text AS etiqueta_vigente,
               ct.probabilidad::float, ct.atencion::text, ct.razon_atencion,
               ct.features
          FROM clasificaciones_tendencia ct
          JOIN colaboradores c ON c.cedula = ct.cedula
         WHERE c.activo_app {filtro}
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
def pdi(cedula: str, k: int = 3):
    plan = recomendador.plan_para(cedula, k)
    if plan is None:
        raise HTTPException(404,
            "El colaborador no tiene período cerrado con competencias")
    return plan


class Correccion(BaseModel):
    cedula: str
    hasta_periodo: str
    etiqueta: str
    usuario: str


@app.post("/correccion", dependencies=[Depends(autenticar)])
def corregir(c: Correccion):
    """Human-in-the-loop: la administradora corrige la clasificación del
    modelo; la corrección se vuelve ground truth del próximo reentrenamiento."""
    if c.etiqueta not in modelo.ETIQUETAS:
        raise HTTPException(422, f"Etiqueta inválida; use una de {modelo.ETIQUETAS}")
    filas = db.ejecutar("""
        UPDATE clasificaciones_tendencia
           SET etiqueta_corregida = %s::etiqueta_tendencia,
               corregido_por = %s, corregido_en = now()
         WHERE cedula = %s AND hasta_periodo = %s
        RETURNING id""",
        (c.etiqueta, c.usuario, c.cedula, c.hasta_periodo), fetch=True)
    if not filas:
        raise HTTPException(404, "No existe clasificación para ese colaborador/período")
    return {"ok": True, "id": filas[0]["id"], "correccion": c.model_dump()}
