import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, descargarAutenticado } from '../api.js';
import { useAuth } from '../auth.jsx';
import { etiquetaDesdeSnapshot } from '../periodos.js';

// Color por rango — mismos umbrales semánticos que el resto de la app
// (verde alto / ámbar medio / rojo bajo). Puramente visual.
function claseColor(p) {
  if (p === null || p === undefined) return '';
  const n = Number(p);
  if (n >= 4) return 'puntaje-alto';
  if (n >= 3) return 'puntaje-medio';
  return 'puntaje-bajo';
}

// Lista de evaluaciones visibles según el rol (el backend filtra las filas
// y también valida cada filtro server-side; la búsqueda por nombre es local).
export default function PanelEvaluador() {
  const [todas, setTodas] = useState([]);   // baseline sin filtrar (opciones de filtro)
  const [filas, setFilas] = useState([]);   // resultado con filtros de servidor aplicados
  const [filtros, setFiltros] = useState({ periodo: '', area: '', formato: '', estado: '', evaluador: '' });
  const [busqueda, setBusqueda] = useState('');
  const [descargando, setDescargando] = useState(null);
  const nav = useNavigate();
  const u = useAuth().usuario;

  useEffect(() => { api('/evaluaciones').then((d) => { setTodas(d); setFilas(d); }); }, []);

  // Valor interno "anio|numero_periodo" + la etiqueta que le corresponde según
  // la frecuencia SNAPSHOTEADA de ese período, que ahora entrega la API. Antes
  // todas las filas se etiquetaban con la frecuencia vigente de la empresa, así
  // que un cambio de cadencia renombraba el pasado entero.
  const periodos = useMemo(() => {
    const mapa = new Map();
    todas.forEach((e) => mapa.set(`${e.anio}|${e.numero_periodo}`, etiquetaDesdeSnapshot(e)));
    return [...mapa.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [todas]);
  const areas = useMemo(() => [...new Set(todas.map((e) => e.area).filter(Boolean))].sort(), [todas]);
  const formatos = useMemo(() => [...new Set(todas.map((e) => e.formato_codigo).filter(Boolean))].sort(), [todas]);
  // El filtro va por CÉDULA del evaluador, no por su correo: el correo es un
  // snapshot que puede quedar desfasado si esa persona lo cambió (ver
  // schema.sql, identidad vs contacto). El nombre mostrado sale del snapshot,
  // que es justo lo que se quiere ver en una evaluación histórica.
  const evaluadores = useMemo(() => {
    const mapa = new Map();
    todas.forEach((e) => {
      if (e.cedula_evaluador_actual) {
        mapa.set(e.cedula_evaluador_actual, e.jefe_actual || e.correo_evaluador_actual);
      }
    });
    return [...mapa.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [todas]);

  const aplicarFiltros = (f) => {
    setFiltros(f);
    const qs = new URLSearchParams();
    if (f.periodo) { const [anio, np] = f.periodo.split('|'); qs.set('anio', anio); qs.set('numero_periodo', np); }
    if (f.area) qs.set('area', f.area);
    if (f.formato) qs.set('formato', f.formato);
    if (f.estado) qs.set('estado', f.estado);
    if (f.evaluador) qs.set('evaluador', f.evaluador);
    api(`/evaluaciones${qs.toString() ? `?${qs}` : ''}`).then(setFilas);
  };

  const visibles = busqueda
    ? filas.filter((e) => e.nombre_colaborador.toLowerCase().includes(busqueda.toLowerCase()))
    : filas;

  const listas = visibles.filter((e) => e.estado === 'lista').length;
  const enProgreso = visibles.filter((e) => e.estado === 'en_progreso').length;
  const reabiertas = visibles.filter((e) => e.estado === 'reabierta').length;

  const descargarPdf = async (e, id, nombre) => {
    e.stopPropagation();
    setDescargando(id);
    try {
      const resp = await descargarAutenticado(`/evaluaciones/${id}/pdf`);
      if (!resp) return;   // sesión cerrada: ya se redirige al login
      if (!resp.ok) throw new Error('No se pudo generar el PDF');
      const url = URL.createObjectURL(await resp.blob());
      const a = Object.assign(document.createElement('a'), { href: url, download: `evaluacion_${nombre}.pdf` });
      a.click(); URL.revokeObjectURL(url);
    } finally { setDescargando(null); }
  };

  return (
    <>
      <h1>Evaluaciones</h1>

      <div className="tarjeta" style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="chip lista">{listas} listas</span>
        <span className="chip en_progreso">{enProgreso} en progreso</span>
        <span className="chip reabierta">{reabiertas} reabiertas</span>
        <span style={{ color: 'var(--gris)', fontSize: 13 }}>· {visibles.length} en total con estos filtros</span>
      </div>

      <div className="tarjeta" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <input style={{ width: 220 }} placeholder="Buscar colaborador…" value={busqueda}
          aria-label="Buscar por nombre de colaborador"
          onChange={(e) => setBusqueda(e.target.value)} />
        <select style={{ width: 130 }} value={filtros.periodo} aria-label="Filtrar por período"
          onChange={(e) => aplicarFiltros({ ...filtros, periodo: e.target.value })}>
          <option value="">Todo período</option>
          {periodos.map(([valor, etiqueta]) => (
            <option key={valor} value={valor}>{etiqueta}</option>
          ))}
        </select>
        <select style={{ width: 170 }} value={filtros.area} aria-label="Filtrar por área"
          onChange={(e) => aplicarFiltros({ ...filtros, area: e.target.value })}>
          <option value="">Toda área</option>
          {areas.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <select style={{ width: 130 }} value={filtros.formato} aria-label="Filtrar por formato"
          onChange={(e) => aplicarFiltros({ ...filtros, formato: e.target.value })}>
          <option value="">Todo formato</option>
          {formatos.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <select style={{ width: 150 }} value={filtros.estado} aria-label="Filtrar por estado"
          onChange={(e) => aplicarFiltros({ ...filtros, estado: e.target.value })}>
          <option value="">Todo estado</option>
          <option value="en_progreso">En progreso</option>
          <option value="reabierta">Reabiertas</option>
          <option value="lista">Listas</option>
        </select>
        {(u.rol === 'administrador' || u.rol === 'lectura') && (
          <select style={{ width: 190 }} value={filtros.evaluador} aria-label="Filtrar por evaluador"
            onChange={(e) => aplicarFiltros({ ...filtros, evaluador: e.target.value })}>
            <option value="">Todo evaluador</option>
            {evaluadores.map(([cedula, nombre]) => <option key={cedula} value={cedula}>{nombre}</option>)}
          </select>
        )}
      </div>

      <div className="tarjeta tabla-larga" style={{ padding: 0 }}>
        <table>
          <thead><tr>
            <th>Período</th><th>Colaborador</th><th>Cargo · Área</th>
            <th>Formato</th><th>Puntaje</th><th>Estado</th>
            {(u.rol === 'administrador') && <th>PDF</th>}
          </tr></thead>
          <tbody>
            {visibles.map((e) => (
              <tr key={e.id} className="clicable" onClick={() => nav(`/evaluaciones/${e.id}`)}>
                <td>{etiquetaDesdeSnapshot(e)}</td>
                <td><strong>{e.nombre_colaborador}</strong></td>
                <td>{e.cargo} · {e.area}</td>
                <td>{e.formato_codigo}</td>
                <td><span className={claseColor(e.puntaje_final)}>{e.puntaje_final ?? '—'}</span></td>
                <td><span className={`chip ${e.estado}`}>{e.estado.replace('_', ' ')}</span>{' '}
                  {e.periodo_estado === 'activo' && e.periodo_fase === 'definicion_objetivos' && (
                    <span className="chip manual" style={{ fontSize: 10 }}>definición de objetivos</span>
                  )}
                  {e.plazo_vencido && (
                    <span className="chip atencion_prioritaria" style={{ fontSize: 10 }}
                      title={`El plazo de edición venció el ${(e.plazo_edicion_hasta || '').split('-').reverse().join('/')}`}>
                      plazo vencido
                    </span>
                  )}
                  {e.es_muestra && <span className="chip manual" style={{ fontSize: 10 }}>muestra</span>}
                  {/* H8: la corrección posterior al cierre se ve en el listado,
                      no solo abriendo la evaluación. */}
                  {e.corregida_tras_cierre && (
                    <span className="chip reabierta" style={{ fontSize: 10 }}
                      title={`Corregida después del cierre · puntaje al cierre ${e.puntaje_al_cierre ?? '—'}`}>
                      corregida
                    </span>
                  )}</td>
                {(u.rol === 'administrador') && (
                  <td>
                    {/* El nombre del archivo usa la etiqueta real del período.
                        Antes llevaba la 'Q' cableada, así que un ciclo mensual se
                        descargaba como 2025Q7_Nombre.pdf — mismo defecto que ya
                        se había corregido en el XLSX y en el PDF del backend. */}
                    <button className="boton secundario" style={{ padding: '4px 10px', fontSize: 12 }}
                      disabled={descargando === e.id}
                      onClick={(ev) => descargarPdf(ev, e.id,
                        `${etiquetaDesdeSnapshot(e)}_${e.nombre_colaborador.replace(/\s+/g, '_')}`)}>
                      {descargando === e.id ? '…' : 'PDF'}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {!visibles.length && <p style={{ padding: 16, color: 'var(--gris)' }}>
          Sin evaluaciones para estos filtros.</p>}
      </div>
    </>
  );
}
