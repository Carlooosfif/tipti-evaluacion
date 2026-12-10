"""Fórmula v1 aprobada: meta 4/5, pesos iguales 1/n. El LLM no ordena."""
import json
import os
import time
from decimal import Decimal, ROUND_HALF_UP
from . import db, modelo, explicaciones, periodo

K_DEFAULT = 3
CONFIG = {'meta':4, 'pesos':'1/n', 'umbral':0.30, 'k':3, 'ventana_evaluaciones':3,
          'ventana_meses':24, 'declive':0.30, 'monitoreo':0.20, 'prioritaria':0.40}
PENDIENTES = ['cola durable', 'pesos/metas editables', 'Ollama', 'huellas exhaustivas',
              'token de confirmacion temporal']  # A06 resuelto el 2026-11-30

UMBRAL = Decimal('0.300000')

def validar_k(k):
    if isinstance(k,bool) or not isinstance(k,int) or not 1 <= k <= 10:
        raise ValueError('k debe ser entero entre 1 y 10')

def q(n):
    return Decimal(str(n)).quantize(Decimal('.000001'), rounding=ROUND_HALF_UP)

def puntuar(brechas, cursos, formato, cargo, etiqueta, atencion, k=3):
    validar_k(k)
    u = q(1 + (.30 if etiqueta=='declive' else 0) +
          (.20 if atencion=='monitoreo' else .40 if atencion=='atencion_prioritaria' else 0))
    salida = []
    for curso in cursos:
        sem = curso.get('semantica') or {}
        puestos = [p for p in sem.get('puestos',[]) if p['formato']==formato and p['cargo']==(cargo or '')]
        # El umbral se aplica al MISMO valor cuantizado que se guarda y se usa
        # en el score: un 0,2999996 no puede guardarse como 0,300000 y
        # excluirse a la vez.
        relevancia = q(max(0,puestos[0]['similitud'])) if puestos else None
        if relevancia is None or relevancia < UMBRAL:
            continue
        contribuciones = []
        for b in brechas:
            relaciones = [c for c in sem.get('competencias',[]) if c['formato']==formato and c['competencia']==b['competencia']]
            s = q(max(0,relaciones[0]['similitud'])) if relaciones else None
            if s is None or s < UMBRAL or b['brecha'] <= 0:
                continue
            peso = q(1 / len(brechas))
            aporte = q(b['brecha']/5) * peso * s
            contribuciones.append(dict(b, peso=float(peso), similitud=float(s), aporte=float(aporte)))
        if not contribuciones:
            continue
        score = q(100*u*relevancia*sum((Decimal(str(c['aporte'])) for c in contribuciones),Decimal(0)))
        salida.append({'curso_id':curso['id'],'codigo':curso['codigo'],'nombre':curso['nombre'],
          'tipo':curso['tipo'],'enlace':curso['enlace'],'proveedor_curso':curso['proveedor'],
          'duracion_horas':float(curso['duracion_horas']) if curso['duracion_horas'] else None,
          'score':float(score),'relevancia_puesto':float(relevancia),'urgencia':float(u),'puesto_nombre':cargo or formato,
          'contribuciones':contribuciones, 'competencias_cubiertas':[c['competencia'] for c in contribuciones]})
    return sorted(salida,key=lambda r:(-r['score'],r['codigo']))[:k]

def enriquecer(planes, presupuesto=60):
    """Redacción opcional, después de fijar el orden. Lo que no se redacta
    conserva plantilla; el LLM nunca cambia score, orden ni lista."""
    limite_llm = time.monotonic()+presupuesto
    circuito_abierto = False
    for plan in planes:
        restante = limite_llm-time.monotonic()
        if restante>0 and not circuito_abierto:
            plan['recomendaciones'],plan['uso_llm'] = explicaciones.redactar(plan['recomendaciones'],min(15,restante))
            # Circuito (plan §8): un fallo de transporte/HTTP no se repite en la
            # misma corrida; un contrato inválido sí deja intentar a la siguiente.
            circuito_abierto = plan['uso_llm'].get('estado') == 'fallo_proveedor'
        else:
            plan['recomendaciones'] = [dict(r,explicacion=explicaciones.plantilla(r),proveedor='plantilla') for r in plan['recomendaciones']]
            plan['uso_llm'] = {'estado':'circuito_abierto' if circuito_abierto else 'presupuesto_agotado'}
    return planes

