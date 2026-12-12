import { formatoPonderado } from '../formatoPonderado.js';
import { objetivo, pesos, decimal, texto } from '../evaluacionValidacion.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { etiquetaDesdeSnapshot } from '../periodos.js';
// Mínimo y supera calculados desde la meta (plan 2026-10-30-objetivos-simples).
import { calcularUmbrales, modoUmbrales } from '../umbrales.js';

// Porcentajes con los que se calculan los umbrales: los guardados en la
// evaluación al crearla (fase B); hasta entonces, los de por defecto.
const porcentajesDe = (ev) => ({ pctMinimo: Number(ev?.pct_minimo_meta ?? 80), pctSupera: Number(ev?.pct_supera_meta ?? 120) });
// Cada objetivo lleva su modo EXPLÍCITO desde que se carga: así cambiar la
// meta no hace que un objetivo automático parezca «ajustado a mano».
const conModo = (objetivos, ev) => (objetivos || []).map((o) => ({ ...o, umbrales_modo: modoUmbrales(o, porcentajesDe(ev)) }));
// Cálculo que nunca rompe la pantalla: una meta no numérica cuenta como manual.
function umbralesDe(o, ev) {
  const meta = o.cumplimiento_meta === null || o.cumplimiento_meta === undefined || o.cumplimiento_meta === ''
    ? null : Number(o.cumplimiento_meta);
  try { return calcularUmbrales(meta, o.sentido, porcentajesDe(ev)); }
  catch { return { manual: 'meta_invalida', mensaje: 'Escribe una meta válida.' }; }
}
// En automático, mínimo y supera salen de la meta; si no se pueden calcular
// (meta 0 o negativa, colapso, fuera de rango), el objetivo pasa a manual con
// los campos vacíos para que el evaluador los defina.
function aplicarUmbrales(o, ev) {
  if (o.umbrales_modo !== 'auto') return o;
  const r = umbralesDe(o, ev);
  if (r.manual) return { ...o, umbrales_modo: 'manual', cumplimiento_minimo: null, cumplimiento_supera: null };
  return { ...o, cumplimiento_minimo: r.minimo, cumplimiento_supera: r.supera };
}

