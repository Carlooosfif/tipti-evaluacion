import React, { useState } from 'react';

// ============================================================================
// Reportes (RF-06): consolidado CSV del período y PDF individual.
// Las descargas van con el JWT en cabecera vía fetch -> blob (los enlaces
// directos no llevarían Authorization).
// ============================================================================
export default function Reportes() {
  const [anio, setAnio] = useState(2026);
  const [trimestre, setTrimestre] = useState(2);
  const [idEval, setIdEval] = useState('');
  const [msj, setMsj] = useState(null);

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

  return (
    <>
      <h1>Reportes</h1>
      {msj && <div className={`aviso ${msj.tipo}`} role="status">{msj.texto}</div>}
      <div className="tarjeta">
        <h2>Consolidado general del período</h2>
        <p style={{ color: 'var(--gris)' }}>CSV legible en Excel y Google Sheets.
          Excluye colaboradores inactivos.</p>
        <div className="fila-form" style={{ alignItems: 'end', maxWidth: 480 }}>
          <div><label className="etiqueta">Año</label>
            <input type="number" value={anio} onChange={(e) => setAnio(e.target.value)} /></div>
          <div><label className="etiqueta">Trimestre</label>
            <select value={trimestre} onChange={(e) => setTrimestre(e.target.value)}>
              {[1, 2, 3, 4].map((q) => <option key={q} value={q}>Q{q}</option>)}
            </select></div>
          <button className="boton" onClick={() => descargar(
            `/reportes/consolidado?anio=${anio}&trimestre=${trimestre}`,
            `consolidado_${anio}_Q${trimestre}.csv`)}>Descargar consolidado</button>
        </div>
      </div>
      <div className="tarjeta">
        <h2>PDF individual por evaluación</h2>
        <div className="fila-form" style={{ alignItems: 'end', maxWidth: 480 }}>
          <div><label className="etiqueta">ID de la evaluación</label>
            <input value={idEval} onChange={(e) => setIdEval(e.target.value)}
                   placeholder="ej. 1171" /></div>
          <button className="boton" disabled={!idEval} onClick={() => descargar(
            `/evaluaciones/${idEval}/pdf`, `evaluacion_${idEval}.pdf`)}>Descargar PDF</button>
        </div>
        <p style={{ fontSize: 13, color: 'var(--gris)' }}>
          El ID aparece en la lista de evaluaciones; en la Fase de integración se
          añade el botón de descarga directa en cada fila.</p>
      </div>
    </>
  );
}
