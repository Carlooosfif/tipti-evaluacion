"""Búsqueda de cursos en internet (Coursera y Udemy), 2026-12-02.

La IA no inventa cursos: cada candidato sale de una FUENTE REAL y se verifica
antes de mostrarse.
  - Coursera y Udemy: búsqueda web de Azure OpenAI (Responses API,
    herramienta `web_search`) restringida a cada dominio. Udemy cerró su API
    de afiliados (enero de 2025) y la búsqueda por palabra de la API pública
    de Coursera (courses.v1?q=search) responde 405 desde 2026-12-09, así que
    las dos usan la búsqueda web. Solo cuentan las URL que el proveedor
    devuelve como CITAS de la búsqueda (`url_citation`), nunca texto libre del
    modelo.
Verificación: dominio permitido, ruta de curso con forma válida y sin
parámetros de rastreo; se descartan duplicados y los que ya están en el
catálogo. A internet solo viaja el nombre de la competencia, nunca datos de
personas. 2026-12-09: se usa al abrir la analítica de una persona (cursos_para_persona):
para sus competencias con mayor brecha se muestran los cursos encontrados,
como sugerencia; no hay catálogo intermedio ni aprobación."""
import json
import os
import re
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

# Caché por (fuente, competencia): muchas personas comparten brechas, así que
# abrir la analítica de otra persona con la misma competencia no repite la
# búsqueda. Solo se guardan las búsquedas exitosas.
CACHE_SEGUNDOS = 12 * 3600
_cache = {}
MAX_COMPETENCIAS = 6
POR_FUENTE = 3
PATRONES = {
    'Coursera': re.compile(r'^https://www\.coursera\.org/(learn|specializations|professional-certificates)/[a-z0-9-]{2,120}/?$'),
    'Udemy': re.compile(r'^https://www\.udemy\.com/course/[a-z0-9-]{2,120}/?$'),
}


def normalizar_url(url):
    """Esquema https, host con www, sin parámetros ni fragmento."""
    try:
        p = urllib.parse.urlsplit(str(url).strip())
    except ValueError:
        return None
    host = (p.hostname or '').lower()
    if host in ('coursera.org', 'udemy.com'):
        host = 'www.' + host
    elif re.fullmatch(r'[a-z]{2}\.coursera\.org', host):   # es.coursera.org, etc.
        host = 'www.coursera.org'
    ruta = re.sub(r'/+$', '/', p.path or '/')
    return urllib.parse.urlunsplit(('https', host, ruta, '', ''))


def verificar(url, proveedor):
    """URL canónica si es un curso del proveedor; None si no lo es."""
    u = normalizar_url(url)
    return u if u and PATRONES[proveedor].match(u) else None


def _post_json(url, cuerpo, cabeceras, timeout):
    req = urllib.request.Request(url, json.dumps(cuerpo).encode(), {**cabeceras, 'Content-Type': 'application/json'},
                                 method='POST')
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read(2_000_000))


def citas(respuesta):
    """(url, título) de cada `url_citation` de una respuesta de la Responses API."""
    for item in respuesta.get('output') or []:
        if item.get('type') != 'message':
            continue
        for parte in item.get('content') or []:
            for a in parte.get('annotations') or []:
                if a.get('type') == 'url_citation' and a.get('url'):
                    yield a['url'], str(a.get('title') or '').strip()


# 2026-12-10: el nivel del curso depende de la situación de la persona
# (tamaño de la brecha y tendencia); antes una brecha de 0,5 y una de 4 pedían
# lo mismo.
NIVELES = {
    'introductorio': ' Nivel introductorio o de refuerzo de fundamentos: la persona está lejos de la meta o su desempeño viene bajando.',
    'intermedio': ' Nivel intermedio: la persona conoce lo básico y necesita afianzarlo.',
    'avanzado': ' Nivel avanzado o de perfeccionamiento: la persona está cerca de la meta o ya la cumple.',
}
DOMINIOS = {'Coursera': ('coursera.org', 'https://www.coursera.org/learn/...'),
            'Udemy': ('udemy.com', 'https://www.udemy.com/course/...')}


