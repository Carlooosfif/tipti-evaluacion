import React,{useEffect,useState} from 'react';
import {api,enviarArchivo,descargarAutenticado} from '../api.js';
export default function CatalogoCursos(){
  const [archivo,setArchivo]=useState(null),[preview,setPreview]=useState(null),[cursos,setCursos]=useState([]),[mensaje,setMensaje]=useState(''),[ocupado,setOcupado]=useState(false);
  const cargar=()=>api('/analitica/catalogo').then(setCursos).catch(e=>setMensaje(e.message));
  useEffect(()=>{cargar();},[]);
  async function descargar(tipo){
    const r=await descargarAutenticado(`/analitica/catalogo/${tipo}`);if(!r)return;
    if(!r.ok){setMensaje('No se pudo descargar el archivo');return;}
    const url=URL.createObjectURL(await r.blob()),a=document.createElement('a');a.href=url;a.download=tipo==='demo'?'demo-catalogo-cursos.csv':'plantilla-cursos.csv';a.click();URL.revokeObjectURL(url);
  }
  async function procesar(confirmar=false){
    setOcupado(true);setMensaje('');
    try{
      const r=await enviarArchivo(`/analitica/catalogo/${confirmar?`confirmar?huella=${preview.huella}`:'vista-previa'}`,archivo);
      if(confirmar){setPreview(null);setMensaje(`Catálogo v${r.version} guardado con embeddings locales. Ejecuta un análisis para actualizar las recomendaciones.`);await cargar();}
      else setPreview(r);
    }catch(e){setMensaje(e.message);}finally{setOcupado(false);}
  }
  return <>
    <h1>Catálogo de cursos</h1>
    <p>CSV UTF-8 con BOM y separador «;». La importación combina por título y proveedor; los cursos ausentes se conservan. La duración puede quedar vacía si se desconoce.</p>
    <div className="tarjeta">
      <button className="boton secundario" onClick={()=>descargar('plantilla')}>Descargar plantilla</button>{' '}
      <button className="boton secundario" onClick={()=>descargar('demo')}>Descargar CSV demo</button>
      <p><input type="file" accept=".csv" disabled={ocupado} onChange={e=>{setArchivo(e.target.files[0]);setPreview(null);}} aria-label="Archivo de cursos" /></p>
      <button className="boton" disabled={!archivo || ocupado} onClick={()=>procesar()}>Vista previa</button>
      {preview && <>
        <p>Altas {preview.resumen.alta} · Cambios {preview.resumen.cambio} · Sin cambios {preview.resumen.sin_cambios} · Errores {preview.resumen.error}</p>
        <table><thead><tr><th>Fila</th><th>Curso</th><th>Acción</th><th>Errores</th></tr></thead><tbody>{preview.filas.map(f=><tr key={f.fila}><td>{f.fila}</td><td>{f.curso.titulo}</td><td>{f.accion}</td><td>{f.errores.join('; ')}</td></tr>)}</tbody></table>
        <button className="boton" disabled={ocupado || preview.resumen.error>0} onClick={()=>procesar(true)}>Confirmar importación y calcular embeddings</button>
      </>}
      {ocupado && <p role="status">Procesando…</p>}
      {mensaje && <p role="alert">{mensaje}</p>}
    </div>
    <h2>Cursos publicados</h2>
    {cursos.map(c=><div className="tarjeta" key={c.id}><strong>{c.nombre}</strong> · {c.proveedor || 'Catálogo anterior'}
      <p>{c.semantica?`Modelo semántico: ${c.semantica.modelo}`:'Sin descripción semántica; relación manual conservada'}</p>
      {c.semantica && <details><summary>Similitudes guardadas</summary>
        {c.semantica.competencias.map((x,i)=><p key={i}>{x.formato} · {x.competencia}: {x.similitud.toFixed(3)}</p>)}
        {c.semantica.puestos.map((x,i)=><p key={i}>{x.formato} · {x.cargo || 'Perfil del formato'}: {x.similitud.toFixed(3)}</p>)}
      </details>}
    </div>)}
  </>;
}
