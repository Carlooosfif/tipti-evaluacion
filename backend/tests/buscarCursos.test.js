// Cursos sugeridos por persona (2026-12-09): el backend valida la cédula y pide
// a la analítica la búsqueda en Coursera y Udemy; nada se escribe aquí.
const ctrl = require('../src/controllers/analitica.controller');

const llamarCon = async (cedula) => {
  let cuerpo, error;
  await ctrl.cursosPersona({ params: { cedula } }, { json: (b) => { cuerpo = b; } }, (e) => { error = e; });
  return { cuerpo, error };
};

beforeEach(() => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ cedula: '0912345678', brechas: [], cursos: [], avisos: [] }) });
});

test('pide a la analítica los cursos de esa persona', async () => {
  const { cuerpo, error } = await llamarCon('0912345678');
  expect(error).toBeUndefined();
  expect(cuerpo.cedula).toBe('0912345678');
  const [url, opciones] = global.fetch.mock.calls[0];
  expect(url).toMatch(/\/cursos\/persona\/0912345678$/);
  expect(opciones.method).toBe('GET');
});

test.each(['', '../modelo', 'a'.repeat(16), '09 12'])('cédula inválida %j: 400 sin llamar a la analítica', async (cedula) => {
  const { error } = await llamarCon(cedula);
  expect(error.status).toBe(400);
  expect(global.fetch).not.toHaveBeenCalled();
});
