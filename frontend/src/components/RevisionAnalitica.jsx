import React, { useState } from 'react';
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
      setMensaje('Corrección guardada y auditada. Se usará en el siguiente entrenamiento. Ejecuta otro análisis para actualizar recomendaciones.');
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
function Curso({r,admin,alGuardar}) {
  const [decision,setDecision]=useState(r.decision==='pendiente'?'aprobado':r.decision);
  const [motivo,setMotivo]=useState(''),[mensaje,setMensaje]=useState(''),[ocupado,setOcupado]=useState(false);
  async function guardar(){
    setOcupado(true);
    try{
      await api(`/analitica/recomendaciones/${r.id}/decision`,{method:'POST',body:{decision,motivo,revision:r.revision || 0}});
      setMensaje('Decisión guardada y auditada.');await alGuardar();
    }catch(e){setMensaje(e.message);}finally{setOcupado(false);}
  }
  return <div className="tarjeta">
    <strong>{r.nombre}</strong> · {r.decision} <br />
    <a href={r.enlace} target="_blank" rel="noopener noreferrer">Ver curso ({r.proveedor_curso})</a>
    <p>{r.duracion_horas ? `${r.duracion_horas} horas`:'Duración no informada'} · Prioridad {r.score.toFixed(4)}</p>
    <p>{r.explicacion} <small>({r.proveedor})</small></p>
    <details><summary>Ver números que explican la recomendación</summary>
      <p>Relevancia para el puesto: {r.relevancia_puesto}. Urgencia: {r.urgencia}. Similitud no equivale a efectividad.</p>
      {r.contribuciones.map(c=><p key={c.competencia}>{c.competencia}: puntaje {c.puntaje.toFixed(2)}; meta {c.meta}; brecha {c.brecha}; peso {c.peso}; similitud {c.similitud}.</p>)}
    </details>
    {r.motivo && <p>Decisión de {r.usuario}: {r.motivo} ({new Date(r.fecha_decision).toLocaleString('es-EC')})</p>}
    {admin && <>
      <label>Decisión <select value={decision} onChange={e=>setDecision(e.target.value)}><option value="aprobado">Aprobar</option><option value="descartado">Descartar</option></select></label>
      <label>Motivo (20–1000 caracteres)<textarea maxLength={1000} value={motivo} onChange={e=>setMotivo(e.target.value)} /></label>
      <button className="boton" disabled={ocupado || motivo.trim().length<20} onClick={guardar}>Guardar decisión</button>
    </>}
    {mensaje && <p role="alert">{mensaje}</p>}
  </div>;
}
export function PlanDesarrollo({pdi,admin,alGuardar}) {
  if(!pdi) return <p>Sin análisis disponible.</p>;
  return <>
    <h3>Recomendaciones para revisión</h3>
    <p>{pdi.mensaje}</p>
    {pdi.demo && <p className="aviso">Análisis de demostración.</p>}
    {pdi.fecha && <p>Analizado el {new Date(pdi.fecha).toLocaleString('es-EC')} · RF v{pdi.modelo_version_id} · fórmula {pdi.formula} · catálogo v{pdi.catalogo_version || 'sin catálogo'}. Meta 4/5; pesos iguales 1/n.</p>}
    {pdi.sin_tendencia && <p>Sin tendencia disponible: urgencia neutral.</p>}
    {pdi.recomendaciones.map(r=><Curso key={r.id} r={r} admin={admin} alGuardar={alGuardar} />)}
    <h3>Plan de desarrollo individual</h3>
    {!pdi.plan?.length && <p>Aún no hay cursos aprobados.</p>}
    {pdi.plan?.map(r=><div className="tarjeta" key={r.decision_id}><strong>{r.nombre}</strong>
      <p>Aprobado por {r.usuario} el {new Date(r.fecha).toLocaleString('es-EC')}. Motivo: {r.motivo}</p>
      <a href={r.enlace} target="_blank" rel="noopener noreferrer">Ver curso aprobado</a>
    </div>)}
  </>;
}
