import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

// ============================================================================
// Panel del administrador: períodos (RF-05), sincronización (RF-03), el
// editor de PONDERACIONES por formato (edición versionada; la validación
// suma=100 vive en la base de datos y aquí solo se previsualiza) y los
// catálogo de competencias (qué evalúa esa sección). El modelo usa solo
// objetivos y competencias — no existe una sección de comportamientos.
// ============================================================================
export default function PanelAdmin() {
  const [periodos, setPeriodos] = useState([]);
  const [formatos, setFormatos] = useState([]);
  const [nuevo, setNuevo] = useState({ anio: 2026, trimestre: 4, fecha_inicio: '2026-10-01', fecha_fin: '2026-12-31' });
  const [msj, setMsj] = useState(null);

  const cargar = () => Promise.all([
    api('/periodos').then(setPeriodos),
    api('/formatos').then(setFormatos),
  ]);
  useEffect(() => { cargar(); }, []);

  const accion = async (fn, exito) => {
    setMsj(null);
    try { const r = await fn(); setMsj({ tipo: 'ok', texto: exito(r) }); await cargar(); }
    catch (e) { setMsj({ tipo: 'error', texto: e.data?.detalle ? `${e.message}: ${JSON.stringify(e.data.detalle)}` : e.message }); }
  };

  return (
    <>
      <h1>Administración</h1>
      {msj && <div className={`aviso ${msj.tipo}`} role="status">{msj.texto}</div>}

      <div className="tarjeta">
        <h2>Períodos de evaluación</h2>
        <div className="fila-form" style={{ alignItems: 'end' }}>
          <div><label className="etiqueta">Año</label>
            <input type="number" value={nuevo.anio}
              onChange={(e) => setNuevo({ ...nuevo, anio: Number(e.target.value) })} /></div>
          <div><label className="etiqueta">Trimestre</label>
            <select value={nuevo.trimestre}
              onChange={(e) => setNuevo({ ...nuevo, trimestre: Number(e.target.value) })}>
              {[1, 2, 3, 4].map((q) => <option key={q} value={q}>Q{q}</option>)}
            </select></div>
          <div><label className="etiqueta">Inicio</label>
            <input type="date" value={nuevo.fecha_inicio}
              onChange={(e) => setNuevo({ ...nuevo, fecha_inicio: e.target.value })} /></div>
          <div><label className="etiqueta">Fin</label>
            <input type="date" value={nuevo.fecha_fin}
              onChange={(e) => setNuevo({ ...nuevo, fecha_fin: e.target.value })} /></div>
          <button className="boton" onClick={() => accion(
            () => api('/periodos', { method: 'POST', body: nuevo }),
            (r) => `Período ${r.anio}-Q${r.trimestre} creado`)}>Crear período</button>
        </div>
        <table style={{ marginTop: 12 }}>
          <thead><tr><th>Período</th><th>Estado</th><th>Evaluaciones</th><th>Listas</th><th>Acciones</th></tr></thead>
          <tbody>{periodos.map((p) => (
            <tr key={p.id}>
              <td>{p.anio}-Q{p.trimestre}</td>
              <td><span className={`chip ${p.estado === 'activo' ? 'en_progreso' : p.estado === 'cerrado' ? 'lista' : 'reabierta'}`}>{p.estado}</span></td>
              <td>{p.evaluaciones}</td><td>{p.listas}</td>
              <td style={{ display: 'flex', gap: 6 }}>
                {p.estado === 'configuracion' && <button className="boton" onClick={() => accion(
                  () => api(`/periodos/${p.id}/activar`, { method: 'POST' }),
                  (r) => `Período ${r.periodo} activado: ${r.generadas} evaluaciones generadas`)}>Activar</button>}
                {p.estado === 'activo' && <>
                  <button className="boton secundario" onClick={() => accion(
                    () => api(`/periodos/${p.id}/recordatorio`, { method: 'POST' }),
                    (r) => `Recordatorio enviado a ${r.evaluadores_notificados} evaluadores (${r.total_pendientes} pendientes)`)}>Enviar recordatorio</button>
                  <button className="boton peligro" onClick={() => accion(
                    () => api(`/periodos/${p.id}/cerrar`, { method: 'POST' }),
                    () => 'Período cerrado')}>Cerrar</button>
                </>}
              </td>
            </tr>))}
          </tbody>
        </table>
      </div>

      <div className="tarjeta">
        <h2>Base maestra corporativa</h2>
        <p style={{ color: 'var(--gris)' }}>
          Sincroniza la réplica local con la base corporativa (solo lectura).
          Las reasignaciones de evaluador se propagan únicamente a las evaluaciones
          del período activo; las históricas no se modifican.
        </p>
        <button className="boton" onClick={() => accion(
          () => api('/sincronizacion', { method: 'POST' }),
          (r) => `Sincronización: ${r.resumen.altas} altas, ${r.resumen.bajas} bajas, ` +
                 `${r.resumen.reasignaciones} reasignaciones (${r.resumen.evaluaciones_actualizadas} evaluaciones actualizadas)`)}>
          Sincronizar ahora</button>
      </div>

      {formatos.map((f) => (
        <React.Fragment key={f.codigo}>
          <EditorPonderaciones formato={f} onGuardado={cargar} setMsj={setMsj} />
          <EditorCatalogoCompetencias formato={f} setMsj={setMsj} />
        </React.Fragment>
      ))}
    </>
  );
}

