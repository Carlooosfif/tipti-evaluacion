import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
import pytest
from app import recomendador as r, explicaciones, semantica

def curso(codigo='B',sim=.8,relevancia=.75):
    return dict(id=1,codigo=codigo,nombre='Curso',tipo='curso',enlace='https://example.com',
      proveedor='P',duracion_horas=None,semantica={'competencias':[{'formato':'F','competencia':'C','similitud':sim}],
      'puestos':[{'formato':'F','cargo':'Puesto','similitud':relevancia}]})

def puntuar(cursos):
    return r.puntuar([{'competencia':'C','brecha':1,'puntaje':3,'meta':4}],cursos,'F','Puesto','declive','monitoreo')

def test_formula_y_desempate():
    rs=puntuar([curso('B'),curso('A')])
    assert [c['codigo'] for c in rs]==['A','B']
    assert rs[0]['score']==18
    assert rs==puntuar([curso('A'),curso('B')])
    assert not puntuar([curso(sim=.29)])
    assert not puntuar([curso(relevancia=.29)])

@pytest.mark.parametrize('k',[-1,0,11,999,'3',1.5,True])
def test_k(k):
    with pytest.raises(ValueError):r.validar_k(k)

@pytest.mark.parametrize('k,status',[('1',200),('3',200),('10',200),('0',422),('11',422),('-1',422),
    ('3.0',422),('3.5',422),('1e1',422),('abc',422),('99999999999999999999',422),('3&k=10',422)])
def test_k_en_fastapi_sin_reinterpretar(k,status):
    # A07 en la capa FastAPI: '3.0' se aceptaba como 3 con `k: int`.
    from fastapi.testclient import TestClient
    from urllib.parse import quote
    from app import main
    with patch.object(main.recomendador,'plan_para',side_effect=lambda c,k:{'k':k}) as plan:
        resp=TestClient(main.app).get(f'/pdi/X?k={quote(k)}',headers={'X-Service-Token':main.SERVICE_TOKEN})
    assert resp.status_code==status
    if status==200:assert plan.call_args.args==('X',int(k))
    else:assert not plan.called

def test_sin_necesidad():
    assert r.puntuar([{'competencia':'C','brecha':0}], [curso()], 'F','Puesto','declive','monitoreo')==[]

def test_embeddings_offline_reales():
    # Se ejecuta también en un contenedor --network none, sin caché del host.
    # Necesita sentence-transformers (requirements-semantic.txt, solo en la
    # imagen): en el CI ligero, sin PyTorch, se omite en vez de fallar.
    pytest.importorskip('sentence_transformers')
    a=semantica.vector('Comunicación y escucha activa para trabajar en equipo')
    b=semantica.vector('Escuchar al equipo y comunicar las tareas')
    assert len(a)==384 and float(a@b)>.30
    assert (a==semantica.vector('Comunicación y escucha activa para trabajar en equipo')).all()

class MockAzure(BaseHTTPRequestHandler):
    status=200
    finish_reason='stop'
    textos=['La brecha {brecha} en {competencia} y el peso {peso} explican la prioridad. La similitud {similitud} y su relación con el puesto {puesto_nombre} de valor {puesto} aportan pertinencia, con urgencia {urgencia}.']
    calls=[]
    paths=[]
    delay=0
    body_delay=0
    invalid=False
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.calls.append(body)
        self.paths.append(self.path)
        time.sleep(self.delay)
        self.send_response(self.status);self.end_headers()
        try:
            wire=(b'invalid' if self.invalid else json.dumps({'choices':[{'finish_reason':self.finish_reason,'message':{'content':json.dumps({'explicaciones':self.textos})}}],
              'usage':{'prompt_tokens':900,'completion_tokens':800,'completion_tokens_details':{'reasoning_tokens':500}}}).encode())
            self.wfile.write(wire[:10]);self.wfile.flush()
            time.sleep(self.body_delay)
            self.wfile.write(wire[10:])
        except (BrokenPipeError, ConnectionResetError):pass
    def log_message(self,*a):pass

@pytest.fixture
def azure():
    MockAzure.calls=[];MockAzure.status=200;MockAzure.finish_reason='stop'
    MockAzure.paths=[]
    MockAzure.delay=0;MockAzure.body_delay=0;MockAzure.invalid=False
    server=ThreadingHTTPServer(('127.0.0.1',0),MockAzure)
    t=threading.Thread(target=server.serve_forever,daemon=True);t.start()
    with patch.dict(os.environ,{'LLM_PROVIDER':'azure_openai','AZURE_OPENAI_API_KEY':'simulada',
      'AZURE_OPENAI_ENDPOINT':f'http://127.0.0.1:{server.server_port}'}):yield
    server.shutdown();server.server_close()

