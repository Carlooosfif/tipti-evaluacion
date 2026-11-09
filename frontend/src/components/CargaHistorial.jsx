import React, { useEffect, useRef, useState } from 'react';
import { api, enviarArchivo, descargarAutenticado } from '../api.js';

// ============================================================================
// Pestaña «Historial» de la carga CSV (2026-11-09): resultados de períodos
// ANTERIORES al sistema, solo de personas que ya están en la base maestra. Una
// fila por (cédula, año, trimestre). Mismo flujo que la carga de personal:
// vista previa (no escribe) y confirmación con la huella. Todo o nada: con una
// fila rechazada no se importa nada. Las reglas viven en el backend
// (utils/cargaHistorial.util.js); esta pantalla solo las muestra.
// Después de importar o de borrar un lote se reclasifica (sin reentrenar), para
// que la analítica muestre ya la serie nueva.
// ============================================================================
const CAMPOS = {
  cedula: 'cédula', anio: 'año', trimestre: 'trimestre', puntaje_objetivos: 'puntaje de objetivos',
  puntaje_competencias: 'puntaje de competencias', puntaje_final: 'puntaje final',
};
const MOTIVO_MINIMO = 10;
const puntaje = (v) => (v === null || v === undefined ? '—' : Number(v).toFixed(2));

// Descarga un CSV autenticado con el nombre dado. Devuelve false si falló.
export async function descargarCsv(ruta, nombre) {
  const resp = await descargarAutenticado(ruta);
  if (!resp || !resp.ok) return false;
  const url = URL.createObjectURL(await resp.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: nombre });
  a.click(); URL.revokeObjectURL(url);
  return true;
}

// Reclasificar es un efecto secundario: si falla (p. ej. sin modelo activo), lo
// importado ya está guardado y se dice cómo seguir.
async function reclasificar() {
  try {
    const r = await api('/analitica/clasificar', { method: 'POST' });
    return ` Analítica reclasificada: ${r.clasificados} colaboradores.`;
  } catch (e) {
    return ` No se pudo reclasificar la analítica (${e.message}); hazlo desde Analítica.`;
  }
}

function Aviso({ aviso }) {
  if (!aviso) return null;
  return <div className={`aviso ${aviso.tipo}`} role="alert" style={{ marginTop: 8 }}>{aviso.texto}</div>;
}

