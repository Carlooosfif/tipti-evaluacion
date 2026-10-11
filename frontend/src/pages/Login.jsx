import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, sesion } from '../api.js';
import { cargarConfigEmpresa, configEmpresa } from '../empresa.js';
import { inicioPara } from '../roles.js';

// Login de desarrollo: correo + accesos rápidos por rol. En producción este
// formulario se reemplaza por el botón "Continuar con Google" (OAuth 2.0,
// dominio de la empresa configurada). El resto de la aplicación no cambia.
// Los atajos de acceso rápido corresponden a cuentas YA sembradas en la BD
// (dev): no se derivan de config_empresa porque son datos, no marca.
const ATAJOS = [
  { rol: 'Superadministrador', correo: 'superadmin@tipti.market' },
  { rol: 'Administradora', correo: 'admin.do@tipti.market' },
  { rol: 'Evaluador', correo: 'jose.herrera274@tipti.market' },
];

export default function Login() {
  const [correo, setCorreo] = useState('');
  const [error, setError] = useState('');
  const [empresa, setEmpresa] = useState(configEmpresa());
  const nav = useNavigate();

  // GET /config-empresa es público: se puede pedir antes de autenticar.
  useEffect(() => { cargarConfigEmpresa().then((cfg) => cfg && setEmpresa(cfg)); }, []);
  const nombreSistema = empresa?.nombre_sistema || 'Evaluación de Desempeño';
  // Puede haber varios dominios permitidos: el primero sirve de ejemplo en el
  // campo, y la etiqueta los muestra todos.
  const dominios = empresa?.dominios_correo?.length ? empresa.dominios_correo : ['tipti.market'];
  const dominio = dominios[0];

  const entrar = async (c) => {
    setError('');
    try {
      const d = await api('/auth/dev-login', { method: 'POST', body: { correo: c } });
      sesion.guardar(d);
      nav(inicioPara(d.usuario.rol));
    } catch (e) { setError(e.message); }
  };

  return (
    <div style={{ maxWidth: 420, margin: '8vh auto' }}>
      <div className="tarjeta" style={{ padding: 28 }}>
        <div className="logo" style={{ color: 'var(--naranja)', fontWeight: 800, fontSize: 26 }}>
          {empresa?.logo_imagen
            ? <img src={empresa.logo_imagen} alt="logo" style={{ maxHeight: 48, maxWidth: 180, objectFit: 'contain' }} />
            : (empresa?.logo_texto || 'tipti')}
        </div>
        <h2 style={{ margin: '6px 0 2px' }}>{nombreSistema}</h2>
        <p style={{ color: 'var(--gris)', marginTop: 0 }}>Ingresa con tu correo corporativo.</p>
        <label className="etiqueta" htmlFor="correo">
          Correo {dominios.map((d) => `@${d}`).join(' o ')}</label>
        <input id="correo" value={correo} onChange={(e) => setCorreo(e.target.value)}
               placeholder={`nombre.apellido@${dominio}`}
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
