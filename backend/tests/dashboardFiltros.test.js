// RF-08: el tablero analítico filtra por área, nivel organizacional (cohorte),
// tendencia y atención. Se extrae el filtro real de Dashboard.jsx.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const pagina = fs.readFileSync(path.join(__dirname, '../../frontend/src/pages/Dashboard.jsx'), 'utf8');

test('existen los cuatro filtros con etiqueta accesible', () => {
  for (const etiqueta of ['Filtrar por área', 'Filtrar por nivel organizacional', 'Filtrar por tendencia', 'Filtrar por nivel de atención']) {
    expect(pagina).toContain(`aria-label="${etiqueta}"`);
  }
});

test('el filtro combina área, nivel y tendencia', () => {
  const inicio = pagina.indexOf('const visibles =');
  const fin = pagina.indexOf(';', pagina.indexOf('&& (!tendencia', inicio)) + 1;
  const codigo = pagina.slice(inicio, fin).replace('const visibles =', 'globalThis.visibles =');
  const filas = [
    { cedula: '1', area: 'Ops', nivel: 'OPERATIVO', etiqueta_vigente: 'declive' },
    { cedula: '2', area: 'Ops', nivel: 'ANALISTA', etiqueta_vigente: 'declive' },
    { cedula: '3', area: 'TI', nivel: 'OPERATIVO', etiqueta_vigente: 'estable' },
  ];
  const correr = (area, nivel, tendencia) => {
    const ctx = vm.createContext({ filas, area, nivel, tendencia });
    vm.runInContext(codigo, ctx);
    return ctx.visibles.map((f) => f.cedula);
  };
  expect(correr('', '', '')).toEqual(['1', '2', '3']);
  expect(correr('', 'OPERATIVO', '')).toEqual(['1', '3']);
  expect(correr('Ops', '', 'declive')).toEqual(['1', '2']);
  expect(correr('Ops', 'OPERATIVO', 'estable')).toEqual([]);
});
