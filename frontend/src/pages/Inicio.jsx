import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

// ============================================================================
// Inicio: dashboard de KPIs del período activo.
//  * GET /periodos trae `evaluaciones` y `listas` por período (conteos ya
//    agregados en periodos.service.js) — de ahí sale el avance del ciclo.
//  * GET /colaboradores trae la base maestra activa en la app.
// ============================================================================
export default function Inicio() {
  const [periodos, setPeriodos] = useState([]);
  const [colaboradores, setColaboradores] = useState([]);
  const [cargando, setCargando] = useState(true);

  useEffect(() => {
    Promise.all([api('/periodos'), api('/colaboradores?limit=300')])
      .then(([p, c]) => { setPeriodos(p); setColaboradores(c); })
      .finally(() => setCargando(false));
  }, []);

  if (cargando) return <p>Cargando…</p>;

  const activo = periodos.find((p) => p.estado === 'activo');
  const totalColaboradores = colaboradores.length;
  const totalEvaluadores = colaboradores.filter((c) => c.rol === 'evaluador').length;
  const evaluaciones = activo ? Number(activo.evaluaciones) : 0;
  const listas = activo ? Number(activo.listas) : 0;
  const pendientes = evaluaciones - listas;
  const pct = evaluaciones ? Math.round((listas / evaluaciones) * 100) : 0;

  return (
    <>
      <h1>Inicio</h1>
      {!activo && (
        <div className="aviso error" role="status">
          No hay un período activo en este momento. Actívalo desde Períodos para
          ver el avance del ciclo de evaluación.
        </div>
      )}
      {activo && (
        <p style={{ color: 'var(--gris)', marginTop: -8 }}>
          Período activo: <strong>{activo.anio}-Q{activo.trimestre}</strong>
        </p>
      )}

      <div className="kpi-grid">
        <div className="tarjeta kpi">
          <span className="etiqueta">Colaboradores</span>
          <div className="kpi-valor">{totalColaboradores}</div>
          <span style={{ fontSize: 12.5, color: 'var(--gris)' }}>base activa en la app</span>
        </div>
        <div className="tarjeta kpi">
          <span className="etiqueta">Evaluadores</span>
          <div className="kpi-valor">{totalEvaluadores}</div>
          <span style={{ fontSize: 12.5, color: 'var(--gris)' }}>con rol evaluador</span>
        </div>
        <div className="tarjeta kpi">
          <span className="etiqueta">Evaluaciones generadas</span>
          <div className="kpi-valor">{evaluaciones}</div>
          <span style={{ fontSize: 12.5, color: 'var(--gris)' }}>del período activo</span>
        </div>
        <div className="tarjeta kpi">
          <span className="etiqueta">Listas vs. pendientes</span>
          <div className="kpi-valor">{pct}%</div>
          <span style={{ fontSize: 12.5, color: 'var(--gris)' }}>{listas} listas · {pendientes} pendientes</span>
        </div>
      </div>

      <div className="tarjeta">
        <h2>Avance del ciclo</h2>
        <div className="barra" style={{ height: 14 }}><div style={{ width: `${pct}%` }} /></div>
        <p style={{ fontSize: 13, color: 'var(--gris)', marginTop: 8 }}>
          {evaluaciones
            ? `${listas} de ${evaluaciones} evaluaciones cerradas (${pct}%).`
            : 'Aún no se han generado evaluaciones para este período.'}
        </p>
      </div>

      <div className="tarjeta" style={{ padding: 0 }}>
        <table>
          <thead><tr><th>Período</th><th>Estado</th><th>Evaluaciones</th><th>Listas</th><th>Avance</th></tr></thead>
          <tbody>{periodos.map((p) => {
            const ev = Number(p.evaluaciones);
            const av = ev ? Math.round((Number(p.listas) / ev) * 100) : 0;
            return (
              <tr key={p.id}>
                <td>{p.anio}-Q{p.trimestre}</td>
                <td><span className={`chip ${p.estado === 'activo' ? 'en_progreso' : p.estado === 'cerrado' ? 'lista' : 'reabierta'}`}>{p.estado}</span></td>
                <td>{p.evaluaciones}</td>
                <td>{p.listas}</td>
                <td>{av}%</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
    </>
  );
}
