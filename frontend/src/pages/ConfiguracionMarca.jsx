import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { aplicarColorPrimario } from '../empresa.js';

const LOGO_MAX_BYTES = 1.5 * 1024 * 1024;

// ============================================================================
// Configuración de marca: exclusiva del superadministrador (el dueño del
// producto — Tipti como proveedor). SOLO identidad visual — nombre de
// empresa, dominio de correo, color primario y logo (imagen, con el texto
// como respaldo si no hay imagen). El color se aplica de inmediato a TODA la
// app (variable CSS --naranja*). La FRECUENCIA del ciclo de evaluación ya NO
// vive aquí: se movió al panel del administrador (PanelAdmin.jsx), junto a
// la creación de períodos y la matriz de secciones, que ya eran suyas.
// ============================================================================
export default function ConfiguracionMarca() {
  const [cfg, setCfg] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [msj, setMsj] = useState(null);

  useEffect(() => { api('/config-empresa').then(setCfg); }, []);

  const set = (campo, valor) => setCfg((c) => ({ ...c, [campo]: valor }));

  // Logo como imagen: se codifica en base64 en el propio navegador (sin
  // subir a ningún endpoint de archivos) y se guarda como data URI completo
  // en config_empresa.logo_imagen — la forma más simple y robusta para una
  // fila singleton pequeña (sin servidor de archivos, sin adjuntos huérfanos
  // que limpiar). Ver schema.sql para la justificación completa.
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

  const guardar = async () => {
    setGuardando(true);
    try {
      const actualizado = await api('/config-empresa', { method: 'PUT', body: cfg });
      setCfg(actualizado);
      aplicarColorPrimario(actualizado.color_primario);
      localStorage.setItem('config_empresa', JSON.stringify(actualizado));
      setMsj({ tipo: 'ok', texto: 'Configuración de empresa actualizada' });
    } catch (e) {
      setMsj({ tipo: 'error', texto: e.data?.detalle || e.message });
    } finally { setGuardando(false); }
  };

  return (
    <>
      <h1>Configuración de marca</h1>
      {msj && <div className={`aviso ${msj.tipo}`} role="status">{msj.texto}</div>}

      {!cfg && <div className="tarjeta"><p style={{ color: 'var(--gris)' }}>Cargando configuración de empresa…</p></div>}

      {cfg && (
        <div className="tarjeta">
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
              <label className="etiqueta" htmlFor="cfg-dominio">Dominio de correo</label>
              <input id="cfg-dominio" value={cfg.dominio_correo} placeholder="empresa.com"
                onChange={(e) => set('dominio_correo', e.target.value)} />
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

          <button className="boton" style={{ marginTop: 14 }} disabled={guardando} onClick={guardar}>
            Guardar configuración de empresa</button>
        </div>
      )}
    </>
  );
}
