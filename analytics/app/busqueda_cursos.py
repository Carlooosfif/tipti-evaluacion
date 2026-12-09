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


DOMINIOS = {'Coursera': ('coursera.org', 'https://www.coursera.org/learn/...'),
            'Udemy': ('udemy.com', 'https://www.udemy.com/course/...')}


def busqueda_web(competencia, proveedor, limite=POR_FUENTE, timeout=35, enviar=_post_json):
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
                  f'logística. Cita la página de cada curso ({ejemplo}). No inventes cursos ni enlaces.'),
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
        salida.append({'competencia': competencia, 'titulo': titulo[:200], 'proveedor': proveedor, 'enlace': u,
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


def _con_cache(fuente, funcion, competencia, ahora=time.monotonic):
    clave = (fuente, competencia.lower())
    guardado = _cache.get(clave)
    if guardado and ahora() - guardado[0] < CACHE_SEGUNDOS:
        return guardado[1]
    resultado = funcion(competencia)
    _cache[clave] = (ahora(), resultado)
    return resultado


def buscar(competencias, existentes=(), fuentes=('Coursera', 'Udemy'), presupuesto=45,
           f_coursera=coursera, f_udemy=udemy, cache=True):
    """Candidatos verificados para cada competencia. `existentes`: enlaces ya
    en el catálogo (se omiten). Nunca lanza: los fallos van en `avisos`."""
    competencias = [c for c in dict.fromkeys(str(c).strip() for c in competencias) if c][:MAX_COMPETENCIAS]
    ya = {normalizar_url(e) for e in existentes if e}
    tareas = [(c, f) for c in competencias for f in fuentes]
    funcion = {'Coursera': f_coursera, 'Udemy': f_udemy}
    avisos, candidatos = [], []
    inicio = time.monotonic()
    ex = ThreadPoolExecutor(max_workers=6)
    try:
        futuros = [(c, f, ex.submit(_con_cache, f, funcion[f], c) if cache else ex.submit(funcion[f], c))
                   for c, f in tareas]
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
    return {'competencias': competencias, 'candidatos': salida, 'avisos': avisos}


def cursos_para_persona(brechas, max_competencias=3, buscar_fn=buscar):
    """Sugerencias para UNA persona: sus competencias con brecha (puntaje
    promedio de sus últimas evaluaciones bajo la meta 4), de la mayor a la
    menor, y para cada una los cursos verificados de Coursera y Udemy con la
    razón en palabras. `brechas`: [{competencia, puntaje, brecha, n_evaluaciones}]."""
    con_brecha = sorted([b for b in brechas if float(b.get('brecha') or 0) > 0],
                        key=lambda b: (-float(b['brecha']), b['competencia']))[:max_competencias]
    if not con_brecha:
        return {'brechas': [], 'cursos': [], 'avisos': [],
                'mensaje': 'Sin brechas: en sus últimas evaluaciones alcanza la meta (4) en todas las competencias.'}
    r = buscar_fn([b['competencia'] for b in con_brecha])
    por = {b['competencia']: b for b in con_brecha}
    cursos = []
    for c in r['candidatos']:
        b = por.get(c['competencia'])
        if not b:
            continue
        cursos.append({**c, 'razon': (f"Brecha de {float(b['brecha']):.2f} en «{b['competencia']}»: promedio "
                                      f"{float(b['puntaje']):.2f} frente a la meta 4 en sus últimas "
                                      f"{int(b.get('n_evaluaciones') or 0)} evaluaciones.")})
    orden = {b['competencia']: i for i, b in enumerate(con_brecha)}
    cursos.sort(key=lambda c: (orden[c['competencia']], 0 if c['proveedor'] == 'Coursera' else 1))
    return {'brechas': con_brecha, 'cursos': cursos, 'avisos': r['avisos'],
            'mensaje': None if cursos else 'No se encontraron cursos verificados para sus brechas en este momento.'}

