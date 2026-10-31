// ============================================================================
// utils/umbrales.util.js (y su espejo frontend/src/umbrales.js): mínimo y
// supera calculados a partir de la meta. Plan:
// docs/revisiones/2026-10-30-objetivos-simples-plan.md (O1, O2).
// ============================================================================
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { calcularUmbrales, modoUmbrales } = require('../src/utils/umbrales.util');
const validacion = require('../src/utils/evaluacionValidacion.util');

// El espejo REAL del frontend: sus dos módulos ES en un contexto aislado (el
// de umbrales importa decimal del de validación).
const RAIZ = path.join(__dirname, '..', '..');
const sinModulo = (s) => s.replace(/^import .*$/gm, '').replace(/^export \{[^}]*\};?\s*$/gm, '');
const contexto = vm.createContext({});
vm.runInContext(`${sinModulo(fs.readFileSync(path.join(RAIZ, 'frontend/src/evaluacionValidacion.js'), 'utf8'))}
${sinModulo(fs.readFileSync(path.join(RAIZ, 'frontend/src/umbrales.js'), 'utf8'))}
globalThis.espejo = { calcularUmbrales, modoUmbrales };`, contexto);
const espejo = contexto.espejo;

describe('más es mejor (directa): porcentaje de la meta', () => {
  test.each([
    [100, 80, 120],
    [40, 32, 48],
    [80000, 64000, 96000],
    [95, 76, 114],
    [0.5, 0.4, 0.6],
  ])('meta %p -> mínimo %p, supera %p', (meta, minimo, supera) => {
    expect(calcularUmbrales(meta, 'directa')).toEqual({ minimo, supera });
  });
  test('otros porcentajes (los del admin)', () => {
    expect(calcularUmbrales(100, 'directa', { pctMinimo: 90, pctSupera: 110 })).toEqual({ minimo: 90, supera: 110 });
  });
});

describe('menos es mejor (indirecta): el recíproco', () => {
  test.each([
    [100, 125, 83.33],
    [40, 50, 33.33],     // 40 min: entregar en 50 es cumplir el 80% (40/50)
    [6, 7.5, 5],
    [3, 3.75, 2.5],
  ])('meta %p -> mínimo %p, supera %p', (meta, minimo, supera) => {
    expect(calcularUmbrales(meta, 'indirecta')).toEqual({ minimo, supera });
  });
  test('el mismo porcentaje = el mismo cumplimiento (meta / umbral)', () => {
    const { minimo, supera } = calcularUmbrales(40, 'indirecta');
    expect(40 / minimo).toBeCloseTo(0.8, 6);
    expect(40 / supera).toBeCloseTo(1.2, 3);
  });
});

describe('sin cálculo automático: el evaluador los define (O2)', () => {
  test.each([[0], [-10], [-0.01], [0.004]])('meta %p (0 o negativa tras normalizar) -> manual', (meta) => {
    for (const s of ['directa', 'indirecta']) expect(calcularUmbrales(meta, s).manual).toBe('meta_no_positiva');
  });
  test('colapso por redondeo: con meta 0,01 el mínimo o el supera coinciden con ella', () => {
    expect(calcularUmbrales(0.01, 'directa').manual).toBe('colapso_redondeo');     // 0,008 -> 0,01
    expect(calcularUmbrales(0.01, 'indirecta').manual).toBe('colapso_redondeo');   // 0,0083 -> 0,01
    expect(calcularUmbrales(0.02, 'directa').manual).toBe('colapso_redondeo');     // 0,016 -> 0,02 = meta
    // En cuanto el redondeo deja hueco, sí se calcula: 0,032 -> 0,03 y 0,048 -> 0,05.
    expect(calcularUmbrales(0.04, 'directa')).toEqual({ minimo: 0.03, supera: 0.05 });
  });
  test('desbordamiento: un umbral que no cabe en NUMERIC(12,2)', () => {
    expect(calcularUmbrales(9000000000, 'directa').manual).toBe('fuera_de_rango');       // supera 10 800 000 000
    expect(calcularUmbrales(9000000000, 'indirecta').manual).toBe('fuera_de_rango');     // mínimo 11 250 000 000
    expect(calcularUmbrales(8000000000, 'directa')).toEqual({ minimo: 6400000000, supera: 9600000000 });
  });
  test('meta vacía (borrador): umbrales vacíos, no manual', () => {
    expect(calcularUmbrales(null, 'directa')).toEqual({ minimo: null, supera: null });
    expect(calcularUmbrales(undefined, 'indirecta')).toEqual({ minimo: null, supera: null });
  });
  test('cada «manual» trae un mensaje para el evaluador', () => {
    expect(calcularUmbrales(0, 'directa').mensaje).toMatch(/define el mínimo y el supera a mano/);
  });
});

