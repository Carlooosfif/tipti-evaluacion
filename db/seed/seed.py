#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Seed sintético del Sistema de Evaluación de Desempeño — Tipti S.A. (Fase 1)
============================================================================
Genera un dataset realista, anonimizado y DETERMINISTA (semilla fija) acorde
al anteproyecto Capstone:

  - 4 formatos con las ponderaciones observadas en los archivos fuente:
      ED-1A2  -> 80% objetivos / 20% competencias  (fórmula del archivo)
      ED-3A4  -> 50% / 50%                          (AVERAGE en el archivo)
      ED-5A6  -> 40% / 40% / 20% comportamientos    (config inicial editable*)
      ED-7A8  -> 40% / 40% / 20% comportamientos    (config inicial editable*)
    (*) Los archivos fuente calculan AVERAGE(obj, comp) y la hoja
        DETALLE_COMPORTAMIENTOS de la base maestra está vacía (estado_diseno
        pendiente). Se habilitan comportamientos con peso inicial 20% como
        demostración del requerimiento de ponderaciones editables por el
        administrador; el peso real lo fija People & Culture desde la UI.
  - 292 colaboradores (191/82/13/6 por formato, distribución del Anexo 1),
    con 1 administradora, 16 evaluadores y 275 usuarios de lectura.
  - 4 trimestres CERRADOS (2025-Q3 a 2026-Q2) con trayectorias de tendencia
    imprimidas (mejora sostenida / estable / declive / volátil) para que el
    modelo Random Forest tenga señal real que aprender.
  - Catálogo de 24 intervenciones de desarrollo etiquetadas por competencia.

