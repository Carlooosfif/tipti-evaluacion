import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';

// ============================================================================
// Asignaciones.jsx (Fase 4) — "Quién evalúa a quién", gestionado por el
// administrador. Antes esta relación SOLO llegaba heredada de la base
// maestra corporativa (correo_evaluador vía sincronización, RF-03); esta
// pantalla la vuelve editable directamente, con el mismo respaldo de
// propagación/auditoría (ver backend/src/services/asignaciones.service.js).
// Dos vistas de los MISMOS datos (una sola carga, agrupado en cliente para
// "por evaluador" — no hay endpoint separado, evita datos desincronizados).
// ============================================================================
export default function Asignaciones() {
  const [colaboradores, setColaboradores] = useState([]);
  const [evaluadores, setEvaluadores] = useState([]);
  const [sinEvaluador, setSinEvaluador] = useState([]);
  const [vista, setVista] = useState('colaborador');
  const [filtros, setFiltros] = useState({ area: '', formato: '', estado: '' });
  const [seleccionados, setSeleccionados] = useState(new Set());
  const [evaluadorMasivo, setEvaluadorMasivo] = useState('');
  const [msj, setMsj] = useState(null);
  const [cargando, setCargando] = useState(true);

  const cargar = () => Promise.all([
    api('/asignaciones').then(setColaboradores),
    api('/asignaciones/evaluadores').then(setEvaluadores),
    api('/asignaciones/sin-evaluador').then(setSinEvaluador),
  ]);
  useEffect(() => { cargar().finally(() => setCargando(false)); }, []);

  const areas = useMemo(() => [...new Set(colaboradores.map((c) => c.area).filter(Boolean))].sort(), [colaboradores]);
  const formatos = useMemo(() => [...new Set(colaboradores.map((c) => c.formato_codigo).filter(Boolean))].sort(), [colaboradores]);

  const visibles = colaboradores
    .filter((c) => !filtros.area || c.area === filtros.area)
    .filter((c) => !filtros.formato || c.formato_codigo === filtros.formato)
    .filter((c) => !filtros.estado || (filtros.estado === 'sin' ? !c.correo_evaluador : !!c.correo_evaluador));

  const toggleSeleccion = (cedula) => setSeleccionados((prev) => {
    const next = new Set(prev);
    if (next.has(cedula)) next.delete(cedula); else next.add(cedula);
    return next;
  });
  const seleccionarTodosVisibles = () => setSeleccionados(new Set(visibles.map((c) => c.cedula)));
  const limpiarSeleccion = () => setSeleccionados(new Set());

  const asignarUno = async (cedula, correo_evaluador) => {
    setMsj(null);
    try {
      await api(`/asignaciones/${cedula}`, { method: 'PATCH', body: { correo_evaluador: correo_evaluador || null } });
      setMsj({ tipo: 'ok', texto: correo_evaluador ? 'Evaluador asignado.' : 'Evaluador quitado — aplica a próximos períodos; las evaluaciones ya generadas conservan su evaluador actual.' });
      await cargar();
    } catch (e) { setMsj({ tipo: 'error', texto: e.message }); }
  };

  const asignarMasivo = async () => {
    if (!evaluadorMasivo || !seleccionados.size) return;
    setMsj(null);
    try {
      const r = await api('/asignaciones/masiva', { method: 'POST',
        body: { cedulas: [...seleccionados], correo_evaluador: evaluadorMasivo } });
      setMsj({ tipo: 'ok', texto: `${r.asignados} colaboradores asignados a ${r.evaluador}` +
        (r.omitidos.length ? ` (${r.omitidos.length} omitidos: ${r.omitidos.map((o) => o.motivo).join(', ')})` : '') });
      limpiarSeleccion();
      setEvaluadorMasivo('');
      await cargar();
    } catch (e) { setMsj({ tipo: 'error', texto: e.message }); }
  };

  const porEvaluador = useMemo(() => {
    const mapa = new Map();
    for (const c of colaboradores) {
      if (!c.correo_evaluador) continue;
      if (!mapa.has(c.correo_evaluador)) {
        const ev = evaluadores.find((e) => e.correo === c.correo_evaluador);
        mapa.set(c.correo_evaluador, {
          correo: c.correo_evaluador,
          nombre: c.jefe_reporte || ev?.nombre_completo || c.correo_evaluador,
          colaboradores: [],
        });
      }
      mapa.get(c.correo_evaluador).colaboradores.push(c);
    }
    return [...mapa.values()].sort((a, b) => a.nombre.localeCompare(b.nombre));
  }, [colaboradores, evaluadores]);

  if (cargando) return <p>Cargando…</p>;

  return (
    <>
      <h1>Asignación de evaluadores</h1>
      <p style={{ color: 'var(--gris)', marginTop: -8 }}>
        Quién evalúa a quién. Un evaluador por colaborador. Reasignar propaga
        solo al período activo — las evaluaciones ya cerradas conservan su evaluador histórico.
      </p>
      {msj && <div className={`aviso ${msj.tipo}`} role="status">{msj.texto}</div>}

      {sinEvaluador.length > 0 && (
        <div className="aviso error">
          <strong>{sinEvaluador.length} colaborador{sinEvaluador.length === 1 ? '' : 'es'} sin evaluador asignado.</strong>
          {' '}No se generarán evaluaciones para ell{sinEvaluador.length === 1 ? 'o' : 'os'} hasta que se les asigne uno.
        </div>
      )}

      <div className="tarjeta" style={{ display: 'flex', gap: 10 }}>
        <button className={`boton ${vista === 'colaborador' ? '' : 'secundario'}`}
          onClick={() => setVista('colaborador')}>Por colaborador</button>
        <button className={`boton ${vista === 'evaluador' ? '' : 'secundario'}`}
          onClick={() => setVista('evaluador')}>Por evaluador</button>
      </div>

      {vista === 'colaborador' && (
        <>
          <div className="tarjeta" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <select value={filtros.area} onChange={(e) => setFiltros({ ...filtros, area: e.target.value })} aria-label="Filtrar por área">
              <option value="">Todas las áreas</option>
              {areas.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
            <select value={filtros.formato} onChange={(e) => setFiltros({ ...filtros, formato: e.target.value })} aria-label="Filtrar por formato">
              <option value="">Todos los formatos</option>
              {formatos.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
            <select value={filtros.estado} onChange={(e) => setFiltros({ ...filtros, estado: e.target.value })} aria-label="Filtrar por estado de asignación">
              <option value="">Con y sin evaluador</option>
              <option value="con">Con evaluador</option>
              <option value="sin">Sin evaluador</option>
            </select>
            <span style={{ color: 'var(--gris)', fontSize: 13 }}>· {visibles.length} colaboradores</span>
          </div>

          <div className="tarjeta" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <strong>Asignación masiva</strong>
            <button className="boton secundario" style={{ padding: '4px 10px', fontSize: 12 }}
              onClick={seleccionarTodosVisibles}>Seleccionar los {visibles.length} visibles</button>
            <button className="boton secundario" style={{ padding: '4px 10px', fontSize: 12 }}
              onClick={limpiarSeleccion}>Limpiar selección</button>
            <span style={{ fontSize: 13, color: 'var(--gris)' }}>{seleccionados.size} seleccionados</span>
            <select value={evaluadorMasivo} onChange={(e) => setEvaluadorMasivo(e.target.value)}
              aria-label="Evaluador para la asignación masiva">
              <option value="">Elegir evaluador…</option>
              {evaluadores.map((ev) => <option key={ev.correo} value={ev.correo}>{ev.nombre_completo}</option>)}
            </select>
            <button className="boton" disabled={!seleccionados.size || !evaluadorMasivo}
              onClick={asignarMasivo}>Asignar a {seleccionados.size || 0} colaboradores</button>
          </div>

          <div className="tarjeta" style={{ padding: 0 }}>
            <table>
              <thead><tr>
                <th></th><th>Colaborador</th><th>Área</th><th>Formato</th><th>Evaluador actual</th><th>Reasignar</th>
              </tr></thead>
              <tbody>{visibles.map((c) => (
                <tr key={c.cedula}>
                  <td>
                    <input type="checkbox" checked={seleccionados.has(c.cedula)}
                      onChange={() => toggleSeleccion(c.cedula)}
                      aria-label={`Seleccionar ${c.nombre_completo}`} />
                  </td>
                  <td><strong>{c.nombre_completo}</strong>
                    <div style={{ fontSize: 12, color: 'var(--gris)' }}>{c.correo}</div></td>
                  <td>{c.area}</td>
                  <td>{c.formato_codigo}</td>
                  <td>{c.correo_evaluador
                    ? <>{c.jefe_reporte}<div style={{ fontSize: 12, color: 'var(--gris)' }}>{c.correo_evaluador}</div></>
                    : <span className="chip atencion_prioritaria">sin evaluador</span>}</td>
                  <td>
                    <select style={{ width: 200 }} value={c.correo_evaluador || ''}
                      aria-label={`Evaluador de ${c.nombre_completo}`}
                      onChange={(e) => asignarUno(c.cedula, e.target.value)}>
                      <option value="">— sin evaluador —</option>
                      {evaluadores.map((ev) => <option key={ev.correo} value={ev.correo}>{ev.nombre_completo}</option>)}
                    </select>
                  </td>
                </tr>))}
              </tbody>
            </table>
            {!visibles.length && <p style={{ padding: 16, color: 'var(--gris)' }}>Sin colaboradores para estos filtros.</p>}
          </div>
        </>
      )}

      {vista === 'evaluador' && (
        <>
          {porEvaluador.map((ev) => (
            <div key={ev.correo} className="tarjeta">
              <h2 style={{ marginTop: 0, marginBottom: 2 }}>{ev.nombre}</h2>
              <p style={{ color: 'var(--gris)', marginTop: 0, fontSize: 13 }}>
                {ev.correo} · {ev.colaboradores.length} colaboradores</p>
              <table>
                <thead><tr><th>Colaborador</th><th>Área</th><th>Formato</th><th></th></tr></thead>
                <tbody>{ev.colaboradores.map((c) => (
                  <tr key={c.cedula}>
                    <td>{c.nombre_completo}</td><td>{c.area}</td><td>{c.formato_codigo}</td>
                    <td>
                      <button className="boton peligro" style={{ padding: '4px 10px', fontSize: 12 }}
                        onClick={() => asignarUno(c.cedula, '')}>Quitar</button>
                    </td>
                  </tr>))}
                </tbody>
              </table>
              <div style={{ marginTop: 10 }}>
                <select style={{ width: 260 }} defaultValue="" aria-label={`Agregar colaborador a ${ev.nombre}`}
                  onChange={(e) => { if (e.target.value) { asignarUno(e.target.value, ev.correo); e.target.value = ''; } }}>
                  <option value="">+ Agregar colaborador…</option>
                  {colaboradores
                    .filter((c) => c.correo_evaluador !== ev.correo && c.correo.toLowerCase() !== ev.correo.toLowerCase())
                    .map((c) => <option key={c.cedula} value={c.cedula}>{c.nombre_completo}</option>)}
                </select>
              </div>
            </div>
          ))}
          {!porEvaluador.length && (
            <div className="tarjeta"><p style={{ color: 'var(--gris)' }}>
              Todavía no hay evaluadores con colaboradores asignados.</p></div>
          )}
        </>
      )}
    </>
  );
}
