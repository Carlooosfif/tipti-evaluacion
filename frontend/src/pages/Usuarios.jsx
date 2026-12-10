import React, { useEffect, useState } from 'react';
import { etiquetaRol } from '../roles.js';
import { api } from '../api.js';

// ============================================================================
// Usuarios (gestión de acceso, exclusiva del administrador): crea y edita
// cuentas con rol 'evaluador' o 'lectura'. El admin NO maneja contraseñas —
// Google OAuth valida la identidad; esta pantalla solo decide qué correo
// tiene qué rol y si está activo. El rol 'administrador' NUNCA aparece aquí:
// ni en el listado, ni como opción al crear/editar. Las cuentas de
// administrador las gestiona el superadministrador (Administradores.jsx).
// ============================================================================
const VACIO = {
  cedula: null, correo: '', nombre_completo: '', cargo: '', area: '', nivel: '',
  formato_codigo: '', rol: 'lectura', correo_evaluador: '',
};

export default function Usuarios() {
  const [todos, setTodos] = useState([]);
  const [filas, setFilas] = useState([]);
  const [formatos, setFormatos] = useState([]);
  const [filtros, setFiltros] = useState({ rol: '', estado: '', area: '' });
  const [busqueda, setBusqueda] = useState('');
  const [form, setForm] = useState(null);
  const [msj, setMsj] = useState(null);
  const [cargando, setCargando] = useState(true);

  const cargar = () => api('/usuarios?limit=300').then((d) => { setTodos(d); setFilas(d); });

  useEffect(() => {
    Promise.all([cargar(), api('/formatos').then(setFormatos)]).finally(() => setCargando(false));
  }, []);

  const areas = [...new Set(todos.map((u) => u.area).filter(Boolean))].sort();
  const evaluadores = todos.filter((u) => u.rol === 'evaluador' && u.activo_app);

  const aplicarFiltros = (f) => {
    setFiltros(f);
    const qs = new URLSearchParams({ limit: '300' });
    if (f.rol) qs.set('rol', f.rol);
    if (f.estado) qs.set('estado', f.estado);
    if (f.area) qs.set('area', f.area);
    api(`/usuarios?${qs.toString()}`).then(setFilas);
  };

  const visibles = filas.filter((u) => !busqueda
    || u.nombre_completo.toLowerCase().includes(busqueda.toLowerCase())
    || u.correo.toLowerCase().includes(busqueda.toLowerCase()));

  const guardar = async (datos) => {
    setMsj(null);
    try {
      if (datos.cedula) {
        await api(`/usuarios/${datos.cedula}`, { method: 'PUT', body: datos });
        setMsj({ tipo: 'ok', texto: `Usuario ${datos.correo} actualizado` });
      } else {
        await api('/usuarios', { method: 'POST', body: datos });
        setMsj({ tipo: 'ok', texto: `Usuario ${datos.correo} creado` });
      }
      setForm(null);
      await cargar();
    } catch (e) {
      setMsj({ tipo: 'error', texto: e.data?.detalle ? `${e.message}: ${e.data.detalle}` : e.message });
    }
  };

  const toggleEstado = async (u) => {
    setMsj(null);
    try {
      const r = await api(`/usuarios/${u.cedula}/estado`,
        { method: 'PATCH', body: { activo: !u.activo_app } });
      // El backend avisa si esa persona deja evaluaciones sin terminar en el
      // período activo: la operación se hace igual, pero no en silencio.
      setMsj(r.advertencia
        ? { tipo: 'error', texto: r.advertencia }
        : { tipo: 'ok', texto: `${u.nombre_completo}: cuenta ${u.activo_app ? 'desactivada' : 'activada'}.` });
      await cargar();
    } catch (e) { setMsj({ tipo: 'error', texto: e.message }); }
  };

  return (
    <>
      <h1>Usuarios</h1>
      <p style={{ color: 'var(--gris)', marginTop: -8 }}>
        Roles evaluador y lectura. El acceso lo valida Google (dominio corporativo);
        aquí solo se decide el rol y si la cuenta está activa.
      </p>
      {msj && <div className={`aviso ${msj.tipo}`} role="status">{msj.texto}</div>}

      <div className="tarjeta" style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ flex: 1 }}><strong>{visibles.length}</strong> usuarios</div>
        <input style={{ width: 210 }} placeholder="Buscar por nombre o correo…" value={busqueda}
          aria-label="Buscar por nombre o correo" onChange={(e) => setBusqueda(e.target.value)} />
        <select style={{ width: 170 }} value={filtros.area} aria-label="Filtrar por área"
          onChange={(e) => aplicarFiltros({ ...filtros, area: e.target.value })}>
          <option value="">Todas las áreas</option>
          {areas.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <select style={{ width: 150 }} value={filtros.rol} aria-label="Filtrar por rol"
          onChange={(e) => aplicarFiltros({ ...filtros, rol: e.target.value })}>
          <option value="">Todos los roles</option>
          <option value="evaluador">Evaluador</option>
          <option value="lectura">Lectura</option>
        </select>
        <select style={{ width: 150 }} value={filtros.estado} aria-label="Filtrar por estado"
          onChange={(e) => aplicarFiltros({ ...filtros, estado: e.target.value })}>
          <option value="">Todos los estados</option>
          <option value="activo">Activos</option>
          <option value="inactivo">Inactivos</option>
        </select>
        <button className="boton" onClick={() => setForm(VACIO)}>Crear usuario</button>
      </div>

      <div className="tarjeta tabla-larga" style={{ padding: 0 }}>
        <table>
          <thead><tr>
            <th>Nombre</th><th>Área</th><th>Formato</th><th>Rol</th>
            <th>Evaluador asignado</th><th>Origen</th><th>Estado</th><th></th>
          </tr></thead>
          <tbody>{visibles.map((u) => (
            <tr key={u.cedula}>
              <td><strong>{u.nombre_completo}</strong>
                <div style={{ fontSize: 12, color: 'var(--gris)' }}>{u.correo}</div></td>
              <td>{u.area || '—'}</td>
              <td>{u.formato_codigo || '—'}</td>
              <td>{etiquetaRol(u.rol)}</td>
              <td>{u.jefe_reporte || '—'}</td>
              <td><span className={`chip ${u.origen}`}>{u.origen}</span></td>
              <td><span className={`chip ${u.activo_app ? 'lista' : 'atencion_prioritaria'}`}>
                {u.activo_app ? 'activo' : 'inactivo'}</span></td>
              <td style={{ display: 'flex', gap: 6, whiteSpace: 'nowrap' }}>
                <button className="boton secundario" style={{ padding: '4px 10px', fontSize: 12 }}
                  onClick={() => setForm(u)}>Editar</button>
                <button className={`boton ${u.activo_app ? 'peligro' : ''}`} style={{ padding: '4px 10px', fontSize: 12 }}
                  onClick={() => toggleEstado(u)}>{u.activo_app ? 'Desactivar' : 'Activar'}</button>
              </td>
            </tr>))}
          </tbody>
        </table>
        {!cargando && !visibles.length && <p style={{ padding: 16, color: 'var(--gris)' }}>
          Sin usuarios para estos filtros.</p>}
      </div>

      {form && (
        <FormularioUsuario inicial={form} formatos={formatos} evaluadores={evaluadores}
          onGuardar={guardar} onCancelar={() => setForm(null)} />
      )}
    </>
  );
}

