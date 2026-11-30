// A05 + mejoras A y B: el backend recalcula la atención (al corregir una
// clasificación) con las MISMAS reglas y textos que el microservicio. El
// mismo archivo de casos lo comprueba analytics/tests/test_umbrales_cumplimiento.py.
const { atencion } = require('../src/utils/atencion.util');
const casos = require('./fixtures/atencion-paridad.json');

test.each(casos.map((c, i) => [i, c]))('caso %i igual que en Python', (_i, c) => {
  expect(atencion(c.etiqueta, c.f, c.pct)).toEqual({ atencion: c.atencion, razon: c.razon });
});