// ============================================================================
// Definición de objetivos (plan 2026-11-07-fases-periodo): el evaluador los arma
// y los CONFIRMA aquí, en una pantalla separada del formulario. Confirmados
// quedan de solo lectura; solo el administrador los desbloquea, con motivo.
// Los resultados se ingresan en el formulario, cuando RRHH inicia la evaluación.
// El resultado de confirmar se avisa junto al botón (regla de pantallas largas).
// ============================================================================
export default function ObjetivosEvaluacion() {
  const { id } = useParams();
  const u = useAuth().usuario;
  const [ev, setEv] = useState(null);
  const [estadoGuardado, setEstadoGuardado] = useState('sincronizado');
  const [errorValidacion, setErrorValidacion] = useState(null);
  const [nuevoObjetivo, setNuevoObjetivo] = useState(null);
  const [errorAlta, setErrorAlta] = useState(null);
  const [faltantes, setFaltantes] = useState(null);
  const [errorCarga, setErrorCarga] = useState(null);
  const [confirmando, setConfirmando] = useState(false);
  const [mostrarDesbloqueo, setMostrarDesbloqueo] = useState(false);
  const [motivoDesbloqueo, setMotivoDesbloqueo] = useState('');
  const [errorDesbloqueo, setErrorDesbloqueo] = useState(null);
  const [desbloqueando, setDesbloqueando] = useState(false);
  // Mejora C: metas sugeridas por la analítica según el histórico de la
  // persona. Solo se proponen; el evaluador decide si las usa.
  const [sugerencias, setSugerencias] = useState([]);
  const [verPorQue, setVerPorQue] = useState(null);
  const timer = useRef(null);
  const enCurso = useRef(Promise.resolve());
  // Cada edición suma uno. La respuesta de un guardado solo se aplica si no hubo
  // otra edición después: si no, pisaría lo que se está escribiendo.
  const edicion = useRef(0);

  const cargar = () => api(`/evaluaciones/${id}`)
    .then((d) => setEv({ ...d, objetivos: conModo(d.objetivos, d) }))
    .catch((e) => setErrorCarga(e.message));
  useEffect(() => { cargar(); return () => clearTimeout(timer.current); }, [id]);
  useEffect(() => {
    setSugerencias([]);
    api(`/evaluaciones/${id}/sugerencias-meta`).then((r) => setSugerencias(r?.sugerencias || []))
      .catch(() => setSugerencias([]));   // sin analítica o sin historia: la pantalla sigue igual
  }, [id]);
  const normalizar = (t) => String(t || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const sugerenciaPara = (o) => sugerencias.find((s) => s.orden === o.orden && normalizar(s.objetivo) === normalizar(o.objetivo));

  const puedeEditar = ev && ev.usa_objetivos && !ev.objetivos_confirmados_en && !ev.plazo_vencido
    && ['en_progreso', 'reabierta'].includes(ev.estado)
    && (u.rol === 'administrador' || u.rol === 'evaluador')
    && (ev.cerrada_en || ev.periodo_estado !== 'cerrado');
  // Plantilla por cargo y nivel (2026-12-02): los objetivos son los comunes del
  // cargo en el equipo; el evaluador los cambia en «Objetivos de mi equipo», no
  // aquí. El administrador puede hacer una excepción individual (bitácora).
  const porPlantilla = !!ev?.plantilla_objetivos_id;
  // Mientras se confirma no se edita: se confirma exactamente lo que se ve.
  const editable = puedeEditar && !confirmando && (!porPlantilla || u.rol === 'administrador');

  // ---- autosave con debounce -------------------------------------------------
  // Los guardados van en fila: el siguiente sale cuando responde el anterior.
  const enviar = (lista, numero) => {
    enCurso.current = enCurso.current.catch(() => {}).then(async () => {
      setEstadoGuardado('guardando');
      try {
        const r = await api(`/evaluaciones/${id}/objetivos`, { method: 'PUT', body: { objetivos: lista } });
        if (numero !== edicion.current) return r;
        // El servidor devuelve los objetivos ya guardados, con su id; el modo de
        // cada uno es del formulario y se conserva.
        setEv((prev) => ({ ...prev, ...r, objetivos: r.objetivos.map((o, i) => ({ ...o,
          umbrales_modo: o.umbrales_modo ?? prev.objetivos[i]?.umbrales_modo ?? modoUmbrales(o, porcentajesDe(prev)) })) }));
        setEstadoGuardado('sincronizado');
        return r;
      } catch (e) {
        setErrorValidacion(e.message);
        setEstadoGuardado('error');
        throw e;
      }
    });
    return enCurso.current;
  };

  const programarGuardado = (lista) => {
    clearTimeout(timer.current);
    edicion.current += 1;
    const numero = edicion.current;
    let validados;
    try {
      validados = lista.map((o, i) => objetivo(o, true, i + 1));
      pesos(validados);
      setErrorValidacion(null);
    } catch (e) { setErrorValidacion(e.message); setEstadoGuardado('error'); return; }
    setEstadoGuardado('editando');
    timer.current = setTimeout(() => { timer.current = null; enviar(validados, numero).catch(() => {}); }, 1200);
  };

  const mutar = (fn) => {
    setFaltantes(null);
    setEv((prev) => {
      const objetivos = fn(prev.objetivos);
      programarGuardado(objetivos);
      return { ...prev, objetivos };
    });
  };

  // Cambia un objetivo. Con `recalcular` (meta, sentido, cambio de modo),
  // los umbrales automáticos se vuelven a calcular.
  const cambiarObjetivo = (i, cambios, recalcular = false) => mutar((arr) => arr.map((x, j) => {
    if (j !== i) return x;
    const n = { ...x, ...cambios, umbrales_modo: cambios.umbrales_modo ?? x.umbrales_modo ?? modoUmbrales(x, porcentajesDe(ev)) };
    return recalcular ? aplicarUmbrales(n, ev) : n;
  }));

  const abrirAltaObjetivo = () => {
    setErrorAlta(null);
    setNuevoObjetivo({ nombre: '', peso: String(Math.max(0, decimal(100 - sumaPeso, 2))) });
  };

  const agregarObjetivo = (evento) => {
    evento.preventDefault();
    try {
      const nuevo = objetivo({ objetivo: nuevoObjetivo.nombre, peso_objetivo: Number(nuevoObjetivo.peso), sentido: 'directa', umbrales_modo: 'auto' }, false, ev.objetivos.length + 1);
      pesos([...ev.objetivos.map((o, i) => objetivo(o, true, i + 1)), nuevo]);
      mutar(arr => [...arr, nuevo]);
      setNuevoObjetivo(null);
      setErrorAlta(null);
    } catch (error) { setErrorAlta(error.message); }
  };

  // Se confirma lo que el evaluador está VIENDO (FP-01, revisión 2026-11-06): se
  // valida siempre la definición visible y, si hay algo sin guardar (un guardado
  // pendiente o uno que falló), se guarda antes. Si lo visible no es válido no se
  // confirma nada: el servidor tiene otra versión y confirmaría esa.
  const confirmar = async () => {
    setFaltantes(null);
    let validados;
    try {
      validados = ev.objetivos.map((o, i) => objetivo(o, true, i + 1));
      pesos(validados);
    } catch (e) { setFaltantes([e.message]); return; }
    setConfirmando(true);
    try {
      const sinGuardar = timer.current || estadoGuardado !== 'sincronizado';
      clearTimeout(timer.current);
      timer.current = null;
      if (sinGuardar) await enviar(validados, edicion.current);
      else await enCurso.current;
      await api(`/evaluaciones/${id}/objetivos/confirmar`, { method: 'POST' });
      await cargar();
    } catch (e) { setFaltantes(Array.isArray(e.data?.detalle) ? e.data.detalle : [e.message]); }
    finally { setConfirmando(false); }
  };

  const desbloquear = async (evento) => {
    evento.preventDefault();
    setErrorDesbloqueo(null);
    if ([...motivoDesbloqueo.trim()].length < 10) {
      setErrorDesbloqueo('El motivo debe tener al menos 10 caracteres');
      return;
    }
    setDesbloqueando(true);
    try {
      const r = await api(`/evaluaciones/${id}/objetivos/desbloquear`, { method: 'POST', body: { motivo: motivoDesbloqueo } });
      setMostrarDesbloqueo(false);
      setMotivoDesbloqueo('');
      if (!r.evaluador_notificado) setErrorDesbloqueo('Desbloqueados, pero el evaluador no se pudo notificar: su cuenta no está activa o no tiene permiso.');
      await cargar();
    } catch (error) { setErrorDesbloqueo(error.message); }
    finally { setDesbloqueando(false); }
  };

  // Validación en vivo de ponderaciones de objetivos (100%) — puramente
  // informativa: la validación real la hace el backend al confirmar.
  const sumaPeso = useMemo(() => ev
    ? ev.objetivos.reduce((a, o) => a + (Number.isFinite(Number(o.peso_objetivo)) ? decimal(Number(o.peso_objetivo), 2) * 100 : 0), 0) / 100
    : 0, [ev]);

  if (errorCarga) return <div className="aviso error" role="alert">{errorCarga}</div>;
  if (!ev) return <p>Cargando…</p>;
  const pesoValido = Math.round(sumaPeso * 100) === 10000;
  const etiquetaObjetivos = ev.etiqueta_objetivos || 'Objetivos';

  return (
    <div>
      <p style={{ marginTop: 0 }}><Link to="/objetivos">← Definición de objetivos</Link></p>
      <h1 style={{ marginBottom: 2 }}>{ev.nombre_colaborador}</h1>
      <p style={{ color: 'var(--gris)', marginTop: 0 }}>
        {ev.cargo} · {ev.area} · {ev.formato_codigo} · Período {etiquetaDesdeSnapshot(ev)}{' '}
        {ev.objetivos_confirmados_en
          ? <span className="chip lista">{etiquetaObjetivos} confirmados</span>
          : <span className="chip en_progreso">{etiquetaObjetivos} sin confirmar</span>}
      </p>

      {!ev.usa_objetivos && <div className="aviso" role="status">Esta evaluación no usa objetivos.</div>}
      {ev.plazo_vencido && (
        <div className="aviso error" role="status">
          El plazo de edición venció; pide al administrador que lo extienda.
        </div>
      )}
      {ev.objetivos_confirmados_en && (
        <div className="aviso ok" role="status">
          Confirmados: quedan bloqueados para la evaluación. Solo el administrador puede desbloquearlos.{' '}
          <Link to={`/evaluaciones/${ev.id}`}>Ir al formulario</Link>
        </div>
      )}
      {ev.cerrada_en && editable && (
        <div className="aviso error" role="status">
          <strong>Esta evaluación ya se cerró.</strong> Cualquier cambio quedará marcado como corrección
          posterior al cierre, visible en el PDF y en el consolidado.
        </div>
      )}

      <div className="tarjeta">
        <div className="tip">
          <strong>Cómo definir los objetivos</strong>
          <ol>
            <li>Escribe el objetivo, si más o menos es mejor, y su meta: el mínimo y el supera se calculan solos (puedes ajustarlos en «Más detalles»).</li>
            <li>Ajusta el peso de cada objetivo hasta que la suma sea 100%.</li>
            <li>Confirma: los resultados se ingresan después, en el formulario, cuando comience la evaluación.</li>
          </ol>
        </div>

        {/* Objetivos copiados de la evaluación anterior al activar el período
            (plan 2026-10-30, sección 6): se avisa mientras se puede editar. */}
        {porPlantilla && (
          <div className="aviso" role="status">
            Objetivos comunes del cargo <strong>{ev.cargo}</strong> · nivel <strong>{ev.nivel}</strong>: todas las personas
            de ese cargo y nivel en el equipo se evalúan con los mismos objetivos.
            {u.rol === 'administrador'
              ? ' Si cambias algo aquí, será una excepción solo para esta persona y quedará en la bitácora.'
              : <> Revísalos y confírmalos. Para cambiarlos, edita la plantilla en <a className="enlace" href="/plantillas-objetivos">Objetivos de mi equipo</a> y aplícala.</>}
          </div>
        )}
        {ev.objetivos_precargados && editable && ev.objetivos.length > 0 && (
          <div className="aviso" role="status">
            Precargado desde tu evaluación anterior: revisa metas y pesos.
          </div>
        )}
        {ev.objetivos.map((o, i) => {
          // Umbrales: automáticos (desde la meta) o ajustados a mano.
          const modo = o.umbrales_modo ?? modoUmbrales(o, porcentajesDe(ev));
          const pcts = porcentajesDe(ev);
          const calculo = umbralesDe(o, ev);
          const tieneMeta = o.cumplimiento_meta !== null && o.cumplimiento_meta !== undefined && o.cumplimiento_meta !== '';
          const avisoManual = modo === 'manual' && tieneMeta && calculo.manual ? calculo.mensaje : null;
          const numeroDe = (e) => (e.target.value === '' ? null : Number(e.target.value));
          return (
          <div key={i} className="tarjeta objetivo-card">
            <div className="objetivo-card-header">
              <strong>Objetivo {i + 1}</strong>
              <div className="objetivo-card-resultado">
                {o.puntaje !== null && o.puntaje !== undefined && <>
                  <span>Puntaje: <strong>{o.puntaje}</strong></span>
                  <span>Ponderado: <strong>{formatoPonderado(o.puntaje_ponderado)}</strong></span>
                </>}
                {editable && (
                  <button className="boton peligro" style={{ padding: '4px 10px', fontSize: 12 }}
                    aria-label={`Quitar objetivo ${i + 1}`}
                    onClick={() => mutar((arr) => arr.filter((_, j) => j !== i))}>Quitar</button>
                )}
              </div>
            </div>
            {/* Lo que define el evaluador: nombre, sentido, meta y peso. */}
            <div className="fila-form">
              <div style={{ gridColumn: 'span 2' }}>
                <label className="etiqueta" htmlFor={`objetivo-${i}`}>Objetivo</label>
                <input id={`objetivo-${i}`} maxLength={200} disabled={!editable} value={o.objetivo || ''}
                  onChange={(e) => cambiarObjetivo(i, { objetivo: e.target.value })} />
              </div>
              <div style={{ gridColumn: 'span 2' }}>
                <span className="etiqueta" id={`sentido-${i}`}>¿Más o menos es mejor?</span>
                <div role="group" aria-labelledby={`sentido-${i}`} style={{ display: 'flex', gap: 6 }}>
                  {[['directa', 'Más es mejor'], ['indirecta', 'Menos es mejor']].map(([valor, texto]) => (
                    <button key={valor} type="button" disabled={!editable}
                      className={`boton ${(o.sentido || 'directa') === valor ? '' : 'secundario'}`}
                      aria-pressed={(o.sentido || 'directa') === valor}
                      onClick={() => cambiarObjetivo(i, { sentido: valor }, true)}>{texto}</button>
                  ))}
                </div>
              </div>
              <div>
                <label className="etiqueta" htmlFor={`meta-${i}`}>Meta</label>
                <input id={`meta-${i}`} type="number" step="0.01" disabled={!editable} value={o.cumplimiento_meta ?? ''}
                  onChange={(e) => cambiarObjetivo(i, { cumplimiento_meta: numeroDe(e) }, true)} />
                {/* Sugerencia de meta por la analítica (plan 2026-10-30, sección 7):
                    propuesta junto a la meta; nunca la cambia sola. */}
                {(() => {
                  const sug = sugerenciaPara(o);
                  if (!sug) return null;
                  const igual = o.cumplimiento_meta !== null && o.cumplimiento_meta !== undefined && o.cumplimiento_meta !== ''
                    && Number(o.cumplimiento_meta) === Number(sug.meta_sugerida);
                  return (
                    <div style={{ fontSize: 12.5, marginTop: 4 }}>
                      Meta sugerida: <strong>{String(sug.meta_sugerida).replace('.', ',')}</strong>{' '}
                      <button type="button" className="enlace" aria-expanded={verPorQue === i}
                        onClick={() => setVerPorQue(verPorQue === i ? null : i)}>¿por qué?</button>
                      {editable && !igual && <>{' · '}<button type="button" className="enlace"
                        onClick={() => cambiarObjetivo(i, { cumplimiento_meta: Number(sug.meta_sugerida) }, true)}>Usar sugerencia</button></>}
                      {verPorQue === i && <div style={{ color: 'var(--gris)', marginTop: 2 }}>{sug.fundamento} Es una propuesta: tú decides la meta.</div>}
                    </div>
                  );
                })()}
              </div>
              <div>
                <label className="etiqueta" htmlFor={`peso-${i}`}>Peso del objetivo (%)</label>
                <input id={`peso-${i}`} type="number" step="0.01" min="0.01" max="100" disabled={!editable} value={o.peso_objetivo ?? ''}
                  onChange={(e) => cambiarObjetivo(i, { peso_objetivo: e.target.value === '' ? 0 : Number(e.target.value) })} />
              </div>
            </div>
            {avisoManual && <div className="aviso error" role="alert" style={{ marginTop: 8 }}>{avisoManual}</div>}

            {/* Más detalles: palanca, unidad y los umbrales (calculados o a mano).
                Se abre solo si el evaluador tiene que definirlos. */}
            <details open={avisoManual ? true : undefined} style={{ marginTop: 8 }}>
              <summary>Más detalles</summary>
              <div className="fila-form" style={{ marginTop: 8 }}>
                <div style={{ gridColumn: 'span 2' }}>
                  <label className="etiqueta" htmlFor={`palanca-${i}`}>Palanca (opcional)</label>
                  <input id={`palanca-${i}`} maxLength={200} disabled={!editable} value={o.palanca || ''}
                    onChange={(e) => cambiarObjetivo(i, { palanca: e.target.value })} />
                </div>
                <div>
                  <label className="etiqueta" htmlFor={`unidad-${i}`}>Unidad (opcional)</label>
                  <input id={`unidad-${i}`} maxLength={40} disabled={!editable} value={o.unidad || ''}
                    onChange={(e) => cambiarObjetivo(i, { unidad: e.target.value })} />
                </div>
              </div>
              {modo === 'auto' ? (
                <p style={{ margin: '8px 0' }}>
                  Mínimo: <strong>{o.cumplimiento_minimo ?? '—'}</strong> · Supera: <strong>{o.cumplimiento_supera ?? '—'}</strong>
                  {' '}<span style={{ color: 'var(--gris)', fontSize: 12.5 }}>
                    (calculados a partir de la meta: {(o.sentido || 'directa') === 'indirecta'
                      ? `meta ÷ ${pcts.pctMinimo}% y meta ÷ ${pcts.pctSupera}%`
                      : `${pcts.pctMinimo}% y ${pcts.pctSupera}% de la meta`})</span>
                  {editable && <>{' '}<button type="button" className="boton secundario" style={{ padding: '4px 10px', fontSize: 12 }}
                    onClick={() => cambiarObjetivo(i, { umbrales_modo: 'manual' })}>Ajustar manualmente</button></>}
                </p>
              ) : (
                <div className="fila-form" style={{ marginTop: 8 }}>
                  <div>
                    <label className="etiqueta" htmlFor={`minimo-${i}`}>Cumpl. mínimo</label>
                    <input id={`minimo-${i}`} type="number" step="0.01" disabled={!editable} value={o.cumplimiento_minimo ?? ''}
                      onChange={(e) => cambiarObjetivo(i, { cumplimiento_minimo: numeroDe(e) })} />
                  </div>
                  <div>
                    <label className="etiqueta" htmlFor={`supera-${i}`}>Supera expectativas</label>
                    <input id={`supera-${i}`} type="number" step="0.01" disabled={!editable} value={o.cumplimiento_supera ?? ''}
                      onChange={(e) => cambiarObjetivo(i, { cumplimiento_supera: numeroDe(e) })} />
                  </div>
                  {editable && (
                    <div style={{ alignSelf: 'end' }}>
                      <button type="button" className="boton secundario" style={{ padding: '4px 10px', fontSize: 12 }}
                        onClick={() => cambiarObjetivo(i, { umbrales_modo: 'auto' }, true)}>Volver al cálculo automático</button>
                    </div>
                  )}
                </div>
              )}
            </details>
          </div>
          );
        })}
        {!ev.objetivos.length && !editable && <p style={{ color: 'var(--gris)' }}>Sin objetivos registrados.</p>}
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
          <span className={`chip ${pesoValido ? 'lista' : 'atencion_prioritaria'}`}>
            {pesoValido ? 'Ponderaciones correctas (100%)' : `Suma de pesos: ${sumaPeso}% (debe ser 100%)`}
          </span>
          {editable && (
            <p role={errorValidacion ? 'alert' : 'status'} style={{ fontSize: 12.5, color: 'var(--gris)', margin: 0 }}>
              {estadoGuardado === 'sincronizado' && 'Todos los cambios guardados'}
              {estadoGuardado === 'editando' && 'Editando…'}
              {estadoGuardado === 'guardando' && 'Guardando…'}
              {estadoGuardado === 'error' && (errorValidacion || 'Error al guardar — revisa los datos o tu conexión')}
            </p>
          )}
          {puedeEditar && (
            <button className="boton" disabled={confirmando} onClick={confirmar}>Confirmar objetivos</button>
          )}
        </div>
        {faltantes && (
          <div className="aviso error" role="alert">
            <strong>No se pudieron confirmar:</strong>
            <ul style={{ margin: '4px 0 0 18px' }}>{faltantes.map((f) => <li key={f}>{f}</li>)}</ul>
          </div>
        )}

        {ev.objetivos_confirmados_en && ev.estado !== 'lista' && u.rol === 'administrador' && !mostrarDesbloqueo && (
          <button className="boton peligro" style={{ marginTop: 10 }}
            onClick={() => { setMostrarDesbloqueo(true); setErrorDesbloqueo(null); }}>Desbloquear objetivos</button>
        )}
        {ev.objetivos_confirmados_en && ev.estado === 'lista' && u.rol === 'administrador' && (
          <p style={{ color: 'var(--gris)', fontSize: 13 }}>
            La evaluación está lista: reábrela desde el formulario antes de desbloquear sus objetivos.
          </p>
        )}
        {mostrarDesbloqueo && (
          <form aria-label="Desbloquear objetivos" onSubmit={desbloquear} noValidate style={{ marginTop: 10 }}>
            <label className="etiqueta" htmlFor="motivo-desbloqueo">Motivo (mínimo 10 caracteres; queda en la bitácora)</label>
            <textarea id="motivo-desbloqueo" required maxLength={1000} value={motivoDesbloqueo} disabled={desbloqueando}
              onChange={(e) => { setMotivoDesbloqueo(e.target.value); setErrorDesbloqueo(null); }} />
            <button className="boton" type="submit" disabled={desbloqueando}>Confirmar desbloqueo</button>{' '}
            <button className="boton secundario" type="button" disabled={desbloqueando}
              onClick={() => { setMostrarDesbloqueo(false); setErrorDesbloqueo(null); }}>Cancelar</button>
          </form>
        )}
        {errorDesbloqueo && <p role="alert">{errorDesbloqueo}</p>}
      </div>
    </div>
  );
}
