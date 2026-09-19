import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { configEmpresa, cargarConfigEmpresa } from '../empresa.js';
import { etiquetaPeriodo, etiquetaDesdeSnapshot, periodosPorAnio } from '../periodos.js';

// ============================================================================
// Reportes (RF-06): consolidado en Excel (.xlsx) del período y PDF individual.
// Los filtros de área/evaluador/estado se envían como query params y el
// backend arma el .xlsx ya filtrado (reportes.service.js::consolidadoXLSX).
// Las descargas van con el JWT en cabecera vía fetch -> blob (los enlaces
// directos no llevarían Authorization).
//
// El PDF individual se elige buscando al COLABORADOR por nombre o cédula.
// Antes esta pantalla pedía el id interno de la evaluación, un número que
// nadie puede conocer sin haber pasado por la pantalla de Evaluaciones —
// donde, si ya estabas, podías descargarlo directamente.
// ============================================================================

// Normaliza para buscar sin tildes ni mayúsculas: escribir "sanchez" tiene que
// encontrar a "Sánchez". Sin esto la búsqueda falla justo en los apellidos más
// comunes de la base.
const normalizar = (s) => (s || '').toString().toLowerCase()
  .normalize('NFD').replace(/[̀-ͯ]/g, '');

const MAX_SUGERENCIAS = 8;