def busqueda_web(competencia, proveedor, limite=POR_FUENTE, timeout=35, enviar=_post_json, nivel=None):
    """Cursos de UN proveedor por la búsqueda web de Azure OpenAI. Solo las URL
    citadas por la búsqueda que pasan `verificar` para ese proveedor."""
    clave = os.getenv('AZURE_OPENAI_API_KEY')
    endpoint = os.getenv('AZURE_OPENAI_ENDPOINT', '').rstrip('/')
    if not clave or not endpoint or os.getenv('LLM_PROVIDER', 'azure_openai') != 'azure_openai':
        raise RuntimeError('búsqueda web sin configurar (AZURE_OPENAI_API_KEY y AZURE_OPENAI_ENDPOINT)')
    dominio, ejemplo = DOMINIOS[proveedor]
    cuerpo = {
        'model': os.getenv('AZURE_OPENAI_DEPLOYMENT', 'gpt-5-mini'),
        'tools': [{'type': 'web_search'}],
        'input': (f'Busca en {dominio} hasta {limite} cursos de {proveedor}, preferentemente en español, para '
                  f'desarrollar la competencia laboral «{competencia}» en colaboradores de una empresa de comercio y '
                  f'logística.{NIVELES.get(nivel, "")} Cita la página de cada curso ({ejemplo}). '
                  f'No inventes cursos ni enlaces.'),
        # gpt-5-mini razona antes de buscar: con 1500 tokens a veces se agotaba
        # el límite y la respuesta llegaba sin mensaje ni citas (2026-12-09).
        'reasoning': {'effort': 'low'},
        'max_output_tokens': 6000,
    }
    datos = enviar(f'{endpoint}/openai/v1/responses', cuerpo, {'api-key': clave}, timeout)
    salida, vistos = [], set()
    todas = list(citas(datos))
    if not todas:
        # Sin citas no hay nada verificable: se informa (y no se guarda en caché).
        motivo = (datos.get('incomplete_details') or {}).get('reason')
        raise RuntimeError(f"la búsqueda no devolvió páginas citadas (estado {datos.get('status', '?')}"
                           + (f", {motivo}" if motivo else '') + ')')
    for url, titulo in todas:
        u = verificar(url, proveedor)
        if not u or u in vistos:
            continue
        vistos.add(u)
        titulo = re.sub(rf'\s*[|\-–]\s*{proveedor}\s*$', '', titulo, flags=re.I).strip() \
            or u.rstrip('/').rsplit('/', 1)[-1].replace('-', ' ')
        salida.append({'competencia': competencia, 'nivel': nivel, 'titulo': titulo[:200], 'proveedor': proveedor, 'enlace': u,
                       'descripcion': f'Curso de {proveedor} encontrado para la competencia «{competencia}»: {titulo[:200]}.',
                       'idioma': '', 'fuente': 'busqueda_web'})
        if len(salida) >= limite:
            break
    if not salida:
        raise RuntimeError(f'la búsqueda citó {len(todas)} página(s), ninguna es un curso de {proveedor}')
    return salida


def coursera(competencia, **k):
    return busqueda_web(competencia, 'Coursera', **k)


def udemy(competencia, **k):
    return busqueda_web(competencia, 'Udemy', **k)


def _con_cache(fuente, funcion, competencia, nivel=None, refrescar=False, ahora=time.monotonic):
    """Caché por (fuente, competencia, nivel). `refrescar` (botón «Buscar de
    nuevo») ignora lo guardado y lo reemplaza si la búsqueda sale bien."""
    clave = (fuente, competencia.lower(), nivel or '')
    guardado = _cache.get(clave)
    if guardado and not refrescar and ahora() - guardado[0] < CACHE_SEGUNDOS:
        return guardado[1]
    resultado = funcion(competencia, nivel=nivel) if nivel else funcion(competencia)
    _cache[clave] = (ahora(), resultado)
    return resultado


def buscar(competencias, existentes=(), fuentes=('Coursera', 'Udemy'), presupuesto=45,
           f_coursera=coursera, f_udemy=udemy, cache=True, refrescar=False):
    """Candidatos verificados para cada competencia. `competencias`: nombres o
    pares (competencia, nivel). `existentes`: enlaces ya en el catálogo (se
    omiten). Nunca lanza: los fallos van en `avisos`."""
    pares = []
    for c in competencias:
        nombre, nivel = (c if isinstance(c, (tuple, list)) else (c, None))
        nombre = str(nombre).strip()
        if nombre and nombre not in [p[0] for p in pares]:
            pares.append((nombre, nivel))
    pares = pares[:MAX_COMPETENCIAS]
    ya = {normalizar_url(e) for e in existentes if e}
    tareas = [(c, n, f) for c, n in pares for f in fuentes]
    funcion = {'Coursera': f_coursera, 'Udemy': f_udemy}
    avisos, candidatos = [], []
    inicio = time.monotonic()
    ex = ThreadPoolExecutor(max_workers=6)
    try:
        futuros = [(c, f, ex.submit(_con_cache, f, funcion[f], c, n, refrescar) if cache
                    else ex.submit(funcion[f], c, nivel=n) if n else ex.submit(funcion[f], c))
                   for c, n, f in tareas]
        for c, f, fut in futuros:
            restante = presupuesto - (time.monotonic() - inicio)
            try:
                candidatos.extend(fut.result(timeout=max(restante, 0.1)))
            except Exception as e:  # una fuente caída no detiene a las demás
                avisos.append(f'{f} · {c}: {str(e)[:160] or type(e).__name__}')
    finally:
        # Sin esperar a las que excedieron el presupuesto: la respuesta sale a tiempo.
        ex.shutdown(wait=False, cancel_futures=True)
    vistos, salida = set(), []
    for cand in candidatos:
        if cand['enlace'] in vistos or cand['enlace'] in ya:
            continue
        vistos.add(cand['enlace'])
        salida.append(cand)
    return {'competencias': [p[0] for p in pares], 'candidatos': salida, 'avisos': avisos}


