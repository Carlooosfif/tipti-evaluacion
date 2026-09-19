// ============================================================================
// utils/evaluabilidad.util.js — Regla de EVALUABILIDAD (RB: quién recibe
// evaluación al activar un período).
// ----------------------------------------------------------------------------
// EVALUABLE = formato asignado Y formato activo Y evaluador asignado.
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
// ============================================================================

// Motivos posibles, en orden de precedencia. El orden de este array ES la
// precedencia — motivoNoEvaluable lo recorre tal cual.
const MOTIVOS_NO_EVALUABLE = ['sin_formato', 'formato_inactivo', 'sin_evaluador'];

// Etiqueta en español de cada motivo, para avisos de UI y mensajes de API.
// Se define junto al motivo (y no en el frontend) para que backend, bitácora
// y pantalla digan exactamente lo mismo.
const ETIQUETA_MOTIVO = {
  sin_formato: 'sin formato asignado',
  formato_inactivo: 'con formato desactivado',
  sin_evaluador: 'sin evaluador asignado',
};

// Devuelve null si el colaborador es evaluable, o el motivo por el que no lo
// es. `formato_activo` es el `activo` del formato referenciado (null/undefined
// cuando no hay formato asignado — no se consulta si formato_codigo es NULL).
function motivoNoEvaluable({ formato_codigo, formato_activo, correo_evaluador } = {}) {
  if (!formato_codigo) return 'sin_formato';
  if (!formato_activo) return 'formato_inactivo';
  if (!correo_evaluador) return 'sin_evaluador';
  return null;
}

function esEvaluable(colaborador) {
  return motivoNoEvaluable(colaborador) === null;
}

function etiquetaMotivo(motivo) {
  return ETIQUETA_MOTIVO[motivo] || motivo;
}

module.exports = { MOTIVOS_NO_EVALUABLE, motivoNoEvaluable, esEvaluable, etiquetaMotivo };
