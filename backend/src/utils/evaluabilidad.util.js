// ============================================================================
// utils/evaluabilidad.util.js — Regla de EVALUABILIDAD (RB: quién recibe
// evaluación al activar un período).
// ----------------------------------------------------------------------------
// EVALUABLE = formato asignado Y formato activo Y evaluador asignado Y
// evaluador VÁLIDO: su correo es el de una cuenta activa con un rol que puede
// evaluar, y no es la propia persona (2026-10-29). Antes bastaba con tener un
// correo cualquiera en correo_evaluador: si ya no era de nadie (un evaluador
// que cambió de correo), la persona se quedaba sin evaluación EN SILENCIO.
//
// Antes esta regla vivía repartida: el `WHERE` de la generación masiva
// (periodos.service.js::activar), el filtro de la pantalla de asignaciones
// (colaboradores.repo.js) y el aviso de exclusión decían lo mismo con tres
// redacciones distintas. Aquí queda UNA definición, pura y testeable sin base
// (mismo criterio que periodo.util.js), y los tres puntos la referencian.
//
// El ORDEN de precedencia es parte de la regla, no un detalle: se reporta la
// carencia que hay que resolver PRIMERO. A quien no tiene formato no se le
// arregla nada asignándole evaluador, así que 'sin_formato' gana sobre
// 'sin_evaluador'; y un formato desactivado es un problema del formato (se
// reactiva en la pantalla de formatos), no de la asignación del colaborador.
// 'evaluador_no_valido' va el último: solo tiene sentido si hay un evaluador
// asignado, y se arregla igual que 'sin_evaluador' (en Asignaciones).
// ============================================================================

// Motivos posibles, en orden de precedencia. El orden de este array ES la
// precedencia — motivoNoEvaluable lo recorre tal cual.
const MOTIVOS_NO_EVALUABLE = ['no_sujeto_evaluacion', 'sin_formato', 'formato_inactivo', 'sin_evaluador', 'evaluador_no_valido'];

// Etiqueta en español de cada motivo, para avisos de UI y mensajes de API.
// Se define junto al motivo (y no en el frontend) para que backend, bitácora
// y pantalla digan exactamente lo mismo.
const ETIQUETA_MOTIVO = {
  no_sujeto_evaluacion: 'No sujeto a evaluación',
  sin_formato: 'sin formato asignado',
  formato_inactivo: 'con formato desactivado',
  sin_evaluador: 'sin evaluador asignado',
  evaluador_no_valido: 'con un evaluador no válido',
};

// Devuelve null si el colaborador es evaluable, o el motivo por el que no lo
// es. `formato_activo` es el `activo` del formato referenciado (null/undefined
// cuando no hay formato asignado — no se consulta si formato_codigo es NULL).
// `evaluador_valido` dice si correo_evaluador es de una cuenta activa con
// permiso de evaluar que no sea la propia persona; en SQL es
// colaboradores.repo.js::condicionEvaluadorValido. Falla cerrado: si no se
// informa (undefined), el evaluador NO cuenta como válido.
function motivoNoEvaluable({ no_sujeto_evaluacion, formato_codigo, formato_activo, correo_evaluador, evaluador_valido } = {}) {
  if (no_sujeto_evaluacion === true) return 'no_sujeto_evaluacion';
  if (!formato_codigo) return 'sin_formato';
  if (!formato_activo) return 'formato_inactivo';
  if (!correo_evaluador) return 'sin_evaluador';
  if (evaluador_valido !== true) return 'evaluador_no_valido';
  return null;
}

function esEvaluable(colaborador) {
  return motivoNoEvaluable(colaborador) === null;
}

function etiquetaMotivo(motivo) {
  return ETIQUETA_MOTIVO[motivo] || motivo;
}

// EVALUADOS HUÉRFANOS (CE-03, revisión 2026-10-29-correo-evaluador): quienes
// tienen en correo_evaluador un correo que no es de ninguna cuenta. Si una
// cuenta ocupara ese correo (alta o cambio de correo), pasaría a evaluarlos sin
// que nadie lo decidiera: la evaluabilidad se resuelve por correo. Por eso
// ocupar un correo con huérfanos se RECHAZA, en todos los caminos (Usuarios,
// Administradores, CSV y sincronización), con este mismo mensaje. La salida de
// fondo es guardar la cédula del evaluador (deuda planificada, ver CLAUDE.md).
const MAX_CEDULAS_EN_MENSAJE = 10;
function mensajeEvaluadosHuerfanos(cedulas) {
  const lista = cedulas.slice(0, MAX_CEDULAS_EN_MENSAJE).join(', ')
    + (cedulas.length > MAX_CEDULAS_EN_MENSAJE ? ` y ${cedulas.length - MAX_CEDULAS_EN_MENSAJE} más` : '');
  return `${cedulas.length} colaborador(es) tienen como evaluador este correo, que no es de ninguna cuenta ` +
    `(${lista}): reasígnalos primero desde Asignaciones; si no, pasarían a ser evaluados por esta cuenta ` +
    'sin que nadie lo decidiera';
}

module.exports = { MOTIVOS_NO_EVALUABLE, motivoNoEvaluable, esEvaluable, etiquetaMotivo, mensajeEvaluadosHuerfanos };
