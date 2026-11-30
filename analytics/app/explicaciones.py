"""Redacción acotada: HTTP real, sin PII ni reintentos. Fallo => plantilla."""
import json
import os
import re
import time
import urllib.request
from urllib.parse import quote

def plantilla(r):
    c = r['contribuciones'][0]
    return (f"Se prioriza por la brecha {c['brecha']:.2f} en {c['competencia']}, "
            f"con peso {c['peso']:.3f} y similitud {c['similitud']:.3f}. "
            f"Su relación semántica con el puesto {r.get('puesto_nombre','del formato')} es {r['relevancia_puesto']:.3f}; "
            f"la urgencia calculada es {r['urgencia']:.2f}. Requiere revisión humana.")

def redactar(recomendaciones, timeout=15):
    resultados = [dict(r, explicacion=plantilla(r), proveedor='plantilla') for r in recomendaciones]
    uso = {'estado': 'ninguno', 'prompt_tokens': 0, 'completion_tokens': 0, 'reasoning_tokens': 0}
    if not resultados or os.getenv('LLM_PROVIDER', 'azure_openai') == 'ninguno':
        return resultados, uso
    clave = os.getenv('AZURE_OPENAI_API_KEY')
    if os.getenv('LLM_PROVIDER', 'azure_openai') != 'azure_openai' or not clave:
        return resultados, dict(uso, estado='sin_configuracion')
    evidencias = [{'curso': f'curso_{i+1}', 'brecha': r['contribuciones'][0]['brecha'],
      'peso': r['contribuciones'][0]['peso'], 'similitud': r['contribuciones'][0]['similitud'],
      'puesto': r['relevancia_puesto'], 'urgencia': r['urgencia']} for i,r in enumerate(resultados)]
    instruccion = ('Redacta en español dos frases breves por curso SOLO sobre las cifras dadas. '
      'Devuelve JSON {"explicaciones":["...",...]}, en el mismo orden. '
      'Usa EXACTAMENTE los marcadores {competencia}, {puesto_nombre}, {brecha}, {peso}, {similitud}, {puesto}, {urgencia}; '
      'no escribas cifras ni nombres. Explica necesidad por brecha y peso, y utilidad para el puesto '
      'por similitud, sin garantizar mejoras ni inferir funciones, causas o cualidades personales. '
      'No recomiendes decisiones laborales. No agregues cursos ni cambies el orden.')
    payload = {'messages':[{'role':'developer','content':instruccion},
                            {'role':'user','content':json.dumps(evidencias)}],
               'max_completion_tokens':1200, 'reasoning_effort':'low',
               'response_format': {'type':'json_object'}}
    endpoint = os.getenv('AZURE_OPENAI_ENDPOINT', 'https://carlosochoa-0436-resource.openai.azure.com/').rstrip('/')
    deployment = quote(os.getenv('AZURE_OPENAI_DEPLOYMENT','gpt-5-mini'), safe='')
    version = quote(os.getenv('AZURE_OPENAI_API_VERSION','2024-10-21'), safe='')
    url = f'{endpoint}/openai/deployments/{deployment}/chat/completions?api-version={version}'
    uso = {'estado':'intentado','prompt_tokens':None,'completion_tokens':None,'reasoning_tokens':None}
    fase = 'transporte'   # transporte/HTTP => fallo_proveedor (abre el circuito)
    try:
        plazo = time.monotonic()+min(15,timeout)
        req = urllib.request.Request(url, json.dumps(payload).encode(),
              {'api-key':clave,'Content-Type':'application/json'}, method='POST')
        with urllib.request.urlopen(req, timeout=min(15,timeout)) as resp:
            contenido=bytearray()
            # Un timeout por lectura no basta: el proveedor puede enviar cabeceras
            # y luego el cuerpo lentamente. Reducir el tiempo restante en cada read1.
            while resp.fp is not None:
                restante=plazo-time.monotonic()
                if restante<=0:
                    raise TimeoutError('plazo')
                resp.fp.raw._sock.settimeout(restante)
                fragmento=resp.read1(min(16384,128001-len(contenido)))
                if not fragmento:
                    break
                contenido.extend(fragmento)
                if len(contenido)>128000:
                    raise ValueError('respuesta demasiado grande')
            data = json.loads(contenido)
        fase = 'contrato'
        u = data.get('usage', {})
        uso = {'estado':'respuesta', 'prompt_tokens':u.get('prompt_tokens'),
               'completion_tokens':u.get('completion_tokens'),
               'reasoning_tokens':u.get('completion_tokens_details',{}).get('reasoning_tokens')}
        choice = data['choices'][0]
        if choice['finish_reason'] != 'stop':
            return resultados, dict(uso, estado='incompleta')
        textos = json.loads(choice['message']['content'])['explicaciones']
        if not isinstance(textos,list) or len(textos) != len(resultados):
            raise ValueError('contrato')
        for i,t in enumerate(textos):
            if not isinstance(t,str) or len(t)>900 or len(t)<30 or re.search(r'\d|@|https?://',t):
                raise ValueError('contenido')
            campos = set(re.findall(r'\{([^}]+)\}',t))
            if campos != {'competencia','puesto_nombre','brecha','peso','similitud','puesto','urgencia'}:
                raise ValueError('marcadores')
            ev = evidencias[i]
            valores={k:f'{v:.3f}' for k,v in ev.items() if k != 'curso'}
            valores.update(competencia=recomendaciones[i]['contribuciones'][0]['competencia'],
                           puesto_nombre=recomendaciones[i].get('puesto_nombre','del formato'))
            resultados[i]['explicacion'] = t.format(**valores)
            resultados[i]['proveedor'] = 'azure_openai'
        return resultados, dict(uso, estado='ok')
    except Exception:
        estado = 'fallo_proveedor' if fase == 'transporte' else 'contrato_invalido'
        return [dict(r, explicacion=plantilla(r), proveedor='plantilla') for r in recomendaciones], dict(uso,estado=estado)
