// ============================================================================
// Formulario de evaluación: objetivos simplificados (fase A del plan
// docs/revisiones/2026-10-30-objetivos-simples-plan.md). Se ejecutan las
// funciones REALES de FormularioEvaluacion.jsx (las de nivel de módulo, sin
// JSX) con el espejo real frontend/src/umbrales.js, en un contexto aislado.
// ============================================================================
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const RAIZ = path.join(__dirname, '..', '..');
const leer = (r) => fs.readFileSync(path.join(RAIZ, r), 'utf8');
const sinModulo = (s) => s.replace(/^import .*$/gm, '').replace(/^export \{[^}]*\};?\s*$/gm, '');
const pagina = leer('frontend/src/pages/FormularioEvaluacion.jsx');
const inicio = pagina.indexOf('const porcentajesDe =');
const fin = pagina.indexOf('// ====', inicio);
const contexto = vm.createContext({});
vm.runInContext(`${sinModulo(leer('frontend/src/evaluacionValidacion.js'))}
${sinModulo(leer('frontend/src/umbrales.js'))}
${pagina.slice(inicio, fin)}
globalThis.f = { porcentajesDe, conModo, umbralesDe, aplicarUmbrales };`, contexto);
const { conModo, aplicarUmbrales, porcentajesDe } = contexto.f;
const EV = {};   // sin porcentajes guardados aún (fase B): 80 / 120

describe('aplicarUmbrales (lo que hace el formulario al cambiar meta o sentido)', () => {
  test('automático: mínimo y supera salen de la meta, en los dos sentidos', () => {
    expect(aplicarUmbrales({ umbrales_modo: 'auto', sentido: 'directa', cumplimiento_meta: 100 }, EV))
      .toMatchObject({ cumplimiento_minimo: 80, cumplimiento_supera: 120, umbrales_modo: 'auto' });
    expect(aplicarUmbrales({ umbrales_modo: 'auto', sentido: 'indirecta', cumplimiento_meta: 40 }, EV))
      .toMatchObject({ cumplimiento_minimo: 50, cumplimiento_supera: 33.33 });
  });
  test('manual: no toca lo que puso el evaluador', () => {
    const o = { umbrales_modo: 'manual', sentido: 'directa', cumplimiento_minimo: 85, cumplimiento_meta: 100, cumplimiento_supera: 130 };
    expect(aplicarUmbrales(o, EV)).toBe(o);
  });
  test('meta 0 o negativa en automático: pasa a manual con los campos vacíos (nunca un valor inventado)', () => {
    for (const meta of [0, -5]) {
      expect(aplicarUmbrales({ umbrales_modo: 'auto', sentido: 'indirecta', cumplimiento_meta: meta,
        cumplimiento_minimo: 1, cumplimiento_supera: 0.5 }, EV))
        .toMatchObject({ umbrales_modo: 'manual', cumplimiento_minimo: null, cumplimiento_supera: null });
    }
  });
  test('sin meta (borrador): automático con umbrales vacíos', () => {
    expect(aplicarUmbrales({ umbrales_modo: 'auto', sentido: 'directa', cumplimiento_meta: null }, EV))
      .toMatchObject({ umbrales_modo: 'auto', cumplimiento_minimo: null, cumplimiento_supera: null });
  });
  test('usa los porcentajes guardados en la evaluación cuando los tenga (fase B)', () => {
    expect(porcentajesDe({ pct_minimo_meta: '90.00', pct_supera_meta: '110.00' })).toEqual({ pctMinimo: 90, pctSupera: 110 });
    expect(aplicarUmbrales({ umbrales_modo: 'auto', sentido: 'directa', cumplimiento_meta: 100 },
      { pct_minimo_meta: '90.00', pct_supera_meta: '110.00' })).toMatchObject({ cumplimiento_minimo: 90, cumplimiento_supera: 110 });
  });
});

describe('conModo (al cargar): los objetivos existentes no se recalculan', () => {
  test('umbrales propios -> manual; calculados o vacíos -> automático', () => {
    const [propio, calculado, vacio] = conModo([
      { sentido: 'directa', cumplimiento_minimo: '85.00', cumplimiento_meta: '95.00', cumplimiento_supera: '100.00' },
      { sentido: 'directa', cumplimiento_minimo: '80.00', cumplimiento_meta: '100.00', cumplimiento_supera: '120.00' },
      { sentido: 'directa', cumplimiento_meta: null },
    ], EV);
    expect([propio.umbrales_modo, calculado.umbrales_modo, vacio.umbrales_modo]).toEqual(['manual', 'auto', 'auto']);
    // Y conserva sus valores tal cual.
    expect(propio.cumplimiento_minimo).toBe('85.00');
  });
});

describe('la pantalla', () => {
  test('cinco campos visibles; palanca, unidad y umbrales en «Más detalles»', () => {
    for (const texto of ['>Objetivo<', '¿Más o menos es mejor?', 'Más es mejor', 'Menos es mejor', '>Meta<',
      'Peso del objetivo (%)', 'Resultado alcanzado', '<summary>Más detalles</summary>', 'Palanca (opcional)',
      'Unidad (opcional)', 'Ajustar manualmente', 'Volver al cálculo automático']) {
      expect(pagina).toContain(texto);
    }
    // Palanca y unidad ya no están entre los campos visibles: van después de <details>.
    expect(pagina.indexOf('Palanca (opcional)')).toBeGreaterThan(pagina.indexOf('<summary>Más detalles</summary>'));
  });
  test('meta y sentido recalculan; los demás campos no', () => {
    expect(pagina).toMatch(/cumplimiento_meta: numeroDe\(e\) \}, true\)/);
    expect(pagina).toMatch(/\{ sentido: valor \}, true\)/);
    expect(pagina).toMatch(/\{ umbrales_modo: 'auto' \}, true\)/);
    expect(pagina).not.toMatch(/\{ peso_objetivo: [^}]*\}, true\)/);
  });
  test('OS-04: aviso de precarga cuando la evaluación la trae y se puede editar', () => {
    expect(pagina).toContain('Precargado desde tu evaluación anterior: revisa metas y pesos.');
    expect(pagina).toMatch(/ev\.objetivos_precargados && editable && ev\.objetivos\.length > 0/);
  });

  test('un objetivo nuevo nace en automático', () => {
    expect(pagina).toMatch(/sentido: 'directa', umbrales_modo: 'auto' \}/);
  });
});
