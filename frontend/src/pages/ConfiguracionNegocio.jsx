import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { aplicarColorPrimario } from '../empresa.js';

const LOGO_MAX_BYTES = 1.5 * 1024 * 1024;

// ============================================================================
// Configuración del negocio — pantalla del SUPERADMINISTRADOR (Sistemas).
// Dos bloques que se guardan por separado, porque el backend los trata por
// separado (ver backend/src/services/empresa.service.js):
//   * Marca: nombre, color y logo (PUT /config-empresa). El color se aplica de
//     inmediato a toda la app (variable CSS --naranja*).
//   * Dominios de acceso: con qué dominios de Google se puede iniciar sesión
//     (PUT /config-empresa/dominios). El backend rechaza una lista que deje
//     fuera tu propia cuenta, y AVISA si deja fuera a otras cuentas activas.
// La frecuencia del ciclo NO vive aquí: es operación, del administrador.
// ============================================================================
export default function ConfiguracionNegocio() {
  const [cfg, setCfg] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [msj, setMsj] = useState(null);

  const cargar = () => api('/config-empresa').then(setCfg);
  useEffect(() => { cargar(); }, []);

  const set = (campo, valor) => setCfg((c) => ({ ...c, [campo]: valor }));
  const recordar = (actualizado) => {
    setCfg(actualizado);
    localStorage.setItem('config_empresa', JSON.stringify(actualizado));
  };

  // Logo como imagen: se codifica en base64 en el propio navegador y se guarda
  // como data URI en config_empresa.logo_imagen (ver schema.sql).
  const onArchivoLogo = (e) => {
    const file = e.target.files[0];
    e.target.value = ''; // permite volver a elegir el mismo archivo si se corrige
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) {
      setMsj({ tipo: 'error', texto: 'El logo debe ser una imagen PNG o JPG' });
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      setMsj({ tipo: 'error', texto: 'La imagen no debe superar 1.5 MB' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => set('logo_imagen', reader.result);
    reader.readAsDataURL(file);
  };

  const guardarMarca = async () => {
    setGuardando(true); setMsj(null);
    try {
      // Solo los campos de marca: los dominios van por su propio endpoint y el
      // backend rechaza que viajen aquí.
      const { nombre_empresa, nombre_sistema, color_primario, logo_texto, logo_imagen } = cfg;
      const actualizado = await api('/config-empresa', { method: 'PUT',
        body: { nombre_empresa, nombre_sistema, color_primario, logo_texto, logo_imagen } });
      recordar(actualizado);
      aplicarColorPrimario(actualizado.color_primario);
      setMsj({ tipo: 'ok', texto: 'Marca actualizada' });
    } catch (e) {
      setMsj({ tipo: 'error', texto: e.message });
    } finally { setGuardando(false); }
  };

  return (
    <>
      <h1>Configuración del negocio</h1>
      {msj && <div className={`aviso ${msj.tipo}`} role="status">{msj.texto}</div>}

      {!cfg && <div className="tarjeta"><p style={{ color: 'var(--gris)' }}>Cargando configuración…</p></div>}

      {cfg && (
        <>
          <Dominios onGuardado={recordar} />

          <div className="tarjeta">
            <h2 style={{ marginTop: 0 }}>Marca</h2>
            <p style={{ color: 'var(--gris)', marginTop: 0 }}>
              Identidad visual del sistema. El color primario reemplaza el naranja
              institucional en toda la aplicación al guardar.
            </p>
            <div className="fila-form">
              <div>
                <label className="etiqueta" htmlFor="cfg-empresa">Nombre de la empresa</label>
                <input id="cfg-empresa" value={cfg.nombre_empresa}
                  onChange={(e) => set('nombre_empresa', e.target.value)} />
              </div>
              <div>
                <label className="etiqueta" htmlFor="cfg-sistema">Nombre del sistema</label>
                <input id="cfg-sistema" value={cfg.nombre_sistema}
                  onChange={(e) => set('nombre_sistema', e.target.value)} />
              </div>
              <div>
                <label className="etiqueta" htmlFor="cfg-color">Color primario</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input id="cfg-color" type="color" style={{ width: 46, padding: 2, flexShrink: 0 }}
                    value={cfg.color_primario} onChange={(e) => set('color_primario', e.target.value)} />
                  <input value={cfg.color_primario} aria-label="Color primario en hexadecimal"
                    onChange={(e) => set('color_primario', e.target.value)} />
                </div>
              </div>
            </div>

            <p className="etiqueta">Logo</p>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <input id="cfg-logo-imagen" type="file" accept="image/png,image/jpeg" onChange={onArchivoLogo} />
              {cfg.logo_imagen && (
                <>
                  <img src={cfg.logo_imagen} alt="Logo actual"
                    style={{ maxHeight: 40, maxWidth: 140, objectFit: 'contain', border: '1px solid var(--linea)', borderRadius: 6, padding: 4 }} />
                  <button type="button" className="boton secundario" style={{ padding: '4px 10px', fontSize: 12 }}
                    onClick={() => set('logo_imagen', null)}>Quitar imagen</button>
                </>
              )}
            </div>
            <p style={{ fontSize: 11, color: 'var(--gris)', margin: '6px 0 0' }}>
              PNG o JPG, máximo 1.5 MB. Se muestra en el menú lateral, el login y el PDF.
              Si no hay imagen, se usa el texto de respaldo:
            </p>
            <div style={{ maxWidth: 200, marginTop: 6 }}>
              <label className="etiqueta" htmlFor="cfg-logo-texto">Texto de respaldo</label>
              <input id="cfg-logo-texto" value={cfg.logo_texto || ''} maxLength={20}
                onChange={(e) => set('logo_texto', e.target.value)} />
            </div>

            <p className="etiqueta">Vista previa</p>
            <div style={{ border: '1px solid var(--linea)', borderRadius: 10, overflow: 'hidden', maxWidth: 300 }}>
              <div style={{ background: cfg.color_primario, color: '#fff', padding: '10px 14px', fontWeight: 800,
                display: 'flex', alignItems: 'center' }}>
                {cfg.logo_imagen
                  ? <img src={cfg.logo_imagen} alt="logo" style={{ maxHeight: 28, maxWidth: 120, objectFit: 'contain' }} />
                  : (cfg.logo_texto || 'logo')}
              </div>
              <div style={{ padding: '12px 14px' }}>
                <div style={{ fontWeight: 700 }}>{cfg.nombre_empresa}</div>
                <div style={{ fontSize: 13, color: 'var(--gris)', marginBottom: 8 }}>{cfg.nombre_sistema}</div>
                <button className="boton" style={{ background: cfg.color_primario, fontSize: 12, padding: '6px 12px' }}>
                  Botón de ejemplo
                </button>
              </div>
            </div>

            <button className="boton" style={{ marginTop: 14 }} disabled={guardando} onClick={guardarMarca}>
              Guardar marca</button>
          </div>
        </>
      )}
    </>
  );
}

// Dominios de acceso: una lista editable, guardada aparte de la marca.
function Dominios({ onGuardado }) {
  // null = la lista completa aún no llegó. NO se parte de cfg.dominios_correo:
  // esa es la pública, sin los correos exactos, y guardarla los borraría
  // (SD-02, revisión 2026-10-29-seed-demo). Sin la lista completa no se edita
  // ni se guarda.
  const [lista, setLista] = useState(null);
  const [errorCarga, setErrorCarga] = useState(null);
  const [nuevo, setNuevo] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [msj, setMsj] = useState(null);
  const yo = useAuth().usuario;
  const miCorreo = (yo?.correo || '').toLowerCase();
  const miDominio = miCorreo.split('@').pop();

  // La configuración pública no trae los correos exactos (son datos de
  // personas): la lista completa sale de su propio endpoint. Una respuesta que
  // llegue tarde no pisa lo que ya se esté editando.
  const cargarLista = () => {
    setErrorCarga(null);
    api('/config-empresa/dominios')
      .then((r) => setLista((actual) => actual ?? r.dominios_correo))
      .catch((e) => setErrorCarga(e.message));
  };
  useEffect(() => { cargarLista(); }, []);

  const agregar = () => {
    const d = nuevo.trim().toLowerCase().replace(/^@/, '');
    if (!d) return;
    if (lista && !lista.includes(d)) setLista([...lista, d]);
    setNuevo('');
  };
  const quitar = (d) => setLista(lista.filter((x) => x !== d));

  const guardar = async () => {
    setGuardando(true); setMsj(null);
    try {
      const r = await api('/config-empresa/dominios', { method: 'PUT', body: { dominios_correo: lista } });
      // A la configuración en memoria (y a localStorage, que lee la pantalla
      // de inicio) solo van los dominios: los correos exactos se quedan aquí.
      onGuardado({ ...r, dominios_correo: r.dominios_correo.filter((d) => !d.includes('@')) });
      setLista(r.dominios_correo);
      // El aviso de cuentas que quedan fuera NO bloquea: se guarda, pero se
      // dice claramente a quién afecta.
      setMsj(r.advertencia
        ? { tipo: 'error', texto: `Dominios guardados. Atención: ${r.advertencia}` }
        : { tipo: 'ok', texto: 'Dominios de acceso actualizados' });
    } catch (e) {
      setMsj({ tipo: 'error', texto: e.message });
    } finally { setGuardando(false); }
  };

  // El backend es quien decide, pero el aviso previo ahorra el viaje y explica
  // por qué el botón no va a funcionar.
  if (!lista) {
    return (
      <div className="tarjeta">
        <h2 style={{ marginTop: 0 }}>Dominios de acceso</h2>
        {errorCarga ? (
          <div className="aviso error" role="alert">
            No se pudo cargar la lista completa de dominios ({errorCarga}). Sin ella no se puede
            editar: se borrarían los correos autorizados individualmente.{' '}
            <button type="button" className="boton secundario" onClick={cargarLista}>Reintentar</button>
          </div>
        ) : <p style={{ color: 'var(--gris)' }}>Cargando dominios…</p>}
      </div>
    );
  }
  const meExcluye = lista.length > 0 && !lista.includes(miDominio) && !lista.includes(miCorreo);
  // Una entrada con @ en medio es un correo exacto, no un dominio.
  const rotulo = (d) => (d.includes('@') ? d : `@${d}`);

  return (
    <div className="tarjeta">
      <h2 style={{ marginTop: 0 }}>Dominios de acceso</h2>
      <p style={{ color: 'var(--gris)', marginTop: 0 }}>
        Solo las cuentas de Google de estos dominios pueden iniciar sesión. Quitar un
        dominio deja fuera a todas las cuentas que lo usan. Para admitir una sola
        cuenta sin abrir su dominio entero (p. ej. un Gmail), escribe el correo
        completo: vale solo para ese correo y no se muestra en la pantalla de inicio.
      </p>
      {msj && <div className={`aviso ${msj.tipo}`} role="status">{msj.texto}</div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        {lista.map((d) => (
          <span key={d} className="chip" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {rotulo(d)}{(d === miDominio || d === miCorreo) && <span style={{ fontSize: 11 }}>(tu cuenta)</span>}
            <button type="button" aria-label={`Quitar ${d}`} onClick={() => quitar(d)}
              style={{ border: 0, background: 'none', cursor: 'pointer', fontWeight: 700 }}>×</button>
          </span>
        ))}
        {!lista.length && <span style={{ color: 'var(--gris)' }}>Sin dominios: nadie podría entrar.</span>}
      </div>
      <div style={{ display: 'flex', gap: 8, maxWidth: 420 }}>
        <input value={nuevo} placeholder="empresa.com o persona@gmail.com" aria-label="Nuevo dominio o correo"
          onChange={(e) => setNuevo(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && agregar()} />
        <button type="button" className="boton secundario" onClick={agregar}>Añadir</button>
      </div>
      {meExcluye && (
        <div className="aviso error" role="alert">
          Esta lista no incluye <strong>@{miDominio}</strong> ni tu correo, el de tu propia cuenta:
          perderías el acceso, así que no se podrá guardar.
        </div>
      )}
      <button className="boton" style={{ marginTop: 12 }} disabled={guardando || !lista.length}
        onClick={guardar}>Guardar dominios</button>
    </div>
  );
}
