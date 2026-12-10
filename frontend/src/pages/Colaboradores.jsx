import React, { useEffect, useRef, useState } from 'react';
import { etiquetaRol } from '../roles.js';
import { api, enviarArchivo } from '../api.js';
import CargaHistorial, { descargarCsv } from '../components/CargaHistorial.jsx';

// ============================================================================
// Carga de la base desde un CSV, en dos pasos (2026-10-29):
//   1. Vista previa: el servidor lee el archivo y dice qué pasará con cada fila
//      (nuevo, modificado y qué campos, sin cambios, rechazado y por qué). No
//      escribe nada.
//   2. Confirmar: reenvía el MISMO archivo con la huella de la vista previa. Si
//      algo cambió entretanto, el servidor responde 409 y hay que repetirla.
// Las reglas viven en el backend (utils/cargaColaboradores.util.js); esta
// pantalla solo las muestra.
// ============================================================================
const ACCIONES = {
  alta: ['Nuevo', 'lista'], modificacion: ['Modificado', 'en_progreso'], reactivacion: ['Reactivado', 'en_progreso'],
  baja: ['Baja', 'reabierta'], sin_cambios: ['Sin cambios', 'manual'], rechazada: ['Rechazado', 'atencion_prioritaria'],
};
const CAMPOS = {
  cedula: 'cédula', nombre_completo: 'nombre', correo: 'correo', cargo: 'cargo', area: 'área', nivel: 'nivel',
  region: 'región', ciudad: 'ciudad', fecha_ingreso: 'fecha de ingreso', formato: 'formato',
  correo_evaluador: 'evaluador', rol: 'rol', activo: 'activo',
};
const valor = (v) => (v === null || v === undefined || v === '' ? '—' : v === true ? 'sí' : v === false ? 'no' : String(v));

