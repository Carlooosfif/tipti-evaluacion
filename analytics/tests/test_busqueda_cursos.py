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


def test_cursos_para_persona_ordena_por_brecha_y_explica():
    brechas = [{'competencia': 'Comunicación', 'puntaje': 3.5, 'brecha': 0.5, 'n_evaluaciones': 3},
               {'competencia': 'Liderazgo', 'puntaje': 2.8, 'brecha': 1.2, 'n_evaluaciones': 2},
               {'competencia': 'Ética', 'puntaje': 4.6, 'brecha': 0, 'n_evaluaciones': 3}]
    pedidas = []

    def falso(competencias):
        pedidas.append(competencias)
        return {'candidatos': [
            {'competencia': 'Comunicación', 'titulo': 'C', 'proveedor': 'Coursera', 'enlace': 'https://www.coursera.org/learn/c'},
            {'competencia': 'Liderazgo', 'titulo': 'U', 'proveedor': 'Udemy', 'enlace': 'https://www.udemy.com/course/u/'},
            {'competencia': 'Liderazgo', 'titulo': 'L', 'proveedor': 'Coursera', 'enlace': 'https://www.coursera.org/learn/l'}],
            'avisos': []}
    r = bc.cursos_para_persona(brechas, buscar_fn=falso)
    assert pedidas == [['Liderazgo', 'Comunicación']]   # sin la que no tiene brecha, mayor brecha primero
    assert [c['titulo'] for c in r['cursos']] == ['L', 'U', 'C']
    assert 'Brecha de 1.20 en «Liderazgo»: promedio 2.80 frente a la meta 4 en sus últimas 2 evaluaciones.' == r['cursos'][0]['razon']
    sin = bc.cursos_para_persona([{'competencia': 'Ética', 'puntaje': 4.5, 'brecha': 0}], buscar_fn=falso)
    assert sin['cursos'] == [] and 'Sin brechas' in sin['mensaje']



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
