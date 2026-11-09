#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Seed del Sistema de Evaluación de Desempeño — SOLO desarrollo y pruebas
=======================================================================
Empieza BORRANDO todas las tablas (desactiva un momento el trigger
append-only de la bitácora para poder vaciarla) y siembra según el perfil
de SEED_PERFIL, que es obligatorio:

  demo  (docker-compose.yml, perfil dev) — BASE DE PRUEBAS MÍNIMA.
        Inserta db/seed/demo.json TAL CUAL: lo genera
        backend/scripts/seed-demo.js (npm run seed:demo) con el motor de
        cálculo real; aquí no se calcula nada. Contiene:
          - empresa (marca de Tipti, frecuencia trimestral,
            dias_activacion_periodo = 60 como configuración de DEMO);
          - superadministrador carlos.ochoa@tipti-evaluacion.com y
            administrador admin@tipti-evaluacion.com (filas 'manual');
          - los 4 formatos con su matriz, competencias y escala, y el
            catálogo de intervenciones del PDI;
          - el evaluador y 7 empleados (origen 'csv', como si se hubieran
            cargado con db/seed/demo-colaboradores.csv);
          - 5 períodos trimestrales CERRADOS (2025-Q3 a 2026-Q3) con las 35
            evaluaciones 'lista' y su sello de cierre. Sin período activo.
        Después entrena el modelo PREENTRENADO con una cohorte sintética que
        no se inserta en la base (analytics/app/preentreno.py) y clasifica a
        los 7 empleados.
        Plan: docs/revisiones/2026-10-29-seed-plan.md.

  e2e   (docker-compose.e2e.yml) — la base de siempre de la e2e de RBAC:
        empresa de Tipti (tipti.market), superadmin@tipti.market y
        admin.do@tipti.market. La e2e genera el resto con «Generar datos de
        muestra» (habilitado solo en esa pila).

DEV_ADMIN_CORREO (en .env, fuera de git; opcional, ambos perfiles): crea esa
cuenta como ADMINISTRADOR (cédula sintética MDEV00001). En 'demo' se permite
ese CORREO EXACTO, no su dominio entero (D1): un Gmail entra sin abrir
gmail.com. En 'e2e' se conserva el comportamiento anterior (su dominio).

