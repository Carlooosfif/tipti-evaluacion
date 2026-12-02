"""Búsqueda de cursos en internet (Coursera y Udemy), 2026-12-02.

La IA no inventa cursos: cada candidato sale de una FUENTE REAL y se verifica
antes de mostrarse.
  - Coursera: su API pública de catálogo (courses.v1, sin autenticación). El
    enlace se construye con el `slug` que devuelve la API.
  - Udemy: cerró su API de afiliados (enero de 2025), así que se usa la
    búsqueda web de Azure OpenAI (Responses API, herramienta `web_search`).
    Solo cuentan las URL que el proveedor devuelve como CITAS de la búsqueda
    (`url_citation`), nunca texto libre del modelo.
Verificación: dominio permitido, ruta de curso con forma válida y sin
parámetros de rastreo; se descartan duplicados y los que ya están en el
catálogo. A internet solo viaja el nombre de la competencia, nunca datos de
personas. El resultado son CANDIDATOS: el administrador elige cuáles entran al
catálogo, por el importador de siempre (vista previa, confirmación y
embeddings), y recién entonces el recomendador los puede sugerir."""
import json
import os
import re
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

COURSERA_API = 'https://api.coursera.org/api/courses.v1'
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
    ruta = re.sub(r'/+$', '/', p.path or '/')
    return urllib.parse.urlunsplit(('https', host, ruta, '', ''))


def verificar(url, proveedor):
    """URL canónica si es un curso del proveedor; None si no lo es."""
    u = normalizar_url(url)
    return u if u and PATRONES[proveedor].match(u) else None


def _get_json(url, timeout):
    req = urllib.request.Request(url, headers={'Accept': 'application/json', 'User-Agent': 'tipti-evaluacion/1.0'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read(2_000_000))


def coursera(competencia, limite=POR_FUENTE, timeout=10, obtener=_get_json):
    q = urllib.parse.urlencode({'q': 'search', 'query': competencia, 'limit': 20,
                                'fields': 'name,slug,description,primaryLanguages,workload'})
    datos = obtener(f'{COURSERA_API}?{q}', timeout)
    elementos = datos.get('elements') or []
    # Español primero (el personal de Tipti), luego el resto en el orden de Coursera.
    elementos = sorted(elementos, key=lambda e: 0 if 'es' in (e.get('primaryLanguages') or []) else 1)
    salida = []
    for e in elementos:
        url = verificar(f"https://www.coursera.org/learn/{e.get('slug', '')}", 'Coursera')
        nombre = str(e.get('name') or '').strip()
        if not url or not nombre:
            continue
        descripcion = re.sub(r'\s+', ' ', str(e.get('description') or '')).strip()[:600]
        idiomas = e.get('primaryLanguages') or []
        salida.append({'competencia': competencia, 'titulo': nombre[:200], 'proveedor': 'Coursera', 'enlace': url,
                       'descripcion': descripcion or f'Curso de Coursera para la competencia «{competencia}».',
                       'idioma': (idiomas[0] if idiomas else '')[:5], 'fuente': 'api_coursera'})
        if len(salida) >= limite:
            break
    return salida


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


def udemy(competencia, limite=POR_FUENTE, timeout=40, enviar=_post_json):
    clave = os.getenv('AZURE_OPENAI_API_KEY')
    endpoint = os.getenv('AZURE_OPENAI_ENDPOINT', '').rstrip('/')
    if not clave or not endpoint or os.getenv('LLM_PROVIDER', 'azure_openai') != 'azure_openai':
        raise RuntimeError('búsqueda web sin configurar (AZURE_OPENAI_API_KEY y AZURE_OPENAI_ENDPOINT)')
    cuerpo = {
        'model': os.getenv('AZURE_OPENAI_DEPLOYMENT', 'gpt-5-mini'),
        'tools': [{'type': 'web_search'}],
        'input': (f'Busca en udemy.com hasta {limite} cursos de Udemy, preferentemente en español, para desarrollar '
                  f'la competencia laboral «{competencia}» en colaboradores de una empresa de comercio y logística. '
                  'Cita la página de cada curso (https://www.udemy.com/course/...). No inventes cursos ni enlaces.'),
        'max_output_tokens': 1500,
    }
    datos = enviar(f'{endpoint}/openai/v1/responses', cuerpo, {'api-key': clave}, timeout)
    salida, vistos = [], set()
    for url, titulo in citas(datos):
        u = verificar(url, 'Udemy')
        if not u or u in vistos:
            continue
        vistos.add(u)
        titulo = re.sub(r'\s*\|\s*Udemy\s*$', '', titulo).strip() or u.rstrip('/').rsplit('/', 1)[-1].replace('-', ' ')
        salida.append({'competencia': competencia, 'titulo': titulo[:200], 'proveedor': 'Udemy', 'enlace': u,
                       'descripcion': f'Curso de Udemy encontrado para la competencia «{competencia}»: {titulo[:200]}.',
                       'idioma': '', 'fuente': 'busqueda_web'})
        if len(salida) >= limite:
            break
    return salida


def buscar(competencias, existentes=(), fuentes=('Coursera', 'Udemy'), presupuesto=75,
           f_coursera=coursera, f_udemy=udemy):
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
        futuros = [(c, f, ex.submit(funcion[f], c)) for c, f in tareas]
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