// Toda evaluación puede tener hasta estas 2 secciones (objetivos y
// competencias — no existe comportamientos); el formato solo trae las que ya
// tienen una fila vigente en formato_secciones. Completamos con valores
// "apagados" las que faltan para que el administrador pueda HABILITAR
// competencias, no solo editar el peso de lo que ya existía.
const SECCIONES_CANONICAS = ['objetivos', 'competencias'];
function completarSecciones(secciones) {
  return SECCIONES_CANONICAS.map((sec) => secciones.find((s) => s.seccion === sec) || {
    seccion: sec, aplica_q1_q3: false, aplica_q2_q4: false, peso_q1_q3: 0, peso_q2_q4: 0,
  });
}

function EditorPonderaciones({ formato, onGuardado, setMsj }) {
  const [secciones, setSecciones] = useState(completarSecciones(formato.secciones));
  useEffect(() => setSecciones(completarSecciones(formato.secciones)), [formato]);

  // Recibe un objeto de cambios (no un solo campo) para poder togglear
  // "aplica" y resetear el peso a la vez sin pisarse por closures viejas.
  const set = (i, cambios) =>
    setSecciones((prev) => prev.map((s, j) => (j === i ? { ...s, ...cambios } : s)));

  const suma = (clave, flag) => secciones
    .filter((s) => s[flag]).reduce((a, s) => a + Number(s[clave] || 0), 0);
  const s13 = suma('peso_q1_q3', 'aplica_q1_q3');
  const s24 = suma('peso_q2_q4', 'aplica_q2_q4');
  const valido = s13 === 100 && s24 === 100;

  const guardar = async () => {
    try {
      await api(`/formatos/${formato.codigo}/ponderaciones`,
        { method: 'PUT', body: { secciones } });
      setMsj({ tipo: 'ok', texto: `Ponderaciones de ${formato.codigo} actualizadas (queda versión histórica en auditoría)` });
      onGuardado();
    } catch (e) {
      setMsj({ tipo: 'error', texto: e.data?.detalle || e.message });
    }
  };

  return (
    <div className="tarjeta">
      <h2>Ponderaciones — {formato.codigo}</h2>
      <p style={{ color: 'var(--gris)', marginTop: 0 }}>{formato.niveles}. Marca la casilla para
        incluir competencias en la lógica Q1/Q3 y/o Q2/Q4 de este formato.
        Los cambios aplican a evaluaciones FUTURAS; las cerradas conservan sus pesos originales.</p>

      <div className="pond-grid">
        {secciones.map((s, i) => {
          const puedeApagar = s.seccion !== 'objetivos'; // objetivos siempre aplica
          return (
            <div className="pond-card" key={s.seccion}>
              <h4>{s.seccion}</h4>
              <div className="pond-fila">
                <label>Q1 / Q3</label>
                {puedeApagar && (
                  <input type="checkbox" checked={s.aplica_q1_q3} aria-label={`Incluir ${s.seccion} en Q1/Q3`}
                    onChange={(e) => set(i, e.target.checked
                      ? { aplica_q1_q3: true }
                      : { aplica_q1_q3: false, peso_q1_q3: 0 })} />
                )}
                <div className="pond-barra"><div style={{ width: `${Math.min(s.peso_q1_q3, 100)}%` }} /></div>
                <input type="number" disabled={!s.aplica_q1_q3} value={s.peso_q1_q3}
                  aria-label={`Peso Q1/Q3 de ${s.seccion}`}
                  onChange={(e) => set(i, { peso_q1_q3: Number(e.target.value) })} />
              </div>
              <div className="pond-fila">
                <label>Q2 / Q4</label>
                {puedeApagar && (
                  <input type="checkbox" checked={s.aplica_q2_q4} aria-label={`Incluir ${s.seccion} en Q2/Q4`}
                    onChange={(e) => set(i, e.target.checked
                      ? { aplica_q2_q4: true }
                      : { aplica_q2_q4: false, peso_q2_q4: 0 })} />
                )}
                <div className="pond-barra"><div style={{ width: `${Math.min(s.peso_q2_q4, 100)}%` }} /></div>
                <input type="number" disabled={!s.aplica_q2_q4} value={s.peso_q2_q4}
                  aria-label={`Peso Q2/Q4 de ${s.seccion}`}
                  onChange={(e) => set(i, { peso_q2_q4: Number(e.target.value) })} />
              </div>
              {s.seccion !== 'objetivos' && (s.aplica_q1_q3 || s.aplica_q2_q4) && (
                <p style={{ fontSize: 11, color: 'var(--gris)', margin: '6px 0 0' }}>
                  Recuerda definir el catálogo de {s.seccion} más abajo antes de activar
                  un período con esta sección habilitada.
                </p>
              )}
            </div>
          );
        })}
      </div>

      <div className="pond-resumen">
        <span style={{ color: s13 === 100 ? 'var(--verde)' : 'var(--rojo)', fontWeight: 700 }}>
          {s13 === 100 ? '✓' : '✗'} Suma Q1/Q3: {s13}%
        </span>
        <span style={{ color: s24 === 100 ? 'var(--verde)' : 'var(--rojo)', fontWeight: 700 }}>
          {s24 === 100 ? '✓' : '✗'} Suma Q2/Q4: {s24}%
        </span>
      </div>

      <button className="boton" style={{ marginTop: 12 }} disabled={!valido} onClick={guardar}>
        Guardar ponderaciones de {formato.codigo}</button>
    </div>
  );
}

