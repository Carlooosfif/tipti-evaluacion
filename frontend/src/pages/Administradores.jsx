import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';

// ============================================================================
// Administradores — pantalla del SUPERADMINISTRADOR (Sistemas).
// Crea, edita y desactiva las cuentas de administrador (RRHH). Mismo patrón que
// Usuarios.jsx, contra /api/administradores. Lo que esta pantalla NO hace, y el
// backend tampoco permite:
//   * crear evaluadores o lectura (eso es del administrador);
//   * cambiar el rol de un administrador (ni a evaluador ni a superadmin);
//   * desactivar tu propia cuenta.
// Una cuenta de administrador no es sujeto de evaluación: no lleva formato ni
// evaluador, por eso el formulario no los pide.
// ============================================================================
const VACIO = { cedula: null, correo: '', nombre_completo: '', cargo: '', area: '' };

export default function Administradores() {
  const [filas, setFilas] = useState([]);
  const [form, setForm] = useState(null);
  const [msj, setMsj] = useState(null);
  const [cargando, setCargando] = useState(true);
  const yo = useAuth().usuario;

  const cargar = () => api('/administradores?limit=300').then(setFilas);
  useEffect(() => { cargar().finally(() => setCargando(false)); }, []);

  const guardar = async (datos) => {
    setMsj(null);
    try {
      const { correo, nombre_completo, cargo, area } = datos;
      if (datos.cedula) {
        await api(`/administradores/${datos.cedula}`, { method: 'PUT',
          body: { correo, nombre_completo, cargo, area } });
        setMsj({ tipo: 'ok', texto: `Administrador ${correo} actualizado` });
      } else {
        await api('/administradores', { method: 'POST', body: { correo, nombre_completo, cargo, area } });
        setMsj({ tipo: 'ok', texto: `Administrador ${correo} creado` });
      }
      setForm(null);
      await cargar();
    } catch (e) { setMsj({ tipo: 'error', texto: e.message }); }
  };

  const toggleEstado = async (u) => {
    setMsj(null);
    try {
      const r = await api(`/administradores/${u.cedula}/estado`,
        { method: 'PATCH', body: { activo: !u.activo_app } });
      // Un administrador también puede ser evaluador de su equipo: si deja
      // evaluaciones sin terminar, el backend lo avisa.
      setMsj(r.advertencia
        ? { tipo: 'error', texto: r.advertencia }
        : { tipo: 'ok', texto: `${u.nombre_completo}: cuenta ${u.activo_app ? 'desactivada' : 'activada'}.` });
      await cargar();
    } catch (e) { setMsj({ tipo: 'error', texto: e.message }); }
  };

  return (
    <>
      <h1>Cuentas de RRHH</h1>
      <p style={{ color: 'var(--gris)', marginTop: -8 }}>
        Cuentas de RRHH que operan el proceso de evaluación. El acceso lo valida Google
        (dominios de acceso); aquí solo se decide quién es administrador y si está activo.
      </p>
      {msj && <div className={`aviso ${msj.tipo}`} role="status">{msj.texto}</div>}

      <div className="tarjeta" style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
        <div style={{ flex: 1 }}><strong>{filas.length}</strong> cuentas de RRHH</div>
        <button className="boton" onClick={() => setForm(VACIO)}>Crear cuenta de RRHH</button>
      </div>

      <div className="tarjeta tabla-larga" style={{ padding: 0 }}>
        <table>
          <thead><tr><th>Nombre</th><th>Cargo</th><th>Área</th><th>Estado</th><th></th></tr></thead>
          <tbody>{filas.map((u) => (
            <tr key={u.cedula}>
              <td><strong>{u.nombre_completo}</strong>
                <div style={{ fontSize: 12, color: 'var(--gris)' }}>{u.correo}</div></td>
              <td>{u.cargo || '—'}</td>
              <td>{u.area || '—'}</td>
              <td><span className={`chip ${u.activo_app ? 'lista' : 'atencion_prioritaria'}`}>
                {u.activo_app ? 'activo' : 'inactivo'}</span></td>
              <td style={{ display: 'flex', gap: 6, whiteSpace: 'nowrap' }}>
                <button className="boton secundario" style={{ padding: '4px 10px', fontSize: 12 }}
                  onClick={() => setForm(u)}>Editar</button>
                {/* Nadie se desactiva a sí mismo: el botón no se ofrece, y el
                    backend lo rechaza igualmente. */}
                {u.cedula !== yo?.cedula && (
                  <button className={`boton ${u.activo_app ? 'peligro' : ''}`}
                    style={{ padding: '4px 10px', fontSize: 12 }}
                    onClick={() => toggleEstado(u)}>{u.activo_app ? 'Desactivar' : 'Activar'}</button>
                )}
              </td>
            </tr>))}
          </tbody>
        </table>
        {!cargando && !filas.length && <p style={{ padding: 16, color: 'var(--gris)' }}>
          Todavía no hay administradores.</p>}
      </div>

      {form && <FormularioAdministrador inicial={form} onGuardar={guardar} onCancelar={() => setForm(null)} />}
    </>
  );
}

function FormularioAdministrador({ inicial, onGuardar, onCancelar }) {
  const [datos, setDatos] = useState(inicial);
  const esNuevo = !inicial.cedula;
  const set = (campo, valor) => setDatos((d) => ({ ...d, [campo]: valor }));

  return (
    <div className="tarjeta">
      <h2>{esNuevo ? 'Crear administrador' : `Editar administrador — ${datos.correo}`}</h2>
      <div className="fila-form">
        <div>
          <label className="etiqueta" htmlFor="adm-correo">Correo corporativo</label>
          <input id="adm-correo" value={datos.correo} placeholder="nombre.apellido@empresa.com"
            onChange={(e) => set('correo', e.target.value)} />
        </div>
        <div>
          <label className="etiqueta" htmlFor="adm-nombre">Nombre completo</label>
          <input id="adm-nombre" value={datos.nombre_completo}
            onChange={(e) => set('nombre_completo', e.target.value)} />
        </div>
        <div>
          <label className="etiqueta" htmlFor="adm-cargo">Cargo</label>
          <input id="adm-cargo" value={datos.cargo || ''} onChange={(e) => set('cargo', e.target.value)} />
        </div>
        <div>
          <label className="etiqueta" htmlFor="adm-area">Área</label>
          <input id="adm-area" value={datos.area || ''} onChange={(e) => set('area', e.target.value)} />
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="boton" onClick={() => onGuardar(datos)}>Guardar</button>
        <button className="boton secundario" onClick={onCancelar}>Cancelar</button>
      </div>
    </div>
  );
}
