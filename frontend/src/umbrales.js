// ============================================================================
// umbrales.js — Mínimo y supera calculados a partir de la meta (ESPEJO)
// ----------------------------------------------------------------------------
// Plan aprobado: docs/revisiones/2026-10-30-objetivos-simples-plan.md (O1, O2).
// Espejo de backend/src/utils/umbrales.util.js (test de paridad en
// backend/tests/umbrales.util.test.js). Si cambias uno, cambia el otro. Lo
// autoritativo es el backend: esto es el cálculo en vivo del formulario.
//
// Porcentajes (los configura el admin; por defecto 80 y 120), con
// 0 < pctMinimo < 100 < pctSupera <= 500:
//   * Más es mejor ('directa'):   mínimo = meta × pctMinimo / 100
//                                 supera = meta × pctSupera / 100
//   * Menos es mejor ('indirecta'): el RECÍPROCO (O1)
//                                 mínimo = meta × 100 / pctMinimo
//                                 supera = meta × 100 / pctSupera
// Con «menos es mejor» el cumplimiento se mide meta / resultado, así que el
// mismo porcentaje significa el mismo grado de cumplimiento en los dos
// sentidos: con meta 40 min, entregar en 50 es cumplir el 80% (40/50), igual
// que vender 80 con meta 100.
//
// Lo calculado cumple SIEMPRE las invariantes del lote 1 (orden estricto según
// el sentido, valores finitos dentro de NUMERIC(12,2)), o no se calcula:
//   * meta vacía                 -> { minimo: null, supera: null } (borrador)
//   * meta <= 0                  -> { manual: 'meta_no_positiva' } (O2): los
//                                   porcentajes de 0 dan 0 y los negativos
//                                   invierten el orden; p. ej. «cero incidentes»
//   * al redondear coinciden     -> { manual: 'colapso_redondeo' } (metas muy
//                                   pequeñas, como 0,01)
//   * no cabe en NUMERIC(12,2)   -> { manual: 'fuera_de_rango' }
// Nunca se inventa un valor: «manual» significa que el evaluador los define.
//
// Aritmética EXACTA en centésimas (BigInt) y un único redondeo, mitades
// alejándose de cero, como decimal() del lote 1. La meta se normaliza antes a
// 2 decimales con ese mismo decimal(), igual que la valida el backend.
// ============================================================================
import { decimal } from './evaluacionValidacion.js';

const MAXIMO_CENTESIMAS = 999999999999n;   // 9 999 999 999,99: NUMERIC(12,2)

const MENSAJES = {
  meta_no_positiva: 'Con meta 0 o negativa, define el mínimo y el supera a mano.',
  colapso_redondeo: 'La meta es tan pequeña que el mínimo o el supera coinciden con ella al redondear: defínelos a mano.',
  fuera_de_rango: 'El mínimo o el supera calculados no caben en el sistema: defínelos a mano.',
};

// Centésimas exactas de un número que ya tiene como mucho 2 decimales.
const centesimas = (n) => BigInt(Math.round(decimal(n, 2) * 100));
// num / den redondeado a entero, mitades alejándose de cero (num > 0, den > 0).
const dividir = (num, den) => (2n * num + den) / (2n * den);

function validarPorcentajes(pctMinimo, pctSupera) {
  const ok = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!ok(pctMinimo) || !ok(pctSupera) || !(pctMinimo > 0 && pctMinimo < 100 && pctSupera > 100 && pctSupera <= 500)) {
    throw new Error('Porcentajes de umbrales inválidos: debe cumplirse 0 < mínimo < 100 < supera ≤ 500');
  }
}

function calcularUmbrales(meta, sentido, { pctMinimo = 80, pctSupera = 120 } = {}) {
  validarPorcentajes(pctMinimo, pctSupera);
  if (meta === null || meta === undefined) return { minimo: null, supera: null };
  if (typeof meta !== 'number' || !Number.isFinite(meta)) throw new Error('La meta debe ser un número finito');
  const m = centesimas(meta);
  if (m <= 0n) return { manual: 'meta_no_positiva', mensaje: MENSAJES.meta_no_positiva };

  const pMin = centesimas(pctMinimo);   // porcentaje en centésimas: 80 -> 8000
  const pSup = centesimas(pctSupera);
  const directa = sentido !== 'indirecta';
  const min = directa ? dividir(m * pMin, 10000n) : dividir(m * 10000n, pMin);
  const sup = directa ? dividir(m * pSup, 10000n) : dividir(m * 10000n, pSup);

  if (min > MAXIMO_CENTESIMAS || sup > MAXIMO_CENTESIMAS) {
    return { manual: 'fuera_de_rango', mensaje: MENSAJES.fuera_de_rango };
  }
  const ordenado = directa ? (min < m && m < sup) : (min > m && m > sup);
  if (!ordenado) return { manual: 'colapso_redondeo', mensaje: MENSAJES.colapso_redondeo };
  return { minimo: Number(min) / 100, supera: Number(sup) / 100 };
}

// Modo de un objetivo que aún no lo guarda (antes de la migración, o los
// existentes): automático si no tiene umbrales o si los suyos son
// exactamente los calculados; manual en otro caso. Así un objetivo con
// umbrales propios nunca se recalcula sin que el evaluador lo pida.
function modoUmbrales(o, pcts) {
  if (o.umbrales_modo === 'auto' || o.umbrales_modo === 'manual') return o.umbrales_modo;
  const min = o.cumplimiento_minimo, sup = o.cumplimiento_supera;
  if ((min === null || min === undefined) && (sup === null || sup === undefined)) return 'auto';
  const meta = o.cumplimiento_meta === null || o.cumplimiento_meta === undefined ? null : Number(o.cumplimiento_meta);
  if (meta === null || !Number.isFinite(meta)) return 'manual';
  const r = calcularUmbrales(meta, o.sentido, pcts);
  return !r.manual && r.minimo === Number(min) && r.supera === Number(sup) ? 'auto' : 'manual';
}

export { calcularUmbrales, modoUmbrales, MENSAJES };
