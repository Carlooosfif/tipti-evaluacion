"""Búsqueda de cursos en internet (2026-12-02): solo fuentes reales y verificadas."""
import pytest
from app import busqueda_cursos as bc


def test_verificar_acepta_solo_paginas_de_curso_del_proveedor():
    assert bc.verificar('https://coursera.org/learn/trabajo-en-equipo?utm=x#a', 'Coursera') == 'https://www.coursera.org/learn/trabajo-en-equipo'
    assert bc.verificar('http://www.udemy.com/course/liderazgo-efectivo/', 'Udemy') == 'https://www.udemy.com/course/liderazgo-efectivo/'
    for malo in ['https://www.udemy.com/courses/search/?q=x', 'https://udemy.com.evil.io/course/x/',
                 'https://www.coursera.org/search?query=x', 'javascript:alert(1)', 'https://www.udemy.com/course/../../x']:
        assert bc.verificar(malo, 'Udemy') is None and bc.verificar(malo, 'Coursera') is None


def test_coursera_por_busqueda_web_solo_paginas_de_curso_citadas(monkeypatch):
    # La búsqueda por palabra de la API de Coursera responde 405 (2026-12-09):
    # Coursera usa la misma búsqueda web verificada que Udemy.
    monkeypatch.setenv('AZURE_OPENAI_API_KEY', 'k')
    monkeypatch.setenv('AZURE_OPENAI_ENDPOINT', 'https://recurso.openai.azure.com')
    enviado = {}

    def falso(url, cuerpo, cabeceras, timeout):
        enviado.update(cuerpo=cuerpo)
        return {'output': [{'type': 'message', 'content': [{'type': 'output_text', 'text': 'x', 'annotations': [
            {'type': 'url_citation', 'url': 'https://www.coursera.org/learn/trabajo-en-equipo?utm_source=x', 'title': 'Trabajo en equipo | Coursera'},
            {'type': 'url_citation', 'url': 'https://www.coursera.org/search?query=equipo', 'title': 'Búsqueda'},
            {'type': 'url_citation', 'url': 'https://www.udemy.com/course/otro/', 'title': 'Otro proveedor'}]}]}]}
    r = bc.coursera('Trabajo en equipo', enviar=falso)
    assert 'coursera.org' in enviado['cuerpo']['input'] and 'Trabajo en equipo' in enviado['cuerpo']['input']
    assert [(c['titulo'], c['enlace'], c['proveedor']) for c in r] == [
        ('Trabajo en equipo', 'https://www.coursera.org/learn/trabajo-en-equipo', 'Coursera')]


def test_udemy_usa_solo_las_citas_de_la_busqueda_y_no_el_texto_del_modelo(monkeypatch):
    monkeypatch.setenv('AZURE_OPENAI_API_KEY', 'k')
    monkeypatch.setenv('AZURE_OPENAI_ENDPOINT', 'https://recurso.openai.azure.com/')
    enviado = {}

    def falso(url, cuerpo, cabeceras, timeout):
        enviado.update(url=url, cuerpo=cuerpo)
        return {'output': [{'type': 'web_search_call'}, {'type': 'message', 'content': [{
            'type': 'output_text', 'text': 'Te recomiendo https://www.udemy.com/course/inventado/ y otros.',
            'annotations': [
                {'type': 'url_citation', 'url': 'https://www.udemy.com/course/comunicacion-asertiva/?couponCode=X', 'title': 'Comunicación asertiva | Udemy'},
                {'type': 'url_citation', 'url': 'https://blog.ejemplo.com/cursos', 'title': 'Blog'},
                {'type': 'url_citation', 'url': 'https://www.udemy.com/course/comunicacion-asertiva/', 'title': 'Duplicado'}]}]}]}
    r = bc.udemy('Comunicación', enviar=falso)
    assert enviado['url'] == 'https://recurso.openai.azure.com/openai/v1/responses'
    assert enviado['cuerpo']['tools'] == [{'type': 'web_search'}]
    assert 'Comunicación' in enviado['cuerpo']['input']
    assert [(c['titulo'], c['enlace']) for c in r] == [('Comunicación asertiva', 'https://www.udemy.com/course/comunicacion-asertiva/')]


