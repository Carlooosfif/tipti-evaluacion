"""Búsqueda de cursos en internet (2026-12-02): solo fuentes reales y verificadas."""
import pytest
from app import busqueda_cursos as bc


def test_verificar_acepta_solo_paginas_de_curso_del_proveedor():
    assert bc.verificar('https://coursera.org/learn/trabajo-en-equipo?utm=x#a', 'Coursera') == 'https://www.coursera.org/learn/trabajo-en-equipo'
    assert bc.verificar('http://www.udemy.com/course/liderazgo-efectivo/', 'Udemy') == 'https://www.udemy.com/course/liderazgo-efectivo/'
    for malo in ['https://www.udemy.com/courses/search/?q=x', 'https://udemy.com.evil.io/course/x/',
                 'https://www.coursera.org/search?query=x', 'javascript:alert(1)', 'https://www.udemy.com/course/../../x']:
        assert bc.verificar(malo, 'Udemy') is None and bc.verificar(malo, 'Coursera') is None


def test_coursera_construye_el_enlace_con_el_slug_y_prefiere_espanol():
    def falso(url, timeout):
        assert 'query=Trabajo+en+equipo' in url and 'q=search' in url
        return {'elements': [
            {'slug': 'teamwork', 'name': 'Teamwork Skills', 'description': 'Collaboration', 'primaryLanguages': ['en']},
            {'slug': 'trabajo-en-equipo', 'name': 'Trabajo en equipo', 'description': ' Colaborar\n bien ', 'primaryLanguages': ['es']},
            {'slug': 'Mal Slug!', 'name': 'Inválido', 'primaryLanguages': ['es']}]}
    r = bc.coursera('Trabajo en equipo', obtener=falso)
    assert [c['enlace'] for c in r] == ['https://www.coursera.org/learn/trabajo-en-equipo', 'https://www.coursera.org/learn/teamwork']
    assert r[0]['descripcion'] == 'Colaborar bien' and r[0]['idioma'] == 'es' and r[0]['fuente'] == 'api_coursera'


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
                  f_coursera=cou, f_udemy=ude)
    assert r['competencias'] == ['Liderazgo', 'Comunicación']
    assert r['candidatos'] == []                       # ya estaba en el catálogo
    assert len(r['avisos']) == 2 and 'Udemy' in r['avisos'][0]
    r2 = bc.buscar(['Liderazgo', 'Comunicación'], f_coursera=cou, f_udemy=ude)
    assert len(r2['candidatos']) == 1                  # mismo enlace para dos competencias: una vez
