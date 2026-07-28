import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, sesion } from '../api.js';

// Lista de evaluaciones visibles según el rol (el backend filtra las filas).
export default function PanelEvaluador() {
  const [evals, setEvals] = useState([]);
  const [filtro, setFiltro] = useState('');
  const nav = useNavigate();
  const u = sesion.usuario();

  useEffect(() => { api('/evaluaciones').then(setEvals); }, []);
  const visibles = evals.filter((e) => !filtro || e.estado === filtro);
  const pendientes = evals.filter((e) => e.estado !== 'lista').length;

  return (
    <>
      <h1>Evaluaciones</h1>
      <div className="tarjeta" style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
        <div style={{ flex: 1 }}>
          {u.rol === 'evaluador'
            ? <><strong>{pendientes}</strong> pendientes de {evals.length} asignadas</>
            : <><strong>{evals.length}</strong> evaluaciones visibles</>}
        </div>
        <select style={{ width: 200 }} value={filtro} onChange={(e) => setFiltro(e.target.value)}>
          <option value="">Todos los estados</option>
          <option value="en_progreso">En progreso</option>
          <option value="reabierta">Reabiertas</option>
          <option value="lista">Listas</option>
        </select>
      </div>
      <div className="tarjeta" style={{ padding: 0 }}>
        <table>
          <thead><tr>
            <th>Período</th><th>Colaborador</th><th>Cargo · Área</th>
            <th>Formato</th><th>Puntaje</th><th>Estado</th>
          </tr></thead>
          <tbody>
            {visibles.map((e) => (
              <tr key={e.id} className="clicable" onClick={() => nav(`/evaluaciones/${e.id}`)}>
                <td>{e.anio}-Q{e.trimestre}</td>
                <td><strong>{e.nombre_colaborador}</strong></td>
                <td>{e.cargo} · {e.area}</td>
                <td>{e.formato_codigo}</td>
                <td>{e.puntaje_final ?? '—'}</td>
                <td><span className={`chip ${e.estado}`}>{e.estado.replace('_', ' ')}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!visibles.length && <p style={{ padding: 16, color: 'var(--gris)' }}>
          Sin evaluaciones para este filtro.</p>}
      </div>
    </>
  );
}