describe('entradas inválidas', () => {
  test.each([[NaN], [Infinity], ['100'], [true]])('meta %p lanza', (meta) => {
    expect(() => calcularUmbrales(meta, 'directa')).toThrow(/finito/);
  });
  test.each([[{ pctMinimo: 0 }], [{ pctMinimo: 100 }], [{ pctSupera: 100 }], [{ pctSupera: 501 }], [{ pctMinimo: NaN }]])(
    'porcentajes %p lanzan', (pcts) => {
      expect(() => calcularUmbrales(100, 'directa', pcts)).toThrow(/Porcentajes/);
    });
});

describe('redondeo: un solo paso, mitades alejándose de cero, como el lote 1', () => {
  test('meta con más de 2 decimales se normaliza antes (19,999 -> 20)', () => {
    expect(calcularUmbrales(19.999, 'directa')).toEqual({ minimo: 16, supera: 24 });
  });
  test('mitad exacta en centésimas: 0,125 -> 0,13 (sin error de coma flotante)', () => {
    // meta 0,25 × 50% = 0,125 -> 0,13
    expect(calcularUmbrales(0.25, 'directa', { pctMinimo: 50, pctSupera: 150 })).toEqual({ minimo: 0.13, supera: 0.38 });
  });
});

describe('propiedad: lo automático SIEMPRE cumple las invariantes del lote 1', () => {
  // Generador determinista (mulberry32): mismas 2000 combinaciones en cada corrida.
  let a = 20261031;
  const azar = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  test('2000 metas y porcentajes válidos: orden estricto y finitos, o manual', () => {
    for (let i = 0; i < 2000; i += 1) {
      const meta = validacion.decimal((azar() - 0.1) * 10 ** Math.floor(azar() * 11), 2);
      const pcts = { pctMinimo: validacion.decimal(1 + azar() * 98, 2), pctSupera: validacion.decimal(100.01 + azar() * 399.99, 2) };
      for (const sentido of ['directa', 'indirecta']) {
        const r = calcularUmbrales(meta, sentido, pcts);
        if (r.manual) continue;
        const o = { objetivo: 'x', sentido, cumplimiento_minimo: r.minimo, cumplimiento_meta: meta,
          cumplimiento_supera: r.supera, peso_objetivo: 100 };
        // La validación REAL del lote 1 lo acepta (orden estricto, rango, finitos).
        expect(() => validacion.objetivo(o)).not.toThrow();
        expect(validacion.decimal(r.minimo, 2)).toBe(r.minimo);   // ya con 2 decimales
        expect(validacion.decimal(r.supera, 2)).toBe(r.supera);
      }
    }
  });
});

describe('modoUmbrales: los existentes no se recalculan sin pedirlo', () => {
  test('respeta el modo guardado', () => {
    expect(modoUmbrales({ umbrales_modo: 'manual', cumplimiento_meta: 100 }, {})).toBe('manual');
    expect(modoUmbrales({ umbrales_modo: 'auto', cumplimiento_meta: 100 }, {})).toBe('auto');
  });
  test('sin modo: sin umbrales -> auto; los calculados -> auto; otros (los de siempre) -> manual', () => {
    expect(modoUmbrales({ cumplimiento_meta: 100 }, {})).toBe('auto');
    expect(modoUmbrales({ cumplimiento_minimo: '80.00', cumplimiento_meta: '100.00', cumplimiento_supera: '120.00', sentido: 'directa' }, {})).toBe('auto');
    expect(modoUmbrales({ cumplimiento_minimo: 85, cumplimiento_meta: 95, cumplimiento_supera: 100, sentido: 'directa' }, {})).toBe('manual');
    expect(modoUmbrales({ cumplimiento_minimo: 1, cumplimiento_meta: 0, cumplimiento_supera: -1, sentido: 'indirecta' }, {})).toBe('manual');
  });
});

describe('paridad con el espejo del frontend', () => {
  const casos = [[100, 'directa'], [40, 'indirecta'], [0, 'directa'], [-5, 'indirecta'], [0.01, 'directa'],
    [9000000000, 'directa'], [19.999, 'indirecta'], [null, 'directa'], [0.25, 'directa']];
  test.each(casos)('calcularUmbrales(%p, %p) igual en backend y frontend', (meta, sentido) => {
    for (const pcts of [{}, { pctMinimo: 50, pctSupera: 150 }, { pctMinimo: 90.5, pctSupera: 333.33 }]) {
      expect(JSON.stringify(espejo.calcularUmbrales(meta, sentido, pcts))).toBe(JSON.stringify(calcularUmbrales(meta, sentido, pcts)));
    }
  });
  test('modoUmbrales igual en backend y frontend', () => {
    const o = { cumplimiento_minimo: '32.00', cumplimiento_meta: '40.00', cumplimiento_supera: '48.00', sentido: 'directa' };
    expect(espejo.modoUmbrales(o, {})).toBe(modoUmbrales(o, {}));
  });
});
