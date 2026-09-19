import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { etiquetaDesdeSnapshot } from '../periodos.js';

// ============================================================================
// Auditoría (RF-07): tabla de solo lectura de la bitácora append-only.
// GET /bitacora soporta ?usuario= ?accion= ?desde= ?hasta=. Las opciones del
// filtro de acción se derivan de la carga inicial (sin filtrar) para reflejar
// exactamente los valores que existen en la base, sin inventar un catálogo.
// ============================================================================
function formatearDetalle(d) {
  if (!d || (typeof d === 'object' && !Object.keys(d).length)) return '—';
  try { return JSON.stringify(d); } catch { return String(d); }
}

export default function Auditoria() {
  const [todos, setTodos] = useState([]);
  const [filas, setFilas] = useState([]);
  const [filtros, setFiltros] = useState({ accion: '', usuario: '', desde: '', hasta: '' });
  const [cargando, setCargando] = useState(true);

  useEffect(() => {
    api('/bitacora?limit=500').then((d) => { setTodos(d); setFilas(d); })
      .finally(() => setCargando(false));
  }, []);

  const acciones = [...new Set(todos.map((r) => r.accion))].sort();

  const aplicarFiltros = (f) => {
    setFiltros(f);
    const qs = new URLSearchParams({ limit: '500' });
    if (f.accion) qs.set('accion', f.accion);
    if (f.usuario) qs.set('usuario', f.usuario);
    if (f.desde) qs.set('desde', f.desde);
    if (f.hasta) qs.set('hasta', f.hasta);
    api(`/bitacora?${qs.toString()}`).then(setFilas);
  };

  return (
    <>
      <h1>Auditoría</h1>
      <p style={{ color: 'var(--gris)', marginTop: -8 }}>
        Bitácora de trazabilidad: registro append-only de acciones sobre el sistema (RF-07).
      </p>

      <div className="tarjeta" style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ flex: 1 }}><strong>{filas.length}</strong> eventos</div>
        <select style={{ width: 220 }} value={filtros.accion} aria-label="Filtrar por acción"
          onChange={(e) => aplicarFiltros({ ...filtros, accion: e.target.value })}>
          <option value="">Todas las acciones</option>
          {acciones.map((a) => <option key={a} value={a}>{a.replace(/_/g, ' ')}</option>)}
        </select>
        <input style={{ width: 200 }} placeholder="Buscar por usuario…" value={filtros.usuario}
          aria-label="Filtrar por usuario"
          onChange={(e) => aplicarFiltros({ ...filtros, usuario: e.target.value })} />
        <label className="etiqueta" style={{ marginBottom: 0 }}>Desde
          <input type="date" style={{ width: 150, marginTop: 3 }} value={filtros.desde}
            onChange={(e) => aplicarFiltros({ ...filtros, desde: e.target.value })} /></label>
        <label className="etiqueta" style={{ marginBottom: 0 }}>Hasta
          <input type="date" style={{ width: 150, marginTop: 3 }} value={filtros.hasta}
            onChange={(e) => aplicarFiltros({ ...filtros, hasta: e.target.value })} /></label>
      </div>

      <div className="tarjeta tabla-larga" style={{ padding: 0 }}>
        <table>
          <thead><tr>
            <th>Fecha y hora</th><th>Usuario</th><th>Acción</th><th>Contexto</th><th>Detalle</th>
          </tr></thead>
          <tbody>{filas.map((r) => (
            <tr key={r.id}>
              <td style={{ whiteSpace: 'nowrap' }}>{new Date(r.creado_en).toLocaleString('es-EC')}</td>
              <td>{r.usuario}</td>
              <td><span className="chip accion">{r.accion.replace(/_/g, ' ')}</span></td>
              <td>{r.nombre_colaborador
                ? <>{r.nombre_colaborador}<div style={{ fontSize: 12, color: 'var(--gris)' }}>
                    {/* La frecuencia sale del período de la evaluación (la API
                        la entrega snapshoteada), no de la vigente hoy: una
                        entrada de auditoría describe el pasado. */}
                    {etiquetaDesdeSnapshot(r)}
                  </div></>
                : '—'}</td>
              <td style={{ fontSize: 12.5, fontFamily: 'monospace', maxWidth: 360, wordBreak: 'break-word' }}>
                {formatearDetalle(r.detalle)}</td>
            </tr>))}
          </tbody>
        </table>
        {!cargando && !filas.length && <p style={{ padding: 16, color: 'var(--gris)' }}>
          Sin eventos para estos filtros.</p>}
      </div>
    </>
  );
}
