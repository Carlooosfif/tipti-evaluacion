import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, sesion } from '../api.js';

// ============================================================================
// Formulario de evaluación (RF-02)
//  * Pestañas Objetivos / Competencias / Comportamientos según el snapshot.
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
  const timer = useRef(null);

  const cargar = () => api(`/evaluaciones/${id}`).then((d) => {
    setEv(d);
    if (!d.usa_objetivos) setTab(d.usa_competencias ? 'competencias' : 'comportamientos');
  });
  useEffect(() => { cargar(); }, [id]);

  const editable = ev && ['en_progreso', 'reabierta'].includes(ev.estado)
    && (u.rol === 'administrador' || u.rol === 'evaluador');

  // ---- autosave con debounce -------------------------------------------------
  const programarGuardado = (payload) => {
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

  const marcarLista = async () => {
    clearTimeout(timer.current);
    setFaltantes(null);
    try {
      await api(`/evaluaciones/${id}/marcar-lista`, { method: 'POST' });
      await cargar();
    } catch (e) { setFaltantes(e.data?.detalle || [e.message]); }
  };

  const reabrir = async () => {
    const motivo = window.prompt('Motivo de la reapertura (obligatorio, queda en bitácora):');
    if (!motivo) return;
    await api(`/evaluaciones/${id}/reabrir`, { method: 'POST', body: { motivo } });
    await cargar();
  };

  const competenciasAgrupadas = useMemo(() => {
    if (!ev) return {};
    return ev.competencias.reduce((acc, c) => {
      (acc[c.competencia] = acc[c.competencia] || []).push(c);
      return acc;
    }, {});
  }, [ev]);

  if (!ev) return <p>Cargando…</p>;
  const pct = ev.puntaje_final ? (ev.puntaje_final / 5) * 100 : 0;

  return (
    <div className="grid-2">
      <div>
        <h1 style={{ marginBottom: 2 }}>{ev.nombre_colaborador}</h1>
        <p style={{ color: 'var(--gris)', marginTop: 0 }}>
          {ev.cargo} · {ev.area} · {ev.formato_codigo} · Período {ev.anio}-Q{ev.trimestre}{' '}
          <span className={`chip ${ev.estado}`}>{ev.estado.replace('_', ' ')}</span>
        </p>

        {faltantes && <div className="aviso error" role="alert">
          <strong>No se puede cerrar todavía:</strong>
          <ul style={{ margin: '4px 0 0 18px' }}>{faltantes.map((f) => <li key={f}>{f}</li>)}</ul>
        </div>}

        <div className="tarjeta">
          <div className="pestanas" role="tablist">
            {ev.usa_objetivos && <button role="tab" className={tab === 'objetivos' ? 'activa' : ''}
              onClick={() => setTab('objetivos')}>Objetivos</button>}
            {ev.usa_competencias && <button role="tab" className={tab === 'competencias' ? 'activa' : ''}
              onClick={() => setTab('competencias')}>Competencias</button>}
            {ev.usa_comportamientos && <button role="tab" className={tab === 'comportamientos' ? 'activa' : ''}
              onClick={() => setTab('comportamientos')}>Comportamientos</button>}
          </div>

          {tab === 'objetivos' && (
            <>
              {ev.objetivos.map((o, i) => (
                <div key={i} className="tarjeta" style={{ background: 'var(--fondo)' }}>
                  <div className="fila-form">
                    <div style={{ gridColumn: 'span 2' }}>
                      <label className="etiqueta">Objetivo {i + 1}</label>
                      <input disabled={!editable} value={o.nombre_objetivo || ''}
                        onChange={(e) => mutar('objetivos', (arr) =>
                          arr.map((x, j) => j === i ? { ...x, nombre_objetivo: e.target.value } : x))} />
                    </div>
                    <div>
                      <label className="etiqueta">Peso del objetivo (%)</label>
                      <input type="number" disabled={!editable} value={o.ponderacion_item ?? ''}
                        onChange={(e) => mutar('objetivos', (arr) =>
                          arr.map((x, j) => j === i ? { ...x, ponderacion_item: Number(e.target.value) } : x))} />
                    </div>
                    <div>
                      <label className="etiqueta">Cumplimiento (%)</label>
                      <input type="number" disabled={!editable}
                        value={o.cumplimiento !== null && o.cumplimiento !== undefined
                          ? Math.round(o.cumplimiento * 100) : ''}
                        onChange={(e) => mutar('objetivos', (arr) =>
                          arr.map((x, j) => j === i
                            ? { ...x, cumplimiento: e.target.value === '' ? null : Number(e.target.value) / 100 }
                            : x))} />
                    </div>
                    <div>
                      <label className="etiqueta">Escala (calculada)</label>
                      <input disabled value={o.escala ?? '—'} aria-label="Escala calculada por el sistema" />
                    </div>
                  </div>
                </div>
              ))}
              {editable && (
                <button className="boton secundario" onClick={() =>
                  mutar('objetivos', (arr) => [...arr,
                    { nombre_objetivo: '', ponderacion_item: 0, cumplimiento: null }])}>
                  Agregar objetivo
                </button>
              )}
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
                    value={it.puntaje ?? ''} aria-label={`Puntaje: ${it.descripcion}`}
                    onChange={(e) => mutar('competencias', (arr) => arr.map((x) =>
                      x.competencia === comp && x.orden_item === it.orden_item
                        ? { ...x, puntaje: e.target.value === '' ? null : Number(e.target.value) } : x))}>
                    <option value="">—</option>
                    {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </div>
              ))}
            </div>
          ))}

          {tab === 'comportamientos' && ev.comportamientos.map((c) => (
            <div key={c.orden} style={{ display: 'flex', gap: 10, alignItems: 'center',
              padding: '8px 0', borderBottom: '1px solid var(--linea)' }}>
              <div style={{ flex: 1 }}>
                <strong style={{ fontSize: 14 }}>{c.comportamiento}</strong>
                <div style={{ fontSize: 13, color: 'var(--gris)' }}>{c.descripcion}</div>
              </div>
              <select disabled={!editable} style={{ width: 90 }}
                value={c.puntaje ?? ''} aria-label={`Puntaje: ${c.comportamiento}`}
                onChange={(e) => mutar('comportamientos', (arr) => arr.map((x) =>
                  x.orden === c.orden
                    ? { ...x, puntaje: e.target.value === '' ? null : Number(e.target.value) } : x))}>
                <option value="">—</option>
                {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </div>
          ))}
        </div>

        <div className="tarjeta">
          <label className="etiqueta" htmlFor="obs">Observaciones</label>
          <textarea id="obs" rows={3} disabled={!editable} value={ev.observaciones || ''}
            onChange={(e) => {
              setEv((p) => ({ ...p, observaciones: e.target.value }));
              programarGuardado({ observaciones: e.target.value });
            }} />
        </div>
      </div>

      <aside>
        <div className="puntaje-vivo" aria-live="polite">
          <span className="etiqueta">Puntaje parcial</span>
          <div className="valor">{ev.puntaje_final ?? '—'}</div>
          <div className="barra"><div style={{ width: `${pct}%` }} /></div>
          <div className="desglose">
            {ev.usa_objetivos && <span>Objetivos ({ev.peso_objetivos}%): {ev.puntaje_objetivos ?? '—'}</span>}
            {ev.usa_competencias && <span>Competencias ({ev.peso_competencias}%): {ev.puntaje_competencias ?? '—'}</span>}
            {ev.usa_comportamientos && <span>Comportamientos ({ev.peso_comportamientos}%): {ev.puntaje_comportamientos ?? '—'}</span>}
          </div>
          <p style={{ fontSize: 12.5, color: 'var(--gris)', margin: '10px 0 0' }}>
            {estadoGuardado === 'sincronizado' && 'Todos los cambios guardados'}
            {estadoGuardado === 'editando' && 'Editando…'}
            {estadoGuardado === 'guardando' && 'Guardando…'}
            {estadoGuardado === 'error' && 'Error al guardar — revisa tu conexión'}
          </p>
          {editable && (
            <button className="boton" style={{ width: '100%', marginTop: 10 }}
              onClick={marcarLista}>Marcar como revisada y lista</button>
          )}
          {ev.estado === 'lista' && u.rol === 'administrador' && (
            <button className="boton peligro" style={{ width: '100%', marginTop: 10 }}
              onClick={reabrir}>Reabrir evaluación</button>
          )}
          {ev.estado === 'lista' && u.rol !== 'administrador' && (
            <div className="aviso ok" style={{ marginTop: 10 }}>
              Evaluación cerrada. Solo el administrador puede reabrirla.
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
