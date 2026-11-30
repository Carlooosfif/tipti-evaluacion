"""Pruebas destructivas SOLO con DSN de la pila exclusiva IA."""
import os
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
import numpy as np
import psycopg2
import psycopg2.errors
import pytest
from app import modelo
from app.preentreno import cohorte_sintetica
from app.features import features_por_colaborador, etiquetas_debiles

DSN=os.getenv('IA_TEST_DATABASE')
pytestmark=pytest.mark.skipif(not DSN,reason='Requiere pila PostgreSQL IA desechable')

def conectar():
    conn=psycopg2.connect(DSN)
    with conn.cursor() as c:
        c.execute('SELECT current_database()')
        assert c.fetchone()[0]=='tipti_ia_reco_test'
    return conn

def activo():
    with conectar() as conn,conn.cursor() as c:
        c.execute('SELECT id,artefacto,artefacto_sha256 FROM modelo_versiones WHERE activo')
        return c.fetchone()

def datos():
    x=features_por_colaborador(cohorte_sintetica())
    return x,etiquetas_debiles(x)

def test_activacion_fallida_conserva_anterior():
    antes=activo()
    with conectar() as conn,conn.cursor() as c:
        c.execute('''CREATE FUNCTION public.ia_test_modelo_fallo() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'fallo de insercion'; END $$;
          CREATE TRIGGER ia_test_modelo_fallo BEFORE INSERT ON modelo_versiones
          FOR EACH ROW EXECUTE FUNCTION public.ia_test_modelo_fallo()''')
    try:
        x,y=datos()
        with pytest.raises(psycopg2.Error):modelo.entrenar_con(x,y)
        assert activo()==antes
    finally:
        with conectar() as conn,conn.cursor() as c:
            c.execute('DROP TRIGGER ia_test_modelo_fallo ON modelo_versiones; DROP FUNCTION public.ia_test_modelo_fallo()')

def test_entrenamientos_concurrentes_archivos_distintos():
    x,y=datos()
    # Mantener hiperparámetros del RF, limitar paralelismo exterior a dos.
    with ThreadPoolExecutor(max_workers=2) as pool:
        resultados=list(pool.map(lambda _:modelo.entrenar_con(x,y),range(2)))
    assert all(r['apto_para_produccion'] for r in resultados)
    with conectar() as conn,conn.cursor() as c:
        c.execute('SELECT artefacto FROM modelo_versiones WHERE id=ANY(%s)',([r['modelo_version_id'] for r in resultados],))
        rutas=[f[0] for f in c.fetchall()]
        assert len(set(rutas))==2
        c.execute('SELECT count(*) FROM modelo_versiones WHERE activo')
        assert c.fetchone()[0]==1
    assert all(os.path.isfile(ruta) for ruta in rutas)

def vigentes():
    with conectar() as conn,conn.cursor() as c:
        c.execute('SELECT cedula,hasta_periodo FROM clasificaciones_tendencia WHERE vigente ORDER BY cedula')
        return c.fetchall()

def test_rechazo_conserva_activo_bytes_y_vigencias():
    # A01 contra PostgreSQL: un candidato no apto no toca la versión activa,
    # ni su archivo, ni las clasificaciones publicadas.
    antes=activo()
    with open(antes[1],'rb') as f:bytes_antes=f.read()
    publicadas=vigentes()
    x,y=datos()
    with patch.object(modelo,'cross_val_predict',return_value=np.array(['invalida']*len(x))):
        r=modelo.entrenar_con(x,y)
    assert not r['apto_para_produccion']
    assert activo()==antes and vigentes()==publicadas
    with open(antes[1],'rb') as f:assert f.read()==bytes_antes
    with conectar() as conn,conn.cursor() as c:
        c.execute('SELECT activo,artefacto FROM modelo_versiones WHERE id=%s',(r['modelo_version_id'],))
        assert c.fetchone()==(False,None)

def test_ch02_borrar_ultimo_periodo_perder_minimo_y_vaciar():
    # CH-02 (docs/revisiones/2026-11-08-csv-historial.md): tras borrar datos y
    # reclasificar, una persona no queda con dos clasificaciones vigentes ni con
    # una sin respaldo, y un conjunto sin candidatos no llama a predict.
    from app import db, main
    real=db.historico_evaluaciones()
    modelo.clasificar_todos()
    base=dict(vigentes())
    assert len(base)==real.cedula.nunique()>=2
    a,b=sorted(base)[:2]
    # A pierde su último período (el horizonte RETROCEDE); B queda con un punto.
    sin_ultimo=real.drop(real.index[real.cedula==a][-1])
    reducido=sin_ultimo.drop(sin_ultimo.index[sin_ultimo.cedula==b][1:]).reset_index(drop=True)
    try:
        with patch.object(db,'historico_evaluaciones',return_value=reducido):
            r=modelo.clasificar_todos()
        v=dict(vigentes())
        assert b not in v and r['vigencias_retiradas']==1
        assert v[a]<base[a]                       # vigente = horizonte actual, no el viejo
        with conectar() as conn,conn.cursor() as c:
            c.execute('SELECT count(*) FROM clasificaciones_tendencia WHERE cedula=%s',(a,))
            assert c.fetchone()[0]>=2               # el horizonte viejo queda como historial
        lista=main.tendencias()
        assert len(lista)==len({f['cedula'] for f in lista})==len(base)-1
        assert {f['cedula']:f['hasta_periodo'] for f in lista}[a]==v[a]
        # Conjunto vacío: sin predict ni error; nadie conserva una conclusión.
        with patch.object(db,'historico_evaluaciones',return_value=real.iloc[0:0]), \
             patch('sklearn.ensemble.RandomForestClassifier.predict',side_effect=AssertionError('predict')):
            r=modelo.clasificar_todos()
        assert r['clasificados']==0 and r['vigencias_retiradas']==len(base)-1
        assert vigentes()==[] and main.tendencias()==[]
        # El índice único parcial lo hace estructural, no solo protocolo.
        with conectar() as conn,conn.cursor() as c:
            c.execute('UPDATE clasificaciones_tendencia SET vigente=TRUE WHERE cedula=%s',(a,))
            pytest.fail('dos vigentes admitidas')
    except psycopg2.errors.UniqueViolation:
        pass
    finally:
        modelo.clasificar_todos()
    assert dict(vigentes())==base

def test_clasificacion_lote_revierte_al_fallar_fila():
    with conectar() as conn,conn.cursor() as c:
        c.execute("SELECT id,features,generado_en FROM clasificaciones_tendencia ORDER BY id")
        antes=c.fetchall()
        c.execute('''CREATE FUNCTION public.ia_test_clasificar_fallo() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN IF NEW.cedula=(SELECT max(cedula) FROM clasificaciones_tendencia) THEN
          RAISE EXCEPTION 'fallo de fila'; END IF; RETURN NEW; END $$;
          CREATE TRIGGER ia_test_clasificar_fallo BEFORE INSERT OR UPDATE ON clasificaciones_tendencia
          FOR EACH ROW EXECUTE FUNCTION public.ia_test_clasificar_fallo()''')
    try:
        with pytest.raises(psycopg2.Error):modelo.clasificar_todos()
        with conectar() as conn,conn.cursor() as c:
            c.execute('SELECT id,features,generado_en FROM clasificaciones_tendencia ORDER BY id')
            assert c.fetchall()==antes
    finally:
        with conectar() as conn,conn.cursor() as c:
            c.execute('DROP TRIGGER ia_test_clasificar_fallo ON clasificaciones_tendencia; DROP FUNCTION public.ia_test_clasificar_fallo()')
