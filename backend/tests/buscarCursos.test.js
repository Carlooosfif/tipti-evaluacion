// Búsqueda de cursos en internet (2026-12-02): el backend valida el pedido y lo
// reenvía a la analítica; nada se escribe aquí.
const ctrl = require('../src/controllers/analitica.controller');

const llamarCon = async (body) => {
  let cuerpo, error;
  await ctrl.buscarCursos({ body }, { json: (b) => { cuerpo = b; } }, (e) => { error = e; });
  return { cuerpo, error };
};

beforeEach(() => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ competencias: ['Liderazgo'], candidatos: [], avisos: [] }) });
});

test('sin competencias, la analítica usa las brechas del último análisis', async () => {
  const { cuerpo, error } = await llamarCon({});
  expect(error).toBeUndefined();
  expect(cuerpo.competencias).toEqual(['Liderazgo']);
  const [url, opciones] = global.fetch.mock.calls[0];
  expect(url).toMatch(/\/cursos\/buscar$/);
  expect(JSON.parse(opciones.body)).toEqual({ competencias: [] });
});

test.each([[{ competencias: 'x' }], [{ competencias: [''] }], [{ competencias: Array(11).fill('a') }], [{ competencias: ['a'.repeat(121)] }]])(
  'pedido inválido %j: 400 sin llamar a la analítica', async (body) => {
    const { error } = await llamarCon(body);
    expect(error.status).toBe(400);
    expect(global.fetch).not.toHaveBeenCalled();
  });