def perfil_competencias(cedula):
    """Competencias de UNA persona con la misma regla que el análisis: promedio
    de sus últimas 3 evaluaciones cerradas con competencias (24 meses) por
    competencia de su formato actual, frente a la meta 4. Devuelve también de
    qué períodos salen los datos y su formato (2026-12-10: ficha para RRHH)."""
    params = (cedula, os.getenv('ANALYTICS_DEMO','0')=='1')
    recientes = '''WITH recientes AS (
       SELECT e.id, e.anio, e.numero_periodo, cp.frecuencia::text AS frecuencia,
         row_number() OVER (ORDER BY e.anio DESC, e.numero_periodo::numeric/cp.periodos_por_anio DESC, e.id DESC) AS rn
       FROM evaluaciones e JOIN config_periodo cp ON cp.id=e.periodo_id
       WHERE e.cedula=%s AND e.estado='lista' AND e.usa_competencias AND e.cerrada_en IS NOT NULL
         AND cp.estado='cerrado'
         AND (make_date(e.anio,e.numero_periodo*(12/cp.periodos_por_anio),1)+interval '1 month'-interval '1 day')
             >= current_date-interval '24 months'
         AND (NOT e.es_muestra OR %s))'''
    filas = db.ejecutar(recientes + ''', por_eval AS (
       SELECT r.id, dc.competencia, avg(dc.puntaje)::float AS puntaje
       FROM recientes r JOIN detalle_competencias dc ON dc.evaluacion_id=r.id
       WHERE r.rn<=3 AND dc.puntaje IS NOT NULL GROUP BY r.id, dc.competencia)
       SELECT p.competencia, avg(p.puntaje)::float AS puntaje, count(*)::int AS n
       FROM por_eval p
       WHERE p.competencia IN (SELECT cc.competencia FROM colaboradores c
                                 JOIN formatos f ON f.codigo=c.formato_codigo
                                 JOIN catalogo_competencias cc ON cc.formato_id=f.id
                                WHERE c.cedula=%s)
       GROUP BY p.competencia ORDER BY p.competencia''', params + (cedula,), fetch=True)
    per = db.ejecutar(recientes + ' SELECT anio, numero_periodo, frecuencia FROM recientes WHERE rn<=3 ORDER BY rn DESC',
                      params, fetch=True)
    fmt = db.ejecutar('SELECT formato_codigo FROM colaboradores WHERE cedula=%s', (cedula,), fetch=True)
    return {'competencias': [dict(competencia=f['competencia'], puntaje=round(f['puntaje'], 4),
                                  brecha=round(max(0, 4-f['puntaje']), 6), n_evaluaciones=f['n']) for f in filas],
            'periodos': [periodo.etiqueta_periodo(x['anio'], x['numero_periodo'], x['frecuencia']) for x in per],
            'formato': fmt[0]['formato_codigo'] if fmt else None}


def brechas_persona(cedula):
    return perfil_competencias(cedula)['competencias']


def situacion_persona(cedula):
    """Tendencia vigente (la corregida por RRHH manda) y último resultado general."""
    f = db.ejecutar('''SELECT COALESCE(etiqueta_corregida, etiqueta_modelo)::text AS etiqueta,
                              (features->>'ultimo')::float AS ultimo
                         FROM clasificaciones_tendencia WHERE cedula=%s
                        ORDER BY generado_en DESC LIMIT 1''', (cedula,), fetch=True)
    return dict(f[0]) if f else None


