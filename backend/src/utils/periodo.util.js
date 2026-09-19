// ============================================================================
// utils/periodo.util.js — Frecuencia de evaluación configurable (Fase 2)
// ----------------------------------------------------------------------------
// Generaliza el viejo "trimestre 1-4" a "período N de M": M (periodos_por_anio) sale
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

// Respaldo defensivo cuando no hay frecuencia disponible: es la de Tipti y la
// del DEFAULT de config_empresa en el esquema. Nunca debe usarse como sustituto
// de leer la frecuencia real (vigente al crear un período, snapshoteada al
// describirlo después).
const FRECUENCIA_DEFECTO = 'trimestral';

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

// Etiqueta de un período a partir de SU PROPIO SNAPSHOT — el patrón snapshot
// aplicado a la nomenclatura.
//
// Un reporte histórico debe nombrarse con la cadencia bajo la que ese período
// NACIÓ, no con la vigente hoy. Si la empresa pasó de mensual a trimestral,
// el período 7 de 2025 tiene que seguir llamándose '2025-M07': llamarlo
// '2025-Q7' no solo es incorrecto, es un número imposible bajo la cadencia
// nueva. Por eso `frecuencia` se lee de config_periodo (vía periodo_id), que
// la snapshoteó al crearse, y NUNCA de config_empresa.
//
// El snapshot puede venir de config_periodo o de evaluaciones: ambas nombran
// la columna `numero_periodo` y guardan el mismo valor. Hasta el renombrado,
// evaluaciones la llamaba `trimestre` y esta función aceptaba los dos nombres;
// ese alias se retiró con la columna, porque un concepto con dos nombres
// aceptados es el problema que el renombrado vino a cerrar.
//
// `frecuenciaRespaldo` solo entra si el snapshot no trae frecuencia, que en
// la práctica significa que no se pudo resolver el período. Es un respaldo
// defensivo, no una vía normal.
// El encadenamiento con `||` en vez del default de parámetro es deliberado: un
// respaldo que llega explícitamente como null/undefined (p. ej.
// `empresaCfg?.frecuencia_evaluacion` cuando no hay config) debe caer igualmente
// en FRECUENCIA_DEFECTO. Con `frecuenciaRespaldo = FRECUENCIA_DEFECTO` el
// default solo cubre `undefined`, y un null colado producía etiquetas basura
// del tipo '2025-P3' (prefijo de frecuencia desconocida).
function etiquetaDesdeSnapshot(snapshot, frecuenciaRespaldo) {
  const { anio, numero_periodo, frecuencia } = snapshot || {};
  const efectiva = frecuencia || frecuenciaRespaldo || FRECUENCIA_DEFECTO;
  return etiquetaPeriodo(anio, numero_periodo, efectiva);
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

module.exports = { FRECUENCIAS, PERIODOS_POR_ANIO, FRECUENCIA_DEFECTO,
                   periodosPorAnio, etiquetaPeriodo, etiquetaDesdeSnapshot,
                   configDesdeSecciones };
