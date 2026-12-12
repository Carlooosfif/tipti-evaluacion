import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, tomarAvisoSesion } from '../api.js';
import { useAuth } from '../auth.jsx';
import { cargarConfigEmpresa, configEmpresa } from '../empresa.js';
import { inicioPara } from '../roles.js';

// ============================================================================
// Login. Cada instalación tiene UN método de acceso, y la pantalla lo lee de
// GET /config-empresa (`metodo_acceso`) en tiempo de ejecución: así no puede
// discrepar del backend ni hace falta reconstruir el frontend para cambiarlo.
//   * 'google' (A-01): botón de Google Identity Services. El client ID se fija
//     al construir (VITE_GOOGLE_CLIENT_ID, desde GOOGLE_CLIENT_ID del .env); no
//     es secreto. El ID token va a POST /api/auth/google.
//   * 'correo': la persona escribe su correo, recibe un código de 6 dígitos y
//     entra (POST /api/auth/correo/solicitar y /verificar). La respuesta a la
//     solicitud es la misma exista o no la cuenta: la pantalla no dice más.
// El antiguo login de desarrollo (correo libre y accesos rápidos) ya no
// existe: en desarrollo se entra con el mismo método que en producción.
// ============================================================================
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || '';
const SCRIPT_GOOGLE = 'https://accounts.google.com/gsi/client';
const REENVIO_SEGUNDOS = 60;   // el mismo plazo que hace valer el backend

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
  const [error, setError] = useState('');
  // Si se volvió al login porque la sesión dejó de valer: un solo aviso, sin
  // decir por qué (S3). Se lee una sola vez: recargar ya no lo repite.
  const [avisoSesion] = useState(tomarAvisoSesion);
  const [empresa, setEmpresa] = useState(configEmpresa());
  const nav = useNavigate();

  // GET /config-empresa es público: se puede pedir antes de autenticar.
  useEffect(() => { cargarConfigEmpresa().then((cfg) => cfg && setEmpresa(cfg)); }, []);
  const nombreSistema = empresa?.nombre_sistema || 'Evaluación de Desempeño';
  const metodo = empresa?.metodo_acceso;

  // El token y el usuario vienen de la respuesta del backend al login.
  const { iniciarSesion } = useAuth();
  const abrirSesion = (d) => {
    iniciarSesion(d);
    nav(inicioPara(d.usuario.rol), { replace: true });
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

        {avisoSesion && !error && <div className="aviso" role="status">{avisoSesion}</div>}

        {metodo === 'google' && (
          <AccesoGoogle dominios={empresa?.dominios_correo || []} error={error} setError={setError}
            onSesion={abrirSesion} />
        )}
        {metodo === 'correo' && <AccesoCorreo onSesion={abrirSesion} />}
        {!metodo && <p style={{ color: 'var(--gris)' }}>Cargando…</p>}
      </div>
    </div>
  );
}

// Google: el botón entrega el ID token a nuestro backend, que es quien decide.
function AccesoGoogle({ dominios, error, setError, onSesion }) {
  const contenedor = useRef(null);
  useEffect(() => {
    if (!GOOGLE_CLIENT_ID) return undefined;
    let vigente = true;
    cargarGoogle().then((google) => {
      if (!vigente || !contenedor.current) return;
      google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: async ({ credential }) => {
          setError('');
          try {
            onSesion(await api('/auth/google', { method: 'POST', body: { id_token: credential } }));
          } catch (e) { setError(e.message); }
        },
      });
      google.accounts.id.renderButton(contenedor.current,
        { theme: 'outline', size: 'large', text: 'signin_with', width: 364, locale: 'es' });
    }).catch(() => vigente && setError('No se pudo cargar el inicio de sesión de Google. Revisa tu conexión.'));
    return () => { vigente = false; };
  }, []);

  return (
    <>
      <p style={{ color: 'var(--gris)', marginTop: 0 }}>
        Ingresa con tu cuenta {dominios.map((d) => `@${d}`).join(' o ')}.
      </p>
      {GOOGLE_CLIENT_ID
        ? <div ref={contenedor} style={{ minHeight: 44, margin: '8px 0' }} />
        : <div className="aviso error">El inicio de sesión con Google no está configurado.</div>}
      {error && <div className="aviso error" role="alert">{error}</div>}
    </>
  );
}

