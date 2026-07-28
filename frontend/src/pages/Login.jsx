import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, sesion } from '../api.js';

// Login de desarrollo: correo + accesos rápidos por rol. En producción este
// formulario se reemplaza por el botón "Continuar con Google" (OAuth 2.0,
// dominio @tipti.market); el resto de la aplicación no cambia.
const ATAJOS = [
  { rol: 'Administradora', correo: 'admin.do@tipti.market' },
  { rol: 'Evaluador', correo: 'jose.herrera274@tipti.market' },
];

export default function Login() {
  const [correo, setCorreo] = useState('');
  const [error, setError] = useState('');
  const nav = useNavigate();

  const entrar = async (c) => {
    setError('');
    try {
      const d = await api('/auth/dev-login', { method: 'POST', body: { correo: c } });
      sesion.guardar(d);
      nav(d.usuario.rol === 'administrador' ? '/inicio' : '/evaluaciones');
    } catch (e) { setError(e.message); }
  };

  return (
    <div style={{ maxWidth: 420, margin: '8vh auto' }}>
      <div className="tarjeta" style={{ padding: 28 }}>
        <div className="logo" style={{ color: 'var(--naranja)', fontWeight: 800, fontSize: 26 }}>tipti</div>
        <h2 style={{ margin: '6px 0 2px' }}>Evaluación de Desempeño</h2>
        <p style={{ color: 'var(--gris)', marginTop: 0 }}>Ingresa con tu correo corporativo.</p>
        <label className="etiqueta" htmlFor="correo">Correo @tipti.market</label>
        <input id="correo" value={correo} onChange={(e) => setCorreo(e.target.value)}
               placeholder="nombre.apellido@tipti.market"
               onKeyDown={(e) => e.key === 'Enter' && entrar(correo)} />
        {error && <div className="aviso error">{error}</div>}
        <button className="boton" style={{ width: '100%', marginTop: 12 }}
                onClick={() => entrar(correo)}>Ingresar</button>
        <p className="etiqueta" style={{ marginTop: 18 }}>Acceso rápido (modo desarrollo)</p>
        {ATAJOS.map((a) => (
          <button key={a.correo} className="boton secundario"
                  style={{ width: '100%', marginBottom: 8 }}
                  onClick={() => entrar(a.correo)}>{a.rol} — {a.correo}</button>
        ))}
      </div>
    </div>
  );
}
