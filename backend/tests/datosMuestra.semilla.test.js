// ============================================================================
// Generador de muestra determinista con DATOS_MUESTRA_SEMILLA (solo la pila de
// la e2e). Se captura la lista de correos generados en la comprobación previa
// de huérfanos (HC-02), que se hace antes de escribir nada; la base simulada
// responde que hay uno ocupado para que el generador se detenga ahí (409).
// ============================================================================
jest.mock('../src/config/db');

function correosGenerados(semilla) {
  let svc;
  let db;
  const antes = process.env.DATOS_MUESTRA_SEMILLA;
  if (semilla === undefined) delete process.env.DATOS_MUESTRA_SEMILLA;
  else process.env.DATOS_MUESTRA_SEMILLA = semilla;
  jest.isolateModules(() => {
    db = require('../src/config/db');
    svc = require('../src/services/datosMuestra.service');
  });
  if (antes === undefined) delete process.env.DATOS_MUESTRA_SEMILLA;
  else process.env.DATOS_MUESTRA_SEMILLA = antes;
  let capturados = null;
  db.query = jest.fn(async (sql, p) => {
    if (/SELECT 1 FROM formatos WHERE codigo = 'ED-1A2'/.test(sql)) return { rows: [] };
    if (/SELECT DISTINCT lower\(c\.correo_evaluador\)/.test(sql)) {
      capturados = p[0];
      return { rows: [{ correo: p[0][0] }] };
    }
    throw new Error(`SQL no esperado: ${sql}`);
  });
  return svc.generar('e2e@x').then(() => { throw new Error('debía detenerse'); }, (e) => {
    expect(e.status).toBe(409);
    return capturados;
  });
}

test('con la misma semilla, los mismos 292 colaboradores en cada corrida', async () => {
  const a = await correosGenerados('20261030');
  const b = await correosGenerados('20261030');
  expect(a).toHaveLength(292);
  expect(b).toEqual(a);
});

test('otra semilla, otros datos; sin semilla, azar (Math.random)', async () => {
  const a = await correosGenerados('20261030');
  expect(await correosGenerados('7')).not.toEqual(a);
  const espia = jest.spyOn(Math, 'random');
  await correosGenerados(undefined);
  expect(espia).toHaveBeenCalled();
  espia.mockRestore();
});
