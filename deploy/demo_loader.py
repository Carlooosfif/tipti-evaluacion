"""Carga aditiva del perfil demo. SQL de inserción compatible con demo.json.
No importa seed.py ni incluye funciones de limpieza.
"""
import json


def load(cur, demo, bootstrap_accounts):
    for table in ('formatos', 'config_periodo', 'evaluaciones', 'catalogo_intervenciones'):
        cur.execute(f'SELECT count(*) FROM {table}')
        if cur.fetchone()[0]:
            raise ValueError('Demo requiere dominio vacío; se conservan los datos existentes')
    cur.execute('SELECT cedula,correo,rol FROM colaboradores ORDER BY cedula')
    expected = sorted((a[0], a[2], a[3]) for a in bootstrap_accounts)
    if cur.fetchall() != expected:
        raise ValueError('Ejecutar bootstrap primero; demo solo admite sus dos cuentas')
    cur.execute('SELECT dominios_correo FROM config_empresa')
    allowed = cur.fetchone()[0]
    # Las cuentas de sistema de demo.json se sustituyen por las de bootstrap.
    for person in demo['colaboradores']:
        email = person['correo'].lower()
        if email not in allowed and email.split('@')[1] not in allowed:
            allowed.append(email)  # correo exacto; nunca abrir dominios genéricos
    e = demo['empresa']
    cur.execute('''UPDATE config_empresa SET nombre_empresa=%s,nombre_sistema=%s,
                   color_primario=%s,logo_texto=%s,frecuencia_evaluacion=%s,
                   dias_activacion_periodo=%s,dominios_correo=%s,actualizado_por='demo-manual' ''',
                (e['nombre_empresa'],e['nombre_sistema'],e['color_primario'],e['logo_texto'],
                 e['frecuencia_evaluacion'],e['dias_activacion_periodo'],allowed))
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
            # Como seed.py (fases del período): nace en_progreso y toma su estado
            # y la confirmación DESPUÉS de los detalles; con los objetivos
            # confirmados, la base rechaza insertarlos.
            cur.execute("""UPDATE evaluaciones
                SET estado = %s::estado_evaluacion,
                    objetivos_confirmados_en = %s, objetivos_confirmados_por = %s
                WHERE id = %s""",
                (ev["estado"], ev["objetivos_confirmados_en"], ev["objetivos_confirmados_por"], eid))


    cur.execute("INSERT INTO bitacora(usuario,accion,detalle) VALUES ('demo-manual','demo_cargada',%s)",
                (json.dumps({'version': demo['version'], 'evaluaciones': evaluaciones}),))
    print(f'Demo insertada: {evaluaciones} evaluaciones; cuentas bootstrap conservadas')