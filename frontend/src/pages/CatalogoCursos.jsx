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
  async function procesar(confirmar=false,f=archivo){
    setOcupado(true);setMensaje('');
    try{
      const r=await enviarArchivo(`/analitica/catalogo/${confirmar?`confirmar?huella=${preview.huella}`:'vista-previa'}`,f);
      if(confirmar){setPreview(null);setMensaje(`Catálogo v${r.version} guardado con embeddings locales. Ejecuta un análisis para actualizar las recomendaciones.`);await cargar();}
      else setPreview(r);
    }catch(e){setMensaje(e.message);}finally{setOcupado(false);}
  }
  // Búsqueda en Coursera y Udemy (2026-12-02): la analítica devuelve CANDIDATOS
  // verificados (fuente real y enlace de curso válido); el administrador elige
  // cuáles agregar y pasan por la vista previa y la confirmación de siempre.
  const [busqueda,setBusqueda]=useState(null),[elegidos,setElegidos]=useState({}),[buscando,setBuscando]=useState(false);
  async function buscarEnLinea(){
    setBuscando(true);setMensaje('');setBusqueda(null);setElegidos({});
    try{setBusqueda(await api('/analitica/catalogo/buscar-en-linea',{method:'POST',body:{}}));}
    catch(e){setMensaje(e.message);}finally{setBuscando(false);}
  }
  const limpio=(t,max)=>String(t||'').replace(/[;\r\n]+/g,' ').trim().slice(0,max);
  async function agregarElegidos(){
    const filas=busqueda.candidatos.filter(c=>elegidos[c.enlace]?.sel).map(c=>
      [limpio(c.titulo,160),c.proveedor,c.enlace,limpio(c.descripcion,2000),'',elegidos[c.enlace].idioma].join(';'));
    const f=new File(['\uFEFF'+'titulo;proveedor;enlace;descripcion;duracion_horas;idioma\n'+filas.join('\n')],
      'cursos-en-linea.csv',{type:'text/csv'});
    setArchivo(f);setPreview(null);
    await procesar(false,f);
  }
  const nElegidos=Object.values(elegidos).filter(x=>x.sel).length;
  return <>
    <h1>Catálogo de cursos</h1>
    <div className="tarjeta">
      <h2 style={{marginTop:0}}>Buscar cursos en Coursera y Udemy</h2>
      <p style={{color:'var(--gris)'}}>Busca cursos para las competencias con más brechas del último análisis. Coursera se consulta
        con su catálogo oficial; Udemy, con búsqueda web. Solo se muestran páginas de curso reales y verificadas, y ninguno entra al
        catálogo hasta que los elijas y confirmes la importación. A internet solo se envía el nombre de la competencia.</p>
      <button className="boton" disabled={buscando||ocupado} onClick={buscarEnLinea}>{buscando?'Buscando… (hasta un minuto)':'Buscar cursos en internet'}</button>
      {busqueda && <>
        <p>Competencias buscadas: {busqueda.competencias.join(', ')} · {busqueda.candidatos.length} candidato(s) nuevos.</p>
        {busqueda.avisos.length>0 && <details><summary>Fuentes con problemas ({busqueda.avisos.length})</summary>
          <ul>{busqueda.avisos.map(a=><li key={a}>{a}</li>)}</ul></details>}
        <table><thead><tr><th></th><th>Curso</th><th>Proveedor</th><th>Competencia</th><th>Idioma</th></tr></thead><tbody>
          {busqueda.candidatos.map(c=>{const e=elegidos[c.enlace]||{sel:false,idioma:c.idioma||'es'};
            const fijar=(cambio)=>setElegidos(x=>({...x,[c.enlace]:{...e,...cambio}}));
            return <tr key={c.enlace}>
              <td><input type="checkbox" aria-label={`Elegir ${c.titulo}`} checked={e.sel} onChange={ev=>fijar({sel:ev.target.checked})}/></td>
              <td><a href={c.enlace} target="_blank" rel="noopener noreferrer">{c.titulo}</a></td>
              <td>{c.proveedor}{c.fuente==='busqueda_web'?' (web)':''}</td><td>{c.competencia}</td>
              <td><select aria-label={`Idioma de ${c.titulo}`} value={e.idioma} onChange={ev=>fijar({idioma:ev.target.value})}>
                {['es','en','pt'].concat(['es','en','pt'].includes(e.idioma)?[]:[e.idioma]).map(i=><option key={i} value={i}>{i}</option>)}</select></td>
            </tr>;})}
        </tbody></table>
        <button className="boton" disabled={!nElegidos||ocupado} onClick={agregarElegidos}>Agregar {nElegidos||''} seleccionado(s): ver vista previa</button>
        <p style={{fontSize:13,color:'var(--gris)'}}>La vista previa aparece abajo; confirma la importación para calcular los embeddings. Después, ejecuta un análisis.</p>
      </>}
    </div>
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
