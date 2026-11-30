// Mejora C: el backend pide al microservicio las metas sugeridas de una
// evaluación, con el mismo filtrado que verla.
jest.mock('../src/repositories/evaluaciones.repo', () => ({ porId: jest.fn(), detalles: jest.fn() }));
const repo = require('../src/repositories/evaluaciones.repo');
const ctrl = require('../src/controllers/analitica.controller');

const llamarCon = async (user, id = '7') => {
  const req = { params: { id }, user }; let cuerpo, error;
  await ctrl.sugerenciasMeta(req, { json: (b) => { cuerpo = b; } }, (e) => { error = e; });
  return { cuerpo, error };
};

beforeEach(() => {
  jest.clearAllMocks();
  repo.porId.mockResolvedValue({ id: 7, cedula: '0912345678', cedula_evaluador_actual: 'EV1' });
  repo.detalles.mockResolvedValue({ objetivos: [{ orden: 1, objetivo: 'Ventas', cumplimiento_meta: '100.00' }, { orden: 2, objetivo: '' }] });
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ sugerencias: [{ orden: 1, meta_sugerida: 107 }] }) });
});

test('el evaluador asignado recibe las sugerencias; se envían solo objetivos con nombre', async () => {
  const { cuerpo, error } = await llamarCon({ rol: 'evaluador', cedula: 'EV1' });
  expect(error).toBeUndefined();
  expect(cuerpo.sugerencias[0].meta_sugerida).toBe(107);
  const [url, opciones] = global.fetch.mock.calls[0];
  expect(url).toMatch(/\/sugerencia-meta$/);
  expect(JSON.parse(opciones.body)).toEqual({ cedula: '0912345678', objetivos: [{ orden: 1, objetivo: 'Ventas', meta: 100 }], evaluador: 'EV1' });
});

test('otro evaluador recibe 403 y no se consulta la analítica', async () => {
  const { error } = await llamarCon({ rol: 'evaluador', cedula: 'OTRO' });
  expect(error.status).toBe(403);
  expect(global.fetch).not.toHaveBeenCalled();
});

test('un id fuera de rango es 400 antes de tocar la base', async () => {
  const { error } = await llamarCon({ rol: 'administrador', cedula: 'A' }, '99999999999');
  expect(error.status).toBe(400);
  expect(repo.porId).not.toHaveBeenCalled();
});

test('R-09: el administrador pide el historial completo (evaluador null)', async () => {
  const { error } = await llamarCon({ rol: 'administrador', cedula: 'ADM' });
  expect(error).toBeUndefined();
  expect(JSON.parse(global.fetch.mock.calls[0][1].body).evaluador).toBeNull();
});
