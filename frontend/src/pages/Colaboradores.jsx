import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

// ============================================================================
// Colaboradores (RB-13): tabla de solo lectura de la base maestra.
// GET /colaboradores soporta ?area= ?formato= ?rol=; las opciones de área y
// formato se derivan de la carga inicial (sin filtrar) para no inventar un
// catálogo que no existe como endpoint propio.
// ============================================================================
export default function Colaboradores() {
  const [todos, setTodos] = useState([]);
  const [filas, setFilas] = useState([]);
  const [filtros, setFiltros] = useState({ area: '', formato: '', rol: '' });
  const [cargando, setCargando] = useState(true);

  useEffect(() => {
    api('/colaboradores?limit=300').then((d) => { setTodos(d); setFilas(d); })
      .finally(() => setCargando(false));
  }, []);

  const areas = [...new Set(todos.map((c) => c.area).filter(Boolean))].sort();
  const formatos = [...new Set(todos.map((c) => c.formato_codigo).filter(Boolean))].sort();
  const hayFiltro = filtros.area || filtros.formato || filtros.rol;

  const aplicarFiltros = (f) => {
    setFiltros(f);
    const qs = new URLSearchParams({ limit: '300' });
    if (f.area) qs.set('area', f.area);
    if (f.formato) qs.set('formato', f.formato);
    if (f.rol) qs.set('rol', f.rol);
    api(`/colaboradores?${qs.toString()}`).then(setFilas);
  };

  return (
    <>
      <h1>Colaboradores</h1>
      <div className="tarjeta" style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ flex: 1 }}>
          <strong>{filas.length}</strong> colaboradores {hayFiltro ? 'con estos filtros' : 'en la base maestra'}
        </div>
        <select style={{ width: 190 }} value={filtros.area} aria-label="Filtrar por área"
          onChange={(e) => aplicarFiltros({ ...filtros, area: e.target.value })}>
          <option value="">Todas las áreas</option>
          {areas.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <select style={{ width: 160 }} value={filtros.formato} aria-label="Filtrar por formato"
          onChange={(e) => aplicarFiltros({ ...filtros, formato: e.target.value })}>
          <option value="">Todos los formatos</option>
          {formatos.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <select style={{ width: 170 }} value={filtros.rol} aria-label="Filtrar por rol"
          onChange={(e) => aplicarFiltros({ ...filtros, rol: e.target.value })}>
          <option value="">Todos los roles</option>
          <option value="administrador">Administrador</option>
          <option value="evaluador">Evaluador</option>
          <option value="lectura">Lectura</option>
        </select>
      </div>

      <div className="tarjeta" style={{ padding: 0 }}>
        <table>
          <thead><tr>
            <th>Nombre</th><th>Cargo</th><th>Área</th><th>Nivel</th>
            <th>Formato</th><th>Rol</th><th>Evaluador asignado</th>
          </tr></thead>
          <tbody>{filas.map((c) => (
            <tr key={c.cedula}>
              <td><strong>{c.nombre_completo}</strong>
                <div style={{ fontSize: 12, color: 'var(--gris)' }}>{c.correo}</div></td>
              <td>{c.cargo}</td>
              <td>{c.area}</td>
              <td>{c.nivel}</td>
              <td>{c.formato_codigo}</td>
              <td style={{ textTransform: 'capitalize' }}>{c.rol}</td>
              <td>{c.jefe_reporte || '—'}
                <div style={{ fontSize: 12, color: 'var(--gris)' }}>{c.correo_evaluador || ''}</div></td>
            </tr>))}
          </tbody>
        </table>
        {!cargando && !filas.length && <p style={{ padding: 16, color: 'var(--gris)' }}>
          Sin colaboradores para estos filtros.</p>}
      </div>
    </>
  );
}
