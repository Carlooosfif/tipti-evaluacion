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
      ED-5A6  -> 40% / 60%                          (objetivos / competencias)
      ED-7A8  -> 40% / 60%                          (objetivos / competencias)
    (*) Por decisión de People & Culture, el modelo usa SOLO objetivos y
        competencias — no existe una sección de "comportamientos" (se
        consideraba redundante con competencias). No hay tabla, catálogo
        ni columna para comportamientos en ninguna parte del sistema.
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
        ("competencias",    False, True,   0, 60),
    ]),
    ("ED-7A8", "Evaluación de Desempeño Niveles 7-8", "Senior Manager, Director", [
        ("objetivos",       True,  True, 100, 40),
        ("competencias",    False, True,   0, 60),
    ]),
]

# Escala real de conversión puntaje 0..5 -> % de pago variable (SOLO
# REFERENCIAL: no interviene en el cálculo, solo se muestra al evaluador y
# en el PDF). El puntaje de cada objetivo lo deriva puntaje_desde_resultado()
# comparando resultado_alcanzado contra los 3 umbrales propios del KPI.
ESCALA = [
    (0, "Por debajo de la meta mínima",              0.0,   0.0),
    (1, "Alcanza la meta mínima",                     70.0,  1.0),
    (2, "Entre la meta mínima y la meta objetivo",    90.0,  2.0),
    (3, "Alcanza la meta objetivo",                  100.0,  3.0),
    (4, "Supera la meta objetivo, bajo la meta máxima", 105.0, 4.0),
    (5, "Alcanza o supera la meta máxima",           110.0,  5.0),
]