def catalogo_semantico():
    """Cursos internos (cargados por CSV) con su similitud guardada."""
    return db.ejecutar('''SELECT id, nombre, proveedor, enlace, duracion_horas::float AS duracion_horas, semantica
                            FROM catalogo_intervenciones
                           WHERE activo AND semantica IS NOT NULL ORDER BY id''', fetch=True)


def ejecutar_analisis():
    inicio = time.monotonic()
    cls = modelo.clasificar_todos(deadline=inicio+30)
    config = db.ejecutar("SELECT parametros FROM ia_configuracion WHERE version='v1'",fetch=True)
    if not config or config[0]['parametros'] != CONFIG:
        raise ValueError('Configuración v1 no coincide con la fórmula implementada')
    # No se altera historico_evaluaciones: punto de extensión de feat/historial.
    # R-08 (2026-11-30): orden y fin de período según la frecuencia de CADA
    # período (periodos_por_anio, snapshot), no trimestral fijo: un período
    # mensual n.º 5 daba make_date(anio, 15, 1) y abortaba todo el análisis.
    # periodos_por_anio ∈ {1,2,3,4,6,12} divide 12 (CHECK de config_periodo).
    brechas = db.ejecutar('''WITH recientes AS (
       SELECT e.id,e.cedula,e.anio,e.numero_periodo,
         row_number() OVER (PARTITION BY e.cedula ORDER BY e.anio DESC,
           e.numero_periodo::numeric/cp.periodos_por_anio DESC,e.id DESC) AS rn
       FROM evaluaciones e JOIN colaboradores c ON c.cedula=e.cedula
       JOIN config_periodo cp ON cp.id=e.periodo_id
       WHERE e.estado='lista' AND e.usa_competencias AND e.cerrada_en IS NOT NULL
         AND cp.estado='cerrado'
         AND (make_date(e.anio,e.numero_periodo*(12/cp.periodos_por_anio),1)+interval '1 month'-interval '1 day')
             >= current_date-interval '24 months' AND c.activo_app
         AND (NOT e.es_muestra OR %s)), por_eval AS (
       SELECT r.cedula,r.id,dc.competencia,avg(dc.puntaje)::float AS puntaje
       FROM recientes r JOIN detalle_competencias dc ON dc.evaluacion_id=r.id
       WHERE r.rn<=3 AND dc.puntaje IS NOT NULL GROUP BY r.cedula,r.id,dc.competencia)
       SELECT cedula,competencia,avg(puntaje)::float AS puntaje,count(*)::int AS n
       FROM por_eval GROUP BY cedula,competencia ORDER BY cedula,competencia''',
       (os.getenv('ANALYTICS_DEMO','0')=='1',),fetch=True)
    personas = db.ejecutar('''SELECT c.cedula,c.formato_codigo,c.cargo,
       ct.etiqueta_modelo,ct.etiqueta_corregida,ct.atencion FROM colaboradores c
       LEFT JOIN clasificaciones_tendencia ct ON ct.cedula=c.cedula AND ct.vigente
       WHERE c.activo_app AND c.formato_codigo IS NOT NULL ORDER BY c.cedula''',fetch=True)
    cursos = db.ejecutar('SELECT * FROM catalogo_intervenciones WHERE activo AND semantica IS NOT NULL ORDER BY codigo',fetch=True)
    version = db.ejecutar('SELECT max(id) AS id FROM ia_catalogo_versiones',fetch=True)[0]['id']
    comp_actuales = db.ejecutar('''SELECT f.codigo,cc.competencia FROM formatos f
       JOIN catalogo_competencias cc ON cc.formato_id=f.id ORDER BY f.codigo,cc.orden''',fetch=True)
    planes = []
    if time.monotonic()-inicio>30:
        raise ValueError('Análisis excede presupuesto de cálculo')
    for p in personas:
        if time.monotonic()-inicio>30:
            raise ValueError('Análisis excede presupuesto de cálculo; no se publicó recomendación parcial')
        nombres = [c['competencia'] for c in comp_actuales if c['codigo']==p['formato_codigo']]
        bs = [dict(competencia=b['competencia'],puntaje=b['puntaje'],brecha=round(max(0,4-b['puntaje']),6),
              n_evaluaciones=b['n'],meta=4) for b in brechas if b['cedula']==p['cedula'] and b['competencia'] in nombres]
        rs = puntuar(bs,cursos,p['formato_codigo'],p['cargo'],
           p['etiqueta_corregida'] or p['etiqueta_modelo'],p['atencion']) if len(bs)==len(nombres) and bs else []
        planes.append({'cedula':p['cedula'],'brechas':bs,'recomendaciones':rs,
          'mensaje': 'Evidencia disponible; revisión humana obligatoria' if rs else 'Sin cursos pertinentes o evidencia reciente completa',
          'sin_tendencia': p['etiqueta_modelo'] is None})
    enriquecer(planes)
    resumen = dict(cls, pendientes=PENDIENTES, demo=os.getenv('ANALYTICS_DEMO','0')=='1', planes=planes)
    with db.conexion() as conn, conn.cursor() as cur:
        cur.execute('''INSERT INTO ia_analisis(modelo_version_id,formula,catalogo_version,resultado)
             VALUES (%s,'v1',%s,%s) RETURNING id''',(cls.get('modelo_version_id'),version,json.dumps(resumen)))
        analisis_id = cur.fetchone()[0]
        for plan in planes:
            for i,r in enumerate(plan['recomendaciones']):
                cur.execute('''INSERT INTO ia_recomendaciones(analisis_id,cedula,curso_id,posicion,evidencia)
                    VALUES (%s,%s,%s,%s,%s)''',(analisis_id,plan['cedula'],r['curso_id'],i+1,json.dumps(r)))
    return dict(cls,analisis_id=analisis_id,formula='v1',catalogo_version=version,
                recomendaciones=sum(len(p['recomendaciones']) for p in planes))