def test_contrato_http_real_sin_pii_y_con_razonamiento(azure):
    rs,u=explicaciones.redactar(puntuar([curso()]))
    assert rs[0]['proveedor']=='azure_openai'
    assert u['completion_tokens']==800 and u['reasoning_tokens']==500
    body=MockAzure.calls[0]
    assert body['max_completion_tokens']==1200 and body['reasoning_effort']=='low'
    assert not {'max_tokens','temperature','top_p'} & body.keys()
    assert len(MockAzure.calls)==1
    assert MockAzure.paths==['/openai/deployments/gpt-5-mini/chat/completions?api-version=2024-10-21']
    assert not any(x in json.dumps(body) for x in ['cedula','correo','Puesto','example.com'])
    originales=puntuar([curso()])
    assert [{k:v for k,v in x.items() if k not in ('explicacion','proveedor')} for x in rs]==originales

@pytest.mark.parametrize('status',[400,401,429,500,503])
def test_fallo_http_usa_plantilla_sin_reintentos(azure,status):
    MockAzure.status=status
    rs,u=explicaciones.redactar(puntuar([curso()]))
    assert rs[0]['proveedor']=='plantilla' and len(MockAzure.calls)==1

def test_incompleta_conserva_usage(azure):
    MockAzure.finish_reason='length'
    rs,u=explicaciones.redactar(puntuar([curso()]))
    assert rs[0]['proveedor']=='plantilla' and u['reasoning_tokens']==500

def test_timeout_real_sin_reintentos(azure):
    MockAzure.delay=.1
    antes=time.monotonic()
    rs,u=explicaciones.redactar(puntuar([curso()]),timeout=.02)
    assert time.monotonic()-antes<.3 and len(MockAzure.calls)==1
    assert rs[0]['proveedor']=='plantilla' and u['completion_tokens'] is None

def test_json_invalido(azure):
    MockAzure.invalid=True
    rs,u=explicaciones.redactar(puntuar([curso()]))
    assert rs[0]['proveedor']=='plantilla' and len(MockAzure.calls)==1

def test_cuerpo_lento_respeta_presupuesto_total(azure):
    MockAzure.delay=.03;MockAzure.body_delay=.15
    antes=time.monotonic()
    rs,u=explicaciones.redactar(puntuar([curso()]),timeout=.06)
    assert time.monotonic()-antes<.12
    assert rs[0]['proveedor']=='plantilla' and len(MockAzure.calls)==1

def test_umbral_sobre_valor_cuantizado():
    # Revisión 2026-11-09: el umbral se compara con el valor guardado (6 decimales).
    incluido=puntuar([curso(sim=.2999996)])
    assert incluido and incluido[0]['contribuciones'][0]['similitud']==.3
    assert not puntuar([curso(sim=.2999994)])
    assert puntuar([curso(relevancia=.2999996)]) and not puntuar([curso(relevancia=.2999994)])

def test_fallo_proveedor_abre_circuito_en_la_corrida(azure):
    MockAzure.status=503
    planes=[{'recomendaciones':puntuar([curso()])} for _ in range(3)]
    ordenes=[[x['codigo'] for x in p['recomendaciones']] for p in planes]
    r.enriquecer(planes)
    assert len(MockAzure.calls)==1
    assert [p['uso_llm']['estado'] for p in planes]==['fallo_proveedor','circuito_abierto','circuito_abierto']
    assert all(x['proveedor']=='plantilla' and x['explicacion'] for p in planes for x in p['recomendaciones'])
    assert [[x['codigo'] for x in p['recomendaciones']] for p in planes]==ordenes

def test_contrato_invalido_no_abre_circuito(azure):
    originales=MockAzure.textos
    MockAzure.textos=['Sin marcadores ni cifras, texto que no cumple el contrato pedido.']
    try:
        planes=[{'recomendaciones':puntuar([curso()])} for _ in range(2)]
        r.enriquecer(planes)
    finally:
        MockAzure.textos=originales
    assert len(MockAzure.calls)==2
    assert [p['uso_llm']['estado'] for p in planes]==['contrato_invalido']*2

def test_ninguno_no_hace_http():
    with patch.dict(os.environ,{'LLM_PROVIDER':'ninguno'}),patch('urllib.request.urlopen',side_effect=AssertionError):
        assert explicaciones.redactar(puntuar([curso()]))[0][0]['proveedor']=='plantilla'