# ---------------------------------------------------------------------------
# Ficha de una persona para RRHH (2026-12-10). Antes los cursos dependían solo
# de las brechas por competencia: una persona en declive con resultado 0 en una
# evaluación de objetivos recibía lo mismo que una estable. Ahora:
#   1. Se muestran TODAS sus competencias (fortalezas y bajo la meta).
#   2. Se refuerzan las que están bajo la meta; si su tendencia es declive o
#      volátil, o su último resultado está bajo la meta general, se completan
#      con sus competencias más bajas (prevención). Máximo 3.
#   3. El nivel del curso sale de la brecha y la tendencia.
#   4. Primero los cursos internos (catálogo de RRHH, por similitud semántica
#      con la competencia en su formato) y después Coursera y Udemy.
# ---------------------------------------------------------------------------
META_COMPETENCIA = 4
META_GENERAL = 3
MAX_REFORZAR = 3
UMBRAL_INTERNO = 0.30
INTERNOS_POR_COMPETENCIA = 2
TENDENCIA_TEXTO = {'declive': 'viene bajando', 'volatil': 'sube y baja de un período a otro',
                   'mejora_sostenida': 'viene mejorando', 'estable': 'se mantiene estable'}


def nivel_curso(brecha, etiqueta):
    if etiqueta == 'declive' or brecha >= 2:
        return 'introductorio'
    if brecha >= 1:
        return 'intermedio'
    return 'avanzado'


def elegir_refuerzo(competencias, etiqueta=None, ultimo=None):
    """[(competencia, motivo)] a reforzar: primero bajo la meta (mayor brecha
    primero); con señal de alerta, se completa con las más bajas."""
    bajo = sorted([c for c in competencias if float(c.get('brecha') or 0) > 0],
                  key=lambda c: (-float(c['brecha']), c['competencia']))
    elegidas = [(c, 'brecha') for c in bajo[:MAX_REFORZAR]]
    alerta = etiqueta in ('declive', 'volatil') or (ultimo is not None and float(ultimo) < META_GENERAL)
    if alerta and len(elegidas) < MAX_REFORZAR:
        ya = {c['competencia'] for c, _ in elegidas}
        resto = sorted([c for c in competencias if c['competencia'] not in ya],
                       key=lambda c: (float(c['puntaje']), c['competencia']))
        elegidas += [(c, 'tendencia') for c in resto[:MAX_REFORZAR - len(elegidas)]]
    return elegidas, alerta


def explicar(elegidas, alerta, etiqueta, ultimo):
    """Una o dos frases para RRHH, sin términos del modelo."""
    partes = []
    if alerta:
        if etiqueta in ('declive', 'volatil'):
            t = f'Su resultado general {TENDENCIA_TEXTO[etiqueta]}'
            partes.append(t + (f' (último: {float(ultimo):.2f}).' if ultimo is not None else '.'))
        else:
            partes.append(f'Su último resultado general ({float(ultimo):.2f}) está bajo la meta de {META_GENERAL}.')
    bajo = [c['competencia'] for c, m in elegidas if m == 'brecha']
    prev = [c['competencia'] for c, m in elegidas if m == 'tendencia']
    if bajo:
        partes.append(('Está bajo la meta en ' if len(bajo) == 1 else 'Están bajo la meta: ') + ', '.join(bajo) + '.')
    elif elegidas:
        partes.append('Ninguna competencia está bajo la meta.')
    if prev:
        partes.append(('Se sugiere reforzar ' + ', '.join(prev) +
                       (', su puntaje más bajo,' if len(prev) == 1 else ', sus puntajes más bajos,') +
                       ' como prevención.'))
    return ' '.join(partes)