Uso:  SEED_PERFIL=demo python3 seed.py   (lee DATABASE_URL)
"""

import json
import os
import sys

import psycopg2

DSN = os.environ.get("DATABASE_URL", "dbname=tipti_eval")
PERFIL = (os.environ.get("SEED_PERFIL") or "").strip().lower()
DEMO_JSON = os.path.join(os.path.dirname(os.path.abspath(__file__)), "demo.json")

# historial_importado e historial_lotes (2026-11-09) van antes que colaboradores:
# sin ellas, resembrar una base a la que se le cargó historial fallaría por la FK.
TABLAS = ["clasificaciones_tendencia", "modelo_versiones", "historial_reasignacion",
          "historial_importado", "historial_lotes",
          "bitacora", "notificaciones_outbox", "codigos_acceso", "detalle_competencias",
          "detalle_objetivos", "evaluaciones", "config_periodo", "colaboradores",
          "intervencion_competencias", "catalogo_intervenciones",
          "catalogo_competencia_items",
          "catalogo_competencias", "escalas_cumplimiento", "formato_periodo_secciones",
          "formatos", "config_empresa"]


def limpiar(cur):
    cur.execute("ALTER TABLE bitacora DISABLE TRIGGER trg_bitacora_no_delete;")
    cur.execute("ALTER TABLE detalle_objetivos DISABLE TRIGGER trg_detalle_objetivos_bloqueo;")
    # El historial importado solo se borra por el camino auditado (lote completo
    # con su evento de bitácora): el seed lo vacía entero, como a la bitácora.
    cur.execute("ALTER TABLE historial_importado DISABLE TRIGGER trg_historial_fila_borrada_con_lote;")
    cur.execute("ALTER TABLE historial_lotes DISABLE TRIGGER trg_historial_lote_borrado_auditado;")
    for t in TABLAS:
        cur.execute(f"DELETE FROM {t};")
    cur.execute("ALTER TABLE bitacora ENABLE TRIGGER trg_bitacora_no_delete;")
    cur.execute("ALTER TABLE detalle_objetivos ENABLE TRIGGER trg_detalle_objetivos_bloqueo;")
    cur.execute("ALTER TABLE historial_importado ENABLE TRIGGER trg_historial_fila_borrada_con_lote;")
    cur.execute("ALTER TABLE historial_lotes ENABLE TRIGGER trg_historial_lote_borrado_auditado;")


def dev_admin():
    correo = (os.environ.get("DEV_ADMIN_CORREO") or "").strip().lower()
    if correo and (correo.count("@") != 1 or not correo.split("@")[1]):
        raise SystemExit(f"DEV_ADMIN_CORREO no es un correo válido: {correo!r}")
    return correo


def cuenta_manual(cur, cedula, nombre, correo, cargo, rol, area=None):
    cur.execute("""INSERT INTO colaboradores
        (cedula, nombre_completo, correo, cargo, area, rol, activo_app, origen, sincronizado_en)
        VALUES (%s,%s,%s,%s,%s,%s,TRUE,'manual',now())""",
        (cedula, nombre, correo, cargo, area, rol))


# ---------------------------------------------------------------------------
# Perfil 'e2e': la base de siempre (sin cambios respecto al seed anterior).
# ---------------------------------------------------------------------------
def sembrar_e2e(cur):
    cur.execute("""INSERT INTO config_empresa
        (nombre_empresa, nombre_sistema, color_primario, dominios_correo, logo_texto,
         frecuencia_evaluacion)
        VALUES (%s,%s,%s,%s,%s,%s)""",
        ("Tipti S.A.", "Evaluación de Desempeño", "#F26A21", ["tipti.market"], "tipti", "trimestral"))
    cuenta_manual(cur, "MADMIN0001", "María José L. (Admin DO)", "admin.do@tipti.market",
                  "Administradora Desarrollo Organizacional", "administrador", "Human Resources")
    cuenta_manual(cur, "M000000000", "Super Administrador (Tipti — dueño del producto)",
                  "superadmin@tipti.market", "Dueño del producto", "superadministrador")
    correo = dev_admin()
    if correo:
        dominio = correo.split("@")[1]
        cuenta_manual(cur, "MDEV00001", "Administrador de desarrollo (cuenta personal)",
                      correo, "Pruebas de login con Google", "administrador")
        cur.execute("""UPDATE config_empresa
            SET dominios_correo = array_append(dominios_correo, %s)
            WHERE NOT (%s = ANY(dominios_correo))""", (dominio, dominio))


# ---------------------------------------------------------------------------
# Perfil 'demo': base de pruebas mínima, desde demo.json.
# ---------------------------------------------------------------------------
def sembrar_demo(cur, demo):
    e = demo["empresa"]
    dominios = list(e["dominios_correo"])
    correo_dev = dev_admin()
    if correo_dev and correo_dev not in dominios:
        dominios.append(correo_dev)   # correo EXACTO (D1), no su dominio
    cur.execute("""INSERT INTO config_empresa
        (nombre_empresa, nombre_sistema, color_primario, dominios_correo, logo_texto,
         frecuencia_evaluacion, dias_activacion_periodo, actualizado_por)
        VALUES (%s,%s,%s,%s,%s,%s,%s,'seed')""",
        (e["nombre_empresa"], e["nombre_sistema"], e["color_primario"], dominios,
         e["logo_texto"], e["frecuencia_evaluacion"], e["dias_activacion_periodo"]))

    for c in demo["cuentas"]:
        cuenta_manual(cur, c["cedula"], c["nombre_completo"], c["correo"], c["cargo"], c["rol"], c["area"])
    if correo_dev:
        cuenta_manual(cur, "MDEV00001", "Administrador de desarrollo (cuenta personal)",
                      correo_dev, "Pruebas de login con Google", "administrador")

    for f in demo["formatos"]:
        cur.execute("""INSERT INTO formatos (codigo, nombre, niveles) VALUES (%s,%s,%s) RETURNING id""",
                    (f["codigo"], f["nombre"], f["niveles"]))
        fid = cur.fetchone()[0]
        for s in demo["escala"]:
            cur.execute("""INSERT INTO escalas_cumplimiento
                (formato_id, orden, descripcion, pct_pago_variable, puntaje) VALUES (%s,%s,%s,%s,%s)""",
                (fid, s["orden"], s["descripcion"], s["pct_pago_variable"], s["puntaje"]))
        for m in f["matriz"]:
            cur.execute("""INSERT INTO formato_periodo_secciones
                (formato_id, numero_periodo, seccion, aplica, peso, modificado_por)
                VALUES (%s,%s,%s,%s,%s,'seed')""",
                (fid, m["numero_periodo"], m["seccion"], m["aplica"], m["peso"]))
        for orden, c in enumerate(f["competencias"], start=1):
            cur.execute("""INSERT INTO catalogo_competencias (formato_id, orden, competencia)
                VALUES (%s,%s,%s) RETURNING id""", (fid, orden, c["competencia"]))
            cid = cur.fetchone()[0]
            for orden_item, descripcion in enumerate(c["items"], start=1):
                cur.execute("""INSERT INTO catalogo_competencia_items (competencia_id, orden, descripcion)
                    VALUES (%s,%s,%s)""", (cid, orden_item, descripcion))

    for i in demo["intervenciones"]:
        cur.execute("""INSERT INTO catalogo_intervenciones (codigo, nombre, tipo)
            VALUES (%s,%s,%s) RETURNING id""", (i["codigo"], i["nombre"], i["tipo"]))
        iid = cur.fetchone()[0]
        for comp in i["competencias"]:
            cur.execute("INSERT INTO intervencion_competencias VALUES (%s,%s)", (iid, comp))

    # Origen 'csv': es lo que serían si se hubieran cargado con
    # demo-colaboradores.csv, y por eso cargar ese archivo sobre esta base da
    # «sin cambios» (una fila 'manual' se rechazaría como cuenta creada a mano).
    for c in demo["colaboradores"]:
        cur.execute("""INSERT INTO colaboradores
            (cedula, nombre_completo, correo, cargo, area, nivel, region, ciudad, fecha_ingreso,
             formato_codigo, correo_evaluador, jefe_reporte, rol, no_sujeto_evaluacion, activo_app, origen, sincronizado_en)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::rol_acceso,%s,TRUE,'csv',now())""",
            (c["cedula"], c["nombre_completo"], c["correo"], c["cargo"], c["area"], c["nivel"],
             c["region"], c["ciudad"], c["fecha_ingreso"], c["formato_codigo"],
             c["correo_evaluador"], c["jefe_reporte"], c["rol"], c.get("no_sujeto_evaluacion", False)))

    evaluaciones = 0
    for p in demo["periodos"]:
        cur.execute("""INSERT INTO config_periodo
            (anio, numero_periodo, frecuencia, periodos_por_anio, fecha_inicio, fecha_fin,
             estado, fase, creado_en, cerrado_en)
            VALUES (%s,%s,%s,%s,%s,%s,'cerrado','evaluacion',%s,%s) RETURNING id""",
            (p["anio"], p["numero_periodo"], p["frecuencia"], p["periodos_por_anio"],
             p["fecha_inicio"], p["fecha_fin"], p["creado_en"], p["cerrado_en"]))
        pid = cur.fetchone()[0]
        for ev in p["evaluaciones"]:
            cur.execute("""INSERT INTO evaluaciones
                (periodo_id, anio, numero_periodo, cedula, nombre_colaborador, correo_colaborador,
                 cargo, area, nivel, formato_codigo,
                 jefe_original, correo_evaluador_original, cedula_evaluador_original,
                 jefe_actual, correo_evaluador_actual, cedula_evaluador_actual,
                 usa_objetivos, usa_competencias, peso_objetivos, peso_competencias,
                 estado, fecha_creacion, fecha_ultima_edicion, editada_por,
                 fecha_lista, marcada_lista_por,
                 puntaje_objetivos, puntaje_competencias, puntaje_final,
                 cerrada_en, puntaje_al_cierre)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,
                        'en_progreso',%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
                (pid, p["anio"], p["numero_periodo"], ev["cedula"], ev["nombre_colaborador"],
                 ev["correo_colaborador"], ev["cargo"], ev["area"], ev["nivel"], ev["formato_codigo"],
                 ev["jefe"], ev["correo_evaluador"], ev["cedula_evaluador"],
                 ev["jefe"], ev["correo_evaluador"], ev["cedula_evaluador"],
                 ev["usa_objetivos"], ev["usa_competencias"], ev["peso_objetivos"], ev["peso_competencias"],
                 ev["fecha_creacion"], ev["fecha_lista"], ev["correo_evaluador"],
                 ev["fecha_lista"], ev["correo_evaluador"],
                 ev["puntaje_objetivos"], ev["puntaje_competencias"], ev["puntaje_final"],
                 ev["cerrada_en"], ev["puntaje_al_cierre"]))
            eid = cur.fetchone()[0]
            evaluaciones += 1
            for o in ev["objetivos"]:
                cur.execute("""INSERT INTO detalle_objetivos
                    (evaluacion_id, orden, objetivo, palanca, cumplimiento_minimo, cumplimiento_meta,
                     cumplimiento_supera, unidad, sentido, peso_objetivo, resultado_alcanzado,
                     puntaje, puntaje_ponderado)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s::sentido_objetivo,%s,%s,%s,%s)""",
                    (eid, o["orden"], o["objetivo"], o["palanca"], o["cumplimiento_minimo"],
                     o["cumplimiento_meta"], o["cumplimiento_supera"], o["unidad"], o["sentido"],
                     o["peso_objetivo"], o["resultado_alcanzado"], o["puntaje"], o["puntaje_ponderado"]))
            for c in ev["competencias"]:
                cur.execute("""INSERT INTO detalle_competencias
                    (evaluacion_id, competencia, orden_item, descripcion, puntaje)
                    VALUES (%s,%s,%s,%s,%s)""",
                    (eid, c["competencia"], c["orden_item"], c["descripcion"], c["puntaje"]))
            # Nace en_progreso y toma su estado DESPUÉS de los detalles: con los
            # objetivos confirmados, la base rechaza insertarlos.
            cur.execute("""UPDATE evaluaciones
                SET estado = %s::estado_evaluacion,
                    objetivos_confirmados_en = %s, objetivos_confirmados_por = %s
                WHERE id = %s""",
                (ev["estado"], ev["objetivos_confirmados_en"], ev["objetivos_confirmados_por"], eid))

    cur.execute("""INSERT INTO bitacora (usuario, accion, detalle) VALUES ('seed','seed_demo',%s)""",
        (json.dumps({"version": demo["version"], "periodos": len(demo["periodos"]),
                     "evaluaciones": evaluaciones, "colaboradores": len(demo["colaboradores"])}),))
    return evaluaciones


