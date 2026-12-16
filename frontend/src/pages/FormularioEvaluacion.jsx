import { formatoPonderado } from '../formatoPonderado.js';
import { numero, texto } from '../evaluacionValidacion.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { etiquetaDesdeSnapshot } from '../periodos.js';
import { configEmpresa } from '../empresa.js';
// La API trae "4.0" (NUMERIC); las opciones son "1".."5" (bug 2026-10-30).
import { valorSelector, opcionesPuntaje } from '../puntajes.js';
import { crearAutoguardado } from '../autoguardado.js';

const fechaLegible = (f) => (f ? f.split('-').reverse().join('/') : '');
const TEXTO_SENTIDO = { directa: 'Más es mejor', indirecta: 'Menos es mejor' };

// ============================================================================
// Formulario de evaluación (RF-02)
//  * Pestañas Objetivos / Competencias según el snapshot.
//  * Los objetivos se muestran sin poder editarse: se definen y se confirman en
//    su propia pantalla (ObjetivosEvaluacion.jsx). Aquí solo se ingresan su
//    resultado y su comentario, y las competencias. Lo impone el backend.
//  * Una evaluación reabierta se edita hasta su fecha límite.
//  * Autosave con debounce (1.2 s tras el último cambio) — el guardado
//    parcial persiste aunque se cierre el navegador (RNF-06). La cola vive en
//    autoguardado.js (lote 2, F01–F04): acumula por sección, un PATCH a la
//    vez, no deja que una respuesta vieja pise lo editado después y se vacía
//    antes de marcar lista o de cambiar de evaluación.
//  * Puntaje parcial EN VIVO: el servidor recalcula en cada guardado y la
//    tarjeta fija muestra el resultado con su desglose por sección.
//  * "Marcar como revisada y lista" ejecuta la validación de completitud del
//    backend; los faltantes se muestran tal como los reporta el servidor.
// ============================================================================
// R-05: rescate de lo que no se pudo guardar al salir (por evaluación, en
// sessionStorage: sobrevive a la navegación, no a cerrar el navegador).
const claveRescate = (id) => `autoguardado_rescate_${id}`;
function guardarRescate(id, lote) {
  try {
    if (lote && Object.keys(lote).length) sessionStorage.setItem(claveRescate(id), JSON.stringify(lote));
    else sessionStorage.removeItem(claveRescate(id));
  } catch { /* sin almacenamiento: no hay rescate posible */ }
}
function leerRescate(id) {
  try { return JSON.parse(sessionStorage.getItem(claveRescate(id)) || 'null'); } catch { return null; }
}
// R-18: del servidor se toman los campos calculados de cada objetivo; lo que
// la persona escribe (resultado y comentario) se queda como está en pantalla.
function conEditables(servidor, local) {
  if (!servidor) return local;
  const porOrden = new Map((local || []).map((o) => [o.orden, o]));
  return servidor.map((o) => (porOrden.has(o.orden)
    ? { ...o, resultado_alcanzado: porOrden.get(o.orden).resultado_alcanzado, comentario: porOrden.get(o.orden).comentario } : o));
}

