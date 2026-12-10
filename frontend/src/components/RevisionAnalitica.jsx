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
// ============================================================================
// Ficha para RRHH (2026-12-10). Reemplaza la explicación estadística como vista
// principal: estado en una frase, todas las competencias (fortalezas y bajo la
// meta), por qué reforzar y qué hacer (cursos de la empresa primero, luego
// Coursera y Udemy). El detalle del modelo queda plegado para quien lo necesite.
// ============================================================================
const TENDENCIA = { declive: 'viene bajando', volatil: 'sube y baja de un período a otro',
  mejora_sostenida: 'viene mejorando', estable: 'se mantiene estable' };
const ESTADO = {
  atencion_prioritaria: { icono: '⚠️', titulo: 'Necesita atención', clase: 'error' },
  monitoreo: { icono: '👀', titulo: 'En seguimiento', clase: '' },
  sin_alerta: { icono: '✓', titulo: 'Sin alertas', clase: 'ok' },
};
export function EstadoPersona({ sel }) {
  const e = ESTADO[sel.atencion] || ESTADO.sin_alerta;
  const vigente = sel.etiqueta_corregida || sel.etiqueta_modelo;
  const s = sel.serie || [];
  const ult = s.length ? Number(s[s.length - 1].puntaje_final) : null;
  const ant = s.length > 1 ? Number(s[s.length - 2].puntaje_final) : null;
  const cambio = ult === null ? '' : ant === null ? `Último resultado: ${ult.toFixed(2)}.`
    : ult === ant ? `Se mantuvo en ${ult.toFixed(2)} en el último período.`
    : `Pasó de ${ant.toFixed(2)} a ${ult.toFixed(2)} en el último período.`;
  return <div className={`aviso ${e.clase}`} role="status" style={{ marginTop: 0 }}>
    <strong>{e.icono} {e.titulo}</strong>: su resultado {TENDENCIA[vigente] || 'no tiene tendencia clara'}
    {sel.atencion !== 'sin_alerta' && sel.razon_atencion ? ` — ${sel.razon_atencion}` : ''}. {cambio}
    {sel.etiqueta_corregida && <div style={{ fontSize: 12.5 }}>Clasificación revisada por RRHH.</div>}
  </div>;
}

function Barra({ c, meta }) {
  const pct = Math.max(0, Math.min(100, (Number(c.puntaje) / 5) * 100));
  const ok = c.estado === 'en_meta';
  return <div style={{ margin: '6px 0' }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13.5, gap: 8 }}>
      <span><strong>{c.competencia}</strong>
        {c.reforzar && <span className={`chip ${c.reforzar === 'brecha' ? 'declive' : 'volatil'}`}
          style={{ marginLeft: 6, fontSize: 11 }}>{c.reforzar === 'brecha' ? 'Reforzar' : 'Reforzar por tendencia'}</span>}</span>
      <span style={{ color: ok ? 'var(--verde)' : 'var(--rojo)', whiteSpace: 'nowrap' }}>
        {Number(c.puntaje).toFixed(1)} / {meta} {ok ? '● En la meta' : '▼ Bajo la meta'}</span>
    </div>
    <div aria-hidden="true" style={{ position: 'relative', height: 8, background: 'var(--linea)', borderRadius: 99 }}>
      <div style={{ width: `${pct}%`, height: '100%', borderRadius: 99, background: ok ? 'var(--verde)' : 'var(--rojo)' }} />
      <div title={`Meta ${meta}`} style={{ position: 'absolute', left: `${(meta / 5) * 100}%`, top: -3, width: 2, height: 14, background: 'var(--tinta)' }} />
    </div>
  </div>;
}

function Curso({ c }) {
  return <div style={{ borderTop: '1px solid var(--linea)', padding: '8px 0' }}>
    <strong>{c.titulo}</strong> · {c.proveedor}{c.duracion_horas ? ` · ${c.duracion_horas} h` : ''}<br />
    {c.enlace && <a href={c.enlace} target="_blank" rel="noopener noreferrer">{c.interno ? 'Abrir curso' : `Ver curso en ${c.proveedor}`}</a>}
    <div style={{ fontSize: 12.5, color: 'var(--gris)' }}>{c.razon}</div>
  </div>;
}

