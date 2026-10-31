jest.mock('../src/config/db');
const { motivoNoEvaluable, esEvaluable } = require('../src/utils/evaluabilidad.util');
const { interpretarFila, mapearCabecera } = require('../src/utils/cargaColaboradores.util');
const { adaptarFuente } = require('../src/services/sincronizacion.service');
const svc = require('../src/services/asignaciones.service');
const db = require('../src/config/db');

const evaluable = { formato_codigo: 'TEST', formato_activo: true, correo_evaluador: 'gerente@example.com', evaluador_valido: true };
test.each([{}, evaluable])('la exclusión explícita precede a cualquier asignación: %j', datos => {
  expect(motivoNoEvaluable({ ...datos, no_sujeto_evaluacion: true })).toBe('no_sujeto_evaluacion');
  expect(esEvaluable({ ...datos, no_sujeto_evaluacion: true })).toBe(false);
});
test('desmarcar restablece las reglas ordinarias', () => {
  expect(esEvaluable({ ...evaluable, no_sujeto_evaluacion: false })).toBe(true);
  expect(motivoNoEvaluable({ no_sujeto_evaluacion: false })).toBe('sin_formato');
});
test.each([true, false])('la fuente no puede escribir la marca %s', valor => {
  const crudo = adaptarFuente({ cedula: '0912345600', no_sujeto_evaluacion: valor });
  expect(interpretarFila(crudo).errores).toEqual(expect.arrayContaining([
    expect.objectContaining({ columna: 'no_sujeto_evaluacion' }),
  ]));
});
test('el CSV rechaza una columna de exclusión administrativa', () => {
  expect(mapearCabecera(['cedula', 'no_sujeto_evaluacion']).errores.join(' ')).toContain('columnas desconocidas');
});
test.each([
  { no_sujeto_evaluacion: 'true', motivo: 'Motivo suficientemente largo' },
  { no_sujeto_evaluacion: true, motivo: 'corto' },
  { no_sujeto_evaluacion: true, motivo: 'Motivo suficientemente largo', rol: 'administrador' },
])('marca inválida rechazada antes de abrir transacción: %j', async datos => {
  db.tx.mockClear();
  await expect(svc.marcarNoSujeto('persona', datos, 'admin@example.com')).rejects.toMatchObject({ status: 400 });
  expect(db.tx).not.toHaveBeenCalled();
});
test.each([
  { formato_codigo: 'TEST' },
  { formato_codigo: 5, correo_evaluador: null },
  { formato_codigo: null, correo_evaluador: null, no_sujeto_evaluacion: true },
])('guardado conjunto exige contrato explícito: %j', async datos => {
  db.tx.mockClear();
  await expect(svc.guardar('persona', datos, 'admin@example.com')).rejects.toMatchObject({ status: 400 });
  expect(db.tx).not.toHaveBeenCalled();
});

// Revisión 2026-10-30 (IS-R01): comparar sin normalizar dejaba en bitácora un
// cambio de formato o de evaluador que no había ocurrido.
describe('guardado conjunto: un valor igual no escribe ni audita', () => {
  const escrituras = (sentencias) => sentencias.filter(s => /INSERT INTO bitacora|UPDATE colaboradores/.test(s));
  const conFila = (actual) => {
    const sentencias = [];
    db.tx.mockImplementation(async fn => fn({ query: async (sql) => {
      sentencias.push(sql);
      return { rows: /FROM colaboradores WHERE cedula ?= ?\$1 FOR UPDATE/.test(sql) ? [actual] : [] };
    } }));
    return sentencias;
  };
  afterEach(() => db.tx.mockReset());

  test('formato con espacios y correo con otras mayúsculas: sin cambios', async () => {
    const sentencias = conFila({ cedula: 'p', rol: null, formato_codigo: 'TEST', correo_evaluador: 'Evaluador@Example.com' });
    await svc.guardar('p', { formato_codigo: ' TEST ', correo_evaluador: 'evaluador@example.com' }, 'admin@example.com');
    expect(escrituras(sentencias)).toEqual([]);
  });

  test('sin formato ni evaluador antes y después: sin cambios', async () => {
    const sentencias = conFila({ cedula: 'p', rol: null, formato_codigo: null, correo_evaluador: null });
    await svc.guardar('p', { formato_codigo: null, correo_evaluador: null }, 'admin@example.com');
    expect(escrituras(sentencias)).toEqual([]);
  });

  test('quitar el evaluador sí pasa por el núcleo y audita', async () => {
    const sentencias = conFila({ cedula: 'p', rol: null, formato_codigo: 'TEST', correo_evaluador: 'evaluador@example.com' });
    await svc.guardar('p', { formato_codigo: 'TEST', correo_evaluador: null }, 'admin@example.com');
    expect(escrituras(sentencias)).toHaveLength(2); // UPDATE de aplicarEvaluador + su bitácora
  });
});

// IS-R02: marcado y activación se serializan con la MISMA clave. Una sola
// definición en colaboradores.repo.js; ningún otro archivo la escribe.
test('el bloqueo consultivo de sujetos tiene una única definición', () => {
  const fs = require('fs');
  const path = require('path');
  const archivos = [];
  const recorrer = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach(e =>
    e.isDirectory() ? recorrer(path.join(dir, e.name)) : e.name.endsWith('.js') && archivos.push(path.join(dir, e.name)));
  recorrer(path.join(__dirname, '../src'));
  const conClave = archivos.filter(a => fs.readFileSync(a, 'utf8').includes('173026'));
  expect(conClave.map(a => path.basename(a))).toEqual(['colaboradores.repo.js']);
  const fuente = (n) => fs.readFileSync(path.join(__dirname, '../src/services', n), 'utf8');
  expect(fuente('periodos.service.js')).toContain('await bloquearSujetos(client)');
  expect(fuente('asignaciones.service.js')).toContain('await repo.bloquearSujetos(client)');
});
