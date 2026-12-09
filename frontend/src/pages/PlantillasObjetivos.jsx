// ============================================================================
// PlantillasObjetivos.jsx — Objetivos de mi equipo (2026-12-02; 2026-12-09)
// ----------------------------------------------------------------------------
// El EVALUADOR (el jefe, no RRHH) define los objetivos de su equipo por cargo y
// nivel: quienes comparten cargo y nivel en su equipo se evalúan con los mismos
// objetivos. Al activar un período, cada evaluación nueva copia la plantilla.
// En la evaluación individual solo se registran resultados.
// Mínimo y supera se calculan desde la meta, como en el formulario.
// ============================================================================
import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

const vacio = () => ({ objetivo: '', sentido: 'directa', cumplimiento_meta: '', peso_objetivo: '', unidad: '' });
const formularioVacio = () => ({ cargo: '', nivel: '', area: '', objetivos: [vacio()] });

export default function PlantillasObjetivos() {
  const [plantillas, setPlantillas] = useState([]);
  const [opciones, setOpciones] = useState([]);
  const [form, setForm] = useState(formularioVacio());
  const [aviso, setAviso] = useState(null);
  const [ocupado, setOcupado] = useState(false);

  const cargar = () => Promise.all([api('/plantillas-objetivos'), api('/plantillas-objetivos/opciones')])
    .then(([p, o]) => { setPlantillas(p); setOpciones(o); })
    .catch((e) => setAviso({ tipo: 'error', texto: e.message }));
  useEffect(() => { cargar(); }, []);

  const cargos = [...new Set(opciones.map((o) => o.cargo))];
  const niveles = [...new Set(opciones.filter((o) => !form.cargo || o.cargo === form.cargo).map((o) => o.nivel))];
  const areas = [...new Set(opciones.filter((o) => o.cargo === form.cargo && o.nivel === form.nivel && o.area).map((o) => o.area))];
  const sinPlantilla = [...new Map(opciones.filter((o) => !o.con_plantilla)
    .map((o) => [`${o.cargo}|${o.nivel}`, o])).values()];
  const suma = form.objetivos.reduce((a, o) => a + (Number(o.peso_objetivo) || 0), 0);

  const cambiar = (i, cambios) => setForm((f) => ({ ...f, objetivos: f.objetivos.map((o, j) => (j === i ? { ...o, ...cambios } : o)) }));

  const editar = (p) => {
    setForm({ cargo: p.cargo, nivel: p.nivel, area: p.area || '', objetivos: p.objetivos.map((o) => ({
      objetivo: o.objetivo, sentido: o.sentido, cumplimiento_meta: Number(o.cumplimiento_meta),
      peso_objetivo: Number(o.peso_objetivo), unidad: o.unidad || '', umbrales_modo: o.umbrales_modo,
      cumplimiento_minimo: o.cumplimiento_minimo === null ? null : Number(o.cumplimiento_minimo),
      cumplimiento_supera: o.cumplimiento_supera === null ? null : Number(o.cumplimiento_supera) })) });
    setAviso(null);
    window.scrollTo(0, 0);
  };

  const guardar = async (e) => {
    e.preventDefault();
    setOcupado(true); setAviso(null);
    try {
      await api('/plantillas-objetivos', { method: 'PUT', body: {
        cargo: form.cargo, nivel: form.nivel, area: form.area || null,
        objetivos: form.objetivos.map((o) => ({ ...o, umbrales_modo: o.umbrales_modo || 'auto',
          cumplimiento_meta: o.cumplimiento_meta === '' ? null : Number(o.cumplimiento_meta),
          peso_objetivo: Number(o.peso_objetivo) })) } });
      setAviso({ tipo: 'ok', texto: `Plantilla de ${form.cargo} · ${form.nivel} guardada. Se usará al activar el próximo período.` });
      setForm(formularioVacio());
      await cargar();
    } catch (err) { setAviso({ tipo: 'error', texto: err.message }); } finally { setOcupado(false); }
  };

  const aplicar = async (p) => {
    setOcupado(true); setAviso(null);
    try {
      const r = await api(`/plantillas-objetivos/${p.id}/aplicar`, { method: 'POST' });
      setAviso({ tipo: 'ok', texto: r.evaluaciones
        ? `Aplicada a ${r.evaluaciones} evaluación(es) en definición de objetivos.`
        : 'No hay evaluaciones de ese cargo y nivel en definición de objetivos sin confirmar.' });
    } catch (err) { setAviso({ tipo: 'error', texto: err.message }); } finally { setOcupado(false); }
  };

  const cambiarEstado = async (p) => {
    try { await api(`/plantillas-objetivos/${p.id}/estado`, { method: 'POST', body: { activa: !p.activa } }); await cargar(); }
    catch (err) { setAviso({ tipo: 'error', texto: err.message }); }
  };

  return <>
    <h1>Objetivos de mi equipo</h1>
    <p style={{ color: 'var(--gris)' }}>Define una vez los objetivos de cada cargo y nivel de tu equipo: todas las personas con ese cargo y
      nivel se evalúan con los mismos objetivos. Al activar un período, cada evaluación toma la plantilla de su cargo y nivel (la
      de su área, si existe, antes que la general) y en la evaluación solo registras resultados. Sin plantilla, se copian los
      objetivos de la evaluación anterior de la persona.</p>
    {aviso && <div className={`aviso ${aviso.tipo === 'error' ? 'error' : ''}`} role={aviso.tipo === 'error' ? 'alert' : 'status'}>{aviso.texto}</div>}

    <form className="tarjeta" onSubmit={guardar}>
      <h2 style={{ marginTop: 0 }}>Plantilla</h2>
      <datalist id="cargos">{cargos.map((c) => <option key={c} value={c} />)}</datalist>
      <datalist id="niveles">{niveles.map((n) => <option key={n} value={n} />)}</datalist>
      <datalist id="areas">{areas.map((a) => <option key={a} value={a} />)}</datalist>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <label>Cargo<br /><input list="cargos" required maxLength={120} value={form.cargo} onChange={(e) => setForm({ ...form, cargo: e.target.value })} /></label>
        <label>Nivel<br /><input list="niveles" required maxLength={60} value={form.nivel} onChange={(e) => setForm({ ...form, nivel: e.target.value })} /></label>
        <label>Área (opcional)<br /><input list="areas" maxLength={80} placeholder="Todas" value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })} /></label>
      </div>
      <table style={{ width: '100%', marginTop: 12 }}>
        <thead><tr><th>Objetivo</th><th>¿Qué es mejor?</th><th>Meta</th><th>Unidad</th><th>Peso %</th><th /></tr></thead>
        <tbody>{form.objetivos.map((o, i) => (
          <tr key={i}>
            <td><input required maxLength={200} aria-label={`Objetivo ${i + 1}`} value={o.objetivo} onChange={(e) => cambiar(i, { objetivo: e.target.value })} style={{ width: '100%' }} /></td>
            <td><select aria-label={`Sentido ${i + 1}`} value={o.sentido} onChange={(e) => cambiar(i, { sentido: e.target.value })}>
              <option value="directa">Más es mejor</option><option value="indirecta">Menos es mejor</option></select></td>
            <td><input required type="number" step="0.01" aria-label={`Meta ${i + 1}`} value={o.cumplimiento_meta} onChange={(e) => cambiar(i, { cumplimiento_meta: e.target.value })} style={{ width: 100 }} /></td>
            <td><input maxLength={40} aria-label={`Unidad ${i + 1}`} value={o.unidad} onChange={(e) => cambiar(i, { unidad: e.target.value })} style={{ width: 80 }} /></td>
            <td><input required type="number" step="0.01" min="0.01" max="100" aria-label={`Peso ${i + 1}`} value={o.peso_objetivo} onChange={(e) => cambiar(i, { peso_objetivo: e.target.value })} style={{ width: 70 }} /></td>
            <td>{form.objetivos.length > 1 && <button type="button" className="boton secundario" onClick={() => setForm({ ...form, objetivos: form.objetivos.filter((_, j) => j !== i) })}>Quitar</button>}</td>
          </tr>))}
        </tbody>
      </table>
      <p style={{ fontSize: 13, color: Math.abs(suma - 100) < 0.005 ? 'var(--gris)' : 'var(--rojo, #b42318)' }}>Suma de pesos: {suma.toFixed(2)} % (debe ser 100 %)</p>
      <button type="button" className="boton secundario" disabled={form.objetivos.length >= 20} onClick={() => setForm({ ...form, objetivos: [...form.objetivos, vacio()] })}>Agregar objetivo</button>{' '}
      <button className="boton" disabled={ocupado}>Guardar plantilla</button>{' '}
      <button type="button" className="boton secundario" onClick={() => setForm(formularioVacio())}>Limpiar</button>
    </form>

    {sinPlantilla.length > 0 && (
      <div className="aviso" role="status">
        Cargos y niveles de tu equipo sin plantilla: {sinPlantilla.map((o) => `${o.cargo} · ${o.nivel}`).join('; ')}. Sus
        evaluaciones seguirán copiando los objetivos de la evaluación anterior de cada persona.
      </div>
    )}

    {plantillas.map((p) => (
      <div className="tarjeta" key={p.id} style={{ opacity: p.activa ? 1 : 0.6 }}>
        <strong>{p.cargo} · {p.nivel}</strong>{p.area ? ` · ${p.area}` : ' · todas las áreas'}
        {' '}<span className="chip">{p.personas} persona(s)</span>{!p.activa && <span className="chip"> inactiva</span>}
        <ul style={{ margin: '8px 0 8px 18px' }}>{p.objetivos.map((o) => (
          <li key={o.orden}>{o.objetivo}: meta {Number(o.cumplimiento_meta)}{o.unidad ? ` ${o.unidad}` : ''} ({o.sentido === 'directa' ? 'más es mejor' : 'menos es mejor'}), peso {Number(o.peso_objetivo)} %</li>))}
        </ul>
        <small style={{ color: 'var(--gris)' }}>Actualizada por {p.actualizada_por}</small><br />
        <button className="boton secundario" onClick={() => editar(p)}>Editar</button>{' '}
        <button className="boton secundario" disabled={ocupado || !p.activa} onClick={() => aplicar(p)}
          title="Reemplaza los objetivos de tus evaluaciones de este cargo y nivel que están en definición y sin confirmar">Aplicar a mis evaluaciones en definición</button>{' '}
        <button className="boton secundario" onClick={() => cambiarEstado(p)}>{p.activa ? 'Desactivar' : 'Activar'}</button>
      </div>
    ))}
  </>;
}