// Código por correo, en dos pasos. Los avisos van DENTRO del formulario
// (role="alert"), junto al botón: es donde se está mirando.
function AccesoCorreo({ onSesion }) {
  const [paso, setPaso] = useState('correo');          // 'correo' | 'codigo'
  const [correo, setCorreo] = useState('');
  const [codigo, setCodigo] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState(null);             // { tipo: 'ok' | 'error', texto }
  const [espera, setEspera] = useState(0);              // segundos hasta poder reenviar

  useEffect(() => {
    if (espera <= 0) return undefined;
    const t = setTimeout(() => setEspera((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [espera]);

  const pedirCodigo = async (e) => {
    e?.preventDefault();
    setEnviando(true); setAviso(null);
    try {
      const r = await api('/auth/correo/solicitar', { method: 'POST', body: { correo } });
      setPaso('codigo'); setCodigo(''); setEspera(REENVIO_SEGUNDOS);
      setAviso({ tipo: 'ok', texto: r.mensaje });
    } catch (err) {
      setAviso({ tipo: 'error', texto: err.message === 'Failed to fetch' ? 'No hay conexión con el servidor.' : err.message });
    } finally { setEnviando(false); }
  };

  const entrar = async (e) => {
    e.preventDefault();
    setEnviando(true); setAviso(null);
    try {
      onSesion(await api('/auth/correo/verificar', { method: 'POST', body: { correo, codigo } }));
    } catch (err) {
      setAviso({ tipo: 'error', texto: err.message === 'Failed to fetch' ? 'No hay conexión con el servidor.' : err.message });
      setEnviando(false);
    }
  };

  if (paso === 'correo') {
    return (
      <form onSubmit={pedirCodigo}>
        <p style={{ color: 'var(--gris)', marginTop: 0 }}>
          Escribe tu correo y te enviaremos un código para entrar.
        </p>
        <label className="etiqueta" htmlFor="correo">Correo</label>
        <input id="correo" type="email" autoComplete="email" required value={correo}
               onChange={(e) => setCorreo(e.target.value)} />
        {aviso && <div className={`aviso ${aviso.tipo}`} role="alert" style={{ marginTop: 10 }}>{aviso.texto}</div>}
        <button className="boton" type="submit" style={{ width: '100%', marginTop: 12 }}
                disabled={enviando || !correo.trim()}>{enviando ? 'Enviando…' : 'Enviar código'}</button>
      </form>
    );
  }

  return (
    <form onSubmit={entrar}>
      <p style={{ color: 'var(--gris)', marginTop: 0 }}>
        Escribe el código de 6 dígitos que enviamos a <strong>{correo}</strong>.
      </p>
      <label className="etiqueta" htmlFor="codigo">Código</label>
      <input id="codigo" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required
             value={codigo} onChange={(e) => setCodigo(e.target.value.replace(/\D/g, '').slice(0, 6))}
             style={{ letterSpacing: 6, fontSize: 22, textAlign: 'center' }} />
      {aviso && <div className={`aviso ${aviso.tipo}`} role="alert" style={{ marginTop: 10 }}>{aviso.texto}</div>}
      <button className="boton" type="submit" style={{ width: '100%', marginTop: 12 }}
              disabled={enviando || codigo.length !== 6}>{enviando ? 'Comprobando…' : 'Entrar'}</button>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 12 }}>
        <button type="button" className="boton secundario" disabled={enviando || espera > 0} onClick={pedirCodigo}>
          {espera > 0 ? `Reenviar código (${espera} s)` : 'Reenviar código'}
        </button>
        <button type="button" className="boton secundario" disabled={enviando}
                onClick={() => { setPaso('correo'); setAviso(null); setCodigo(''); }}>Usar otro correo</button>
      </div>
    </form>
  );
}
