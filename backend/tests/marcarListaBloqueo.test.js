// Revisión Codex 2026-11-30, C-01: mientras se marca lista los campos quedan
// bloqueados y no se cierra si algo quedó por enviar tras el vaciado.
const fs = require('fs');
const path = require('path');
const fuente = fs.readFileSync(path.join(__dirname, '../../frontend/src/pages/FormularioEvaluacion.jsx'), 'utf8');

test('los campos dependen de camposEditables, que excluye el marcado en curso', () => {
  expect(fuente).toMatch(/const camposEditables = editable && !marcando;/);
  expect(fuente).toMatch(/const resultadosEditables = camposEditables && /);
  expect(fuente).not.toMatch(/disabled=\{!editable\}/);
});

test('marcarLista vacía, comprueba que no quede nada pendiente y recién entonces cierra', () => {
  const cuerpo = fuente.slice(fuente.indexOf('const marcarLista'), fuente.indexOf('const reintentarRescate'));
  const vaciar = cuerpo.indexOf('vaciar()');
  const pendiente = cuerpo.indexOf('pendiente()');
  const post = cuerpo.indexOf('/marcar-lista');
  expect(vaciar).toBeGreaterThan(-1);
  expect(pendiente).toBeGreaterThan(vaciar);
  expect(post).toBeGreaterThan(pendiente);
});