def cursos_internos(reforzar, catalogo, formato, por_competencia=INTERNOS_POR_COMPETENCIA, umbral=UMBRAL_INTERNO):
    """Cursos del catálogo de la empresa para cada competencia a reforzar,
    por la similitud guardada al cargar el CSV (mismo formato de la persona)."""
    salida, usados = [], set()
    for comp in reforzar:
        candidatos = []
        for cur in catalogo:
            sem = cur.get('semantica') or {}
            rel = [x for x in sem.get('competencias', []) if x.get('formato') == formato and x.get('competencia') == comp]
            if rel and float(rel[0]['similitud']) >= umbral:
                candidatos.append((float(rel[0]['similitud']), cur))
        for sim, cur in sorted(candidatos, key=lambda x: (-x[0], x[1]['nombre']))[:por_competencia]:
            if cur['id'] in usados:
                continue
            usados.add(cur['id'])
            salida.append({'competencia': comp, 'titulo': cur['nombre'], 'proveedor': cur.get('proveedor') or 'Tipti',
                           'enlace': cur.get('enlace'), 'duracion_horas': cur.get('duracion_horas'),
                           'similitud': round(sim, 3), 'interno': True})
    return salida


def cursos_para_persona(perfil, situacion=None, buscar_fn=buscar, catalogo=(), refrescar=False, con_cursos=True):
    """Ficha de cursos de UNA persona. `perfil`: {competencias:[{competencia,
    puntaje, brecha, n_evaluaciones}], periodos:[...], formato}. `situacion`:
    {etiqueta, ultimo} de su clasificación vigente (o None)."""
    if isinstance(perfil, list):   # compatibilidad: solo la lista de brechas
        perfil = {'competencias': perfil, 'periodos': [], 'formato': None}
    situacion = situacion or {}
    etiqueta, ultimo = situacion.get('etiqueta'), situacion.get('ultimo')
    comps = perfil.get('competencias') or []
    elegidas, alerta = elegir_refuerzo(comps, etiqueta, ultimo)
    motivo = {c['competencia']: m for c, m in elegidas}
    niveles = {c['competencia']: nivel_curso(float(c.get('brecha') or 0), etiqueta) for c, _ in elegidas}
    todas = [dict(c, estado='en_meta' if float(c.get('brecha') or 0) <= 0 else 'bajo_meta',
                  reforzar=motivo.get(c['competencia']), nivel=niveles.get(c['competencia']))
             for c in sorted(comps, key=lambda c: (-float(c['puntaje']), c['competencia']))]
    base = {'competencias': todas, 'periodos': perfil.get('periodos') or [], 'meta': META_COMPETENCIA,
            'brechas': [c for c, m in elegidas if m == 'brecha'], 'avisos': [], 'internos': [], 'cursos': []}
    if not comps:
        return {**base, 'por_que': '', 'mensaje': 'Todavía no tiene evaluaciones cerradas con competencias.'}
    if not elegidas:
        return {**base, 'por_que': '',
                'mensaje': f'Cumple la meta ({META_COMPETENCIA}) en todas sus competencias. No necesita refuerzo por ahora.'}
    base['por_que'] = explicar(elegidas, alerta, etiqueta, ultimo)
    if not con_cursos:   # la ficha se dibuja al instante; los cursos llegan después
        return {**base, 'mensaje': None, 'cursos_pendientes': True}
    reforzar = [c['competencia'] for c, _ in elegidas]
    base['internos'] = cursos_internos(reforzar, catalogo, perfil.get('formato'))
    r = buscar_fn([(c, niveles[c]) for c in reforzar], refrescar=refrescar)
    por = {c['competencia']: c for c, _ in elegidas}
    for cand in base['internos'] + r['candidatos']:
        c = por.get(cand['competencia'])
        if not c:
            continue
        if motivo[c['competencia']] == 'brecha':
            cand['razon'] = (f"{c['competencia']}: {float(c['puntaje']):.1f} de {META_COMPETENCIA}. "
                             f"Nivel {niveles[c['competencia']]}.")
        else:
            cand['razon'] = (f"{c['competencia']}: prevención por su tendencia ({float(c['puntaje']):.1f} de "
                             f"{META_COMPETENCIA}). Nivel {niveles[c['competencia']]}.")
        if not cand.get('interno'):
            base['cursos'].append(cand)
    orden = {c: i for i, c in enumerate(reforzar)}
    base['cursos'].sort(key=lambda c: (orden[c['competencia']], 0 if c['proveedor'] == 'Coursera' else 1))
    base['avisos'] = r['avisos']
    base['mensaje'] = None if (base['cursos'] or base['internos']) else \
        'No se encontraron cursos verificados para sus competencias a reforzar en este momento.'
    return base