export default function Reportes() {
  const [anio, setAnio] = useState(2026);
  const [numeroPeriodo, setNumeroPeriodo] = useState(2);
  const [area, setArea] = useState('');
  const [evaluador, setEvaluador] = useState('');
  const [estado, setEstado] = useState('');
  const [colaboradores, setColaboradores] = useState([]);
  const [empresa, setEmpresa] = useState(configEmpresa());
  const [msj, setMsj] = useState(null);

  // --- PDF individual: búsqueda de colaborador ------------------------------
  const [busqueda, setBusqueda] = useState('');
  const [elegido, setElegido] = useState(null);      // colaborador seleccionado
  const [susEvals, setSusEvals] = useState(null);    // null = aún cargando
  const [anioPdf, setAnioPdf] = useState(2026);
  const [periodoPdf, setPeriodoPdf] = useState(2);

  useEffect(() => {
    api('/colaboradores?limit=300').then(setColaboradores);
    cargarConfigEmpresa().then((cfg) => cfg && setEmpresa(cfg));
  }, []);

  // Al elegir a alguien se traen TODAS sus evaluaciones de una vez. Así se
  // resuelve el id sin que el usuario lo vea, y además se puede decir en qué
  // períodos sí tiene cuando no tiene en el elegido — que es exactamente la
  // siguiente pregunta de quien se topa con ese caso.
  useEffect(() => {
    if (!elegido) { setSusEvals(null); return; }
    let vigente = true;
    setSusEvals(null);
    api(`/evaluaciones?q=${encodeURIComponent(elegido.nombre_completo)}`)
      .then((filas) => {
        if (!vigente) return;
        // El filtro `q` es ILIKE sobre el nombre, así que puede traer homónimos:
        // se acota por CÉDULA, que es la identidad real.
        setSusEvals((filas || []).filter((e) => e.cedula === elegido.cedula));
      })
      .catch(() => vigente && setSusEvals([]));
    return () => { vigente = false; };
  }, [elegido]);

  const frecuencia = empresa?.frecuencia_evaluacion || 'trimestral';
  const totalPeriodos = empresa?.periodos_por_anio || periodosPorAnio(frecuencia);

  const areas = [...new Set(colaboradores.map((c) => c.area).filter(Boolean))].sort();
  // Filtro por CÉDULA (identidad estable), no por correo. Incluye a quienes
  // pueden evaluar sin tener el rol 'evaluador' — el admin que evalúa a su
  // propio equipo también aparece en las evaluaciones.
  const evaluadores = [...new Map(colaboradores
    .filter((c) => ['evaluador', 'administrador', 'superadministrador'].includes(c.rol))
    .map((c) => [c.cedula, c.nombre_completo])).entries()].sort((a, b) => a[1].localeCompare(b[1]));

  // Sugerencias por NOMBRE o CÉDULA. Son ~292 colaboradores: un desplegable
  // plano es inusable, y por eso esto filtra mientras se escribe en vez de
  // listarlos todos.
  const sugerencias = useMemo(() => {
    const q = normalizar(busqueda).trim();
    if (q.length < 2) return [];
    return colaboradores
      .filter((c) => normalizar(c.nombre_completo).includes(q) || String(c.cedula).includes(q))
      .slice(0, MAX_SUGERENCIAS);
  }, [busqueda, colaboradores]);

  // La evaluación del período elegido, si la hay.
  const delPeriodo = (susEvals || []).find(
    (e) => Number(e.anio) === Number(anioPdf) && Number(e.numero_periodo) === Number(periodoPdf));

  const etiquetaPdf = etiquetaPeriodo(anioPdf, periodoPdf, frecuencia);

  const descargarPdfDe = (ev) => descargar(
    `/evaluaciones/${ev.id}/pdf`,
    `evaluacion_${etiquetaDesdeSnapshot(ev)}_${elegido.nombre_completo.replace(/\s+/g, '_')}.pdf`);

  const descargar = async (ruta, nombre) => {
    setMsj(null);
    const resp = await fetch(`/api${ruta}`, {
      headers: { Authorization: `Bearer ${localStorage.getItem('token')}` } });
    if (!resp.ok) {
      const e = await resp.json().catch(() => ({}));
      return setMsj({ tipo: 'error', texto: e.error || `Error ${resp.status}` });
    }
    const url = URL.createObjectURL(await resp.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: nombre });
    a.click(); URL.revokeObjectURL(url);
    setMsj({ tipo: 'ok', texto: `${nombre} descargado` });
  };

  const descargarConsolidado = () => {
    const qs = new URLSearchParams({ anio, numero_periodo: numeroPeriodo });
    if (area) qs.set('area', area);
    if (evaluador) qs.set('evaluador', evaluador);
    if (estado) qs.set('estado', estado);
    descargar(`/reportes/consolidado?${qs.toString()}`, `consolidado_${etiquetaPeriodo(anio, numeroPeriodo, frecuencia)}.xlsx`);
  };

  return (
    <>
      <h1>Reportes</h1>
      {msj && <div className={`aviso ${msj.tipo}`} role="status">{msj.texto}</div>}
      <div className="tarjeta">
        <h2>Consolidado general del período</h2>
        <p style={{ color: 'var(--gris)' }}>Archivo Excel (.xlsx) listo para abrir en Excel o Google
          Sheets: cédula como texto, colores por rango de puntaje, fila congelada y autofiltro.
          Excluye colaboradores inactivos. Los filtros aplicados se reflejan en el archivo.</p>
        <div className="fila-form" style={{ alignItems: 'end' }}>
          <div><label className="etiqueta">Año</label>
            <input type="number" value={anio} onChange={(e) => setAnio(e.target.value)} /></div>
          <div><label className="etiqueta">Número de período</label>
            <select value={numeroPeriodo} onChange={(e) => setNumeroPeriodo(e.target.value)}>
              {[...Array(totalPeriodos)].map((_, i) => i + 1).map((n) => (
                <option key={n} value={n}>{etiquetaPeriodo(anio, n, frecuencia)}</option>
              ))}
            </select></div>
          <div><label className="etiqueta">Área</label>
            <select value={area} onChange={(e) => setArea(e.target.value)}>
              <option value="">Todas</option>
              {areas.map((a) => <option key={a} value={a}>{a}</option>)}
            </select></div>
          <div><label className="etiqueta">Evaluador</label>
            <select value={evaluador} onChange={(e) => setEvaluador(e.target.value)}>
              <option value="">Todos</option>
              {evaluadores.map(([cedula, nombre]) => <option key={cedula} value={cedula}>{nombre}</option>)}
            </select></div>
          <div><label className="etiqueta">Estado</label>
            <select value={estado} onChange={(e) => setEstado(e.target.value)}>
              <option value="">Todos</option>
              <option value="en_progreso">En progreso</option>
              <option value="reabierta">Reabiertas</option>
              <option value="lista">Listas</option>
            </select></div>
          <button className="boton" onClick={descargarConsolidado}>Descargar consolidado (.xlsx)</button>
        </div>
      </div>
      <div className="tarjeta">
        <h2>PDF individual por colaborador</h2>
        <p style={{ color: 'var(--gris)', marginTop: 0 }}>Documento oficial imprimible con objetivos,
          competencias, escala de referencia y líneas de firma. Busca a la persona por
          nombre o cédula y elige el período. También puede descargarse desde la fila
          de cada evaluación en la pantalla Evaluaciones.</p>

        {/* La búsqueda va en su propia fila y NO dentro de .fila-form: ese grid
            reparte columnas de minmax(140px, 1fr) y le quedaría demasiado
            estrecha justo al campo que más se escribe. */}
        <div style={{ position: 'relative', maxWidth: 440, marginBottom: 10 }}>
          <label className="etiqueta" htmlFor="buscar-colaborador">Colaborador</label>
          <input id="buscar-colaborador" value={busqueda} autoComplete="off"
            placeholder="Nombre o cédula — ej. Sánchez o 1710001545"
            aria-label="Buscar colaborador por nombre o cédula"
            onChange={(e) => { setBusqueda(e.target.value); setElegido(null); }} />
          {!elegido && sugerencias.length > 0 && (
            <ul className="sugerencias">
              {sugerencias.map((c) => (
                <li key={c.cedula}>
                  <button type="button" onClick={() => {
                    setElegido(c); setBusqueda(c.nombre_completo); setMsj(null);
                  }}>
                    <strong>{c.nombre_completo}</strong>
                    <span>{c.cedula}{c.area ? ` · ${c.area}` : ''}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!elegido && normalizar(busqueda).trim().length >= 2 && !sugerencias.length && (
            <div style={{ fontSize: 12.5, color: 'var(--gris)', marginTop: 4 }}>
              Ningún colaborador coincide con “{busqueda}”.
            </div>
          )}
        </div>

        <div className="fila-form" style={{ alignItems: 'end', maxWidth: 440 }}>
          <div><label className="etiqueta">Año</label>
            <input type="number" value={anioPdf}
              aria-label="Año del período para el PDF"
              onChange={(e) => setAnioPdf(e.target.value)} /></div>
          <div><label className="etiqueta">Número de período</label>
            <select value={periodoPdf} aria-label="Número de período para el PDF"
              onChange={(e) => setPeriodoPdf(e.target.value)}>
              {[...Array(totalPeriodos)].map((_, i) => i + 1).map((n) => (
                <option key={n} value={n}>{etiquetaPeriodo(anioPdf, n, frecuencia)}</option>
              ))}
            </select></div>
        </div>

        {elegido && susEvals === null && (
          <p style={{ color: 'var(--gris)', marginBottom: 0 }}>Buscando evaluaciones de {elegido.nombre_completo}…</p>
        )}

        {elegido && susEvals !== null && (
          <div style={{ marginTop: 12 }}>
            {delPeriodo ? (
              <div className="fila-form" style={{ alignItems: 'center' }}>
                <span>
                  <strong>{elegido.nombre_completo}</strong> · {etiquetaPdf} ·{' '}
                  <span className={`chip ${delPeriodo.estado}`}>{delPeriodo.estado.replace('_', ' ')}</span>
                  {delPeriodo.corregida_tras_cierre && (
                    <> <span className="chip reabierta" style={{ fontSize: 10 }}>corregida</span></>
                  )}
                  {' '}· puntaje {delPeriodo.puntaje_final ?? '—'}
                </span>
                <button className="boton" onClick={() => descargarPdfDe(delPeriodo)}>
                  Descargar PDF
                </button>
              </div>
            ) : (
              // El caso que antes reventaba en la descarga con un 404 opaco: se
              // explica, y se ofrece lo que la persona sí tiene.
              <div className="aviso" role="status">
                <strong>{elegido.nombre_completo}</strong> no tiene evaluación en {etiquetaPdf}.
                {susEvals.length > 0 ? (
                  <>
                    <div style={{ marginTop: 6 }}>Sí tiene en estos períodos:</div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                      {susEvals
                        .slice()
                        .sort((a, b) => (b.anio - a.anio) || (b.numero_periodo - a.numero_periodo))
                        .map((ev) => (
                          <button key={ev.id} type="button" className="boton secundario"
                            style={{ padding: '4px 10px', fontSize: 12 }}
                            onClick={() => descargarPdfDe(ev)}>
                            {etiquetaDesdeSnapshot(ev)} · PDF
                          </button>
                        ))}
                    </div>
                  </>
                ) : (
                  <div style={{ marginTop: 6 }}>
                    No tiene ninguna evaluación registrada. Revisa que tenga formato y
                    evaluador asignados en Asignaciones antes de activar un período.
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
