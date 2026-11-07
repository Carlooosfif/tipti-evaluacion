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

// ----------------------------------------------------------------------------
// Fechas de un período y ventana de activación (regla de negocio 2026-10-29)
// ----------------------------------------------------------------------------
// Las fechas de un período se DERIVAN de (anio, numero_periodo,
// periodos_por_anio): todas las frecuencias admitidas (1, 2, 3, 4, 6 y 12
// períodos al año) dividen el año en bloques de meses enteros. Antes el
// administrador tecleaba las fechas al crear, y la mitad de los períodos de la
// base de desarrollo tenían una fecha que no correspondía a su año y número.
//
// Todo es aritmética de FECHAS SIN HORA ('AAAA-MM-DD', calculadas en UTC solo
// como calendario): el «hoy» con zona horaria lo pone config/zona.js. Así no
// hay desplazamientos por la zona del servidor.
const pad = (n) => String(n).padStart(2, '0');
const aTexto = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

function mesesPorPeriodo(porAnio) {
  const n = Number(porAnio);
  if (!Number.isInteger(n) || n < 1 || 12 % n !== 0) {
    throw new Error(`periodos_por_anio inválido: ${porAnio}`);
  }
  return 12 / n;
}

// Primer día del período: mes (numero_periodo − 1) · 12/periodos_por_anio + 1.
function fechaInicioPeriodo(anio, numeroPeriodo, porAnio) {
  const meses = mesesPorPeriodo(porAnio);
  return aTexto(new Date(Date.UTC(Number(anio), (Number(numeroPeriodo) - 1) * meses, 1)));
}

// Último día del período: el día anterior al inicio del siguiente.
function fechaFinPeriodo(anio, numeroPeriodo, porAnio) {
  const meses = mesesPorPeriodo(porAnio);
  return aTexto(new Date(Date.UTC(Number(anio), Number(numeroPeriodo) * meses, 0)));
}

function sumarDias(fecha, dias) {
  const [a, m, d] = fecha.split('-').map(Number);
  return aTexto(new Date(Date.UTC(a, m - 1, d + Number(dias))));
}

// Días para activar un período desde su inicio si config_empresa no dice otra
// cosa (config_empresa.dias_activacion_periodo tiene el mismo DEFAULT).
const DIAS_ACTIVACION_DEFECTO = 30;

// Ventana de activación de un período: se puede activar (generar sus
// evaluaciones) mientras `hoy` <= inicio + `dias`, ambos inclusive. Los
// períodos futuros siempre están dentro. `hoy` es 'AAAA-MM-DD' en la zona de la
// empresa (config/zona.js::hoy()); las comparaciones de texto 'AAAA-MM-DD'
// ordenan igual que las fechas.
function ventanaActivacion({ anio, numero_periodo: numero, periodos_por_anio: porAnio }, dias, hoy) {
  const inicio = fechaInicioPeriodo(anio, numero, porAnio);
  const hasta = sumarDias(inicio, dias ?? DIAS_ACTIVACION_DEFECTO);
  return { inicio, hasta, activable: hoy <= hasta };
}

// 'AAAA-MM-DD' -> 'DD/MM/AAAA', para los mensajes.
const fechaLegible = (fecha) => fecha.split('-').reverse().join('/');

// ----------------------------------------------------------------------------
// Plazo de edición de una evaluación reabierta (2026-11-07)
// ----------------------------------------------------------------------------
// Días por defecto si config_empresa no dice otra cosa (mismo DEFAULT) y límites
// de la base (config_empresa_dias_plazo_reapertura_check).
const DIAS_PLAZO_DEFECTO = 3;
const DIAS_PLAZO_MAXIMO = 60;

// Un DATE que llega con `SELECT *` es un Date a medianoche LOCAL (node-pg): se
// lee con los getters locales. Con UTC, un servidor en UTC−5 restaría un día.
function fechaTexto(valor) {
  if (valor === null || valor === undefined) return null;
  if (valor instanceof Date) {
    return `${valor.getFullYear()}-${pad(valor.getMonth() + 1)}-${pad(valor.getDate())}`;
  }
  return String(valor).slice(0, 10);
}

// `hoy` es 'AAAA-MM-DD' en la zona de la empresa (config/zona.js::hoy()). El
// último día es inclusive. Solo una evaluación 'reabierta' tiene plazo; si
// alguna llegara sin fecha (la base lo impide), se trata como vencida.
function plazoEdicion({ estado, plazo_edicion_hasta: plazo }, hoy) {
  if (estado !== 'reabierta') return { aplica: false, vigente: true, hasta: null };
  const hasta = fechaTexto(plazo);
  return { aplica: true, vigente: !!hasta && hoy <= hasta, hasta };
}

module.exports = { FRECUENCIAS, PERIODOS_POR_ANIO, FRECUENCIA_DEFECTO,
                   periodosPorAnio, etiquetaPeriodo, etiquetaDesdeSnapshot,
                   configDesdeSecciones,
                   fechaInicioPeriodo, fechaFinPeriodo, sumarDias, ventanaActivacion, fechaLegible,
                   DIAS_ACTIVACION_DEFECTO, DIAS_PLAZO_DEFECTO, DIAS_PLAZO_MAXIMO, fechaTexto, plazoEdicion };
