import hashlib
from contextlib import contextmanager
from unittest.mock import patch
import numpy as np
import pytest
from app import modelo, db
from app.preentreno import cohorte_sintetica
from app.features import features_por_colaborador, etiquetas_debiles

@pytest.fixture
def datos():
    x=features_por_colaborador(cohorte_sintetica())
    return x,etiquetas_debiles(x)

def test_rechazo_no_escribe_artefacto(tmp_path,datos):
    x,y=datos
    ruta=tmp_path/'rf_tendencia.joblib';ruta.write_bytes(b'original')
    class Cursor:
        sql=[]
        def __enter__(self):return self
        def __exit__(self,*a):pass
        def execute(self,sql,args=None):self.sql.append(sql)
        def fetchone(self):return (2,)
    cur=Cursor()
    class Conn(Cursor):
        def cursor(self):return cur
    with patch.object(modelo,'RUTA_MODELO',str(ruta)),patch.object(db,'conexion',return_value=Conn()), \
         patch.object(modelo,'cross_val_predict',return_value=np.array(['invalida']*len(x))), \
         patch.object(modelo.joblib,'dump') as dump:
        result=modelo.entrenar_con(x,y)
    assert not result['apto_para_produccion'] and not dump.called
    assert ruta.read_bytes()==b'original'
    assert not any('UPDATE modelo_versiones' in sql for sql in cur.sql)

class CursorFalso:
    def __init__(self,devuelve=()):self.sql=[];self.devuelve=list(devuelve)
    def __enter__(self):return self
    def __exit__(self,*a):pass
    def execute(self,sql,args=None):self.sql.append(sql)
    def fetchall(self):return self.devuelve
    def fetchone(self):return None
    def cursor(self):return self

def test_clasificacion_sin_datos_no_predict_y_retira_vigencia(tmp_path):
    # A03 + CH-02: sin candidatos no hay predict, pero la corrida se publica y
    # retira la vigencia de quien la tenía (no queda una conclusión sin respaldo).
    ruta=tmp_path/'v1.joblib';ruta.write_bytes(b'modelo')
    import pandas as pd
    cur=CursorFalso(devuelve=[('A',),('B',)])
    with patch.object(db,'ejecutar',return_value=[{'id':1,'artefacto':str(ruta),
         'artefacto_sha256':hashlib.sha256(b'modelo').hexdigest()}]), \
         patch.object(db,'historico_evaluaciones',return_value=pd.DataFrame(columns=['cedula','nivel','orden_periodo','puntaje_final'])), \
         patch.object(db,'frecuencia_vigente',return_value='trimestral'),patch.object(modelo.joblib,'load') as load, \
         patch.object(db,'conexion',return_value=cur):
        r=modelo.clasificar_todos()
    assert r['clasificados']==0 and r['motivo']=='Histórico insuficiente'
    assert not load.return_value.predict.called and not load.return_value.predict_proba.called
    assert r['vigencias_retiradas']==2
    assert any('SET vigente=FALSE' in s for s in cur.sql)
    assert not any('INSERT INTO clasificaciones_tendencia' in s for s in cur.sql)

def test_modelo_alterado_rechazado(tmp_path):
    ruta=tmp_path/'v1.joblib';ruta.write_bytes(b'alterado')
    with patch.object(db,'ejecutar',return_value=[{'id':1,'artefacto':str(ruta),'artefacto_sha256':'otra'}]):
        with pytest.raises(ValueError,match='no coincide'):modelo.clasificar_todos()
