// ============================================================================
// puntajes.js — Cómo se muestra un puntaje en un <select> de la interfaz.
//
// La API devuelve los NUMERIC de PostgreSQL como TEXTO con sus decimales
// ("4.0" en detalle_competencias.puntaje, NUMERIC(3,1)), y las opciones de los
// selectores son "1".."5". Sin normalizar, "4.0" no coincidía con ninguna y el
// selector mostraba «—» aunque el puntaje estuviera guardado (bug
// 2026-10-30-bug-competencias). El test vive en el backend:
// backend/tests/valorSelector.test.js.
// ============================================================================

// "4.0", 4 y "4" -> "4"; null, undefined, "" o algo que no sea un número -> "".
export function valorSelector(puntaje) {
  if (puntaje === null || puntaje === undefined || puntaje === '') return '';
  const n = Number(puntaje);
  return Number.isFinite(n) ? String(n) : '';
}

// Opciones del selector: 1..5 y, si el puntaje guardado es otro valor válido
// (el contrato admite un decimal, p. ej. 3.5 escrito por la API), también ese,
// en su lugar. Sin él, el selector lo mostraría vacío y el evaluador podría
// «completarlo» con un entero creyendo que faltaba (BC-01, revisión
// 2026-10-30-bug-competencias-2). Nunca se redondea.
export function opcionesPuntaje(puntaje) {
  const base = ['1', '2', '3', '4', '5'];
  const actual = valorSelector(puntaje);
  if (!actual || base.includes(actual)) return base;
  return [...base, actual].sort((a, b) => Number(a) - Number(b));
}
