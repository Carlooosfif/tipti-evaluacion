import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

// ============================================================================
// Colaboradores (RB-13): tabla de solo lectura de la base maestra.
// GET /colaboradores soporta ?area= ?formato= ?rol= (servidor); nivel y
// búsqueda por nombre se aplican en cliente sobre ese resultado, ya que la
// carga inicial sin filtrar también sirve para derivar las opciones.
// ============================================================================
export default function Colaboradores() {
  const [todos, setTodos] = useState([]);
  const [filas, setFilas] = useState([]);
  const [filtros, setFiltros] = useState({ area: '', formato: '', rol: '', nivel: '' });
  const [busqueda, setBusqueda] = useState('');
  const [cargando, setCargando] = useState(true);

  useEffect(() => {
    api('/colaboradores?limit=300').then((d) => { setTodos(d); setFilas(d); })
      .finally(() => setCargando(false));
  }, []);

  const areas = [...new Set(todos.map((c) => c.area).filter(Boolean))].sort();
  const formatos = [...new Set(todos.map((c) => c.formato_codigo).filter(Boolean))].sort();
  const niveles = [...new Set(todos.map((c) => c.nivel).filter(Boolean))].sort();
  const hayFiltro = filtros.area || filtros.formato || filtros.rol || filtros.nivel || busqueda;

  const aplicarFiltros = (f) => {
    setFiltros(f);
    const qs = new URLSearchParams({ limit: '300' });
    if (f.area) qs.set('area', f.area);
    if (f.formato) qs.set('formato', f.formato);
    if (f.rol) qs.set('rol', f.rol);
    api(`/colaboradores?${qs.toString()}`).then(setFilas);
  };

  const visibles = filas
    .filter((c) => !filtros.nivel || c.nivel === filtros.nivel)
    .filter((c) => !busqueda || c.nombre_completo.toLowerCase().includes(busqueda.toLowerCase()));

  return (
    <>
      <h1>Colaboradores</h1>
      <div className="tarjeta" style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ flex: 1 }}>
          <strong>{visibles.length}</strong> colaboradores {hayFiltro ? 'con estos filtros' : 'en la base maestra'}
        </div>
        <input style={{ width: 200 }} placeholder="Buscar por nombre…" value={busqueda}
          aria-label="Buscar por nombre" onChange={(e) => setBusqueda(e.target.value)} />
        <select style={{ width: 180 }} value={filtros.area} aria-label="Filtrar por área"
          onChange={(e) => aplicarFiltros({ ...filtros, area: e.target.value })}>
          <option value="">Todas las áreas</option>
          {areas.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <select style={{ width: 150 }} value={filtros.formato} aria-label="Filtrar por formato"
          onChange={(e) => aplicarFiltros({ ...filtros, formato: e.target.value })}>
          <option value="">Todos los formatos</option>
          {formatos.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <select style={{ width: 150 }} value={filtros.nivel} aria-label="Filtrar por nivel"
          onChange={(e) => setFiltros({ ...filtros, nivel: e.target.value })}>
          <option value="">Todos los niveles</option>
          {niveles.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <select style={{ width: 160 }} value={filtros.rol} aria-label="Filtrar por rol"
          onChange={(e) => aplicarFiltros({ ...filtros, rol: e.target.value })}>
          <option value="">Todos los roles</option>
          <option value="administrador">Administrador</option>
          <option value="superadministrador">Superadministrador</option>
          <option value="evaluador">Evaluador</option>
          <option value="lectura">Lectura</option>
        </select>
      </div>

      <div className="tarjeta tabla-larga" style={{ padding: 0 }}>
        <table>
          <thead><tr>
            <th>Nombre</th><th>Cargo</th><th>Área</th><th>Nivel</th>
            <th>Formato</th><th>Rol</th><th>Evaluador asignado</th>
          </tr></thead>
          <tbody>{visibles.map((c) => (
            <tr key={c.cedula}>
              <td><strong>{c.nombre_completo}</strong>
                <div style={{ fontSize: 12, color: 'var(--gris)' }}>{c.correo}</div></td>
              <td>{c.cargo}</td>
              <td>{c.area}</td>
              <td>{c.nivel}</td>
              <td>{c.formato_codigo}</td>
              <td style={{ textTransform: 'capitalize' }}>{c.rol || '—'}</td>
              <td>{c.jefe_reporte || '—'}
                <div style={{ fontSize: 12, color: 'var(--gris)' }}>{c.correo_evaluador || ''}</div></td>
            </tr>))}
          </tbody>
        </table>
        {!cargando && !visibles.length && <p style={{ padding: 16, color: 'var(--gris)' }}>
          Sin colaboradores para estos filtros.</p>}
      </div>
    </>
  );
}
