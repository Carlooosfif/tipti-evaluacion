// KAN-103 (O6): el administrador edita en su panel los porcentajes con que se
// derivan mínimo y supera desde la meta. El backend ya los validaba
// (empresa.service::actualizarCiclo, ver objetivosSimples.test.js); aquí se
// comprueba que la pantalla usa el mismo endpoint y los mismos rangos.
const fs = require('fs');
const path = require('path');
const pagina = fs.readFileSync(path.join(__dirname, '../../frontend/src/pages/PanelAdmin.jsx'), 'utf8');

test('el panel ofrece los dos porcentajes con sus etiquetas', () => {
  expect(pagina).toContain('htmlFor="pct-minimo"');
  expect(pagina).toContain('htmlFor="pct-supera"');
  expect(pagina).toContain('Umbrales automáticos de los objetivos');
});

test('guarda por el endpoint del ciclo, protegido por ciclo.configurar', () => {
  const rutas = fs.readFileSync(path.join(__dirname, '../src/routes/index.js'), 'utf8');
  expect(rutas).toMatch(/router\.put\('\/config-empresa\/frecuencia', \.\.\.permitir\('ciclo\.configurar'\)/);
  const inicio = pagina.indexOf('const guardarUmbrales');
  const fin = pagina.indexOf('// Cerrar un período', inicio);
  const codigo = pagina.slice(inicio, fin);
  expect(codigo).toContain("api('/config-empresa/frecuencia', { method: 'PUT', body: { pct_minimo_meta: minimo, pct_supera_meta: supera } })");
});

test('la validación de la pantalla coincide con la del servidor y la base', () => {
  // Mismos rangos que los CHECK de config_empresa: 0 < mínimo < 100 y 100 < supera <= 500.
  expect(pagina).toContain('minimo > 0 && minimo < 100');
  expect(pagina).toContain('supera > 100 && supera <= 500');
  const servicio = fs.readFileSync(path.join(__dirname, '../src/services/empresa.service.js'), 'utf8');
  expect(servicio).toContain('(n) => n > 0 && n < 100');
  expect(servicio).toContain('(n) => n > 100 && n <= 500');
});
