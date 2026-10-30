import { formatoPonderado } from '../formatoPonderado.js';
import { objetivo, pesos, decimal, texto } from '../evaluacionValidacion.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, sesion } from '../api.js';
import { etiquetaDesdeSnapshot } from '../periodos.js';
// La API trae "4.0" (NUMERIC); las opciones son "1".."5" (bug 2026-10-30).
import { valorSelector, opcionesPuntaje } from '../puntajes.js';

// ============================================================================
// Formulario de evaluación (RF-02)
//  * Pestañas Objetivos / Competencias según el snapshot.
//  * Autosave con debounce (1.2 s tras el último cambio) — el guardado
//    parcial persiste aunque se cierre el navegador (RNF-06).
//  * Puntaje parcial EN VIVO: el servidor recalcula en cada guardado y la
//    tarjeta fija muestra el resultado con su desglose por sección.
//  * "Marcar como revisada y lista" ejecuta la validación de completitud del
//    backend; los faltantes se muestran tal como los reporta el servidor.
// ============================================================================
export default function FormularioEvaluacion() {
  const { id } = useParams();
  const u = sesion.usuario();
  const [ev, setEv] = useState(null);
  const [tab, setTab] = useState('objetivos');
  const [estadoGuardado, setEstadoGuardado] = useState('sincronizado');
  const [faltantes, setFaltantes] = useState(null);
  const [errorValidacion, setErrorValidacion] = useState(null);
  const [nuevoObjetivo, setNuevoObjetivo] = useState(null);
  const [errorAlta, setErrorAlta] = useState(null);
  const [mostrarReapertura, setMostrarReapertura] = useState(false);
  const [motivoReapertura, setMotivoReapertura] = useState('');
  const [errorReapertura, setErrorReapertura] = useState(null);
  const [reabriendo, setReabriendo] = useState(false);
  const timer = useRef(null);

  const cargar = () => api(`/evaluaciones/${id}`).then((d) => {
    setEv(d);
    if (!d.usa_objetivos) setTab('competencias');
  });
  useEffect(() => { cargar(); }, [id]);

  const editable = ev && ['en_progreso', 'reabierta'].includes(ev.estado)
    && (u.rol === 'administrador' || u.rol === 'evaluador')
    && (ev.cerrada_en || ev.periodo_estado !== 'cerrado');

  // ---- autosave con debounce -------------------------------------------------
  const programarGuardado = (payload) => {
    clearTimeout(timer.current);
    try {
      if (payload.objetivos) { payload.objetivos = payload.objetivos.map((o, i) => objetivo(o, true, i + 1)); pesos(payload.objetivos); }
      if ('observaciones' in payload) payload.observaciones = texto(payload.observaciones, 5000);
      if (payload.competencias) payload.competencias = payload.competencias.map(c => ({ ...c, puntaje: c.puntaje === null ? null : Number(c.puntaje), comentario: texto(c.comentario, 2000) }));
      setErrorValidacion(null);
    } catch (e) { setErrorValidacion(e.message); setEstadoGuardado('error'); return; }
    setEstadoGuardado('editando');
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      setEstadoGuardado('guardando');
      try {
        const r = await api(`/evaluaciones/${id}`, { method: 'PATCH', body: payload });
        setEv((prev) => ({ ...prev, ...r }));
        setEstadoGuardado('sincronizado');
      } catch { setEstadoGuardado('error'); }
    }, 1200);
  };

  const mutar = (seccion, fn) => {
    setEv((prev) => {
      const copia = { ...prev, [seccion]: fn(prev[seccion]) };
      programarGuardado({ [seccion]: copia[seccion] });
      return copia;
    });
  };

  const abrirAltaObjetivo = () => {
    setErrorAlta(null);
    setNuevoObjetivo({ nombre: '', peso: String(Math.max(0, decimal(100 - sumaPeso, 2))) });
  };

  const agregarObjetivo = (evento) => {
    evento.preventDefault();
    try {
      const nuevo = objetivo({ objetivo: nuevoObjetivo.nombre, peso_objetivo: Number(nuevoObjetivo.peso), sentido: 'directa' }, false, ev.objetivos.length + 1);
      pesos([...ev.objetivos.map((o, i) => objetivo(o, true, i + 1)), nuevo]);
      mutar('objetivos', arr => [...arr, nuevo]);
      setNuevoObjetivo(null);
      setErrorAlta(null);
    } catch (error) { setErrorAlta(error.message); }
  };

  const marcarLista = async () => {
    clearTimeout(timer.current);
    setFaltantes(null);
    try {
      await api(`/evaluaciones/${id}/marcar-lista`, { method: 'POST' });
      await cargar();
    } catch (e) { setFaltantes(e.data?.detalle || [e.message]); }
  };

  const reabrir = async (evento) => {
    evento.preventDefault();
    setErrorReapertura(null);
    try {
      const motivo = texto(motivoReapertura, 1000, true);
      setReabriendo(true);
      await api(`/evaluaciones/${id}/reabrir`, { method: 'POST', body: { motivo } });
      setMostrarReapertura(false);
      setMotivoReapertura('');
      await cargar();
    } catch (error) { setErrorReapertura(error.message); }
    finally { setReabriendo(false); }
  };

  const competenciasAgrupadas = useMemo(() => {
    if (!ev) return Object.create(null);
    return ev.competencias.reduce((acc, c) => {
      (acc[c.competencia] = acc[c.competencia] || []).push(c);
      return acc;
    }, Object.create(null));
  }, [ev]);

  // Validación en vivo de ponderaciones de objetivos (100%) — puramente
  // informativa: la validación real de completitud la hace el backend.
  const sumaPeso = useMemo(() => ev
    ? ev.objetivos.reduce((a, o) => a + (Number.isFinite(Number(o.peso_objetivo)) ? decimal(Number(o.peso_objetivo), 2) * 100 : 0), 0) / 100
    : 0, [ev]);
  const pesoValido = Math.round(sumaPeso * 100) === 10000 && ev.objetivos.every(o => Number.isFinite(Number(o.peso_objetivo)) && decimal(Number(o.peso_objetivo), 2) > 0 && decimal(Number(o.peso_objetivo), 2) <= 100);

  if (!ev) return <p>Cargando…</p>;
  const pct = ev.puntaje_final ? (ev.puntaje_final / 5) * 100 : 0;
  // Nombre visible de cada sección (Fase 3): personalizable por formato
  // (ej. "Metas de Ventas" en vez de "Objetivos"); NULL = nombre genérico.
  // La mecánica no cambia — esto es solo la etiqueta que se muestra.
  const etiquetaObjetivos = ev.etiqueta_objetivos || 'Objetivos';
  const etiquetaCompetencias = ev.etiqueta_competencias || 'Competencias';

  return (
    <div className="grid-2">
      <div>
        {!ev.cerrada_en && ev.periodo_estado === 'cerrado' && <p role="status">El período está cerrado; pide al administrador que lo reabra para completar esta evaluación</p>}
        <h1 style={{ marginBottom: 2 }}>{ev.nombre_colaborador}</h1>
        <p style={{ color: 'var(--gris)', marginTop: 0 }}>
          {ev.cargo} · {ev.area} · {ev.formato_codigo} · Período{' '}
          {/* Frecuencia snapshoteada de la evaluación, no la vigente. */}
          {etiquetaDesdeSnapshot(ev)}{' '}
          <span className={`chip ${ev.estado}`}>{ev.estado.replace('_', ' ')}</span>
        </p>

        {/* H8: quien esté editando un resultado ya cerrado tiene que saberlo
            ANTES de escribir, no descubrirlo al ver el PDF después. */}
        {ev.cerrada_en && (
          <div className={`aviso ${ev.corregida_tras_cierre ? 'error' : ''}`} role="status">
            {ev.corregida_tras_cierre ? (
              <>
                <strong>Resultado corregido después del cierre.</strong>{' '}
                Puntaje al cierre <strong>{ev.puntaje_al_cierre ?? '—'}</strong> → actual{' '}
                <strong>{ev.puntaje_final ?? '—'}</strong>
                {Number(ev.correcciones) > 1 && ` · ${ev.correcciones} correcciones`}
                {ev.ultima_correccion_motivo && <> · Motivo: {ev.ultima_correccion_motivo}</>}
                <br />Queda registrado en el PDF y en el consolidado.
              </>
            ) : (
              <>
                <strong>Esta evaluación ya se cerró</strong> con puntaje{' '}
                <strong>{ev.puntaje_al_cierre ?? '—'}</strong>. Cualquier cambio quedará
                marcado como corrección posterior al cierre, visible en el PDF y en el
                consolidado.
              </>
            )}
          </div>
        )}

        {faltantes && <div className="aviso error" role="alert">
          <strong>No se puede cerrar todavía:</strong>
          <ul style={{ margin: '4px 0 0 18px' }}>{faltantes.map((f) => <li key={f}>{f}</li>)}</ul>
        </div>}

        <div className="tarjeta">
          <div className="pestanas" role="tablist">
            {ev.usa_objetivos && <button role="tab" className={tab === 'objetivos' ? 'activa' : ''}
              onClick={() => setTab('objetivos')}>{etiquetaObjetivos}</button>}
            {ev.usa_competencias && <button role="tab" className={tab === 'competencias' ? 'activa' : ''}
              onClick={() => setTab('competencias')}>{etiquetaCompetencias}</button>}
          </div>

          {tab === 'objetivos' && (
            <>
              <div className="tip">
                <strong>Cómo completar tus objetivos</strong>
                <ol>
                  <li>Define el objetivo y sus 3 niveles de meta: cumplimiento mínimo, meta y supera expectativas.</li>
                  <li>Ajusta el peso de cada objetivo hasta que la suma sea 100%.</li>
                  <li>Ingresa el resultado alcanzado — el sistema aplica el sentido (directa/indirecta) y calcula el puntaje automáticamente.</li>
                </ol>
              </div>

              {ev.objetivos.map((o, i) => (
                <div key={i} className="tarjeta objetivo-card">
                  <div className="objetivo-card-header">
                    <strong>Objetivo {i + 1}</strong>
                    <div className="objetivo-card-resultado">
                      <span>Puntaje: <strong>{o.puntaje ?? '—'}</strong></span>
                      <span>Ponderado: <strong>{formatoPonderado(o.puntaje_ponderado)}</strong></span>
                      {editable && (
                        <button className="boton peligro" style={{ padding: '4px 10px', fontSize: 12 }}
                          aria-label={`Quitar objetivo ${i + 1}`}
                          onClick={() => mutar('objetivos', (arr) => arr.filter((_, j) => j !== i))}>Quitar</button>
                      )}
                    </div>
                  </div>
                  <div className="fila-form">
                    <div style={{ gridColumn: 'span 2' }}>
                      <label className="etiqueta">Objetivo</label>
                      <input maxLength={200} disabled={!editable} value={o.objetivo || ''}
                        onChange={(e) => mutar('objetivos', (arr) =>
                          arr.map((x, j) => j === i ? { ...x, objetivo: e.target.value } : x))} />
                    </div>
                    <div style={{ gridColumn: 'span 2' }}>
                      <label className="etiqueta">Palanca</label>
                      <input maxLength={200} disabled={!editable} value={o.palanca || ''}
                        onChange={(e) => mutar('objetivos', (arr) =>
                          arr.map((x, j) => j === i ? { ...x, palanca: e.target.value } : x))} />
                    </div>
                    <div>
                      <label className="etiqueta">Cumpl. mínimo</label>
                      <input type="number" step="0.01" disabled={!editable} value={o.cumplimiento_minimo ?? ''}
                        onChange={(e) => mutar('objetivos', (arr) => arr.map((x, j) => j === i
                          ? { ...x, cumplimiento_minimo: e.target.value === '' ? null : Number(e.target.value) } : x))} />
                    </div>
                    <div>
                      <label className="etiqueta">Cumpl. meta</label>
                      <input type="number" step="0.01" disabled={!editable} value={o.cumplimiento_meta ?? ''}
                        onChange={(e) => mutar('objetivos', (arr) => arr.map((x, j) => j === i
                          ? { ...x, cumplimiento_meta: e.target.value === '' ? null : Number(e.target.value) } : x))} />
                    </div>
                    <div>
                      <label className="etiqueta">Supera expectativas</label>
                      <input type="number" step="0.01" disabled={!editable} value={o.cumplimiento_supera ?? ''}
                        onChange={(e) => mutar('objetivos', (arr) => arr.map((x, j) => j === i
                          ? { ...x, cumplimiento_supera: e.target.value === '' ? null : Number(e.target.value) } : x))} />
                    </div>
                    <div>
                      <label className="etiqueta">Unidad</label>
                      <input maxLength={40} disabled={!editable} value={o.unidad || ''}
                        onChange={(e) => mutar('objetivos', (arr) =>
                          arr.map((x, j) => j === i ? { ...x, unidad: e.target.value } : x))} />
                    </div>
                    <div>
                      <label className="etiqueta">Sentido</label>
                      <select disabled={!editable} value={o.sentido || 'directa'}
                        aria-label={`Sentido del objetivo ${i + 1}`}
                        onChange={(e) => mutar('objetivos', (arr) =>
                          arr.map((x, j) => j === i ? { ...x, sentido: e.target.value } : x))}>
                        <option value="directa">Directa</option>
                        <option value="indirecta">Indirecta</option>
                      </select>
                    </div>
                    <div>
                      <label className="etiqueta">Peso del objetivo (%)</label>
                      <input type="number" step="0.01" min="0.01" max="100" disabled={!editable} value={o.peso_objetivo ?? ''}
                        onChange={(e) => mutar('objetivos', (arr) => arr.map((x, j) => j === i
                          ? { ...x, peso_objetivo: e.target.value === '' ? 0 : Number(e.target.value) } : x))} />
                    </div>
                    <div>
                      <label className="etiqueta">Resultado alcanzado</label>
                      <input type="number" step="0.01" disabled={!editable} value={o.resultado_alcanzado ?? ''}
                        onChange={(e) => mutar('objetivos', (arr) => arr.map((x, j) => j === i
                          ? { ...x, resultado_alcanzado: e.target.value === '' ? null : Number(e.target.value) } : x))} />
                    </div>
                  </div>
                </div>
              ))}
              {editable && !nuevoObjetivo && (
                <button type="button" className="boton secundario" style={{ marginTop: 10 }} onClick={abrirAltaObjetivo}>
                  Agregar objetivo
                </button>
              )}
              {editable && nuevoObjetivo && (
                <form className="tarjeta" aria-label="Añadir objetivo" onSubmit={agregarObjetivo} noValidate>
                  <h3>Nuevo objetivo</h3>
                  <label className="etiqueta" htmlFor="nuevo-objetivo-nombre">Nombre del objetivo</label>
                  <input id="nuevo-objetivo-nombre" required maxLength={200} autoFocus
                    value={nuevoObjetivo.nombre} onChange={e => { setNuevoObjetivo(p => ({ ...p, nombre: e.target.value })); setErrorAlta(null); }} />
                  <label className="etiqueta" htmlFor="nuevo-objetivo-peso">Peso del objetivo (%)</label>
                  <input id="nuevo-objetivo-peso" type="number" required min="0.01" max="100" step="0.01"
                    value={nuevoObjetivo.peso} onChange={e => { setNuevoObjetivo(p => ({ ...p, peso: e.target.value })); setErrorAlta(null); }} />
                  <p>Porcentaje disponible: {decimal(100 - sumaPeso, 2)}%. Ajusta los pesos existentes si necesitas espacio.</p>
                  <button className="boton" type="submit">Añadir</button>{' '}
                  <button className="boton secundario" type="button" onClick={() => { setNuevoObjetivo(null); setErrorAlta(null); }}>Cancelar</button>
                  {errorAlta && <p role="alert">{errorAlta}</p>}
                </form>
              )}

              <div className="tarjeta" style={{ background: 'var(--fondo)', marginTop: 14, display: 'flex',
                justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <span className="etiqueta">Subtotal {etiquetaObjetivos}</span>
                  <div style={{ fontSize: 30, fontWeight: 800, color: 'var(--naranja-oscuro)' }}>
                    {ev.puntaje_objetivos ?? '—'} / 5.0</div>
                </div>
                <span className={`chip ${pesoValido ? 'lista' : 'atencion_prioritaria'}`}>
                  {pesoValido ? 'Ponderaciones correctas (100%)' : `Suma de pesos: ${sumaPeso}% (debe ser 100%)`}
                </span>
              </div>
            </>
          )}

          {tab === 'competencias' && Object.entries(competenciasAgrupadas).map(([comp, items]) => (
            <div key={comp} style={{ marginBottom: 14 }}>
              <h3 style={{ margin: '6px 0' }}>{comp}</h3>
              {items.map((it) => (
                <div key={it.orden_item} style={{ display: 'flex', gap: 10, alignItems: 'center',
                  padding: '6px 0', borderBottom: '1px solid var(--linea)' }}>
                  <span style={{ flex: 1, fontSize: 14 }}>{it.descripcion}</span>
                  <select disabled={!editable} style={{ width: 90 }}
                    value={valorSelector(it.puntaje)} aria-label={`Puntaje: ${it.descripcion}`}
                    onChange={(e) => mutar('competencias', (arr) => arr.map((x) =>
                      x.competencia === comp && x.orden_item === it.orden_item
                        ? { ...x, puntaje: e.target.value === '' ? null : Number(e.target.value) } : x))}>
                    <option value="">—</option>
                    {opcionesPuntaje(it.puntaje).map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </div>
              ))}
            </div>
          ))}
        </div>

        <div className="tarjeta">
          <label className="etiqueta" htmlFor="obs">Observaciones</label>
          <textarea maxLength={5000} id="obs" rows={3} disabled={!editable} value={ev.observaciones || ''}
            onChange={(e) => {
              setEv((p) => ({ ...p, observaciones: e.target.value }));
              programarGuardado({ observaciones: e.target.value });
            }} />
        </div>
      </div>

      <aside>
        <div className="puntaje-vivo" aria-live="polite">
          <span className="etiqueta">
            {ev.estado === 'lista' ? 'Puntaje final de desempeño' : 'Puntaje parcial (en vivo)'}</span>
          <div className="valor">{ev.puntaje_final ?? '—'}</div>
          <div className="barra"><div style={{ width: `${pct}%` }} /></div>
          <div className="desglose">
            {ev.usa_objetivos && <span>{etiquetaObjetivos} ({ev.peso_objetivos}%): {ev.puntaje_objetivos ?? '—'}</span>}
            {ev.usa_competencias && <span>{etiquetaCompetencias} ({ev.peso_competencias}%): {ev.puntaje_competencias ?? '—'}</span>}
          </div>
          <p role={errorValidacion ? "alert" : "status"} style={{ fontSize: 12.5, color: 'var(--gris)', margin: '10px 0 0' }}>
            {estadoGuardado === 'sincronizado' && 'Todos los cambios guardados'}
            {estadoGuardado === 'editando' && 'Editando…'}
            {estadoGuardado === 'guardando' && 'Guardando…'}
            {estadoGuardado === 'error' && (errorValidacion || 'Error al guardar — revisa los datos o tu conexión')}
          </p>
          {editable && (
            <button className="boton" style={{ width: '100%', marginTop: 10 }}
              onClick={marcarLista}>Marcar como revisada y lista</button>
          )}
          {ev.estado === 'lista' && (u.rol === 'administrador') && (
            <button className="boton peligro" style={{ width: '100%', marginTop: 10 }}
              onClick={() => { setMostrarReapertura(true); setErrorReapertura(null); }}>Reabrir evaluación</button>
          )}
          {ev.estado === 'lista' && u.rol === 'administrador' && mostrarReapertura && (
            <form aria-label="Reabrir evaluación" onSubmit={reabrir} noValidate>
              <label className="etiqueta" htmlFor="motivo-reapertura">Motivo de reapertura</label>
              <textarea id="motivo-reapertura" required maxLength={1000} value={motivoReapertura}
                disabled={reabriendo} onChange={e => { setMotivoReapertura(e.target.value); setErrorReapertura(null); }} />
              <button className="boton" type="submit" disabled={reabriendo}>Confirmar reapertura</button>{' '}
              <button className="boton secundario" type="button" disabled={reabriendo} onClick={() => { setMostrarReapertura(false); setErrorReapertura(null); }}>Cancelar</button>
              {errorReapertura && <p role="alert">{errorReapertura}</p>}
            </form>
          )}
          {ev.estado === 'lista' && u.rol !== 'administrador' && (
            <div className="aviso ok" style={{ marginTop: 10 }}>
              Evaluación cerrada. Solo el administrador puede reabrirla.
            </div>
          )}
        </div>

        {ev.usa_objetivos && ev.escala_referencia?.length > 0 && (
          <div className="tarjeta">
            <h3 style={{ marginTop: 0 }}>Escala de referencia</h3>
            <table>
              <thead><tr><th>Punt.</th><th>% pago var.</th></tr></thead>
              <tbody>{ev.escala_referencia.map((e) => (
                <tr key={e.orden} title={e.descripcion}>
                  <td>{e.puntaje}</td><td>{e.pct_pago_variable}%</td>
                </tr>))}
              </tbody>
            </table>
            <p style={{ fontSize: 11, color: 'var(--gris)', marginBottom: 0 }}>
              Solo referencial: el % de pago variable no interviene en el cálculo del puntaje.
            </p>
          </div>
        )}
      </aside>
    </div>
  );
}
