import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { etiquetaDesdeSnapshot } from '../periodos.js';

// ============================================================================
// Definición de objetivos: las evaluaciones del período en curso que usan
// objetivos, con su estado. El filtrado lo hace el backend: el evaluador solo
// recibe las suyas. Quien se incorporó después aparece aquí aunque el período ya
// esté en evaluación: sin confirmar, no se pueden ingresar sus resultados.
// ============================================================================
export default function DefinicionObjetivos() {
  const [filas, setFilas] = useState(null);
  const [error, setError] = useState(null);
  const nav = useNavigate();
  const u = useAuth().usuario;

  useEffect(() => { api('/evaluaciones?objetivos=todos').then(setFilas).catch((e) => setError(e.message)); }, []);

  if (error) return <div className="aviso error" role="alert">{error}</div>;
  if (!filas) return <p>Cargando…</p>;
  const confirmadas = filas.filter((e) => e.objetivos_confirmados_en).length;

  return (
    <>
      <h1>Definición de objetivos</h1>
      {!filas.length ? (
        <div className="tarjeta"><p style={{ color: 'var(--gris)', margin: 0 }}>
          No hay evaluaciones con objetivos en el período en curso.</p></div>
      ) : (
        <>
          <div className="tarjeta" style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="etiqueta" style={{ margin: 0 }}>Período {etiquetaDesdeSnapshot(filas[0])}</span>
            <span className="chip lista">{confirmadas} confirmadas</span>
            <span className="chip en_progreso">{filas.length - confirmadas} sin confirmar</span>
          </div>
          <div className="tarjeta tabla-larga" style={{ padding: 0 }}>
            <table>
              <thead><tr>
                <th>Colaborador</th><th>Cargo · Área</th><th>Formato</th>
                {u.rol === 'administrador' && <th>Evaluador</th>}
                <th>Objetivos</th>
              </tr></thead>
              <tbody>
                {filas.map((e) => (
                  <tr key={e.id} className="clicable" tabIndex={0}
                    onClick={() => nav(`/evaluaciones/${e.id}/objetivos`)}
                    onKeyDown={(k) => { if (k.key === 'Enter') nav(`/evaluaciones/${e.id}/objetivos`); }}>
                    <td><strong>{e.nombre_colaborador}</strong></td>
                    <td>{e.cargo} · {e.area}</td>
                    <td>{e.formato_codigo}</td>
                    {u.rol === 'administrador' && <td>{e.jefe_actual || e.correo_evaluador_actual}</td>}
                    <td>{e.objetivos_confirmados_en
                      ? <span className="chip lista">confirmados</span>
                      : <span className="chip en_progreso">sin confirmar</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
