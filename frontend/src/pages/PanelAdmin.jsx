import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

// ============================================================================
// Panel del administrador: períodos (RF-05), sincronización (RF-03) y el
// editor de PONDERACIONES por formato (edición versionada; la validación
// suma=100 vive en la base de datos y aquí solo se previsualiza).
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

      {formatos.map((f) => <EditorPonderaciones key={f.codigo} formato={f} onGuardado={cargar} setMsj={setMsj} />)}
    </>
  );
}

function EditorPonderaciones({ formato, onGuardado, setMsj }) {
  const [secciones, setSecciones] = useState(formato.secciones);
  useEffect(() => setSecciones(formato.secciones), [formato]);

  const set = (i, campo, valor) =>
    setSecciones(secciones.map((s, j) => (j === i ? { ...s, [campo]: valor } : s)));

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
      <p style={{ color: 'var(--gris)', marginTop: 0 }}>{formato.niveles}. Los cambios aplican
        a evaluaciones FUTURAS; las cerradas conservan sus pesos originales.</p>
      <table>
        <thead><tr><th>Sección</th><th>Peso Q1/Q3</th><th>Peso Q2/Q4</th></tr></thead>
        <tbody>{secciones.map((s, i) => (
          <tr key={s.seccion}>
            <td style={{ textTransform: 'capitalize' }}>{s.seccion}</td>
            <td><input type="number" style={{ width: 90 }} disabled={!s.aplica_q1_q3}
              value={s.peso_q1_q3} aria-label={`Peso Q1/Q3 de ${s.seccion}`}
              onChange={(e) => set(i, 'peso_q1_q3', Number(e.target.value))} /></td>
            <td><input type="number" style={{ width: 90 }} disabled={!s.aplica_q2_q4}
              value={s.peso_q2_q4} aria-label={`Peso Q2/Q4 de ${s.seccion}`}
              onChange={(e) => set(i, 'peso_q2_q4', Number(e.target.value))} /></td>
          </tr>))}
        </tbody>
      </table>
      <p style={{ fontSize: 13, color: valido ? 'var(--verde)' : 'var(--rojo)' }}>
        Suma Q1/Q3: {s13}% · Suma Q2/Q4: {s24}% {valido ? '✓' : '(cada lógica debe sumar 100%)'}
      </p>
      <button className="boton" disabled={!valido} onClick={guardar}>
        Guardar ponderaciones de {formato.codigo}</button>
    </div>
  );
}