function CargaCsv({ onCargado }) {
  const [archivo, setArchivo] = useState(null);
  const [previa, setPrevia] = useState(null);
  const [filtro, setFiltro] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState(null);
  const [repetir, setRepetir] = useState(false);
  const entrada = useRef(null);

  const descargarPlantilla = async () => {
    if (!(await descargarCsv('/colaboradores/carga/plantilla', 'plantilla-colaboradores.csv'))) {
      setAviso({ tipo: 'error', texto: 'No se pudo descargar la plantilla' });
    }
  };

  const verPrevia = async (f = archivo) => {
    if (!f) return;
    setOcupado(true); setAviso(null); setRepetir(false); setPrevia(null); setFiltro('');
    try {
      setPrevia(await enviarArchivo('/colaboradores/carga/vista-previa', f));
    } catch (e) {
      const errores = e.data?.detalle?.errores;
      setAviso({ tipo: 'error', texto: errores ? `${e.message} Columnas válidas: ${e.data.detalle.columnas_validas.join(', ')}.` : e.message });
    } finally { setOcupado(false); }
  };

  const confirmar = async () => {
    setOcupado(true); setAviso(null);
    try {
      const r = await enviarArchivo(`/colaboradores/carga/confirmar?huella=${previa.huella}`, archivo);
      const s = r.resumen;
      setAviso({ tipo: 'ok', texto: `Carga aplicada: ${s.nuevos} nuevos, ${s.modificados} modificados, ` +
        `${s.reactivados} reactivados, ${s.bajas} bajas; ${s.rechazados} filas rechazadas no se cargaron` +
        (r.evaluaciones_actualizadas ? `; ${r.evaluaciones_actualizadas} evaluaciones del período activo pasaron a su nuevo evaluador.` : '.') });
      setPrevia(null); setArchivo(null);
      if (entrada.current) entrada.current.value = '';
      onCargado();
    } catch (e) {
      setRepetir(!!e.data?.detalle?.requiere_vista_previa);
      setAviso({ tipo: 'error', texto: e.message });
    } finally { setOcupado(false); }
  };

  const s = previa?.resumen;
  const aplicables = s ? s.nuevos + s.modificados + s.reactivados + s.bajas : 0;
  const visibles = (previa?.filas || []).filter((f) => !filtro || f.accion === filtro
    || (filtro === 'avisos' && f.avisos.length));

  return (
    <>
      <p style={{ color: 'var(--gris)', marginTop: 0, fontSize: 13 }}>
        Datos de las <strong>personas</strong> que trabajan hoy en la empresa, sin resultados de períodos
        (esos van en «Historial»). Cada fila se identifica por su <strong>cédula</strong>. Una celda vacía o una columna que no esté en el
        archivo <strong>no borra</strong> el dato actual, y quien no aparezca en el archivo <strong>no</strong> se da
        de baja: para eso, <code>activo = no</code>. Separador «;» o «,», en UTF-8 o en el formato de Excel.
        Primero verás qué va a pasar; nada se guarda hasta que confirmes.{' '}
        <button type="button" className="boton secundario" style={{ padding: '2px 8px' }}
          onClick={descargarPlantilla}>Descargar plantilla</button>
      </p>
      <fieldset className="bloque-editable" disabled={ocupado} aria-busy={ocupado}>
        <div className="fila-form" style={{ alignItems: 'end' }}>
          <div>
            <label className="etiqueta" htmlFor="archivo-csv">Archivo CSV</label>
            <input id="archivo-csv" ref={entrada} type="file" accept=".csv,text/csv"
              onChange={(e) => { setArchivo(e.target.files[0] || null); setPrevia(null); setAviso(null); setRepetir(false); }} />
          </div>
          <button type="button" className="boton" disabled={!archivo} onClick={() => verPrevia()}>
            {ocupado && !previa ? 'Leyendo…' : 'Ver vista previa'}</button>
        </div>

        {previa && (
          <>
            <p style={{ fontSize: 13, color: 'var(--gris)' }}>
              {previa.archivo.nombre}: {previa.archivo.filas} filas, {previa.archivo.codificacion}, separador «{previa.archivo.separador}».
              {previa.columnas_ausentes.length > 0 && <> Columnas que no vienen (no se tocan): {previa.columnas_ausentes.map((c) => CAMPOS[c]).join(', ')}.</>}
            </p>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }} role="group" aria-label="Filtrar filas">
              {[['', `Todas (${s.total})`], ['alta', `Nuevos (${s.nuevos})`], ['modificacion', `Modificados (${s.modificados})`],
                ['reactivacion', `Reactivados (${s.reactivados})`], ['baja', `Bajas (${s.bajas})`],
                ['sin_cambios', `Sin cambios (${s.sin_cambios})`], ['rechazada', `Rechazados (${s.rechazados})`],
                ['avisos', `Con avisos (${s.con_avisos})`]].map(([k, t]) => (
                <button key={k} type="button" className={`boton ${filtro === k ? '' : 'secundario'}`}
                  aria-pressed={filtro === k} onClick={() => setFiltro(k)}>{t}</button>))}
            </div>
            <div className="tabla-larga" style={{ maxHeight: 420, overflowY: 'auto' }}>
              <table>
                <thead><tr><th>Fila</th><th>Cédula</th><th>Nombre</th><th>Resultado</th><th>Detalle</th></tr></thead>
                <tbody>{visibles.map((f) => (
                  <tr key={`${f.fila}-${f.cedula}`}>
                    <td>{f.fila}</td><td>{f.cedula || '—'}</td><td>{f.nombre || '—'}</td>
                    <td><span className={`chip ${ACCIONES[f.accion][1]}`}>{ACCIONES[f.accion][0]}</span></td>
                    <td style={{ fontSize: 13 }}>
                      {f.motivos.map((m, i) => (
                        <div key={`m${i}`} style={{ color: 'var(--rojo)' }}>
                          {CAMPOS[m.columna] || m.columna}{m.valor ? ` «${m.valor}»` : ''}: {m.motivo}</div>))}
                      {f.accion !== 'alta' && f.cambios.map((c) => (
                        <div key={c.campo}>{CAMPOS[c.campo] || c.campo}: {valor(c.antes)} → <strong>{valor(c.despues)}</strong>
                          {c.nombre_evaluador && ` (${c.nombre_evaluador}, cédula ${c.cedula_evaluador})`}</div>))}
                      {f.accion === 'alta' && <div>{f.cambios.map((c) => `${CAMPOS[c.campo] || c.campo}: ${valor(c.despues)}` +
                        (c.nombre_evaluador ? ` (${c.nombre_evaluador}, cédula ${c.cedula_evaluador})` : '')).join(' · ')}</div>}
                      {f.avisos.map((a, i) => <div key={`a${i}`} style={{ color: 'var(--ambar)' }}>⚠ {a}</div>)}
                    </td>
                  </tr>))}
                </tbody>
              </table>
              {!visibles.length && <p style={{ padding: 12, color: 'var(--gris)' }}>Ninguna fila con este filtro.</p>}
            </div>
            <div className="fila-form" style={{ alignItems: 'center', marginTop: 10 }}>
              <button type="button" className="boton" disabled={!aplicables} onClick={confirmar}>
                {ocupado ? 'Aplicando…' : `Confirmar carga (${aplicables} cambios)`}</button>
              {s.rechazados > 0 && <span style={{ fontSize: 13, color: 'var(--gris)' }}>
                Las {s.rechazados} filas rechazadas no se cargan: corrígelas y vuelve a cargar el archivo.</span>}
            </div>
          </>
        )}
      </fieldset>
      {/* Junto al botón, no arriba de la página (bug del catálogo, 2026-10-29). */}
      <AvisoCarga aviso={aviso} />
      {repetir && <button type="button" className="boton" style={{ marginTop: 6 }} disabled={ocupado}
        onClick={() => verPrevia()}>Repetir vista previa</button>}
    </>
  );
}