def test_udemy_sin_configuracion_no_llama():
    import os
    clave = os.environ.pop('AZURE_OPENAI_API_KEY', None)
    try:
        with pytest.raises(RuntimeError):
            bc.udemy('X', enviar=lambda *a: pytest.fail('no debía llamar'))
    finally:
        if clave is not None:
            os.environ['AZURE_OPENAI_API_KEY'] = clave


def test_buscar_omite_existentes_y_duplicados_y_reporta_fuentes_caidas():
    def cou(c):
        return [{'competencia': c, 'titulo': 'A', 'proveedor': 'Coursera', 'enlace': 'https://www.coursera.org/learn/a',
                 'descripcion': 'd', 'idioma': 'es', 'fuente': 'api_coursera'}]

    def ude(c):
        raise RuntimeError('búsqueda web sin configurar')
    r = bc.buscar(['Liderazgo', 'Liderazgo', 'Comunicación', ''], existentes=['https://coursera.org/learn/a?x=1'],
                  f_coursera=cou, f_udemy=ude, cache=False)
    assert r['competencias'] == ['Liderazgo', 'Comunicación']
    assert r['candidatos'] == []                       # ya estaba en el catálogo
    assert len(r['avisos']) == 2 and 'Udemy' in r['avisos'][0]
    r2 = bc.buscar(['Liderazgo', 'Comunicación'], f_coursera=cou, f_udemy=ude, cache=False)
    assert len(r2['candidatos']) == 1                  # mismo enlace para dos competencias: una vez



def test_cache_por_fuente_y_competencia_no_guarda_fallos():
    bc._cache.clear()
    llamadas = []

    def cou(c):
        llamadas.append(c)
        return []
    bc.buscar(['Liderazgo'], fuentes=('Coursera',), f_coursera=cou)
    bc.buscar(['liderazgo'], fuentes=('Coursera',), f_coursera=cou)
    assert llamadas == ['Liderazgo']                   # la segunda vino de la caché

    def falla(c):
        llamadas.append('falla')
        raise RuntimeError('caída')
    bc.buscar(['Ventas'], fuentes=('Coursera',), f_coursera=falla)
    bc.buscar(['Ventas'], fuentes=('Coursera',), f_coursera=falla)
    assert llamadas.count('falla') == 2                # un fallo no se guarda
    bc._cache.clear()


def _falso(pedidas):
    def f(competencias, refrescar=False):
        pedidas.append((list(competencias), refrescar))
        return {'candidatos': [
            {'competencia': 'Comunicación', 'titulo': 'C', 'proveedor': 'Coursera', 'enlace': 'https://www.coursera.org/learn/c'},
            {'competencia': 'Liderazgo', 'titulo': 'U', 'proveedor': 'Udemy', 'enlace': 'https://www.udemy.com/course/u/'},
            {'competencia': 'Liderazgo', 'titulo': 'L', 'proveedor': 'Coursera', 'enlace': 'https://www.coursera.org/learn/l'}],
            'avisos': []}
    return f


COMPS = [{'competencia': 'Comunicación', 'puntaje': 3.5, 'brecha': 0.5, 'n_evaluaciones': 3},
         {'competencia': 'Liderazgo', 'puntaje': 2.8, 'brecha': 1.2, 'n_evaluaciones': 2},
         {'competencia': 'Ética', 'puntaje': 4.6, 'brecha': 0, 'n_evaluaciones': 3},
         {'competencia': 'Agilidad', 'puntaje': 4.0, 'brecha': 0, 'n_evaluaciones': 3}]


def test_estable_refuerza_solo_bajo_meta_y_muestra_todas():
    pedidas = []
    r = bc.cursos_para_persona({'competencias': COMPS, 'periodos': ['2026-Q2'], 'formato': 'F1'},
                               {'etiqueta': 'estable', 'ultimo': 3.8}, buscar_fn=_falso(pedidas))
    assert pedidas == [([('Liderazgo', 'intermedio'), ('Comunicación', 'avanzado')], False)]
    assert [c['competencia'] for c in r['competencias']] == ['Ética', 'Agilidad', 'Comunicación', 'Liderazgo']
    assert [c['estado'] for c in r['competencias']] == ['en_meta', 'en_meta', 'bajo_meta', 'bajo_meta']
    assert [c['titulo'] for c in r['cursos']] == ['L', 'U', 'C']
    assert r['cursos'][0]['razon'] == 'Liderazgo: 2.8 de 4. Nivel intermedio.'
    assert r['por_que'] == 'Están bajo la meta: Liderazgo, Comunicación.'


