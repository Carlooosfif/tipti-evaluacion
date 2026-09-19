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

// Espejo de periodo.util.js::etiquetaDesdeSnapshot — el patrón snapshot
// aplicado a la NOMENCLATURA, ahora también del lado del cliente.
//
// Para DESCRIBIR ALGO DEL PASADO (una evaluación, una entrada de bitácora) la
// frecuencia tiene que salir del propio registro, que la snapshoteó, y no de
// `configEmpresa().frecuencia_evaluacion`, que es la vigente HOY. Si la empresa
// pasó de mensual a trimestral, el período 7 de 2025 tiene que seguir
// llamándose '2025-M07': '2025-Q7' no solo es incorrecto, es un número
// imposible bajo la cadencia nueva.
//
// La frecuencia de respaldo solo entra si el registro no la trae. Se encadena
// con `||` y no con un parámetro por defecto, por el mismo motivo que en el
// backend: un respaldo que llega explícitamente como null/undefined (p. ej.
// `configEmpresa()?.frecuencia_evaluacion` cuando aún no cargó) debe caer en el
// defecto igualmente, o sale una etiqueta basura del tipo '2025-P3'.
export function etiquetaDesdeSnapshot(registro, frecuenciaRespaldo) {
  const { anio, numero_periodo, frecuencia } = registro || {};
  return etiquetaPeriodo(anio, numero_periodo, frecuencia || frecuenciaRespaldo || 'trimestral');
}
