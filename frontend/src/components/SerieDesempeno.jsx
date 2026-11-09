import React from 'react';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts';
import { etiquetaDesdeSnapshot } from '../periodos.js';

// ============================================================================
// Serie de desempeño de una persona en el Dashboard (extraída el 2026-11-09).
// Los puntos de historial importado (resultados de trimestres anteriores
// cargados por CSV) se dibujan HUECOS y se cuentan: la tendencia se apoya en
// ellos y quien la mire debe saberlo. Si la serie cambió desde la última
// clasificación (se cargó o se borró un lote después), se avisa.
// ============================================================================
const COLOR = '#F26A21';

// Punto relleno (evaluación del sistema) o hueco (importado).
function Punto({ cx, cy, payload }) {
  if (cx == null || cy == null) return null;
  return <circle cx={cx} cy={cy} r={4} stroke={COLOR} strokeWidth={2}
    fill={payload.importado ? '#fff' : COLOR} />;
}

export default function SerieDesempeno({ sel }) {
  const datos = sel.serie.map((s) => ({
    // La analítica ya manda `etiqueta` calculada con la frecuencia
    // snapshoteada del período. El respaldo la recalcula a partir de la
    // misma frecuencia que viene en la fila; antes tenía la 'Q' cableada y
    // habría mentido en cualquier cadencia no trimestral.
    periodo: s.etiqueta || etiquetaDesdeSnapshot(s), puntaje: s.puntaje_final, importado: !!s.importado }));
  const importados = sel.periodos_importados ?? datos.filter((d) => d.importado).length;
  return (
    <>
      <h3 style={{ marginTop: 0 }}>Serie de desempeño</h3>
      <ResponsiveContainer width="100%" height={170}>
        <LineChart data={datos}>
          <XAxis dataKey="periodo" fontSize={11} />
          <YAxis domain={[1, 5]} fontSize={11} width={26} />
          <Tooltip formatter={(v, _n, item) => [v, item?.payload?.importado ? 'puntaje (importado)' : 'puntaje']} />
          <ReferenceLine y={3} stroke="#E6E2DD" />
          <Line dataKey="puntaje" stroke={COLOR} strokeWidth={2.5} dot={<Punto />} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
      {importados > 0 && (
        <div style={{ fontSize: 12.5 }}>
          <strong>{importados} de {datos.length}</strong> períodos son historial importado (puntos huecos), no
          evaluaciones hechas en el sistema.
        </div>
      )}
      {sel.serie_cambio && (
        <div className="aviso" role="note" style={{ fontSize: 12.5, marginTop: 6 }}>
          La serie cambió desde la última clasificación: la tendencia de arriba describe la serie anterior
          hasta que se reclasifique.
        </div>
      )}
      <div style={{ fontSize: 12.5, color: 'var(--gris)' }}>
        pendiente {sel.features.slope} · MK tau {sel.features.mk_tau} (p={sel.features.mk_pvalue}) ·
        z {sel.features.zscore} · varianza {sel.features.varianza}
      </div>
    </>
  );
}