def test_declive_completa_con_las_mas_bajas_y_nivel_introductorio():
    """Caso de la prueba de Valeria: 0 en una evaluación solo de objetivos.
    Sus competencias casi no tienen brecha, pero su tendencia es declive."""
    pedidas = []
    comps = [{'competencia': 'Agilidad', 'puntaje': 3.125, 'brecha': 0.875, 'n_evaluaciones': 2},
             {'competencia': 'Determinación', 'puntaje': 4.0, 'brecha': 0, 'n_evaluaciones': 2},
             {'competencia': 'Innovación', 'puntaje': 4.0, 'brecha': 0, 'n_evaluaciones': 2},
             {'competencia': 'Ética', 'puntaje': 4.5, 'brecha': 0, 'n_evaluaciones': 2}]
    r = bc.cursos_para_persona({'competencias': comps}, {'etiqueta': 'declive', 'ultimo': 0.0},
                               buscar_fn=_falso(pedidas), refrescar=True)
    assert pedidas == [([('Agilidad', 'introductorio'), ('Determinación', 'introductorio'),
                         ('Innovación', 'introductorio')], True)]
    refuerzo = {c['competencia']: c['reforzar'] for c in r['competencias']}
    assert refuerzo == {'Agilidad': 'brecha', 'Determinación': 'tendencia', 'Innovación': 'tendencia', 'Ética': None}
    assert r['por_que'].startswith('Su resultado general viene bajando (último: 0.00). Está bajo la meta en Agilidad.')
    assert 'prevención' in r['por_que']


def test_ultimo_bajo_meta_general_tambien_alerta():
    r = bc.cursos_para_persona({'competencias': COMPS[2:]}, {'etiqueta': 'estable', 'ultimo': 2.5},
                               buscar_fn=_falso([]))
    assert [c['competencia'] for c in r['competencias'] if c['reforzar']] == ['Ética', 'Agilidad']
    assert r['por_que'].startswith('Su último resultado general (2.50) está bajo la meta de 3.')


def test_sin_brechas_ni_alerta_no_busca():
    pedidas = []
    r = bc.cursos_para_persona({'competencias': COMPS[2:]}, {'etiqueta': 'mejora_sostenida', 'ultimo': 4.2},
                               buscar_fn=_falso(pedidas))
    assert pedidas == [] and r['cursos'] == [] and 'Cumple la meta' in r['mensaje']
    assert len(r['competencias']) == 2
    vacio = bc.cursos_para_persona({'competencias': []}, None, buscar_fn=_falso(pedidas))
    assert pedidas == [] and 'Todavía no tiene' in vacio['mensaje']


def test_internos_primero_por_similitud_en_su_formato():
    def sem(f, comp, s):
        return {'competencias': [{'formato': f, 'competencia': comp, 'similitud': s}]}
    catalogo = [{'id': 1, 'nombre': 'Taller interno de liderazgo', 'proveedor': 'Tipti', 'enlace': 'https://intra/1',
                 'semantica': sem('F1', 'Liderazgo', 0.62)},
                {'id': 2, 'nombre': 'Otro formato', 'proveedor': 'Tipti', 'enlace': None,
                 'semantica': sem('F2', 'Liderazgo', 0.9)},
                {'id': 3, 'nombre': 'Poco relacionado', 'proveedor': 'Tipti', 'enlace': None,
                 'semantica': sem('F1', 'Liderazgo', 0.12)}]
    r = bc.cursos_para_persona({'competencias': COMPS, 'formato': 'F1'}, {'etiqueta': 'estable', 'ultimo': 3.6},
                               buscar_fn=_falso([]), catalogo=catalogo)
    assert [c['titulo'] for c in r['internos']] == ['Taller interno de liderazgo']
    assert r['internos'][0]['interno'] and r['internos'][0]['razon'].startswith('Liderazgo:')
    assert all(not c.get('interno') for c in r['cursos'])


