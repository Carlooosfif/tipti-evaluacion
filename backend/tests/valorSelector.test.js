// ============================================================================
// frontend/src/puntajes.js::valorSelector — el valor que recibe un <select> de
// puntaje (bug 2026-10-30-bug-competencias). Se carga el módulo REAL del
// frontend (ES module) en un contexto aislado, como lote1.frontend.test.js.
// ============================================================================
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const RAIZ = path.join(__dirname, '..', '..');
const fuente = fs.readFileSync(path.join(RAIZ, 'frontend/src/puntajes.js'), 'utf8')
  .replace(/export function /g, 'function ')
  .concat('\nglobalThis.valorSelector = valorSelector; globalThis.opcionesPuntaje = opcionesPuntaje;');
const contexto = vm.createContext({});
vm.runInContext(fuente, contexto);
const { valorSelector, opcionesPuntaje } = contexto;

test.each([
  ['4.0', '4'],     // lo que devuelve la API (NUMERIC(3,1) como texto): el caso del bug
  [4, '4'],         // lo que guarda el estado local al elegir
  ['4', '4'],
  [null, ''],       // sin calificar: «—»
  ['5.0', '5'],
  ['1.0', '1'],
  [undefined, ''],
  ['', ''],
  ['abc', ''],
])('valorSelector(%p) -> %p', (entrada, esperado) => {
  expect(valorSelector(entrada)).toBe(esperado);
});

test('cada puntaje guardado de 1 a 5, tal como llega de la API, coincide con una opción del selector', () => {
  const opciones = [1, 2, 3, 4, 5].map(String);   // <option value={n}> de FormularioEvaluacion.jsx
  for (const n of [1, 2, 3, 4, 5]) expect(opciones).toContain(valorSelector(`${n}.0`));
});

test('el selector de competencias del formulario usa valorSelector, no el valor crudo', () => {
  const pagina = fs.readFileSync(path.join(RAIZ, 'frontend/src/pages/FormularioEvaluacion.jsx'), 'utf8');
  expect(pagina).toMatch(/import \{ valorSelector, opcionesPuntaje \} from '\.\.\/puntajes\.js'/);
  expect(pagina).toMatch(/opcionesPuntaje\(it\.puntaje\)\.map/);
  expect(pagina).toMatch(/value=\{valorSelector\(it\.puntaje\)\}/);
  expect(pagina).not.toMatch(/value=\{it\.puntaje \?\? ''\}/);
});

test('BC-01: un puntaje decimal válido (3.5) tiene su opción, en su lugar y sin redondear', () => {
  for (const p of ['3.5', 3.5]) {
    expect(valorSelector(p)).toBe('3.5');
    expect(opcionesPuntaje(p)).toEqual(['1', '2', '3', '3.5', '4', '5']);
    expect(opcionesPuntaje(p)).toContain(valorSelector(p));   // el selector lo muestra seleccionado
  }
  // Los enteros y el vacío no añaden nada.
  for (const p of ['4.0', 4, null, '']) expect(opcionesPuntaje(p)).toEqual(['1', '2', '3', '4', '5']);
  // Reenviar el valor mostrado conserva el dato (el formulario hace Number()).
  expect(Number(valorSelector('3.5'))).toBe(3.5);
});