export default function CargaHistorial() {
  const [archivo, setArchivo] = useState(null);
  const [previa, setPrevia] = useState(null);
  const [filtro, setFiltro] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState(null);
  const [repetir, setRepetir] = useState(false);
  const [lotes, setLotes] = useState([]);
  const [borrando, setBorrando] = useState(null);       // { id, motivo }
  const [avisoLotes, setAvisoLotes] = useState(null);
  const entrada = useRef(null);

  const cargarLotes = () => api('/colaboradores/historial/lotes').then(setLotes)
    .catch((e) => setAvisoLotes({ tipo: 'error', texto: e.message }));
  useEffect(() => { cargarLotes(); }, []);

  const descargar = async (ruta, nombre) => {
    if (!(await descargarCsv(ruta, nombre))) setAviso({ tipo: 'error', texto: `No se pudo descargar ${nombre}` });
  };

  const verPrevia = async (f = archivo) => {
    if (!f) return;
    setOcupado(true); setAviso(null); setRepetir(false); setPrevia(null); setFiltro('');
    try {
      setPrevia(await enviarArchivo('/colaboradores/historial/vista-previa', f));
    } catch (e) {
      const d = e.data?.detalle;
      setAviso({ tipo: 'error', texto: d?.columnas_validas ? `${e.message} Columnas válidas: ${d.columnas_validas.join(', ')}.` : e.message });
    } finally { setOcupado(false); }
  };

  const confirmar = async () => {
    setOcupado(true); setAviso(null);
    try {
      const r = await enviarArchivo(`/colaboradores/historial/confirmar?huella=${previa.huella}`, archivo);
      const extra = await reclasificar();
      setAviso({ tipo: 'ok', texto: `Historial importado (lote ${r.lote_id}): ${r.resumen.validas} períodos de ` +
        `${r.resumen.personas} personas.${extra}` });
      setPrevia(null); setArchivo(null);
      if (entrada.current) entrada.current.value = '';
      cargarLotes();
    } catch (e) {
      setRepetir(!!e.data?.detalle?.requiere_vista_previa);
      setAviso({ tipo: 'error', texto: e.message });
    } finally { setOcupado(false); }
  };

  const borrar = async () => {
    const { id, motivo } = borrando;
    if (!window.confirm(`¿Borrar el lote ${id}? Sus resultados dejarán de contar en la analítica. ` +
      'Quedarán en la bitácora con el motivo.')) return;
    setOcupado(true); setAvisoLotes(null);
    try {
      const r = await api(`/colaboradores/historial/lotes/${id}`, { method: 'DELETE', body: { motivo } });
      const extra = await reclasificar();
      setAvisoLotes({ tipo: 'ok', texto: `Lote ${id} borrado: ${r.filas_eliminadas} períodos.${extra}` });
      setBorrando(null);
      cargarLotes();
    } catch (e) { setAvisoLotes({ tipo: 'error', texto: e.message }); } finally { setOcupado(false); }
  };

  const s = previa?.resumen;
  const visibles = (previa?.filas || []).filter((f) => !filtro || f.accion === filtro
    || (filtro === 'avisos' && f.avisos.length));

  return (
    <>
      <p style={{ color: 'var(--gris)', marginTop: 0, fontSize: 13 }}>
        Resultados de <strong>trimestres anteriores</strong> al sistema, solo de personas que ya están en la base
        maestra (cárgalas antes en «Personal»). Una fila por <strong>cédula, año y trimestre</strong>, con puntajes de
        0 a 5 y hasta 2 decimales (punto o coma). Solo trimestres ya terminados y en los que la persona no tenga
        una evaluación en el sistema. <strong>Si una fila se rechaza, no se importa nada.</strong>{' '}
        <button type="button" className="boton secundario" style={{ padding: '2px 8px' }}
          onClick={() => descargar('/colaboradores/historial/plantilla', 'plantilla-historial.csv')}>Descargar plantilla</button>{' '}
        <button type="button" className="boton secundario" style={{ padding: '2px 8px' }}
          onClick={() => descargar('/colaboradores/historial/demo', 'demo-historial.csv')}>Descargar CSV demo</button>
      </p>
      <fieldset className="bloque-editable" disabled={ocupado} aria-busy={ocupado}>
        <div className="fila-form" style={{ alignItems: 'end' }}>
          <div>
            <label className="etiqueta" htmlFor="archivo-historial">Archivo CSV de historial</label>
            <input id="archivo-historial" ref={entrada} type="file" accept=".csv,text/csv"
              onChange={(e) => { setArchivo(e.target.files[0] || null); setPrevia(null); setAviso(null); setRepetir(false); }} />
          </div>
          <button type="button" className="boton" disabled={!archivo} onClick={() => verPrevia()}>
            {ocupado && !previa ? 'Leyendo…' : 'Ver vista previa'}</button>
        </div>

        {previa && (
          <>
            <p style={{ fontSize: 13, color: 'var(--gris)' }}>
              {previa.archivo.nombre}: {previa.archivo.filas} filas, {previa.archivo.codificacion}, separador «{previa.archivo.separador}».
            </p>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }} role="group" aria-label="Filtrar filas">
              {[['', `Todas (${s.total})`], ['valida', `Válidas (${s.validas})`], ['rechazada', `Rechazadas (${s.rechazadas})`],
                ['avisos', `Con avisos (${s.con_avisos})`]].map(([k, t]) => (
                <button key={k} type="button" className={`boton ${filtro === k ? '' : 'secundario'}`}
                  aria-pressed={filtro === k} onClick={() => setFiltro(k)}>{t}</button>))}
            </div>
            <div className="tabla-larga" style={{ maxHeight: 420, overflowY: 'auto' }}>
              <table>
                <thead><tr><th>Fila</th><th>Cédula</th><th>Nombre</th><th>Período</th>
                  <th>Objetivos</th><th>Competencias</th><th>Final</th><th>Resultado</th></tr></thead>
                <tbody>{visibles.map((f) => (
                  <tr key={f.fila}>
                    <td>{f.fila}</td><td>{f.cedula || '—'}</td><td>{f.nombre || '—'}</td><td>{f.periodo || '—'}</td>
                    <td>{puntaje(f.puntaje_objetivos)}</td><td>{puntaje(f.puntaje_competencias)}</td>
                    <td><strong>{puntaje(f.puntaje_final)}</strong></td>
                    <td style={{ fontSize: 13 }}>
                      <span className={`chip ${f.accion === 'valida' ? 'lista' : 'atencion_prioritaria'}`}>
                        {f.accion === 'valida' ? 'Válida' : 'Rechazada'}</span>
                      {f.motivos.map((m, i) => (
                        <div key={`m${i}`} style={{ color: 'var(--rojo)' }}>
                          {CAMPOS[m.columna] || m.columna}{m.valor ? ` «${m.valor}»` : ''}: {m.motivo}</div>))}
                      {f.avisos.map((a, i) => <div key={`a${i}`} style={{ color: 'var(--ambar)' }}>⚠ {a}</div>)}
                    </td>
                  </tr>))}
                </tbody>
              </table>
              {!visibles.length && <p style={{ padding: 12, color: 'var(--gris)' }}>Ninguna fila con este filtro.</p>}
            </div>
            <div className="fila-form" style={{ alignItems: 'center', marginTop: 10 }}>
              <button type="button" className="boton" disabled={!previa.aplicable} onClick={confirmar}>
                {ocupado ? 'Importando…' : `Confirmar carga (${s.validas} períodos)`}</button>
              {s.rechazadas > 0 && <span style={{ fontSize: 13, color: 'var(--gris)' }}>
                Hay {s.rechazadas} filas rechazadas: corrígelas y vuelve a cargar el archivo. No se importa nada mientras tanto.</span>}
            </div>
          </>
        )}
      </fieldset>
      {/* Junto al botón, no arriba de la página (bug del catálogo, 2026-10-29). */}
      <Aviso aviso={aviso} />
      {repetir && <button type="button" className="boton" style={{ marginTop: 6 }} disabled={ocupado}
        onClick={() => verPrevia()}>Repetir vista previa</button>}

      <h3 style={{ marginBottom: 6 }}>Lotes importados</h3>
      {!lotes.length && <p style={{ color: 'var(--gris)', fontSize: 13 }}>Todavía no se importó historial.</p>}
      {lotes.length > 0 && (
        <div className="tabla-larga">
          <table>
            <thead><tr><th>Lote</th><th>Archivo</th><th>Períodos</th><th>Personas</th><th>Rango</th><th>Cargado</th><th /></tr></thead>
            <tbody>{lotes.map((l) => (
              <tr key={l.id}>
                <td>{l.id}</td><td>{l.archivo}</td><td>{l.filas}</td><td>{l.personas}</td>
                <td>{l.desde === l.hasta ? l.desde : `${l.desde} a ${l.hasta}`}</td>
                <td style={{ fontSize: 12.5 }}>{new Date(l.cargado_en).toLocaleString('es-EC')}
                  <div style={{ color: 'var(--gris)' }}>{l.cargado_por}</div></td>
                <td>
                  <button type="button" className="boton secundario" disabled={ocupado}
                    onClick={() => setBorrando({ id: l.id, motivo: '' })}>Borrar lote…</button>
                </td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
      {borrando && (
        <div className="bloque-editable" style={{ marginTop: 8 }}>
          <label className="etiqueta" htmlFor="motivo-lote">Motivo para borrar el lote {borrando.id} (mínimo {MOTIVO_MINIMO} caracteres)</label>
          <textarea id="motivo-lote" rows={2} maxLength={1000} value={borrando.motivo}
            onChange={(e) => setBorrando({ ...borrando, motivo: e.target.value })} />
          <div className="fila-form" style={{ marginTop: 6 }}>
            <button type="button" className="boton" disabled={ocupado || borrando.motivo.trim().length < MOTIVO_MINIMO}
              onClick={borrar}>Borrar lote</button>
            <button type="button" className="boton secundario" disabled={ocupado} onClick={() => setBorrando(null)}>Cancelar</button>
          </div>
        </div>
      )}
      <Aviso aviso={avisoLotes} />
    </>
  );
}