def plan_para(cedula,k=3):
    validar_k(k)
    analisis = db.ejecutar('SELECT * FROM ia_analisis ORDER BY id DESC LIMIT 1',fetch=True)
    aprobados = db.ejecutar('''SELECT r.evidencia,d.id AS decision_id,d.motivo,d.usuario,d.creado_en
       FROM ia_plan p JOIN ia_decisiones d ON d.id=p.decision_id
       JOIN ia_recomendaciones r ON r.id=d.recomendacion_id WHERE p.cedula=%s ORDER BY d.creado_en''',(cedula,),fetch=True)
    if not analisis:
        return {'cedula':cedula,'brechas':[],'recomendaciones':[],'plan':[], 'mensaje':'Ejecuta un análisis para generar recomendaciones'}
    a = analisis[0]
    plan = next((p for p in a['resultado']['planes'] if p['cedula']==cedula),
                {'cedula':cedula,'brechas':[],'mensaje':'Sin evidencia reciente'})
    rows = db.ejecutar('''SELECT r.id,r.evidencia,d.id AS revision,d.decision,d.motivo,d.usuario,d.creado_en
       FROM ia_recomendaciones r LEFT JOIN LATERAL
         (SELECT * FROM ia_decisiones d WHERE d.recomendacion_id=r.id ORDER BY d.id DESC LIMIT 1) d ON TRUE
       WHERE r.analisis_id=%s AND r.cedula=%s ORDER BY r.posicion LIMIT %s''',(a['id'],cedula,k),fetch=True)
    return dict(plan,analisis_id=a['id'],fecha=a['creado_en'],formula=a['formula'],modelo_version_id=a['modelo_version_id'],
       catalogo_version=a['catalogo_version'],demo=a['resultado'].get('demo'),
       recomendaciones=[dict(r['evidencia'],id=r['id'],revision=r['revision'] or 0,decision=r['decision'] or 'pendiente',
            motivo=r['motivo'],usuario=r['usuario'],fecha_decision=r['creado_en']) for r in rows],
       plan=[dict(r['evidencia'],decision_id=r['decision_id'],motivo=r['motivo'],usuario=r['usuario'],fecha=r['creado_en']) for r in aprobados])
