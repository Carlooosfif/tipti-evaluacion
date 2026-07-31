// ============================================================================
// utils/periodo.util.js — Frecuencia de evaluación configurable (Fase 2)
// ----------------------------------------------------------------------------
// Generaliza "trimestre 1-4" a "período N de M": M (periodos_por_anio) sale
// de la frecuencia elegida por la empresa (config_empresa.frecuencia_evaluacion,
// exclusiva del superadministrador — ver empresa.service.js). Tipti usa
// 'trimestral' (M=4): el mismo comportamiento de siempre, ahora por
// configuración y no cableado. Funciones puras, sin acceso a base de datos,
// para poder testearlas sin mocks (ver tests/periodo.util.test.js).
// ============================================================================
const PERIODOS_POR_ANIO = {
  anual: 1,
  semestral: 2,
  cuatrimestral: 3,
  trimestral: 4,
  bimensual: 6,
  mensual: 12,
};
const FRECUENCIAS = Object.keys(PERIODOS_POR_ANIO);

// Prefijo de la etiqueta legible por frecuencia (ver etiquetaPeriodo).
const PREFIJO_ETIQUETA = {
  semestral: 'S',
  cuatrimestral: 'C',
  trimestral: 'Q',
  bimensual: 'B',
  mensual: 'M',
};

function periodosPorAnio(frecuencia) {
  return PERIODOS_POR_ANIO[frecuencia] || null;
}

// Etiqueta legible del período según la frecuencia:
//   trimestral    -> '2026-Q3'
//   mensual       -> '2026-M07'  (con cero a la izquierda)
//   semestral     -> '2026-S1'
//   cuatrimestral -> '2026-C2'
//   bimensual     -> '2026-B4'
//   anual         -> '2026'      (un solo período/año: no hay nada útil que subdividir)
function etiquetaPeriodo(anio, numeroPeriodo, frecuencia) {
  if (frecuencia === 'anual') return `${anio}`;
  const prefijo = PREFIJO_ETIQUETA[frecuencia] || 'P';
  const numero = frecuencia === 'mensual' ? String(numeroPeriodo).padStart(2, '0') : String(numeroPeriodo);
  return `${anio}-${prefijo}${numero}`;
}

// Traduce las filas vigentes de formato_periodo_secciones (para UN número de
// período) al objeto de pesos {objetivos, competencias} que usa la
// generación masiva (periodos.service.js::activar) y el snapshot de la
// evaluación. Reemplaza el antiguo `if (esQ24) ... else ...` cableado: la
// misma función sirve para cualquier número de período de cualquier
// frecuencia, porque toda la variación vive en los DATOS (`secciones`), no
// en el código.
function configDesdeSecciones(secciones) {
  const cfg = { objetivos: 0, competencias: 0 };
  for (const s of secciones) {
    if (s.aplica) cfg[s.seccion] = Number(s.peso);
  }
  return cfg;
}

module.exports = { FRECUENCIAS, PERIODOS_POR_ANIO, periodosPorAnio, etiquetaPeriodo, configDesdeSecciones };