// ============================================================================
// Catálogo de COMPETENCIAS por formato: qué competencias e ítems observables
// califica el evaluador. Se carga bajo demanda (colapsado) porque son 4
// formatos x varias competencias x varios ítems. Reemplazo completo al
// guardar; no afecta evaluaciones ya generadas (esas copiaron su detalle
// por valor al instanciarse).
// ============================================================================
function EditorCatalogoCompetencias({ formato, setMsj }) {
  const [abierto, setAbierto] = useState(false);
  const [competencias, setCompetencias] = useState(null);
  const [guardando, setGuardando] = useState(false);

  const alternar = () => {
    if (!abierto && !competencias) api(`/formatos/${formato.codigo}/competencias`).then(setCompetencias);
    setAbierto(!abierto);
  };

  const setComp = (i, cambios) =>
    setCompetencias((prev) => prev.map((c, j) => (j === i ? { ...c, ...cambios } : c)));
  const setItem = (i, j, valor) => setCompetencias((prev) => prev.map((c, ci) => (ci === i
    ? { ...c, items: c.items.map((it, ji) => (ji === j ? valor : it)) } : c)));

  const agregarCompetencia = () => setCompetencias((prev) => [...prev, { competencia: '', items: [''] }]);
  const quitarCompetencia = (i) => setCompetencias((prev) => prev.filter((_, j) => j !== i));
  const agregarItem = (i) => setComp(i, { items: [...competencias[i].items, ''] });
  const quitarItem = (i, j) => setCompetencias((prev) => prev.map((c, ci) => (ci === i
    ? { ...c, items: c.items.filter((_, ji) => ji !== j) } : c)));

  const guardar = async () => {
    setGuardando(true);
    try {
      await api(`/formatos/${formato.codigo}/competencias`, { method: 'PUT', body: { competencias } });
      setMsj({ tipo: 'ok', texto: `Catálogo de competencias de ${formato.codigo} actualizado (aplica a evaluaciones futuras).` });
    } catch (e) { setMsj({ tipo: 'error', texto: e.data?.detalle || e.message }); }
    finally { setGuardando(false); }
  };

  return (
    <div className="tarjeta">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <h2 style={{ margin: 0 }}>Catálogo de competencias — {formato.codigo}</h2>
        <button className="boton secundario" onClick={alternar}>{abierto ? 'Ocultar' : 'Editar catálogo'}</button>
      </div>
      {abierto && !competencias && <p style={{ color: 'var(--gris)' }}>Cargando…</p>}
      {abierto && competencias && (
        <>
          <p style={{ fontSize: 13, color: 'var(--gris)' }}>
            Los cambios aplican a evaluaciones futuras; las ya generadas conservan su detalle original.</p>
          {competencias.map((c, i) => (
            <div key={i} className="tarjeta" style={{ background: 'var(--fondo)' }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 8 }}>
                <input style={{ flex: 1 }} value={c.competencia} placeholder="Nombre de la competencia"
                  onChange={(e) => setComp(i, { competencia: e.target.value })} />
                <button className="boton peligro" style={{ padding: '4px 10px', fontSize: 12 }}
                  onClick={() => quitarCompetencia(i)}>Quitar competencia</button>
              </div>
              {c.items.map((item, j) => (
                <div key={j} style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
                  <input style={{ flex: 1 }} value={item} placeholder={`Ítem observable ${j + 1}`}
                    onChange={(e) => setItem(i, j, e.target.value)} />
                  <button className="boton peligro" style={{ padding: '4px 10px', fontSize: 12 }}
                    onClick={() => quitarItem(i, j)}>×</button>
                </div>
              ))}
              <button className="boton secundario" style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => agregarItem(i)}>Agregar ítem</button>
            </div>
          ))}
          <button className="boton secundario" onClick={agregarCompetencia}>Agregar competencia</button>
          <button className="boton" style={{ marginLeft: 8 }} disabled={guardando} onClick={guardar}>
            Guardar catálogo de competencias</button>
        </>
      )}
    </div>
  );
}