def resumen(cur):
    print("=" * 64)
    print(f"SEED '{PERFIL}' COMPLETADO")
    print("=" * 64)
    for q, label in [
        ("SELECT correo, rol FROM colaboradores WHERE rol IS NOT NULL ORDER BY rol, correo", "Cuentas"),
        ("SELECT dominios_correo, dias_activacion_periodo FROM config_empresa", "Dominios y días de activación"),
        ("SELECT COUNT(*) FROM formatos", "Formatos"),
        ("SELECT COUNT(*) FROM colaboradores WHERE rol IS NULL", "Empleados (sin rol)"),
        ("SELECT anio, numero_periodo, estado FROM config_periodo ORDER BY anio, numero_periodo", "Períodos"),
        ("SELECT COUNT(*) FROM evaluaciones", "Evaluaciones"),
    ]:
        cur.execute(q)
        print(f"\n{label}:")
        for r in cur.fetchall():
            print("  ", r)


def main():
    if PERFIL not in ("demo", "e2e"):
        raise SystemExit("SEED_PERFIL debe ser 'demo' (desarrollo) o 'e2e' (pila de pruebas); "
                         f"recibido {PERFIL!r}")
    conn = psycopg2.connect(DSN)
    conn.autocommit = False
    cur = conn.cursor()
    limpiar(cur)
    if PERFIL == "demo":
        with open(DEMO_JSON, encoding="utf-8") as fh:
            sembrar_demo(cur, json.load(fh))
    else:
        sembrar_e2e(cur)
    conn.commit()
    resumen(cur)
    cur.close()
    conn.close()

    if PERFIL == "demo":
        # El modelo preentrenado necesita las evaluaciones YA confirmadas: lo
        # entrena y clasifica el código del microservicio analítico (esta
        # imagen es la suya), con su propio rol de base (analytics_ro).
        sys.path.insert(0, "/app")
        from app import preentreno  # noqa: E402  (la imagen de analytics)
        print()
        preentreno.main()


if __name__ == "__main__":
    main()
