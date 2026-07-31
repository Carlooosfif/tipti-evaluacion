// ============================================================================
// periodos.js — Ciclo de evaluación configurable (Fase 2 de generalización)
// ----------------------------------------------------------------------------
// Espejo frontend de backend/src/utils/periodo.util.js: mismo mapeo
// frecuencia -> períodos/año y misma regla de etiqueta legible, para que la
// UI muestre "Q3", "M07", "S1"... sin volver a pedirle nada al backend.
// ============================================================================
export const FRECUENCIAS = [
  { valor: 'anual', etiqueta: 'Anual (1 período/año)', periodos_por_anio: 1 },
  { valor: 'semestral', etiqueta: 'Semestral (2 períodos/año)', periodos_por_anio: 2 },
  { valor: 'cuatrimestral', etiqueta: 'Cuatrimestral (3 períodos/año)', periodos_por_anio: 3 },
  { valor: 'trimestral', etiqueta: 'Trimestral (4 períodos/año)', periodos_por_anio: 4 },
  { valor: 'bimensual', etiqueta: 'Bimensual (6 períodos/año)', periodos_por_anio: 6 },
  { valor: 'mensual', etiqueta: 'Mensual (12 períodos/año)', periodos_por_anio: 12 },
];

const PREFIJO_ETIQUETA = {
  semestral: 'S', cuatrimestral: 'C', trimestral: 'Q', bimensual: 'B', mensual: 'M',
};

export function periodosPorAnio(frecuencia) {
  return FRECUENCIAS.find((f) => f.valor === frecuencia)?.periodos_por_anio || 4;
}

// '2026-Q3' (trimestral) · '2026-M07' (mensual) · '2026-S1' (semestral) ·
// '2026' (anual: un solo período/año, nada útil que subdividir).
export function etiquetaPeriodo(anio, numeroPeriodo, frecuencia) {
  if (frecuencia === 'anual') return `${anio}`;
  const prefijo = PREFIJO_ETIQUETA[frecuencia] || 'P';
  const numero = frecuencia === 'mensual' ? String(numeroPeriodo).padStart(2, '0') : String(numeroPeriodo);
  return `${anio}-${prefijo}${numero}`;
}