export function CompetenciasYCursos({ cedula }) {
  const [ficha, setFicha] = useState(null), [cursos, setCursos] = useState(null);
  const [error, setError] = useState(null), [errorCursos, setErrorCursos] = useState(null), [buscando, setBuscando] = useState(false);
  const base = `/analitica/tendencias/${encodeURIComponent(cedula)}/cursos`;
  const traerCursos = (refrescar, vigente = () => true) => {
    setBuscando(true); setErrorCursos(null);
    return api(base + (refrescar ? '?refrescar=1' : ''))
      .then(d => { if (vigente()) setCursos(d); }).catch(e => { if (vigente()) setErrorCursos(e.message); })
      .finally(() => { if (vigente()) setBuscando(false); });
  };
  useEffect(() => {
    let vigente = true; const v = () => vigente;
    setFicha(null); setCursos(null); setError(null);
    api(base + '?solo=competencias').then(d => {
      if (!vigente) return; setFicha(d);
      if (d.cursos_pendientes) traerCursos(false, v);
    }).catch(e => { if (vigente) setError(e.message); });
    return () => { vigente = false; };
  }, [cedula]);
  if (error) return <p role="alert">No se pudo cargar sus competencias: {error}</p>;
  if (!ficha) return <p role="status">Cargando competencias…</p>;
  const grupos = (lista) => [...new Set(lista.map(c => c.competencia))].map(comp => [comp, lista.filter(c => c.competencia === comp)]);
  return <>
    <h3 style={{ marginTop: 0 }}>Dónde reforzar</h3>
    {ficha.competencias.length > 0 && <>
      {ficha.competencias.map(c => <Barra key={c.competencia} c={c} meta={ficha.meta} />)}
      {ficha.por_que && <p style={{ marginBottom: 4 }}><strong>Por qué:</strong> {ficha.por_que}</p>}
      {ficha.periodos.length > 0 && <p style={{ fontSize: 12.5, color: 'var(--gris)', marginTop: 0 }}>
        Basado en sus evaluaciones con competencias de {ficha.periodos.join(', ')}.</p>}
    </>}
    {ficha.mensaje && <p>{ficha.mensaje}</p>}
    {ficha.cursos_pendientes && <>
      <h3>Qué hacer</h3>
      {!cursos && buscando && <p role="status">Buscando cursos para sus competencias a reforzar… (puede tardar unos segundos)</p>}
      {errorCursos && <p role="alert">No se pudieron buscar cursos: {errorCursos}</p>}
      {cursos && <>
        {cursos.internos.length > 0 && <>
          <h4 style={{ marginBottom: 2 }}>Cursos de la empresa</h4>
          {grupos(cursos.internos).map(([comp, l]) => <div key={comp}>{l.map(c => <Curso key={c.titulo} c={c} />)}</div>)}
        </>}
        {cursos.cursos.length > 0 && <>
          <h4 style={{ marginBottom: 2 }}>Cursos en Coursera y Udemy</h4>
          {grupos(cursos.cursos).map(([comp, l]) => <div key={comp}>
            <div style={{ fontSize: 13, fontWeight: 700, marginTop: 6 }}>{comp}</div>
            {l.map(c => <Curso key={c.enlace} c={c} />)}</div>)}
        </>}
        {cursos.mensaje && <p>{cursos.mensaje}</p>}
        {cursos.avisos.length > 0 && <details><summary>Fuentes no disponibles ({cursos.avisos.length})</summary>
          <ul>{cursos.avisos.map(a => <li key={a}>{a}</li>)}</ul></details>}
      </>}
      <button className="boton secundario" disabled={buscando} onClick={() => traerCursos(true)}>
        {buscando && cursos ? 'Buscando…' : 'Buscar de nuevo'}</button>
      <p style={{ fontSize: 12, color: 'var(--gris)' }}>Sugerencias según sus evaluaciones; la decisión de capacitarse es de la persona y su jefe.
        A internet solo se envía el nombre de la competencia.</p>
    </>}
  </>;
}
