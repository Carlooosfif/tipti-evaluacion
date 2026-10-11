#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Seed BASE del Sistema de Evaluación de Desempeño (Fase 3 — producto configurable)
============================================================================
Deja la base con lo MÍNIMO para entrar: configuración de empresa, un
SUPERADMINISTRADOR y un ADMINISTRADOR. NADA más — ni formatos, ni
colaboradores evaluados, ni períodos, ni evaluaciones:

  - Configuración de empresa (Fase 1 de generalización del producto): se
    siembra con los valores de Tipti (Tipti S.A., "Evaluación de Desempeño",
    #F26A21, tipti.market, frecuencia 'trimestral') como EJEMPLO de
    configuración por defecto — el superadministrador puede cambiarlos todos.
  - 1 cuenta 'superadministrador' (superadmin@tipti.market): Sistemas.
    Configura la instalación: marca, dominios de acceso y cuentas de
    administrador. No opera el proceso de evaluación. Es la ÚNICA vía para
    crear un superadministrador: la API no lo permite.
  - 1 cuenta 'administrador' (admin.do@tipti.market): RRHH. Opera el ciclo de
    evaluación: formatos, períodos, evaluadores, asignaciones, auditoría.
    Los demás administradores los crea el superadministrador desde la API.
  Ambas se siembran como filas 'manual' de la tabla `colaboradores` (cédula
  sintética, sin formato_codigo: no son colaboradores evaluados) — mismo
  mecanismo que ya usan los usuarios creados a mano desde la gestión de
  usuarios, para que la sincronización (RF-03) nunca las toque.

  Sin formatos que crear, no hay colaboradores evaluados que sembrar (la FK
  colaboradores.formato_codigo -> formatos(codigo) no tendría a qué apuntar),
  ni catálogos de competencias, ni períodos, ni evaluaciones.

  Para ver el sistema funcionando de punta a punta (formatos, colaboradores,
  evaluadores y evaluaciones históricas de ejemplo — el caso Tipti completo),
  usa el botón "Generar datos de muestra" en el panel del administrador
  (POST /api/datos-muestra/generar, ver backend/src/services/datosMuestra.service.js).
  Todo lo que ese botón crea queda marcado es_muestra=TRUE.

Uso:  python3 seed.py   (lee DATABASE_URL o usa el socket local por defecto)
"""

import os

import psycopg2

DSN = os.environ.get("DATABASE_URL", "dbname=tipti_eval")


def main():
    conn = psycopg2.connect(DSN)
    conn.autocommit = False
    cur = conn.cursor()

    # -- Limpieza idempotente (orden inverso de dependencias; bitácora vía TRUNCATE
    #   no está permitida por triggers de fila, así que se desactivan temporalmente
    #   SOLO en el seed de desarrollo (el rol postgres es superusuario).
    cur.execute("ALTER TABLE bitacora DISABLE TRIGGER trg_bitacora_no_delete;")
    for t in ["clasificaciones_tendencia", "modelo_versiones", "historial_reasignacion",
              "bitacora", "detalle_competencias",
              "detalle_objetivos", "evaluaciones", "config_periodo", "colaboradores",
              "intervencion_competencias", "catalogo_intervenciones",
              "catalogo_competencia_items",
              "catalogo_competencias", "escalas_cumplimiento", "formato_periodo_secciones",
              "formatos", "config_empresa"]:
        cur.execute(f"DELETE FROM {t};")
    cur.execute("ALTER TABLE bitacora ENABLE TRIGGER trg_bitacora_no_delete;")

    # -- 0. Configuración de empresa ---------------------------------------------
    # Tipti es el primer cliente, no algo fijo en el código: se siembra como
    # EJEMPLO de configuración por defecto (el superadmin la puede cambiar toda).
    cur.execute("""INSERT INTO config_empresa
        (nombre_empresa, nombre_sistema, color_primario, dominios_correo, logo_texto,
         frecuencia_evaluacion)
        VALUES (%s,%s,%s,%s,%s,%s)""",
        # psycopg2 adapta la lista de Python a un TEXT[] de PostgreSQL.
        ("Tipti S.A.", "Evaluación de Desempeño", "#F26A21", ["tipti.market"], "tipti", "trimestral"))

    # -- 1. Cuentas mínimas para entrar -------------------------------------------
    # Ninguna de las dos es un colaborador evaluado: origen='manual' (fuera de
    # la réplica corporativa, la sincronización RF-03 nunca las toca) y sin
    # formato_codigo (no aplica: no se evalúan a sí mismas).
    cur.execute("""INSERT INTO colaboradores
        (cedula, nombre_completo, correo, cargo, area, rol, activo_app, origen, sincronizado_en)
        VALUES (%s,%s,%s,%s,%s,%s,TRUE,'manual',now())""",
        ("MADMIN0001", "María José L. (Admin DO)", "admin.do@tipti.market",
         "Administradora Desarrollo Organizacional", "Human Resources", "administrador"))

    cur.execute("""INSERT INTO colaboradores
        (cedula, nombre_completo, correo, cargo, rol, activo_app, origen, sincronizado_en)
        VALUES (%s,%s,%s,%s,%s,TRUE,'manual',now())""",
        ("M000000000", "Super Administrador (Tipti — dueño del producto)",
         "superadmin@tipti.market", "Dueño del producto", "superadministrador"))

    conn.commit()

    # -- 2. Resumen de verificación ---------------------------------------------
    print("=" * 64)
    print("SEED BASE COMPLETADO — resumen de verificación")
    print("=" * 64)
    for q, label in [
        ("SELECT correo, rol FROM colaboradores ORDER BY rol", "Cuentas sembradas"),
        ("SELECT COUNT(*) FROM formatos", "Formatos (debe ser 0: los crea el admin)"),
        ("SELECT COUNT(*) FROM config_periodo", "Períodos (debe ser 0: base limpia)"),
        ("SELECT COUNT(*) FROM evaluaciones", "Evaluaciones (debe ser 0: base limpia)"),
    ]:
        cur.execute(q)
        rows = cur.fetchall()
        print(f"\n{label}:")
        for r in rows:
            print("  ", r)
    print("\nPara crear formatos y ver el sistema con datos, entra como administrador y usa"
          " el panel de Administración; o usa el botón \"Generar datos de muestra\" para"
          " cargar el caso Tipti completo (formatos, colaboradores y evaluaciones de ejemplo).")

    cur.close()
    conn.close()


if __name__ == "__main__":
    main()