export default function FormularioEvaluacion() {
  const { id } = useParams();
  const u = useAuth().usuario;
  const [ev, setEv] = useState(null);
  // 2026-12-16: una evaluación ajena (403) o inexistente (404) quedaba en
  // «Cargando…» para siempre; ahora se muestra el motivo.
  const [errorCarga, setErrorCarga] = useState(null);
  const [tab, setTab] = useState('objetivos');
  const [estadoGuardado, setEstadoGuardado] = useState('sincronizado');
  const [faltantes, setFaltantes] = useState(null);
  const [errorValidacion, setErrorValidacion] = useState(null);
  const [mostrarReapertura, setMostrarReapertura] = useState(false);
  const [motivoReapertura, setMotivoReapertura] = useState('');
  const [diasReapertura, setDiasReapertura] = useState(() => String(configEmpresa()?.dias_plazo_reapertura ?? 3));
  const [errorReapertura, setErrorReapertura] = useState(null);
  const [reabriendo, setReabriendo] = useState(false);
  const [mostrarExtension, setMostrarExtension] = useState(false);
  const [motivoExtension, setMotivoExtension] = useState('');
  const [diasExtension, setDiasExtension] = useState(() => String(configEmpresa()?.dias_plazo_reapertura ?? 3));
  const [errorExtension, setErrorExtension] = useState(null);
  const [extendiendo, setExtendiendo] = useState(false);
  const [avisoNotificacion, setAvisoNotificacion] = useState(null);
  const [marcando, setMarcando] = useState(false);
  // R-06: secciones con un valor que la validación local rechazó; mientras
  // haya alguna, lo que se ve no es lo guardado y no se puede marcar lista.
  const [invalidos, setInvalidos] = useState({});
  // R-05: cambios que no se pudieron guardar al salir de esta evaluación.
  const [rescate, setRescate] = useState(null);
  const cola = useRef(null);
  const hayInvalidos = useRef(false);
  hayInvalidos.current = Object.keys(invalidos).length > 0;
  const idVigente = useRef(id);
  idVigente.current = id;

  // F04: una respuesta de otra evaluación (carga lenta de A tras ir a B) se descarta.
  const cargar = () => {
    const pedido = id;
    return api(`/evaluaciones/${pedido}`).then((d) => {
      if (idVigente.current !== pedido) return;
      setEv(d);
      if (!d.usa_objetivos) setTab('competencias');
    });
  };

  useEffect(() => {
    setEv(null);
    setErrorCarga(null);
    setEstadoGuardado('sincronizado');
    setInvalidos({});
    setRescate(leerRescate(id));
    const actual = crearAutoguardado({
      enviar: (body) => api(`/evaluaciones/${id}`, { method: 'PATCH', body }),
      // F03: si se editó mientras volaba, se conservan las secciones locales y
      // solo se toman del servidor los puntajes recalculados.
      // R-18: aun «vigente», lo que se escribe (resultado, comentarios,
      // observaciones) se queda como está en pantalla: el servidor lo devuelve
      // recortado y pisarlo comía el espacio que se acababa de teclear.
      alAplicar: (r, { vigente }) => setEv((prev) => (!prev || String(prev.id) !== String(id) ? prev
        : vigente ? { ...prev, ...r, objetivos: conEditables(r.objetivos, prev.objetivos),
          competencias: prev.competencias, observaciones: prev.observaciones }
          : { ...prev, ...r, objetivos: prev.objetivos, competencias: prev.competencias, observaciones: prev.observaciones })),
      alEstado: setEstadoGuardado,
      alError: (e) => setErrorValidacion(e.message),
    });
    cola.current = actual;
    cargar().catch((e) => { if (idVigente.current === id) setErrorCarga(e.message); });
    // F04: al salir se envía lo pendiente con SU id y la cola deja de tocar el estado.
    // R-05: si ese último envío falla, lo no guardado se rescata y se ofrece
    // reintentarlo al volver a esta evaluación (antes se perdía sin aviso).
    return () => {
      // (Un rescate anterior solo se borra cuando la persona lo decide.)
      actual.vaciar().catch(() => guardarRescate(id, { ...leerRescate(id), ...actual.lote() }));
      actual.cerrar();
    };
  }, [id]);

  // Cerrar la pestaña con cambios sin enviar: el navegador pide confirmación.
  useEffect(() => {
    const avisar = (e) => { if (cola.current?.pendiente() || hayInvalidos.current) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', avisar);
    return () => window.removeEventListener('beforeunload', avisar);
  }, []);

  const enDefinicion = ev && ev.periodo_fase === 'definicion_objetivos';
  const editable = ev && ['en_progreso', 'reabierta'].includes(ev.estado)
    && (u.rol === 'administrador' || u.rol === 'evaluador')
    && (ev.cerrada_en || ev.periodo_estado !== 'cerrado')
    && !enDefinicion && !ev.plazo_vencido;
  // Sin confirmar, los objetivos no admiten resultados; las competencias, sí.
  // C-01 (revisión Codex 2026-11-30): mientras se marca lista, los campos se
  // bloquean; una edición en ese lapso quedaba fuera de la evaluación cerrada.
  const camposEditables = editable && !marcando;
  const resultadosEditables = camposEditables && !!ev.objetivos_confirmados_en;

  // ---- autosave con debounce -------------------------------------------------
  const programarGuardado = (payload) => {
    try {
      if (payload.objetivos) {
        payload.objetivos = payload.objetivos.map((o) => ({ orden: o.orden,
          resultado_alcanzado: numero(o.resultado_alcanzado, { almacenado: true }), comentario: texto(o.comentario, 2000) }));
      }
      if ('observaciones' in payload) payload.observaciones = texto(payload.observaciones, 5000);
      if (payload.competencias) payload.competencias = payload.competencias.map(c => ({ ...c, puntaje: c.puntaje === null ? null : Number(c.puntaje), comentario: texto(c.comentario, 2000) }));
      setErrorValidacion(null);
    } catch (e) {
      // R-06: se recuerda qué sección quedó sin enviar; no se borra al editar otra.
      setInvalidos((prev) => ({ ...prev, ...Object.fromEntries(Object.keys(payload).map((k) => [k, e.message])) }));
      return;
    }
    setInvalidos((prev) => {
      const resto = { ...prev };
      Object.keys(payload).forEach((k) => { delete resto[k]; });
      return resto;
    });
    cola.current?.programar(payload);
  };

  // El valor nuevo se calcula fuera del actualizador de estado: React puede
  // invocarlo dos veces y el guardado no debe programarse dentro.
  const mutar = (seccion, fn) => {
    const valor = fn(ev[seccion]);
    setEv((prev) => ({ ...prev, [seccion]: valor }));
    programarGuardado({ [seccion]: valor });
  };

  // De cada objetivo solo se cambian el resultado y el comentario.
  const cambiarResultado = (i, cambios) => mutar('objetivos', (arr) => arr.map((x, j) => (j === i ? { ...x, ...cambios } : x)));

  // F02: primero se envía y se espera lo pendiente; la validación del backend
  // corre sobre lo efectivamente guardado. Sin doble envío.
  const marcarLista = async () => {
    if (marcando) return;
    if (hayInvalidos.current) {
      setFaltantes(['Hay valores sin guardar porque no son válidos: corrígelos antes de marcar la evaluación como lista.',
        ...Object.values(invalidos)]);
      return;
    }
    setMarcando(true);
    setFaltantes(null);
    try {
      try { await cola.current?.vaciar(); }
      catch (e) { setFaltantes([`No se pudieron guardar los últimos cambios: ${e.message}`]); return; }
      // C-01: si algo quedó por enviar después del vaciado, no se cierra.
      if (cola.current?.pendiente()) {
        setFaltantes(['Hay cambios recientes sin guardar: espera a que se guarden y vuelve a intentarlo.']);
        return;
      }
      await api(`/evaluaciones/${id}/marcar-lista`, { method: 'POST' });
      await cargar();
    } catch (e) { setFaltantes(e.data?.detalle || [e.message]); }
    finally { setMarcando(false); }
  };

  const reintentarRescate = async () => {
    const lote = rescate;
    setRescate(null);
    cola.current?.programar(lote);
    try { await cola.current?.vaciar(); guardarRescate(id, null); await cargar(); }
    catch (e) { setRescate(lote); setErrorValidacion(e.message); }
  };

  const reabrir = async (evento) => {
    evento.preventDefault();
    setErrorReapertura(null);
    try {
      const motivo = texto(motivoReapertura, 1000, true);
      setReabriendo(true);
      const r = await api(`/evaluaciones/${id}/reabrir`, { method: 'POST', body: { motivo, dias_plazo: diasReapertura } });
      setMostrarReapertura(false);
      setMotivoReapertura('');
      setAvisoNotificacion(r.evaluador_notificado === false
        ? 'El evaluador no se pudo notificar: su cuenta no está activa o no tiene permiso.' : null);
      await cargar();
    } catch (error) { setErrorReapertura(error.message); }
    finally { setReabriendo(false); }
  };

  const extender = async (evento) => {
    evento.preventDefault();
    setErrorExtension(null);
    if ([...motivoExtension.trim()].length < 10) {
      setErrorExtension('El motivo debe tener al menos 10 caracteres');
      return;
    }
    setExtendiendo(true);
    try {
      const r = await api(`/evaluaciones/${id}/extender-plazo`, { method: 'POST', body: { motivo: motivoExtension, dias_plazo: diasExtension } });
      setMostrarExtension(false);
      setMotivoExtension('');
      setAvisoNotificacion(r.evaluador_notificado === false
        ? 'El evaluador no se pudo notificar: su cuenta no está activa o no tiene permiso.' : null);
      await cargar();
    } catch (error) { setErrorExtension(error.message); }
    finally { setExtendiendo(false); }
  };

  const competenciasAgrupadas = useMemo(() => {
    if (!ev) return Object.create(null);
    return ev.competencias.reduce((acc, c) => {
      (acc[c.competencia] = acc[c.competencia] || []).push(c);
      return acc;
    }, Object.create(null));
  }, [ev]);

  if (errorCarga) return <div className="aviso error" role="alert">{errorCarga}</div>;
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
        {!ev.cerrada_en && ev.periodo_estado === 'cerrado' && <p role="status">El período está cerrado; pide a RRHH que lo reabra para completar esta evaluación</p>}
        {enDefinicion && (
          <div className="aviso" role="status">
            El período está en definición de objetivos: la evaluación todavía no ha comenzado.
            {ev.usa_objetivos && u.rol !== 'lectura' && <>{' '}<Link to={`/evaluaciones/${ev.id}/objetivos`}>Definir y confirmar los objetivos</Link></>}
          </div>
        )}
        {!enDefinicion && ev.usa_objetivos && !ev.objetivos_confirmados_en && u.rol !== 'lectura' && (
          <div className="aviso error" role="status">
            Los objetivos están sin confirmar: confírmalos para poder ingresar los resultados.{' '}
            <Link to={`/evaluaciones/${ev.id}/objetivos`}>Definir y confirmar los objetivos</Link>
          </div>
        )}
        {ev.estado === 'reabierta' && (
          <div className={`aviso ${ev.plazo_vencido ? 'error' : ''}`} role="status">
            {ev.plazo_vencido
              ? <>El plazo para editar esta evaluación venció el <strong>{fechaLegible(ev.plazo_edicion_hasta)}</strong>. Pide a RRHH que lo extienda.</>
              : <>Reabierta: se puede editar hasta el <strong>{fechaLegible(ev.plazo_edicion_hasta)}</strong>, inclusive.</>}
          </div>
        )}
        {avisoNotificacion && <div className="aviso error" role="alert">{avisoNotificacion}</div>}
        {rescate && editable && (
          <div className="aviso error" role="alert">
            La última vez que saliste de esta evaluación, algunos cambios no se pudieron guardar.{' '}
            <button type="button" className="enlace" onClick={reintentarRescate}>Reintentar guardarlos</button>{' · '}
            <button type="button" className="enlace" onClick={() => { guardarRescate(id, null); setRescate(null); }}>Descartarlos</button>
          </div>)}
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
                <strong>Cómo completar los resultados</strong>
                <ol>
                  <li>Los objetivos ya se definieron y confirmaron: aquí solo se ingresa lo alcanzado.</li>
                  <li>Ingresa el resultado alcanzado: el sistema calcula el puntaje automáticamente.</li>
                </ol>
              </div>
              {!ev.objetivos.length && <p style={{ color: 'var(--gris)' }}>Sin objetivos registrados.</p>}
              {ev.objetivos.map((o, i) => (
                <div key={o.orden} className="tarjeta objetivo-card">
                  <div className="objetivo-card-header">
                    <strong>Objetivo {i + 1}</strong>
                    <div className="objetivo-card-resultado">
                      <span>Puntaje: <strong>{o.puntaje ?? '—'}</strong></span>
                      <span>Ponderado: <strong>{formatoPonderado(o.puntaje_ponderado)}</strong></span>
                    </div>
                  </div>
                  {/* La definición, sin poder editarse: se cambia en su pantalla, desbloqueándola. */}
                  <p style={{ margin: '4px 0 8px' }}><strong>{o.objetivo}</strong>
                    {o.palanca && <span style={{ color: 'var(--gris)' }}> · {o.palanca}</span>}</p>
                  <p style={{ color: 'var(--gris)', fontSize: 13, margin: '0 0 8px' }}>
                    {TEXTO_SENTIDO[o.sentido || 'directa']} · Mínimo: {o.cumplimiento_minimo ?? '—'} · Meta: <strong>{o.cumplimiento_meta ?? '—'}</strong> · Supera: {o.cumplimiento_supera ?? '—'}
                    {o.unidad && ` ${o.unidad}`} · Peso: {o.peso_objetivo}%
                  </p>
                  <div className="fila-form">
                    <div>
                      <label className="etiqueta" htmlFor={`resultado-${i}`}>Resultado alcanzado</label>
                      <input id={`resultado-${i}`} type="number" step="0.01" disabled={!resultadosEditables} value={o.resultado_alcanzado ?? ''}
                        onChange={(e) => cambiarResultado(i, { resultado_alcanzado: e.target.value === '' ? null : Number(e.target.value) })} />
                    </div>
                    <div style={{ gridColumn: 'span 2' }}>
                      <label className="etiqueta" htmlFor={`comentario-${i}`}>Comentario (opcional)</label>
                      <input id={`comentario-${i}`} maxLength={2000} disabled={!resultadosEditables} value={o.comentario || ''}
                        onChange={(e) => cambiarResultado(i, { comentario: e.target.value })} />
                    </div>
                  </div>
                </div>
              ))}

              <div className="tarjeta" style={{ background: 'var(--fondo)', marginTop: 14, display: 'flex',
                justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <span className="etiqueta">Subtotal {etiquetaObjetivos}</span>
                  <div style={{ fontSize: 30, fontWeight: 800, color: 'var(--naranja-oscuro)' }}>
                    {ev.puntaje_objetivos ?? '—'} / 5.0</div>
                </div>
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
                  <select disabled={!camposEditables} style={{ width: 90 }}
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
          <textarea maxLength={5000} id="obs" rows={3} disabled={!camposEditables} value={ev.observaciones || ''}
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
          <p role={errorValidacion || hayInvalidos.current ? "alert" : "status"} style={{ fontSize: 12.5, color: 'var(--gris)', margin: '10px 0 0' }}>
            {hayInvalidos.current ? `Sin guardar: ${Object.values(invalidos)[0]}` : <>
            {estadoGuardado === 'sincronizado' && 'Todos los cambios guardados'}
            {estadoGuardado === 'editando' && 'Editando…'}
            {estadoGuardado === 'guardando' && 'Guardando…'}
            {estadoGuardado === 'error' && (errorValidacion || 'Error al guardar — revisa los datos o tu conexión; se reintentará solo')}</>}
          </p>
          {editable && (
            <button className="boton" style={{ width: '100%', marginTop: 10 }}
              disabled={marcando} onClick={marcarLista}>
              {marcando ? 'Guardando y validando…' : 'Marcar como revisada y lista'}</button>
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
              <label className="etiqueta" htmlFor="dias-reapertura">Días para editar (1 a 60)</label>
              <input id="dias-reapertura" type="number" min="1" max="60" step="1" value={diasReapertura}
                disabled={reabriendo} onChange={e => { setDiasReapertura(e.target.value); setErrorReapertura(null); }} />
              <button className="boton" type="submit" disabled={reabriendo}>Confirmar reapertura</button>{' '}
              <button className="boton secundario" type="button" disabled={reabriendo} onClick={() => { setMostrarReapertura(false); setErrorReapertura(null); }}>Cancelar</button>
              {errorReapertura && <p role="alert">{errorReapertura}</p>}
            </form>
          )}
          {ev.estado === 'reabierta' && u.rol === 'administrador' && !mostrarExtension && (
            <button className="boton secundario" style={{ width: '100%', marginTop: 10 }}
              onClick={() => { setMostrarExtension(true); setErrorExtension(null); }}>Extender plazo</button>
          )}
          {ev.estado === 'reabierta' && u.rol === 'administrador' && mostrarExtension && (
            <form aria-label="Extender plazo" onSubmit={extender} noValidate>
              <label className="etiqueta" htmlFor="motivo-extension">Motivo (mínimo 10 caracteres)</label>
              <textarea id="motivo-extension" required maxLength={1000} value={motivoExtension}
                disabled={extendiendo} onChange={e => { setMotivoExtension(e.target.value); setErrorExtension(null); }} />
              <label className="etiqueta" htmlFor="dias-extension">Días desde hoy (1 a 60)</label>
              <input id="dias-extension" type="number" min="1" max="60" step="1" value={diasExtension}
                disabled={extendiendo} onChange={e => { setDiasExtension(e.target.value); setErrorExtension(null); }} />
              <button className="boton" type="submit" disabled={extendiendo}>Confirmar extensión</button>{' '}
              <button className="boton secundario" type="button" disabled={extendiendo} onClick={() => { setMostrarExtension(false); setErrorExtension(null); }}>Cancelar</button>
              {errorExtension && <p role="alert">{errorExtension}</p>}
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