// La tarjeta «Cargar desde CSV», con dos pestañas (2026-11-09): Personal (la
// base de colaboradores) e Historial (resultados de trimestres anteriores).
// Patrón de pestañas de WAI-ARIA (CH-04, revisión 2026-11-08): solo la pestaña
// seleccionada entra en el orden de Tab; flechas, Inicio y Fin cambian de
// pestaña y llevan el foco. Los dos paneles quedan montados (el oculto, con
// `hidden`): sus id existen siempre y no se pierde lo que se estaba cargando.
const PESTANAS = [['personal', 'Personal'], ['historial', 'Historial']];
function TarjetaCarga({ onCargado }) {
  const [pestana, setPestana] = useState('personal');
  const botones = useRef({});
  const elegir = (k) => { setPestana(k); botones.current[k]?.focus(); };
  const teclado = (e) => {
    const i = PESTANAS.findIndex(([k]) => k === pestana);
    const destino = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: PESTANAS.length - 1 }[e.key];
    if (destino === undefined) return;
    e.preventDefault();
    elegir(PESTANAS[(destino + PESTANAS.length) % PESTANAS.length][0]);
  };
  return (
    <div className="tarjeta">
      <h2>Cargar desde CSV</h2>
      <div className="pestanas" role="tablist" aria-label="Qué cargar" onKeyDown={teclado}>
        {PESTANAS.map(([k, t]) => (
          <button key={k} type="button" role="tab" id={`pestana-${k}`} aria-selected={pestana === k}
            aria-controls={`panel-${k}`} tabIndex={pestana === k ? 0 : -1}
            ref={(b) => { botones.current[k] = b; }} className={pestana === k ? 'activa' : ''}
            onClick={() => setPestana(k)}>{t}</button>))}
      </div>
      {PESTANAS.map(([k]) => (
        <div key={k} role="tabpanel" id={`panel-${k}`} aria-labelledby={`pestana-${k}`} tabIndex={0}
          hidden={pestana !== k} style={{ marginTop: 10 }}>
          {k === 'personal' ? <CargaCsv onCargado={onCargado} /> : <CargaHistorial />}
        </div>))}
    </div>
  );
}

function AvisoCarga({ aviso }) {
  if (!aviso) return null;
  return <div className={`aviso ${aviso.tipo}`} role="alert" style={{ marginTop: 8 }}>{aviso.texto}</div>;
}

// ============================================================================
// Colaboradores (RB-13): la base maestra. Se consulta en la tabla y se carga
// o actualiza con un CSV (tarjeta de arriba, CargaCsv).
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

  const recargar = () => api('/colaboradores?limit=300').then((d) => { setTodos(d); setFilas(d); })
    .finally(() => setCargando(false));
  useEffect(() => { recargar(); }, []);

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
      <TarjetaCarga onCargado={() => { setFiltros({ area: '', formato: '', rol: '', nivel: '' }); recargar(); }} />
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
          <option value="administrador">RRHH</option>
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
              <td>{c.rol ? etiquetaRol(c.rol) : '—'}</td>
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