# Catálogo de objetivos sintéticos por sentido, fiel al vocabulario real de
# Tipti: 'directa' = más es mejor (ventas, productividad...); 'indirecta' =
# menos es mejor (mermas, quejas, tiempos...). Cada tupla trae metas base
# (mínima, objetivo, máxima) que el generador ajusta con una pequeña
# variación por evaluación.
OBJETIVOS_DIRECTOS = [
    ("Incremento de ventas del área", "Campaña de fidelización de clientes", "$", (80000, 100000, 120000)),
    ("Cumplimiento de pedidos entregados a tiempo", "Optimización de rutas logísticas", "%", (85, 95, 100)),
    ("Nuevos clientes captados", "Estrategia de adquisición digital", "clientes", (150, 200, 260)),
    ("Índice de satisfacción del cliente (NPS)", "Programa de mejora de experiencia", "puntos", (60, 75, 85)),
    ("Productividad por colaborador", "Rediseño de procesos operativos", "%", (85, 100, 115)),
]
OBJETIVOS_INDIRECTOS = [
    ("Reducción de mermas de inventario", "Control de calidad en bodega", "%", (6, 3, 1)),
    ("Quejas de clientes recibidas", "Plan de mejora de atención al cliente", "quejas", (40, 20, 8)),
    ("Tiempo promedio de entrega", "Rediseño de rutas de despacho", "minutos", (60, 40, 25)),
    ("Tasa de rotación de personal del área", "Plan de retención de talento", "%", (12, 7, 3)),
    ("Incidentes de seguridad reportados", "Reforzamiento del protocolo de seguridad", "incidentes", (10, 4, 1)),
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


def puntaje_desde_resultado(resultado, minima, meta, supera, sentido):
    """Espejo EXACTO de motor.service.js::puntajeDesdeResultado — se usa aquí
    para que los puntajes guardados en el seed sean coherentes con lo que el
    motor real del backend calcularía a partir de los mismos datos."""
    if sentido == "indirecta":
        if resultado > minima: return 0
        if resultado == minima: return 1
        if resultado > meta: return 2
        if resultado == meta: return 3
        if resultado > supera: return 4
        return 5
    # 'directa'
    if resultado < minima: return 0
    if resultado == minima: return 1
    if resultado < meta: return 2
    if resultado == meta: return 3
    if resultado < supera: return 4
    return 5


def generar_metas(base, sentido):
    """Jitter (±6%) de las metas base preservando el orden requerido por el
    sentido; si el jitter llegara a invertir el orden, se usa la base tal cual."""
    minima, meta, supera = base
    f = lambda v: round(v * random.uniform(0.94, 1.06), 2)
    m, me, s = f(minima), f(meta), f(supera)
    if sentido == "directa" and not (m < me < s):
        m, me, s = minima, meta, supera
    if sentido == "indirecta" and not (m > me > s):
        m, me, s = minima, meta, supera
    return m, me, s


def resultado_para_puntaje(puntaje, minima, meta, supera, sentido):
    """Inverso: dado un puntaje 0..5 deseado, produce un resultado_alcanzado
    verosímil dentro de la banda correspondiente, respetando el sentido."""
    if sentido == "directa":
        bandas = {
            0: (minima * 0.60, minima * 0.97),
            1: (minima, minima),
            2: (minima + (meta - minima) * 0.15, minima + (meta - minima) * 0.85),
            3: (meta, meta),
            4: (meta + (supera - meta) * 0.15, meta + (supera - meta) * 0.85),
            5: (supera, supera * 1.15),
        }
    else:
        bandas = {
            0: (minima * 1.03, minima * 1.40),
            1: (minima, minima),
            2: (meta + (minima - meta) * 0.15, meta + (minima - meta) * 0.85),
            3: (meta, meta),
            4: (supera + (meta - supera) * 0.15, supera + (meta - supera) * 0.85),
            5: (supera * 0.70, supera),
        }
    lo, hi = bandas[puntaje]
    return round(random.uniform(min(lo, hi), max(lo, hi)), 2)


def elegir_objetivos_kpi(n):
    """Mezcla directas/indirectas para las n metas de una evaluación,
    garantizando al menos un objetivo 'directa' (el caso más común)."""
    n_dir = 1 if n <= 2 else random.choice([1, 2])
    n_ind = n - n_dir
    elegidos = [(cat, "directa") for cat in random.sample(OBJETIVOS_DIRECTOS, n_dir)] + \
               [(cat, "indirecta") for cat in random.sample(OBJETIVOS_INDIRECTOS, n_ind)]
    random.shuffle(elegidos)
    return elegidos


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
              "bitacora", "detalle_competencias",
              "detalle_objetivos", "evaluaciones", "config_periodo", "colaboradores",
              "intervencion_competencias", "catalogo_intervenciones",
              "catalogo_competencia_items",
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
        for orden, desc, pct, punt in ESCALA:
            cur.execute("""INSERT INTO escalas_cumplimiento
                (formato_id, orden, descripcion, pct_pago_variable, puntaje)
                VALUES (%s,%s,%s,%s,%s)""", (formato_id[codigo], orden, desc, pct, punt))
        for i, comp in enumerate(COMPETENCIAS, 1):
            cur.execute("""INSERT INTO catalogo_competencias (formato_id, orden, competencia)
                VALUES (%s,%s,%s) RETURNING id""", (formato_id[codigo], i, comp))
            comp_id = cur.fetchone()[0]
            for j, item in enumerate(ITEMS_COMPETENCIA[comp], 1):
                cur.execute("""INSERT INTO catalogo_competencia_items
                    (competencia_id, orden, descripcion) VALUES (%s,%s,%s)""",
                            (comp_id, j, item))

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

        eval_rows, det_obj, det_comp = [], [], []

        for c in colaboradores:
            target = series[c["cedula"]][idx]
            pesos = pesos_vigentes[(c["formato"], clave_q)]
            p_obj = pesos.get("objetivos", 0)
            p_comp = pesos.get("competencias", 0)

            # Derivar puntajes por sección alrededor del target
            obj_target = clamp(target + random.gauss(0, 0.18))
            s_comp = clamp(target + random.gauss(0, 0.22)) if p_comp else None

            # --- Detalle de objetivos: 2-3 KPIs con metas reales (mínima/meta/
            #     supera), sentido directa o indirecta, y resultado_alcanzado
            #     del que se deriva el puntaje con la MISMA regla del motor
            #     real (puntaje_desde_resultado) — subtotal = suma de ponderados.
            n_obj = random.choice([2, 2, 3])
            pond = round(100 / n_obj, 2)
            objetivos_kpi = []
            for cat, sentido in elegir_objetivos_kpi(n_obj):
                nombre, palanca, unidad, base = cat
                minima, meta, supera = generar_metas(base, sentido)
                punt_deseado = int(clamp(round(obj_target + random.gauss(0, 0.6)), 0, 5))
                resultado = resultado_para_puntaje(punt_deseado, minima, meta, supera, sentido)
                puntaje = puntaje_desde_resultado(resultado, minima, meta, supera, sentido)
                puntaje_ponderado = round(puntaje * pond / 100, 2)
                objetivos_kpi.append({
                    "objetivo": nombre, "palanca": palanca, "unidad": unidad, "sentido": sentido,
                    "cumplimiento_minimo": minima, "cumplimiento_meta": meta, "cumplimiento_supera": supera,
                    "peso_objetivo": pond, "resultado_alcanzado": resultado,
                    "puntaje": puntaje, "puntaje_ponderado": puntaje_ponderado,
                })
            s_obj = round(sum(o["puntaje_ponderado"] for o in objetivos_kpi), 2)  # subtotal real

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

            # --- Puntaje final: fórmula del motor con pesos snapshot ---
            final = (s_obj * p_obj + (s_comp or 0) * p_comp) / 100
            final = round(final, 2)

            f_cierre = datetime(anio, 3 * tri - 2, 1, tzinfo=timezone.utc) + \
                timedelta(days=random.randint(20, 75), hours=random.randint(8, 18))

            eval_rows.append((periodo_id, anio, tri, c["cedula"], c["nombre"], c["correo"],
                              c["cargo"], c["area"], c["nivel"], c["formato"],
                              c["jefe"], c["correo_evaluador"], c["jefe"], c["correo_evaluador"],
                              p_obj > 0, p_comp > 0, p_obj, p_comp,
                              "lista", f_cierre, c["correo_evaluador"], f_cierre, c["correo_evaluador"],
                              s_obj, s_comp, final))
            # Guardar detalles en memoria; se insertan tras conocer los IDs
            det_obj.append((c["cedula"], objetivos_kpi))
            det_comp.append((c["cedula"], puntajes_items if s_comp is not None else None))

        execute_values(cur, """INSERT INTO evaluaciones
            (periodo_id, anio, trimestre, cedula, nombre_colaborador, correo_colaborador,
             cargo, area, nivel, formato_codigo,
             jefe_original, correo_evaluador_original, jefe_actual, correo_evaluador_actual,
             usa_objetivos, usa_competencias,
             peso_objetivos, peso_competencias,
             estado, fecha_ultima_edicion, editada_por, fecha_lista, marcada_lista_por,
             puntaje_objetivos, puntaje_competencias, puntaje_final)
            VALUES %s RETURNING id, cedula""", eval_rows, page_size=300)
        id_por_cedula = {ced: eid for eid, ced in cur.fetchall()}

        rows_o, rows_c = [], []
        for (ced, objetivos_kpi), (_, comps) in zip(det_obj, det_comp):
            eid = id_por_cedula[ced]
            for i, o in enumerate(objetivos_kpi, 1):
                rows_o.append((eid, i, o["objetivo"], o["palanca"],
                               o["cumplimiento_minimo"], o["cumplimiento_meta"], o["cumplimiento_supera"],
                               o["unidad"], o["sentido"], o["peso_objetivo"], o["resultado_alcanzado"],
                               o["puntaje"], o["puntaje_ponderado"], None))
            if comps:
                for comp, items in comps.items():
                    for j, p in enumerate(items, 1):
                        rows_c.append((eid, comp, j, ITEMS_COMPETENCIA[comp][j - 1], p, None))
            bitacora_rows.append((eid, "sistema", "crear_eval",
                                  Json({"periodo": f"{anio}-Q{tri}"}), None))
            bitacora_rows.append((eid, "evaluador", "marcar_lista",
                                  Json({"periodo": f"{anio}-Q{tri}"}), None))

        execute_values(cur, """INSERT INTO detalle_objetivos
            (evaluacion_id, orden, objetivo, palanca, cumplimiento_minimo, cumplimiento_meta,
             cumplimiento_supera, unidad, sentido, peso_objetivo, resultado_alcanzado,
             puntaje, puntaje_ponderado, comentario)
            VALUES %s""", rows_o, page_size=500)
        if rows_c:
            execute_values(cur, """INSERT INTO detalle_competencias
                (evaluacion_id, competencia, orden_item, descripcion, puntaje, comentario)
                VALUES %s""", rows_c, page_size=1000)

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
