// Plantillas de objetivos por cargo y nivel (2026-12-02): validación y copia a
// las evaluaciones nuevas. La base se simula; los CHECK los cubre schema.sql.
jest.mock('../src/config/db', () => ({ query: jest.fn(), tx: jest.fn() }));
jest.mock('../src/repositories/empresa.repo', () => ({ obtener: jest.fn(async () => ({ pct_minimo_meta: '80', pct_supera_meta: '120' })) }));
const db = require('../src/config/db');
const servicio = require('../src/services/plantillasObjetivos.service');
const { permitidos } = (() => { const { PERMISOS } = require('../src/config/permisos'); return { permitidos: PERMISOS['plantillas_objetivos.gestionar'].roles }; })();

const PCTS = { pctMinimo: 80, pctSupera: 120 };
const O = (extra = {}) => ({ objetivo: 'Pedidos entregados a tiempo', sentido: 'directa', cumplimiento_meta: 95, peso_objetivo: 100, ...extra });
const falla = (fn) => { try { fn(); } catch (e) { return e; } return null; };

test('solo el administrador gestiona plantillas', () => {
  expect(permitidos).toEqual(['administrador']);
});

test('valida cargo, nivel, meta obligatoria y pesos que suman 100', () => {
  expect(falla(() => servicio.validarPlantilla({ cargo: ' ', nivel: 'N1', objetivos: [O()] }, PCTS)).status).toBe(400);
  expect(falla(() => servicio.validarPlantilla({ cargo: 'Shopper', nivel: 'N1', objetivos: [] }, PCTS)).status).toBe(400);
  expect(falla(() => servicio.validarPlantilla({ cargo: 'Shopper', nivel: 'N1', objetivos: [O({ cumplimiento_meta: null })] }, PCTS)).message).toMatch(/meta es obligatoria/);
  expect(falla(() => servicio.validarPlantilla({ cargo: 'Shopper', nivel: 'N1', objetivos: [O({ peso_objetivo: 60 })] }, PCTS)).message).toMatch(/sumar exactamente 100/);
  // Meta 0 en automático no admite cálculo de umbrales: se pide manual.
  expect(falla(() => servicio.validarPlantilla({ cargo: 'Shopper', nivel: 'N1', objetivos: [O({ cumplimiento_meta: 0 })] }, PCTS)).status).toBe(400);
  const ok = servicio.validarPlantilla({ cargo: ' Shopper ', nivel: 'N1', area: '', objetivos: [O({ peso_objetivo: 60 }), O({ objetivo: 'Quejas', sentido: 'indirecta', cumplimiento_meta: 2, peso_objetivo: 40 })] }, PCTS);
  expect(ok).toMatchObject({ cargo: 'Shopper', nivel: 'N1', area: null });
  expect(ok.objetivos.map((o) => o.umbrales_modo)).toEqual(['auto', 'auto']);
});

test('copia la plantilla a cada evaluación nueva con los umbrales de la evaluación y la marca', async () => {
  const sentencias = [];
  const client = { query: jest.fn(async (q, p) => {
    sentencias.push({ q, p });
    if (/FROM evaluaciones e\s+JOIN LATERAL/.test(q)) return { rows: [{ evaluacion_id: 11, pct_minimo_meta: '90', pct_supera_meta: '110', plantilla_id: 3 }] };
    if (/FROM plantilla_objetivos_items/.test(q)) return { rows: [{ plantilla_id: 3, orden: 1, objetivo: 'Pedidos', palanca: null, unidad: '%',
      sentido: 'directa', cumplimiento_minimo: null, cumplimiento_meta: '100.00', cumplimiento_supera: null, peso_objetivo: '100.00', umbrales_modo: 'auto' }] };
    return { rows: [] };
  }) };
  const r = await servicio.aplicarAEvaluaciones(client, [11, 12]);
  expect([...r.cubiertas]).toEqual([11]);              // la 12 no tiene plantilla: sigue con su precarga
  const ins = sentencias.find((s) => /INSERT INTO detalle_objetivos/.test(s.q));
  expect(ins.p.slice(0, 3)).toEqual([11, 1, 'Pedidos']);
  expect(ins.p.slice(6, 9)).toEqual([90, '100.00', 110]);   // 90 % y 110 % de la evaluación
  expect(sentencias.find((s) => /SET plantilla_objetivos_id/.test(s.q)).p).toEqual([11, 3]);
  // La búsqueda prefiere la plantilla del área sobre la general.
  expect(sentencias[0].q).toMatch(/ORDER BY \(p\.area IS NULL\)/);
});

test('sin evaluaciones nuevas no consulta la base', async () => {
  const client = { query: jest.fn() };
  expect((await servicio.aplicarAEvaluaciones(client, [])).cubiertas.size).toBe(0);
  expect(client.query).not.toHaveBeenCalled();
  expect(db.query).not.toHaveBeenCalled();
});