Uso:  python3 seed.py   (lee DATABASE_URL o usa el socket local por defecto)
"""

import os
import random
import json
import math
from datetime import date, datetime, timedelta, timezone

import psycopg2
from psycopg2.extras import execute_values, Json

random.seed(42)  # reproducibilidad total: mismas trayectorias en cada corrida

DSN = os.environ.get("DATABASE_URL", "dbname=tipti_eval")

# ---------------------------------------------------------------------------
# 1. Configuración de formatos (metadata que alimenta el motor de cálculo)
# ---------------------------------------------------------------------------
FORMATOS = [
    # codigo, nombre, niveles, secciones: (seccion, aplica_q13, aplica_q24, peso_q13, peso_q24)
    ("ED-1A2", "Evaluación de Desempeño Niveles 1-2", "Operativo, Administrativo", [
        ("objetivos",       True,  True, 100, 80),
        ("competencias",    False, True,   0, 20),
    ]),
    ("ED-3A4", "Evaluación de Desempeño Niveles 3-4", "Asistente, Analista, Supervisor", [
        ("objetivos",       True,  True, 100, 50),
        ("competencias",    False, True,   0, 50),
    ]),
    ("ED-5A6", "Evaluación de Desempeño Niveles 5-6", "Leader, Head, Manager", [
        ("objetivos",       True,  True, 100, 40),
        ("competencias",    False, True,   0, 40),
        ("comportamientos", False, True,   0, 20),
    ]),
    ("ED-7A8", "Evaluación de Desempeño Niveles 7-8", "Senior Manager, Director", [
        ("objetivos",       True,  True, 100, 40),
        ("competencias",    False, True,   0, 40),
        ("comportamientos", False, True,   0, 20),
    ]),
]

# Escala de conversión cumplimiento de KPI -> puntaje 1..5 (rangos parametrizables;
# replica el patrón "meta mínima / objetivo / máxima" de los archivos fuente)
ESCALA = [
    (1, "Por debajo de meta mínima",   0.00, 1.0),
    (2, "Alcanza meta mínima",         0.60, 2.0),
    (3, "Entre mínima y objetivo",     0.80, 3.0),
    (4, "Alcanza meta objetivo",       0.95, 4.0),
    (5, "Alcanza o supera meta máxima",1.10, 5.0),
]

COMPETENCIAS = ["Determinación", "Innovación", "Optimismo",
                "Planificación", "Agilidad", "Integridad"]

# 4 ítems observables por competencia (sintéticos, estructura fiel al formato real)
ITEMS_COMPETENCIA = {
    "Determinación": [
        "Persiste en el logro de sus objetivos pese a los obstáculos.",
        "Asume compromisos y los cumple en los plazos establecidos.",
        "Mantiene el enfoque en resultados bajo presión.",
        "Demuestra iniciativa para resolver problemas sin esperar instrucciones."],
    "Innovación": [
        "Propone mejoras a los procesos de su área.",
        "Adopta nuevas herramientas y métodos de trabajo.",
        "Cuestiona constructivamente la forma habitual de hacer las cosas.",
        "Convierte ideas en acciones concretas."],
    "Optimismo": [
        "Mantiene una actitud constructiva frente a los cambios.",
        "Contagia energía positiva a su equipo de trabajo.",
        "Enfoca los errores como oportunidades de aprendizaje.",
        "Persevera con buena disposición en contextos adversos."],
    "Planificación": [
        "Organiza sus actividades priorizando lo importante.",
        "Anticipa riesgos y prepara alternativas.",
        "Administra eficientemente su tiempo y recursos.",
        "Da seguimiento ordenado a sus pendientes."],
    "Agilidad": [
        "Responde con rapidez a los requerimientos del negocio.",
        "Se adapta con facilidad a prioridades cambiantes.",
        "Simplifica tareas para entregar valor más rápido.",
        "Toma decisiones oportunas con la información disponible."],
    "Integridad": [
        "Es honesto en los vínculos con los demás.",
        "Promueve acciones íntegras entre sus compañeros.",
        "Actúa conforme a su criterio ético aun bajo presión.",
        "Induce a otros a actuar de acuerdo con los valores."],
}

# Comportamientos de liderazgo (ED-5A6 y ED-7A8) — catálogo inicial editable
COMPORTAMIENTOS = [
    ("Liderazgo de equipos", "Desarrolla y motiva a los miembros de su equipo."),
    ("Visión estratégica", "Alinea las decisiones de su área con los objetivos corporativos."),
    ("Gestión del cambio", "Conduce a su equipo a través de transformaciones organizacionales."),
    ("Comunicación efectiva", "Transmite con claridad prioridades y expectativas."),
    ("Toma de decisiones", "Decide con criterio balanceando datos, riesgo y oportunidad."),
    ("Desarrollo de talento", "Identifica y potencia el talento de sus colaboradores."),
]

# Catálogo institucional de intervenciones de desarrollo (recomendador RF-08)
INTERVENCIONES = [
    ("INT-001", "Curso: Gestión del tiempo y prioridades", "curso", ["Planificación", "Agilidad"]),
    ("INT-002", "Curso: Metodologías ágiles para operaciones", "curso", ["Agilidad", "Innovación"]),
    ("INT-003", "Curso: Resolución creativa de problemas", "curso", ["Innovación", "Determinación"]),
    ("INT-004", "Curso: Ética profesional y cumplimiento", "curso", ["Integridad"]),
    ("INT-005", "Curso: Planificación operativa con OKRs", "curso", ["Planificación"]),
    ("INT-006", "Curso: Resiliencia y manejo del estrés", "curso", ["Optimismo", "Determinación"]),
    ("INT-007", "Curso: Herramientas digitales de productividad", "curso", ["Agilidad", "Planificación"]),
    ("INT-008", "Curso: Innovación en servicio al cliente", "curso", ["Innovación", "Optimismo"]),
    ("INT-101", "Mentoría con líder de área senior", "mentoria", ["Determinación", "Planificación"]),
    ("INT-102", "Mentoría en gestión de proyectos", "mentoria", ["Planificación", "Agilidad"]),
    ("INT-103", "Mentoría en cultura y valores Tipti", "mentoria", ["Integridad", "Optimismo"]),
    ("INT-104", "Mentoría inversa en herramientas digitales", "mentoria", ["Innovación", "Agilidad"]),
    ("INT-105", "Coaching de desempeño individual", "mentoria", ["Determinación", "Optimismo"]),
    ("INT-106", "Mentoría en toma de decisiones operativas", "mentoria", ["Agilidad", "Determinación"]),
    ("INT-201", "Lectura guiada: Los 7 hábitos de la gente altamente efectiva", "lectura", ["Planificación", "Determinación"]),
    ("INT-202", "Lectura guiada: Mindset — La actitud del éxito", "lectura", ["Optimismo", "Determinación"]),
    ("INT-203", "Lectura guiada: Sprint — Resolver problemas en 5 días", "lectura", ["Innovación", "Agilidad"]),
    ("INT-204", "Lectura guiada: Ética para la vida profesional", "lectura", ["Integridad"]),
    ("INT-301", "Asignación: liderar una mejora de proceso en su área", "asignacion", ["Innovación", "Planificación", "Determinación"]),
    ("INT-302", "Asignación: rotación temporal en otra área operativa", "asignacion", ["Agilidad", "Optimismo"]),
    ("INT-303", "Asignación: documentar y estandarizar un procedimiento", "asignacion", ["Planificación", "Integridad"]),
    ("INT-304", "Asignación: co-facilitar inducción de nuevos ingresos", "asignacion", ["Optimismo", "Integridad"]),
    ("INT-305", "Asignación: piloto de nueva herramienta en su equipo", "asignacion", ["Innovación", "Agilidad"]),
    ("INT-306", "Asignación: plan de metas trimestrales con seguimiento", "asignacion", ["Planificación", "Determinación"]),
]

# ---------------------------------------------------------------------------
# 2. Población sintética de colaboradores (anonimizada)
# ---------------------------------------------------------------------------
NOMBRES = ["María", "José", "Carlos", "Andrea", "Luis", "Gabriela", "Diego", "Valeria",
           "Fernando", "Daniela", "Andrés", "Carolina", "Javier", "Paola", "Ricardo",
           "Verónica", "Santiago", "Cristina", "Esteban", "Lorena", "Pablo", "Mónica",
           "Sebastián", "Karla", "Marco", "Alejandra", "Xavier", "Tatiana", "Iván",
           "Sofía", "Patricio", "Nathaly", "Édgar", "Michelle", "Wilson", "Erika"]
APELLIDOS = ["Pérez", "Rodríguez", "Gómez", "Sánchez", "Torres", "Vega", "Castro",
             "Morales", "Herrera", "Jiménez", "Ríos", "Paredes", "Cevallos", "Espinoza",
             "Guerrero", "Salazar", "Cárdenas", "Vallejo", "Andrade", "Molina", "Suárez",
             "Zambrano", "Ortiz", "Bravo", "Mendoza", "Carrera", "Villacís", "Naranjo"]

# Distribución por formato (Anexo 1 del anteproyecto: 191 / 82 / 13 / 6)
DIST_FORMATO = [("ED-1A2", 191, ["Operativo", "Administrativo"]),
                ("ED-3A4", 82, ["Asistente", "Analista", "Supervisor"]),
                ("ED-5A6", 13, ["Leader", "Head", "Manager"]),
                ("ED-7A8", 6, ["Senior Manager", "Director"])]

# Distribución por área (Anexo 1) — se asigna proporcionalmente
AREAS = [("Operaciones", 161), ("Desarrollo", 28), ("Mercancías Generales", 17),
         ("Care Team", 15), ("Finance", 12), ("Data", 10), ("Marketing", 9),
         ("B2B", 8), ("Human Resources", 7), ("Producción", 6),
         ("Customer Experience", 5), ("Legal", 4), ("Ciberseguridad", 4),
         ("Relaciones Públicas", 3), ("Tecnología", 3)]  # suma 292

CARGOS = {"Operativo": ["Shopper Coordinador", "Auxiliar de Bodega", "Operador Logístico"],
          "Administrativo": ["Asistente Administrativo", "Recepcionista", "Auxiliar Contable"],
          "Asistente": ["Asistente de Área", "Asistente de Operaciones"],
          "Analista": ["Analista de Datos", "Analista de Procesos", "Analista Financiero"],
          "Supervisor": ["Supervisor de Turno", "Supervisor de Zona"],
          "Leader": ["Team Leader"], "Head": ["Head de Área"], "Manager": ["Manager de Área"],
          "Senior Manager": ["Senior Manager"], "Director": ["Director de Área"]}

# Trayectorias de tendencia y su proporción en la población
TRAYECTORIAS = [("mejora_sostenida", 0.15), ("estable", 0.55),
                ("declive", 0.15), ("volatil", 0.15)]

# Períodos cerrados del histórico (4 trimestres, del más antiguo al más reciente)
PERIODOS = [(2025, 3), (2025, 4), (2026, 1), (2026, 2)]


def clamp(v, lo=1.0, hi=5.0):
    return max(lo, min(hi, v))


def gen_colaboradores():
    """Genera 292 colaboradores con jerarquía coherente: la administradora,
    16 evaluadores (niveles 3+) y el resto en rol lectura."""
    colaboradores = []
    usados = set()

    def nuevo_nombre():
        while True:
            n, a1, a2 = random.choice(NOMBRES), random.choice(APELLIDOS), random.choice(APELLIDOS)
            full = f"{n} {a1} {a2}"
            if full not in usados:
                usados.add(full)
                correo = f"{n.lower().replace('é','e').replace('í','i').replace('ó','o')}.{a1.lower().replace('é','e').replace('í','i').replace('ó','o')}{len(usados)}@tipti.market"
                return full, correo

    # Bolsa de áreas proporcional
    bolsa_areas = [a for a, cnt in AREAS for _ in range(cnt)]
    random.shuffle(bolsa_areas)

    ced = 1710000000
    for formato, cantidad, niveles in DIST_FORMATO:
        for _ in range(cantidad):
            nombre, correo = nuevo_nombre()
            nivel = random.choice(niveles)
            ced += random.randint(3, 9)
            colaboradores.append({
                "cedula": str(ced), "nombre": nombre, "correo": correo,
                "cargo": random.choice(CARGOS[nivel]), "area": bolsa_areas.pop(),
                "nivel": nivel, "formato": formato,
                "region": random.choice(["Sierra", "Sierra", "Costa"]),
                "ciudad": random.choice(["Quito", "Quito", "Guayaquil", "Cuenca"]),
                "fecha_ingreso": date(2019, 1, 1) + timedelta(days=random.randint(0, 2300)),
                "rol": "lectura",
            })

    # La administradora del proceso (People & Culture) — datos ficticios de desarrollo
    admin = next(c for c in colaboradores if c["formato"] == "ED-3A4")
    admin.update({"nombre": "María José L. (Admin DO)", "correo": "admin.do@tipti.market",
                  "cargo": "Administradora Desarrollo Organizacional",
                  "area": "Human Resources", "rol": "administrador"})

    # 16 evaluadores: se eligen de niveles 5-8 primero y se completan con 3-4
    jefes = [c for c in colaboradores if c["formato"] in ("ED-5A6", "ED-7A8")]
    extra = [c for c in colaboradores if c["formato"] == "ED-3A4"
             and c["nivel"] == "Supervisor" and c["rol"] == "lectura"]
    evaluadores = (jefes + extra)[:16]
    for e in evaluadores:
        e["rol"] = "evaluador"

    # Asignación de evaluador: por área si existe un evaluador ahí; si no, aleatorio.
    # Los evaluadores son evaluados por los de ED-7A8; los ED-7A8 por el primero de ellos.
    top = [e for e in evaluadores if e["formato"] == "ED-7A8"] or evaluadores[:2]
    por_area = {}
    for e in evaluadores:
        por_area.setdefault(e["area"], []).append(e)

    for c in colaboradores:
        if c["rol"] == "evaluador":
            jefe = random.choice(top) if c["formato"] != "ED-7A8" else top[0]
            if jefe["correo"] == c["correo"]:
                jefe = evaluadores[0] if evaluadores[0]["correo"] != c["correo"] else evaluadores[1]
        else:
            candidatos = por_area.get(c["area"]) or evaluadores
            jefe = random.choice(candidatos)
            if jefe["correo"] == c["correo"]:
                jefe = random.choice([e for e in evaluadores if e["correo"] != c["correo"]])
        c["jefe"], c["correo_evaluador"] = jefe["nombre"], jefe["correo"]

    # Trayectoria de tendencia por colaborador (para imprimir señal en el histórico)
    etiquetas = [t for t, p in TRAYECTORIAS for _ in range(round(p * 100))]
    for c in colaboradores:
        c["trayectoria"] = random.choice(etiquetas)
        c["base"] = clamp(random.gauss(3.6, 0.45), 1.8, 4.6)

    return colaboradores


def serie_objetivo(c):
    """Genera la serie de puntajes finales objetivo (4 trimestres) según la
    trayectoria del colaborador. El microservicio deberá redescubrir estas
    etiquetas a partir de los features estadísticos."""
    b, t = c["base"], c["trayectoria"]
    if t == "mejora_sostenida":
        serie = [b + i * random.uniform(0.20, 0.35) + random.gauss(0, 0.06) for i in range(4)]
    elif t == "declive":
        serie = [b - i * random.uniform(0.22, 0.38) + random.gauss(0, 0.06) for i in range(4)]
    elif t == "volatil":
        serie = [b + random.choice([-1, 1]) * random.uniform(0.45, 0.95) * (i % 2 == 0 and 1 or -1)
                 + random.gauss(0, 0.15) for i in range(4)]
    else:  # estable
        serie = [b + random.gauss(0, 0.10) for _ in range(4)]
    return [round(clamp(v), 2) for v in serie]


def escala_desde_cumplimiento(cumpl):
    """Motor de conversión: cumplimiento (fracción de la meta) -> escala 1..5
    usando los rangos de ESCALA (mismo algoritmo que usará el backend)."""
    puntaje = ESCALA[0][3]
    for _, _, lim, p in ESCALA:
        if cumpl >= lim:
            puntaje = p
    return puntaje


def cumplimiento_para_escala(esc):
    """Inverso aproximado: dado un puntaje objetivo, produce un % de
    cumplimiento verosímil dentro del rango correspondiente."""
    rangos = {1.0: (0.30, 0.59), 2.0: (0.60, 0.79), 3.0: (0.80, 0.94),
              4.0: (0.95, 1.09), 5.0: (1.10, 1.30)}
    lo, hi = rangos[esc]
    return round(random.uniform(lo, hi), 3)


def main():
    conn = psycopg2.connect(DSN)
    conn.autocommit = False
    cur = conn.cursor()
    ahora = datetime.now(timezone.utc)

    # -- Limpieza idempotente (orden inverso de dependencias; bitácora vía TRUNCATE
    #   no está permitida por triggers de fila, así que se desactivan temporalmente
    #   SOLO en el seed de desarrollo (el rol postgres es superusuario).
    cur.execute("ALTER TABLE bitacora DISABLE TRIGGER trg_bitacora_no_delete;")
    for t in ["clasificaciones_tendencia", "modelo_versiones", "historial_reasignacion",
              "bitacora", "detalle_comportamientos", "detalle_competencias",
              "detalle_objetivos", "evaluaciones", "config_periodo", "colaboradores",
              "intervencion_competencias", "catalogo_intervenciones",
              "catalogo_comportamientos", "catalogo_competencia_items",
              "catalogo_competencias", "escalas_cumplimiento", "formato_secciones",
              "formatos"]:
        cur.execute(f"DELETE FROM {t};")
    cur.execute("ALTER TABLE bitacora ENABLE TRIGGER trg_bitacora_no_delete;")

    # -- 1. Formatos y secciones ------------------------------------------------
    formato_id = {}
    for codigo, nombre, niveles, secciones in FORMATOS:
        cur.execute("INSERT INTO formatos (codigo, nombre, niveles) VALUES (%s,%s,%s) RETURNING id",
                    (codigo, nombre, niveles))
        formato_id[codigo] = cur.fetchone()[0]
        for seccion, q13, q24, p13, p24 in secciones:
            cur.execute("""INSERT INTO formato_secciones
                (formato_id, seccion, aplica_q1_q3, aplica_q2_q4, peso_q1_q3, peso_q2_q4, modificado_por)
                VALUES (%s,%s,%s,%s,%s,%s,'seed')""",
                        (formato_id[codigo], seccion, q13, q24, p13, p24))
        for orden, desc, lim, punt in ESCALA:
            cur.execute("""INSERT INTO escalas_cumplimiento
                (formato_id, orden, descripcion, limite_inferior, puntaje)
                VALUES (%s,%s,%s,%s,%s)""", (formato_id[codigo], orden, desc, lim, punt))
        for i, comp in enumerate(COMPETENCIAS, 1):
            cur.execute("""INSERT INTO catalogo_competencias (formato_id, orden, competencia)
                VALUES (%s,%s,%s) RETURNING id""", (formato_id[codigo], i, comp))
            comp_id = cur.fetchone()[0]
            for j, item in enumerate(ITEMS_COMPETENCIA[comp], 1):
                cur.execute("""INSERT INTO catalogo_competencia_items
                    (competencia_id, orden, descripcion) VALUES (%s,%s,%s)""",
                            (comp_id, j, item))
        if codigo in ("ED-5A6", "ED-7A8"):
            for i, (comp, desc) in enumerate(COMPORTAMIENTOS, 1):
                cur.execute("""INSERT INTO catalogo_comportamientos
                    (formato_id, orden, comportamiento, descripcion) VALUES (%s,%s,%s,%s)""",
                            (formato_id[codigo], i, comp, desc))

    # -- 2. Intervenciones ------------------------------------------------------
    for cod, nom, tipo, comps in INTERVENCIONES:
        cur.execute("""INSERT INTO catalogo_intervenciones (codigo, nombre, tipo)
                       VALUES (%s,%s,%s) RETURNING id""", (cod, nom, tipo))
        iid = cur.fetchone()[0]
        for comp in comps:
            cur.execute("INSERT INTO intervencion_competencias VALUES (%s,%s)", (iid, comp))

    # -- 3. Colaboradores -------------------------------------------------------
    colaboradores = gen_colaboradores()
    execute_values(cur, """INSERT INTO colaboradores
        (cedula, nombre_completo, correo, cargo, area, nivel, region, ciudad,
         jefe_reporte, correo_evaluador, formato_codigo, rol, fecha_ingreso, activo_app)
        VALUES %s""",
        [(c["cedula"], c["nombre"], c["correo"], c["cargo"], c["area"], c["nivel"],
          c["region"], c["ciudad"], c["jefe"], c["correo_evaluador"], c["formato"],
          c["rol"], c["fecha_ingreso"], True) for c in colaboradores])

    # -- 4. Períodos cerrados + evaluaciones con trayectoria --------------------
    pesos_vigentes = {}  # (formato, 'q13'|'q24') -> dict seccion->peso
    cur.execute("""SELECT f.codigo, fs.seccion, fs.aplica_q1_q3, fs.aplica_q2_q4,
                          fs.peso_q1_q3, fs.peso_q2_q4
                   FROM formato_secciones fs JOIN formatos f ON f.id = fs.formato_id
                   WHERE fs.vigente_hasta IS NULL""")
    for cod, sec, a13, a24, p13, p24 in cur.fetchall():
        pesos_vigentes.setdefault((cod, "q13"), {}); pesos_vigentes.setdefault((cod, "q24"), {})
        if a13: pesos_vigentes[(cod, "q13")][sec] = float(p13)
        if a24: pesos_vigentes[(cod, "q24")][sec] = float(p24)

    series = {c["cedula"]: serie_objetivo(c) for c in colaboradores}
    bitacora_rows = []

    for idx, (anio, tri) in enumerate(PERIODOS):
        f_ini = date(anio, 3 * tri - 2, 1)
        f_fin = f_ini + timedelta(days=85)
        cur.execute("""INSERT INTO config_periodo
            (anio, trimestre, fecha_inicio, fecha_fin, estado,
             mensaje_lanzamiento, mensaje_recordatorio, cerrado_en)
            VALUES (%s,%s,%s,%s,'cerrado',
                    'Inicia el ciclo de evaluación de desempeño. Ingresa al sistema para completar las evaluaciones a tu cargo.',
                    'Recordatorio: tienes evaluaciones pendientes por completar.', %s)
            RETURNING id""", (anio, tri, f_ini, f_fin,
                              datetime(anio, 3 * tri - 2, 1, tzinfo=timezone.utc) + timedelta(days=80)))
        periodo_id = cur.fetchone()[0]
        es_q24 = tri in (2, 4)
        clave_q = "q24" if es_q24 else "q13"

        eval_rows, det_obj, det_comp, det_compt = [], [], [], []

        for c in colaboradores:
            target = series[c["cedula"]][idx]
            pesos = pesos_vigentes[(c["formato"], clave_q)]
            p_obj = pesos.get("objetivos", 0)
            p_comp = pesos.get("competencias", 0)
            p_compt = pesos.get("comportamientos", 0)

            # Derivar puntajes por sección alrededor del target
            s_obj = clamp(target + random.gauss(0, 0.18))
            s_comp = clamp(target + random.gauss(0, 0.22)) if p_comp else None
            s_compt = clamp(target + random.gauss(0, 0.25)) if p_compt else None

            # --- Detalle de objetivos: 2-3 KPIs cuya media ponderada ≈ s_obj ---
            n_obj = random.choice([2, 2, 3])
            escalas_obj = []
            for _ in range(n_obj):
                esc = clamp(round(s_obj + random.gauss(0, 0.4)))
                escalas_obj.append(float(int(esc)))  # escala discreta 1..5
            s_obj = round(sum(escalas_obj) / n_obj, 2)  # recalcular como hará el motor

            # --- Detalle de competencias: 6 x 4 ítems, media ≈ s_comp ---
            if s_comp is not None:
                puntajes_items = {}
                medias_comp = []
                for comp in COMPETENCIAS:
                    items = []
                    for _ in range(4):
                        items.append(clamp(round((s_comp + random.gauss(0, 0.5)) * 2) / 2))
                    puntajes_items[comp] = items
                    medias_comp.append(sum(items) / 4)
                s_comp = round(sum(medias_comp) / len(medias_comp), 2)

            # --- Detalle de comportamientos (solo 5A6/7A8 en Q2/Q4) ---
            if s_compt is not None:
                punt_compt = [clamp(round((s_compt + random.gauss(0, 0.4)) * 2) / 2)
                              for _ in COMPORTAMIENTOS]
                s_compt = round(sum(punt_compt) / len(punt_compt), 2)

            # --- Puntaje final: fórmula del motor con pesos snapshot ---
            final = (s_obj * p_obj + (s_comp or 0) * p_comp + (s_compt or 0) * p_compt) / 100
            final = round(final, 2)

            f_cierre = datetime(anio, 3 * tri - 2, 1, tzinfo=timezone.utc) + \
                timedelta(days=random.randint(20, 75), hours=random.randint(8, 18))

            eval_rows.append((periodo_id, anio, tri, c["cedula"], c["nombre"], c["correo"],
                              c["cargo"], c["area"], c["nivel"], c["formato"],
                              c["jefe"], c["correo_evaluador"], c["jefe"], c["correo_evaluador"],
                              p_obj > 0, p_comp > 0, p_compt > 0, p_obj, p_comp, p_compt,
                              "lista", f_cierre, c["correo_evaluador"], f_cierre, c["correo_evaluador"],
                              s_obj, s_comp, s_compt, final))
            # Guardar detalles en memoria; se insertan tras conocer los IDs
            det_obj.append((c["cedula"], escalas_obj))
            det_comp.append((c["cedula"], puntajes_items if s_comp is not None else None))
            det_compt.append((c["cedula"], punt_compt if s_compt is not None else None))

        execute_values(cur, """INSERT INTO evaluaciones
            (periodo_id, anio, trimestre, cedula, nombre_colaborador, correo_colaborador,
             cargo, area, nivel, formato_codigo,
             jefe_original, correo_evaluador_original, jefe_actual, correo_evaluador_actual,
             usa_objetivos, usa_competencias, usa_comportamientos,
             peso_objetivos, peso_competencias, peso_comportamientos,
             estado, fecha_ultima_edicion, editada_por, fecha_lista, marcada_lista_por,
             puntaje_objetivos, puntaje_competencias, puntaje_comportamientos, puntaje_final)
            VALUES %s RETURNING id, cedula""", eval_rows, page_size=300)
        id_por_cedula = {ced: eid for eid, ced in cur.fetchall()}

        rows_o, rows_c, rows_ct = [], [], []
        for (ced, escalas), (_, comps), (_, compts) in zip(det_obj, det_comp, det_compt):
            eid = id_por_cedula[ced]
            pond = round(100 / len(escalas), 2)
            for i, esc in enumerate(escalas, 1):
                rows_o.append((eid, i, f"Objetivo trimestral {i}", None, 80, 100, 120, "%",
                               pond, cumplimiento_para_escala(esc), esc, None))
            if comps:
                for comp, items in comps.items():
                    for j, p in enumerate(items, 1):
                        rows_c.append((eid, comp, j, ITEMS_COMPETENCIA[comp][j - 1], p, None))
            if compts:
                for i, p in enumerate(compts, 1):
                    rows_ct.append((eid, i, COMPORTAMIENTOS[i - 1][0],
                                    COMPORTAMIENTOS[i - 1][1], p, None))
            bitacora_rows.append((eid, "sistema", "crear_eval",
                                  Json({"periodo": f"{anio}-Q{tri}"}), None))
            bitacora_rows.append((eid, "evaluador", "marcar_lista",
                                  Json({"periodo": f"{anio}-Q{tri}"}), None))

        execute_values(cur, """INSERT INTO detalle_objetivos
            (evaluacion_id, orden, nombre_objetivo, descripcion, meta_minima, meta_objetivo,
             meta_maxima, unidad_medida, ponderacion_item, cumplimiento, escala, comentario)
            VALUES %s""", rows_o, page_size=500)
        if rows_c:
            execute_values(cur, """INSERT INTO detalle_competencias
                (evaluacion_id, competencia, orden_item, descripcion, puntaje, comentario)
                VALUES %s""", rows_c, page_size=1000)
        if rows_ct:
            execute_values(cur, """INSERT INTO detalle_comportamientos
                (evaluacion_id, orden, comportamiento, descripcion, puntaje, comentario)
                VALUES %s""", rows_ct, page_size=500)

    execute_values(cur, """INSERT INTO bitacora (evaluacion_id, usuario, accion, detalle, creado_en)
        VALUES %s""",
        [(eid, u, a, d, ahora) for eid, u, a, d, _ in bitacora_rows], page_size=1000)

    conn.commit()

    # -- 5. Resumen de verificación --------------------------------------------
    print("=" * 64)
    print("SEED COMPLETADO — resumen de verificación")
    print("=" * 64)
    for q, label in [
        ("SELECT formato_codigo, COUNT(*) FROM colaboradores GROUP BY 1 ORDER BY 1", "Colaboradores por formato"),
        ("SELECT rol, COUNT(*) FROM colaboradores GROUP BY 1 ORDER BY 1", "Colaboradores por rol"),
        ("SELECT anio, trimestre, COUNT(*) FROM evaluaciones GROUP BY 1,2 ORDER BY 1,2", "Evaluaciones por período"),
        ("SELECT COUNT(*) FROM detalle_objetivos", "Filas detalle_objetivos"),
        ("SELECT COUNT(*) FROM detalle_competencias", "Filas detalle_competencias"),
        ("SELECT COUNT(*) FROM detalle_comportamientos", "Filas detalle_comportamientos"),
        ("SELECT COUNT(*) FROM bitacora", "Registros de bitácora"),
    ]:
        cur.execute(q)
        rows = cur.fetchall()
        print(f"\n{label}:")
        for r in rows:
            print("  ", r)

    cur.close()
    conn.close()


if __name__ == "__main__":
    main()