function FormularioUsuario({ inicial, formatos, evaluadores, onGuardar, onCancelar }) {
  const [datos, setDatos] = useState(inicial);
  const esNuevo = !inicial.cedula;
  const set = (campo, valor) => setDatos((d) => ({ ...d, [campo]: valor }));

  return (
    <div className="tarjeta">
      <h2>{esNuevo ? 'Crear usuario' : `Editar usuario — ${datos.correo}`}</h2>
      <div className="fila-form">
        <div>
          <label className="etiqueta" htmlFor="correo">Correo corporativo</label>
          <input id="correo" value={datos.correo} disabled={!esNuevo}
            placeholder="nombre.apellido@tipti.market"
            onChange={(e) => set('correo', e.target.value)} />
        </div>
        <div>
          <label className="etiqueta" htmlFor="nombre">Nombre completo</label>
          <input id="nombre" value={datos.nombre_completo}
            onChange={(e) => set('nombre_completo', e.target.value)} />
        </div>
        <div>
          <label className="etiqueta" htmlFor="cargo">Cargo</label>
          <input id="cargo" value={datos.cargo || ''} onChange={(e) => set('cargo', e.target.value)} />
        </div>
        <div>
          <label className="etiqueta" htmlFor="area">Área</label>
          <input id="area" value={datos.area || ''} onChange={(e) => set('area', e.target.value)} />
        </div>
        <div>
          <label className="etiqueta" htmlFor="nivel">Nivel</label>
          <input id="nivel" value={datos.nivel || ''} onChange={(e) => set('nivel', e.target.value)} />
        </div>
        <div>
          <label className="etiqueta" htmlFor="formato">Formato</label>
          <select id="formato" value={datos.formato_codigo || ''}
            onChange={(e) => set('formato_codigo', e.target.value)}>
            <option value="">Sin formato</option>
            {formatos.map((f) => <option key={f.codigo} value={f.codigo}>{f.codigo}</option>)}
          </select>
        </div>
        <div>
          <label className="etiqueta" htmlFor="rol">Rol</label>
          <select id="rol" value={datos.rol} onChange={(e) => set('rol', e.target.value)}>
            <option value="evaluador">Evaluador</option>
            <option value="lectura">Lectura</option>
          </select>
        </div>
        <div>
          <label className="etiqueta" htmlFor="evaluador">Evaluador asignado</label>
          <select id="evaluador" value={datos.correo_evaluador || ''}
            onChange={(e) => set('correo_evaluador', e.target.value)}>
            <option value="">Sin evaluador asignado</option>
            {evaluadores.map((ev) => <option key={ev.correo} value={ev.correo}>{ev.nombre_completo}</option>)}
          </select>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="boton" onClick={() => onGuardar(datos)}>Guardar</button>
        <button className="boton secundario" onClick={onCancelar}>Cancelar</button>
      </div>
    </div>
  );
}