def test_nivel_del_curso():
    assert bc.nivel_curso(2.5, 'estable') == 'introductorio'
    assert bc.nivel_curso(0.3, 'declive') == 'introductorio'
    assert bc.nivel_curso(1.2, 'volatil') == 'intermedio'
    assert bc.nivel_curso(0.4, None) == 'avanzado'


def test_cache_por_nivel_y_buscar_de_nuevo():
    bc._cache.clear()
    llamadas = []

    def f(c, nivel=None):
        llamadas.append((c, nivel))
        return [{'competencia': c, 'titulo': 't', 'proveedor': 'Coursera', 'enlace': f'https://www.coursera.org/learn/{len(llamadas)}'}]
    bc.buscar([('Ventas', 'avanzado')], fuentes=('Coursera',), f_coursera=f)
    bc.buscar([('Ventas', 'avanzado')], fuentes=('Coursera',), f_coursera=f)
    assert llamadas == [('Ventas', 'avanzado')]                     # segunda vez desde la caché
    bc.buscar([('Ventas', 'introductorio')], fuentes=('Coursera',), f_coursera=f)
    assert len(llamadas) == 2                                       # otro nivel, otra búsqueda
    r = bc.buscar([('Ventas', 'avanzado')], fuentes=('Coursera',), f_coursera=f, refrescar=True)
    assert len(llamadas) == 3 and r['candidatos'][0]['enlace'].endswith('/3')
    assert bc.buscar([('Ventas', 'avanzado')], fuentes=('Coursera',), f_coursera=f)['candidatos'][0]['enlace'].endswith('/3')
    bc._cache.clear()


def test_el_nivel_viaja_en_el_pedido(monkeypatch):
    monkeypatch.setenv('AZURE_OPENAI_API_KEY', 'k')
    monkeypatch.setenv('AZURE_OPENAI_ENDPOINT', 'https://recurso.openai.azure.com')
    cuerpos = []

    def enviar(url, cuerpo, cab, t):
        cuerpos.append(cuerpo)
        return {'output': [{'type': 'message', 'content': [{'annotations': [
            {'type': 'url_citation', 'url': 'https://www.coursera.org/learn/agile', 'title': 'Agile | Coursera'}]}]}]}
    r = bc.busqueda_web('Agilidad', 'Coursera', enviar=enviar, nivel='introductorio')
    assert 'introductorio' in cuerpos[0]['input'] and r[0]['nivel'] == 'introductorio'


def test_sin_citas_es_aviso_y_no_se_guarda_en_cache(monkeypatch):
    monkeypatch.setenv('AZURE_OPENAI_API_KEY', 'k')
    monkeypatch.setenv('AZURE_OPENAI_ENDPOINT', 'https://recurso.openai.azure.com')
    vacia = lambda *a: {'status': 'incomplete', 'incomplete_details': {'reason': 'max_output_tokens'}, 'output': []}
    with pytest.raises(RuntimeError, match='max_output_tokens'):
        bc.udemy('Liderazgo', enviar=vacia)
    bc._cache.clear()
    r = bc.buscar(['Liderazgo'], fuentes=('Udemy',), f_udemy=lambda c: bc.udemy(c, enviar=vacia))
    assert r['candidatos'] == [] and 'max_output_tokens' in r['avisos'][0] and not bc._cache


def test_subdominio_de_idioma_de_coursera_se_normaliza():
    assert bc.verificar('https://es.coursera.org/learn/liderazgo', 'Coursera') == 'https://www.coursera.org/learn/liderazgo'


def test_sin_cursos_devuelve_la_ficha_sin_buscar():
    pedidas = []
    r = bc.cursos_para_persona({'competencias': COMPS}, {'etiqueta': 'estable', 'ultimo': 3.8},
                               buscar_fn=_falso(pedidas), con_cursos=False)
    assert pedidas == [] and r['cursos_pendientes'] and r['por_que'] and len(r['competencias']) == 4
