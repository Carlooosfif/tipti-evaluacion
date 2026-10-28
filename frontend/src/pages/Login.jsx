import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, sesion, tomarAvisoSesion } from '../api.js';
import { cargarConfigEmpresa, configEmpresa } from '../empresa.js';
import { inicioPara } from '../roles.js';

// ============================================================================
// Login.
//   * Google (A-01): botón de Google Identity Services. Se muestra si el build
//     trae VITE_GOOGLE_CLIENT_ID. El ID token se manda a POST /api/auth/google,
//     que lo verifica y exige dominio permitido y cuenta local activa.
//   * Desarrollo: correo + accesos rápidos. Solo se COMPILA si el build no es
//     de AUTH_MODE=google: Vite sustituye la constante al construir y el
//     bloque desaparece del bundle de producción, no solo de la pantalla.
// Ambas variables se fijan al construir la imagen (build args en
// docker-compose.yml, desde GOOGLE_CLIENT_ID y AUTH_MODE del .env). El client ID
// de Google no es secreto: está pensado para ir en el navegador.
// ============================================================================
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || '';
const LOGIN_DESARROLLO = import.meta.env.VITE_AUTH_MODE !== 'google';
const SCRIPT_GOOGLE = 'https://accounts.google.com/gsi/client';

// Los atajos corresponden a cuentas sembradas en la base de desarrollo.
const ATAJOS = [
  { rol: 'Superadministrador', correo: 'superadmin@tipti.market' },
  { rol: 'Administradora', correo: 'admin.do@tipti.market' },
  { rol: 'Evaluador', correo: 'jose.herrera274@tipti.market' },
];

// Carga el script de Google una sola vez por página.
let cargaGoogle = null;
function cargarGoogle() {
  if (window.google?.accounts?.id) return Promise.resolve(window.google);
  if (!cargaGoogle) {
    cargaGoogle = new Promise((resolver, rechazar) => {
      const s = document.createElement('script');
      s.src = SCRIPT_GOOGLE;
      s.async = true;
      s.onload = () => resolver(window.google);
      s.onerror = () => { cargaGoogle = null; rechazar(new Error('No se pudo cargar Google')); };
      document.head.appendChild(s);
    });
  }
  return cargaGoogle;
}

export default function Login() {
  const [correo, setCorreo] = useState('');
  const [error, setError] = useState('');
  // Si se volvió al login porque la sesión dejó de valer: un solo aviso, sin
  // decir por qué (S3). Se lee una sola vez: recargar ya no lo repite.
  const [avisoSesion] = useState(tomarAvisoSesion);
  const [empresa, setEmpresa] = useState(configEmpresa());
  const contenedorGoogle = useRef(null);
  const nav = useNavigate();

  // GET /config-empresa es público: se puede pedir antes de autenticar.
  useEffect(() => { cargarConfigEmpresa().then((cfg) => cfg && setEmpresa(cfg)); }, []);
  const nombreSistema = empresa?.nombre_sistema || 'Evaluación de Desempeño';
  const dominios = empresa?.dominios_correo?.length ? empresa.dominios_correo : ['tipti.market'];

  const abrirSesion = (d) => {
    sesion.guardar(d);
    nav(inicioPara(d.usuario.rol));
  };

  // Botón de Google: se inicializa con el client ID del build y entrega el
  // ID token (`credential`) a nuestro backend. El backend es quien decide.
  useEffect(() => {
    if (!GOOGLE_CLIENT_ID) return undefined;
    let vigente = true;
    cargarGoogle().then((google) => {
      if (!vigente || !contenedorGoogle.current) return;
      google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: async ({ credential }) => {
          setError('');
          try {
            abrirSesion(await api('/auth/google', { method: 'POST', body: { id_token: credential } }));
          } catch (e) { setError(e.message); }
        },
      });
      google.accounts.id.renderButton(contenedorGoogle.current,
        { theme: 'outline', size: 'large', text: 'signin_with', width: 364, locale: 'es' });
    }).catch(() => vigente && setError('No se pudo cargar el inicio de sesión de Google. Revisa tu conexión.'));
    return () => { vigente = false; };
  }, []);

  const entrarDesarrollo = async (c) => {
    setError('');
    try {
      abrirSesion(await api('/auth/dev-login', { method: 'POST', body: { correo: c } }));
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
        <p style={{ color: 'var(--gris)', marginTop: 0 }}>
          Ingresa con tu cuenta {dominios.map((d) => `@${d}`).join(' o ')}.
        </p>

        {GOOGLE_CLIENT_ID
          ? <div ref={contenedorGoogle} style={{ minHeight: 44, margin: '8px 0' }} />
          : !LOGIN_DESARROLLO && (
            <div className="aviso error">El inicio de sesión con Google no está configurado.</div>
          )}

        {avisoSesion && !error && <div className="aviso" role="status">{avisoSesion}</div>}
        {error && <div className="aviso error" role="alert">{error}</div>}

        {LOGIN_DESARROLLO && (
          <>
            <p className="etiqueta" style={{ marginTop: 18 }}>Modo desarrollo: entrar sin Google</p>
            <label className="etiqueta" htmlFor="correo">Correo</label>
            <input id="correo" value={correo} onChange={(e) => setCorreo(e.target.value)}
                   placeholder={`nombre.apellido@${dominios[0]}`}
                   onKeyDown={(e) => e.key === 'Enter' && entrarDesarrollo(correo)} />
            <button className="boton" style={{ width: '100%', marginTop: 12 }}
                    onClick={() => entrarDesarrollo(correo)}>Ingresar</button>
            <p className="etiqueta" style={{ marginTop: 18 }}>Acceso rápido</p>
            {ATAJOS.map((a) => (
              <button key={a.correo} className="boton secundario"
                      style={{ width: '100%', marginBottom: 8 }}
                      onClick={() => entrarDesarrollo(a.correo)}>{a.rol} — {a.correo}</button>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
