import React,{useEffect,useState} from 'react';
import {api,enviarArchivo,descargarAutenticado} from '../api.js';
// ============================================================================
// Cursos de la empresa (2026-12-10). Solo los cursos internos que RRHH carga por
// CSV. En la analítica de cada persona aparecen PRIMERO estos cursos (por
// similitud con sus competencias a reforzar) y después los de Coursera y Udemy.
// ============================================================================
export default function CatalogoCursos(){
  const [archivo,setArchivo]=useState(null),[preview,setPreview]=useState(null),[cursos,setCursos]=useState([]),[mensaje,setMensaje]=useState(''),[ocupado,setOcupado]=useState(false);
  const [filtro,setFiltro]=useState('');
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
      if(confirmar){setPreview(null);setArchivo(null);setMensaje(`Catálogo actualizado (versión ${r.version}): ${r.resumen.alta} nuevo(s), ${r.resumen.cambio} actualizado(s). Ya se sugieren en la analítica.`);await cargar();}
      else setPreview(r);
    }catch(e){setMensaje(e.message);}finally{setOcupado(false);}
  }
  const ACCION={alta:'Nuevo',cambio:'Se actualiza',sin_cambios:'Sin cambios',error:'Con errores'};
  const visibles=cursos.filter(c=>!filtro||`${c.nombre} ${c.proveedor||''}`.toLowerCase().includes(filtro.toLowerCase()));
  return <>
    <h1>Cursos de la empresa</h1>
    <p style={{color:'var(--gris)'}}>Estos son los cursos internos de la empresa. En la analítica de cada persona se sugieren primero,
      según las competencias que necesita reforzar, y debajo aparecen los de Coursera y Udemy.</p>
    <div className="tarjeta">
      <h2 style={{marginTop:0}}>Cargar o actualizar con CSV</h2>
      <p style={{fontSize:13.5}}>Columnas: <code>titulo;proveedor;enlace;descripcion;duracion_horas;idioma</code> (UTF-8 con BOM, separador «;»).
        Un curso con el mismo título y proveedor se actualiza; los que no vienen en el archivo se conservan. La duración puede quedar vacía.
        La descripción es importante: con ella se decide a qué competencias ayuda el curso.</p>
      <button className="boton secundario" onClick={()=>descargar('plantilla')}>Descargar plantilla</button>{' '}
      <button className="boton secundario" onClick={()=>descargar('demo')}>Descargar ejemplo</button>
      <p><input type="file" accept=".csv" disabled={ocupado} onChange={e=>{setArchivo(e.target.files[0]);setPreview(null);}} aria-label="Archivo de cursos" /></p>
      <button className="boton" disabled={!archivo || ocupado} onClick={()=>procesar()}>Revisar archivo</button>
      {preview && <>
        <p>Nuevos {preview.resumen.alta} · Se actualizan {preview.resumen.cambio} · Sin cambios {preview.resumen.sin_cambios} · Con errores {preview.resumen.error}</p>
        <table><thead><tr><th>Fila</th><th>Curso</th><th>Qué pasa</th><th>Errores</th></tr></thead><tbody>{preview.filas.map(f=><tr key={f.fila}><td>{f.fila}</td><td>{f.curso.titulo}</td><td>{ACCION[f.accion]||f.accion}</td><td>{f.errores.join('; ')}</td></tr>)}</tbody></table>
        <button className="boton" disabled={ocupado || preview.resumen.error>0} onClick={()=>procesar(true)}>Confirmar carga</button>
      </>}
      {ocupado && <p role="status">Procesando… (calcular la relación de cada curso con las competencias puede tardar)</p>}
      {mensaje && <p role="alert">{mensaje}</p>}
    </div>
    <div style={{display:'flex',alignItems:'center',gap:12,flexWrap:'wrap'}}>
      <h2 style={{flex:1}}>Cursos publicados ({cursos.length})</h2>
      <input style={{width:260}} placeholder="Buscar curso o proveedor" value={filtro} onChange={e=>setFiltro(e.target.value)} aria-label="Buscar curso" />
    </div>
    {!cursos.length && <div className="tarjeta" style={{color:'var(--gris)'}}>Todavía no hay cursos cargados. Descarga la plantilla, llénala y súbela.</div>}
    {visibles.length>0 && <div className="tarjeta" style={{padding:0,overflow:'auto'}}><table>
      <thead><tr><th>Curso</th><th>Proveedor</th><th>Duración</th><th>Idioma</th><th>Ayuda a</th></tr></thead>
      <tbody>{visibles.map(c=>{
        const top=(c.semantica?.competencias||[]).filter(x=>x.similitud>=0.30).sort((a,b)=>b.similitud-a.similitud);
        const nombres=[...new Set(top.map(x=>x.competencia))].slice(0,3);
        return <tr key={c.id}>
          <td>{c.enlace?<a href={c.enlace} target="_blank" rel="noopener noreferrer">{c.nombre}</a>:c.nombre}</td>
          <td>{c.proveedor||'—'}</td><td>{c.duracion_horas?`${Number(c.duracion_horas)} h`:'—'}</td><td>{c.idioma||'—'}</td>
          <td style={{fontSize:13}}>{nombres.length?nombres.join(', '):<span style={{color:'var(--gris)'}}>Sin relación clara</span>}</td>
        </tr>;})}</tbody></table></div>}
  </>;
}
