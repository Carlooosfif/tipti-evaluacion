import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
const etiquetas = ['mejora_sostenida','estable','declive','volatil'];
export function ExplicacionEstadistica({ sel }) {
  const f=sel.features;
  let acumulado=0;
  for(let i=sel.serie.length-1;i>0;i--) {
    const d=Number(sel.serie[i-1].puntaje_final)-Number(sel.serie[i].puntaje_final);
    if(d<=0) break;
    acumulado+=d;
  }
  return <div className="aviso" role="note">
    <p>El modelo propone <strong>{sel.etiqueta_modelo.replaceAll('_',' ')}</strong> con confianza del clasificador de {Math.round(Number(sel.probabilidad)*100)} %.
      Esta cifra corresponde a la predicción original; no es certeza sobre la persona ni sobre su futuro.</p>
    <p>Tau de Mann-Kendall {f.mk_tau}: indica la dirección de los cambios (−1 baja, +1 sube).
      Su p-value es {f.mk_pvalue}: un valor pequeño aporta evidencia de tendencia, no explica su causa.
      {f.n_periodos<3 && ' Con dos observaciones se usa el signo del cambio y p=1; el test no es concluyente.'}</p>
    <p>Pendiente {f.slope} puntos por observación. Z-score {f.zscore}: distancia del último resultado frente a su cohorte en desviaciones estándar.
      Varianza {f.varianza}: dispersión de la serie en puntos cuadrados.</p>
    {f.metodo === 'percentil'
      ? <p>Umbral automático: su último resultado está en el percentil {Math.round(Number(f.percentil))} de su cohorte {f.cohorte} ({f.cohorte_n} personas).
          Por posición, atención prioritaria es el 10 % más bajo de cada cohorte y monitoreo, el 25 %, pero solo si además el último resultado está bajo la meta (3): quien cumple la meta no se marca por estar al final de un grupo que rinde bien. Los límites se recalculan en cada análisis con los datos reales.</p>
      : f.metodo === 'fijo' && <p>Hay menos de 10 personas analizadas: se usan los umbrales fijos de Z-score (−1,5 y −1,0) en vez de percentiles.</p>}
    {Number(f.cumplimiento_n) > 0
      ? <p>Cumplimiento de metas en su último período: {Math.round(Number(f.cumplimiento_metas) * 100)} % de lo esperado
          {f.pct_minimo_meta != null && ` (mínimo configurado: ${Math.round(Number(f.pct_minimo_meta))} %)`};
          tendencia {Number(f.tendencia_cumplimiento) >= 0 ? '+' : ''}{Number(f.tendencia_cumplimiento).toFixed(2)} por período en {f.cumplimiento_n} período(s) con objetivos registrados.</p>
      : f.cumplimiento_n !== undefined && <p>Sin objetivos registrados con resultado: el cumplimiento de metas no se usa para esta persona.</p>}
    <p>{f.declives} descensos consecutivos; declive acumulado al final: {acumulado.toFixed(2)} puntos.
      Con pocos datos o poca dispersión de cohorte, la interpretación es limitada. Estas señales no prueban causas.</p>
    {sel.etiqueta_corregida && <p>Clasificación vigente: <strong>{sel.etiqueta_corregida}</strong>, corregida por {sel.corregido_por} el {new Date(sel.corregido_en).toLocaleString('es-EC')}. Motivo: {sel.motivo_correccion || 'Corrección anterior sin motivo registrado'}</p>}
    <p>El sistema informa; ninguna decisión sobre la persona se toma automáticamente.</p>
  </div>;
}
export function CorregirClasificacion({sel,alGuardar}) {
  const [etiqueta,setEtiqueta]=useState(sel.etiqueta_corregida || sel.etiqueta_modelo);
  const [motivo,setMotivo]=useState(''), [mensaje,setMensaje]=useState(''),[ocupado,setOcupado]=useState(false);
  async function guardar() {
    setOcupado(true);
    try {
      await api('/analitica/correccion',{method:'POST',body:{id:sel.id,generado_en:new Date(sel.generado_en).toISOString(),
        etiqueta_anterior:sel.etiqueta_corregida,etiqueta,motivo}});
      setMensaje('Corrección guardada y auditada. Cambia la clasificación que se muestra; no entrena el modelo, para que el criterio de una persona no se vuelva sesgo.');
      await alGuardar();
    } catch(e){setMensaje(e.message);} finally{setOcupado(false);}
  }
  return <div>
    <label>Clasificación revisada <select value={etiqueta} onChange={e=>setEtiqueta(e.target.value)}>{etiquetas.map(t=><option key={t}>{t}</option>)}</select></label>
    <label>Motivo (20–1000 caracteres)<textarea value={motivo} maxLength={1000} onChange={e=>setMotivo(e.target.value)} /></label>
    <button className="boton" disabled={ocupado || motivo.trim().length<20} onClick={guardar}>Guardar corrección</button>
    {mensaje && <p role="alert">{mensaje}</p>}
  </div>;
}
// Cursos sugeridos (2026-12-09): al abrir la analítica de una persona se buscan
// en Coursera y Udemy cursos para sus competencias con mayor brecha. Solo se
// sugieren: no hay catálogo intermedio ni aprobación. Enlaces verificados.
export function CursosSugeridos({cedula}) {
  const [datos,setDatos]=useState(null),[error,setError]=useState(null);
  useEffect(()=>{
    let vigente=true;
    setDatos(null);setError(null);
    api(`/analitica/tendencias/${encodeURIComponent(cedula)}/cursos`)
      .then(d=>{if(vigente)setDatos(d);}).catch(e=>{if(vigente)setError(e.message);});
    return ()=>{vigente=false;};
  },[cedula]);
  return <>
    <h3>Cursos sugeridos</h3>
    {!datos && !error && <p role="status">Buscando cursos en Coursera y Udemy para sus brechas… (puede tardar unos segundos)</p>}
    {error && <p role="alert">No se pudieron buscar cursos: {error}</p>}
    {datos && <>
      {datos.brechas.length>0 && <p>Competencias con mayor brecha: {datos.brechas.map(b=>`${b.competencia} (${Number(b.puntaje).toFixed(2)} de meta 4)`).join(' · ')}</p>}
      {datos.mensaje && <p>{datos.mensaje}</p>}
      {datos.cursos.map(c=><div className="tarjeta" key={c.enlace}>
        <strong>{c.titulo}</strong> · {c.proveedor}<br />
        <a href={c.enlace} target="_blank" rel="noopener noreferrer">Ver curso en {c.proveedor}</a>
        <p style={{fontSize:13}}>{c.razon}</p>
      </div>)}
      {datos.avisos.length>0 && <details><summary>Fuentes no disponibles ({datos.avisos.length})</summary>
        <ul>{datos.avisos.map(a=><li key={a}>{a}</li>)}</ul></details>}
      <p style={{fontSize:12,color:'var(--gris)'}}>Sugerencias según sus evaluaciones; la decisión de capacitarse es de la persona y su jefe. Solo se envía a internet el nombre de la competencia.</p>
    </>}
  </>;
}
