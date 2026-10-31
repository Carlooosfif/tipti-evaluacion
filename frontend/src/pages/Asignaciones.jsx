import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

const etiquetas = {
  evaluable: 'Evaluable', no_sujeto_evaluacion: 'No sujeto a evaluación',
  sin_formato: 'Sin formato asignado', formato_inactivo: 'Formato desactivado',
  sin_evaluador: 'Sin evaluador asignado', evaluador_no_valido: 'Evaluador no válido',
};
function estado(c) {
  if (c.no_sujeto_evaluacion) return 'no_sujeto_evaluacion';
  if (!c.formato_codigo) return 'sin_formato';
  if (!c.formato_activo) return 'formato_inactivo';
  if (!c.correo_evaluador) return 'sin_evaluador';
  return c.evaluador_valido === true ? 'evaluable' : 'evaluador_no_valido';
}

export default function Asignaciones() {
  const [colaboradores, setColaboradores] = useState([]);
  const [evaluadores, setEvaluadores] = useState([]);
  const [formatos, setFormatos] = useState([]);
  const [busqueda, setBusqueda] = useState('');
  const [filtro, setFiltro] = useState('');
  const [editor, setEditor] = useState(null);
  const [motivo, setMotivo] = useState('');
  // Cada resultado se avisa junto a SU botón (`de`: 'datos' | 'marca'), no
  // en un único aviso compartido: el error del guardado conjunto aparecía
  // debajo del botón de la marca (revisión 2026-10-30, IS-R03).
  const [mensaje, setMensaje] = useState(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [cargando, setCargando] = useState(true);
  const editorRef = useRef(null);
  // Con cientos de filas, el editor quedaba fuera de la vista al pulsar Editar.
  useEffect(() => { if (editor) editorRef.current?.scrollIntoView?.({ block: 'start' }); }, [editor?.cedula]);
  const cargar = async () => {
    const [c, e, f] = await Promise.all([api('/asignaciones'), api('/asignaciones/evaluadores'), api('/formatos')]);
    setColaboradores(c); setEvaluadores(e); setFormatos(f);
  };
  useEffect(() => { cargar().catch(e => setError(e.message)).finally(() => setCargando(false)); }, []);
  const pendientes = colaboradores.filter(c => !['evaluable', 'no_sujeto_evaluacion'].includes(estado(c)));
  const visibles = colaboradores.filter(c => (!filtro || estado(c) === filtro)
    && [c.nombre_completo, c.cedula, c.correo].some(v => String(v || '').toLocaleLowerCase().includes(busqueda.trim().toLocaleLowerCase())));
  const guardar = async (marca = false) => {
    const de = marca ? 'marca' : 'datos';
    setOcupado(true); setMensaje(null);
    try {
      const ruta = '/asignaciones/' + encodeURIComponent(editor.cedula);
      const r = await api(ruta + (marca ? '/no-sujeto-evaluacion' : '/datos'), {
        method: 'PATCH', body: marca
          ? { no_sujeto_evaluacion: !editor.no_sujeto_evaluacion, motivo }
          : { formato_codigo: editor.formato_codigo || null, correo_evaluador: editor.correo_evaluador || null },
      });
      // Reflejar un cambio confirmado antes de recargar; evita invertir dos veces la marca si falla la lectura.
      if (marca) { setEditor(prev => ({ ...prev, no_sujeto_evaluacion: r.no_sujeto_evaluacion })); setMotivo(''); }
      setMensaje({ de, tipo: 'ok', texto: 'Cambios guardados.' + (r.advertencia ? ' ' + r.advertencia : '') });
      await cargar();
    } catch (e) { setMensaje({ de, tipo: 'error', texto: e.message }); }
    finally { setOcupado(false); }
  };
  const aviso = (de) => mensaje?.de === de &&
    <div className={`aviso ${mensaje.tipo}`} role="alert" style={{ marginTop: 12 }}>{mensaje.texto}</div>;
  if (cargando) return <p>Cargando…</p>;
  return <>
    <h1>Asignaciones</h1>
    <p>El formato aplica a futuras evaluaciones. La reasignación de evaluador se propaga al período activo.
      Para asignar a muchas personas a la vez, usa la carga CSV en Colaboradores.</p>
    {error && <div className="aviso error" role="alert">{error}</div>}
    {!!pendientes.length && <div className="aviso error">{pendientes.length} colaboradores tienen asignaciones pendientes. Revisa su estado en la tabla.</div>}
    <div className="tarjeta fila-form">
      <label>Buscar colaborador<input value={busqueda} onChange={e => setBusqueda(e.target.value)} placeholder="Nombre, cédula o correo" /></label>
      <label>Estado<select value={filtro} onChange={e => setFiltro(e.target.value)}>
        <option value="">Todos</option>
        {Object.entries(etiquetas).map(([valor, texto]) => <option key={valor} value={valor}>{texto}</option>)}
      </select></label>
      <span>{visibles.length} colaboradores</span>
    </div>
    {editor && <section ref={editorRef} className="tarjeta" aria-label="Editar asignación">
      <h2>Editar: {editor.nombre_completo}</h2>
      <form onSubmit={e => { e.preventDefault(); guardar(); }}>
        <div className="fila-form">
          <label>Formato<select disabled={ocupado} value={editor.formato_codigo || ''} onChange={e => setEditor({ ...editor, formato_codigo: e.target.value })}>
            <option value="">Sin formato</option>
            {formatos.filter(f => f.activo || f.codigo === editor.formato_codigo).map(f => <option key={f.codigo} value={f.codigo}>{f.codigo}{f.activo ? '' : ' (desactivado)'}</option>)}
          </select></label>
          <label>Evaluador<select disabled={ocupado} value={editor.correo_evaluador || ''} onChange={e => setEditor({ ...editor, correo_evaluador: e.target.value })}>
            <option value="">Sin evaluador</option>
            {editor.correo_evaluador && !evaluadores.some(e => e.correo === editor.correo_evaluador) && <option value={editor.correo_evaluador}>{editor.correo_evaluador} (no válido)</option>}
            {evaluadores.filter(e => e.cedula !== editor.cedula).map(e => <option key={e.cedula} value={e.correo}>{e.nombre_completo}</option>)}
          </select></label>
        </div>
        <button className="boton" disabled={ocupado}>Guardar formato y evaluador</button>
        {aviso('datos')}
      </form>
      <p><strong>{editor.no_sujeto_evaluacion ? 'No sujeto a evaluación' : 'Sujeto a evaluación'}</strong></p>
      <p>La persona en la cima puede evaluar a otros sin recibir evaluación. Este cambio administrativo se guarda por separado y queda en la bitácora.</p>
      <label>Motivo del cambio<input disabled={ocupado} value={motivo} maxLength={1000} onChange={e => setMotivo(e.target.value)} /></label>
      <button className="boton secundario" disabled={ocupado || motivo.trim().length < 10} onClick={() => guardar(true)}>
        {editor.no_sujeto_evaluacion ? 'Volver a sujeto de evaluación' : 'Marcar no sujeto a evaluación'}
      </button>
      {aviso('marca')}
      <button className="boton secundario" disabled={ocupado} onClick={() => setEditor(null)}>Cerrar editor</button>
    </section>}
    <div className="tarjeta" style={{ overflowX: 'auto' }}><table>
      <thead><tr><th>Colaborador</th><th>Formato</th><th>Evaluador</th><th>Estado</th><th>Acciones</th></tr></thead>
      <tbody>{visibles.map(c => <tr key={c.cedula}>
        <td><strong>{c.nombre_completo}</strong><div>{c.cedula} · {c.correo}</div></td>
        <td>{c.formato_codigo || '—'}</td><td>{c.jefe_reporte || c.correo_evaluador || '—'}</td>
        <td>{etiquetas[estado(c)]}</td>
        <td><button className="boton secundario" disabled={ocupado} onClick={() => { setEditor({ ...c }); setMensaje(null); setMotivo(''); }}>Editar</button></td>
      </tr>)}</tbody>
    </table>{!visibles.length && <p>Sin colaboradores para estos filtros.</p>}</div>
  </>;
}
