import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { configEmpresa, cargarConfigEmpresa } from '../empresa.js';
import { etiquetaPeriodo, periodosPorAnio } from '../periodos.js';

// ============================================================================
// Reportes (RF-06): consolidado en Excel (.xlsx) del período y PDF individual.
// Los filtros de área/evaluador/estado se envían como query params y el
// backend arma el .xlsx ya filtrado (reportes.service.js::consolidadoXLSX).
// Las descargas van con el JWT en cabecera vía fetch -> blob (los enlaces
// directos no llevarían Authorization).
// ============================================================================
export default function Reportes() {
  const [anio, setAnio] = useState(2026);
  const [numeroPeriodo, setNumeroPeriodo] = useState(2);
  const [area, setArea] = useState('');
  const [evaluador, setEvaluador] = useState('');
  const [estado, setEstado] = useState('');
  const [idEval, setIdEval] = useState('');
  const [colaboradores, setColaboradores] = useState([]);
  const [empresa, setEmpresa] = useState(configEmpresa());
  const [msj, setMsj] = useState(null);

  useEffect(() => {
    api('/colaboradores?limit=300').then(setColaboradores);
    cargarConfigEmpresa().then((cfg) => cfg && setEmpresa(cfg));
  }, []);

  const frecuencia = empresa?.frecuencia_evaluacion || 'trimestral';
  const totalPeriodos = empresa?.periodos_por_anio || periodosPorAnio(frecuencia);

  const areas = [...new Set(colaboradores.map((c) => c.area).filter(Boolean))].sort();
  // Filtro por CÉDULA (identidad estable), no por correo. Incluye a quienes
  // pueden evaluar sin tener el rol 'evaluador' — el admin que evalúa a su
  // propio equipo también aparece en las evaluaciones.
  const evaluadores = [...new Map(colaboradores
    .filter((c) => ['evaluador', 'administrador', 'superadministrador'].includes(c.rol))
    .map((c) => [c.cedula, c.nombre_completo])).entries()].sort((a, b) => a[1].localeCompare(b[1]));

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
        <h2>PDF individual por evaluación</h2>
        <p style={{ color: 'var(--gris)', marginTop: 0 }}>Documento oficial imprimible con objetivos,
          competencias, escala de referencia y líneas de firma. También puede
          descargarse desde la fila de cada evaluación en la pantalla Evaluaciones.</p>
        <div className="fila-form" style={{ alignItems: 'end', maxWidth: 480 }}>
          <div><label className="etiqueta">ID de la evaluación</label>
            <input value={idEval} onChange={(e) => setIdEval(e.target.value)}
                   placeholder="ej. 1171" /></div>
          <button className="boton" disabled={!idEval} onClick={() => descargar(
            `/evaluaciones/${idEval}/pdf`, `evaluacion_${idEval}.pdf`)}>Descargar PDF</button>
        </div>
      </div>
    </>
  );
}
