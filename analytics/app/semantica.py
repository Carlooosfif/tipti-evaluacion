"""MiniLM local CPU. Ninguna descarga durante ejecución."""
import os
import hashlib
import threading
import numpy as np

MODELO = 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2'
_modelo = None
_lock = threading.Lock()

def modelo():
    global _modelo
    with _lock:
        if _modelo is None:
            from sentence_transformers import SentenceTransformer
            _modelo = SentenceTransformer(os.getenv('EMBEDDINGS_MODEL_PATH', '/opt/embedding-model'),
                                          device='cpu', local_files_only=True)
        return _modelo

def vector(texto):
    m = modelo()
    # Fragmentos de tokens, sin truncamiento silencioso de descripciones largas.
    ids = m.tokenizer.encode(texto, add_special_tokens=False)
    fragmentos = [m.tokenizer.decode(ids[i:i+100], skip_special_tokens=True)
                  for i in range(0, max(1, len(ids)), 80)]
    v = np.mean(m.encode(fragmentos, batch_size=8, normalize_embeddings=True), axis=0)
    norma = np.linalg.norm(v)
    return v / norma if norma else v

def perfiles():
    from . import db
    return db.ejecutar('''SELECT f.codigo AS formato, f.nombre AS nombre_formato,
      cc.competencia, string_agg(ci.descripcion,'; ' ORDER BY ci.orden) AS items
      FROM formatos f JOIN catalogo_competencias cc ON cc.formato_id=f.id
      JOIN catalogo_competencia_items ci ON ci.competencia_id=cc.id
      GROUP BY f.codigo,f.nombre,cc.competencia ORDER BY f.codigo,cc.competencia''', fetch=True)

def preparar(cursos):
    from . import db
    datos = perfiles()
    puestos = db.ejecutar('''SELECT DISTINCT formato_codigo AS formato, COALESCE(cargo,'') AS cargo
       FROM colaboradores WHERE activo_app AND formato_codigo IS NOT NULL
       ORDER BY formato_codigo, cargo''', fetch=True)
    comp = [(r, vector(r['competencia'] + ': ' + r['items'])) for r in datos]
    perfiles_puesto = []
    for p in puestos:
        texto = p['cargo'] + '; ' + '; '.join(r['nombre_formato'] + ': ' + r['competencia'] + ': ' + r['items']
                                             for r in datos if r['formato'] == p['formato'])
        perfiles_puesto.append((p, vector(texto)))
    salida = []
    for c in cursos:
        texto = c['titulo'] + '. ' + c['descripcion']
        v = vector(texto)
        salida.append({'modelo': MODELO, 'texto_sha256': hashlib.sha256(texto.encode()).hexdigest(),
          'vector': v.tolist(), 'competencias': [dict(r, similitud=round(float(v @ w), 6)) for r,w in comp],
          'puestos': [dict(p, similitud=round(float(v @ w), 6)) for p,w in perfiles_puesto]})
    return salida
