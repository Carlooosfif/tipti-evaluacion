// RF-08: exportación del consolidado analítico a Excel.
jest.mock('../src/config/db', () => ({ query: jest.fn() }));
jest.mock('../src/repositories/empresa.repo', () => ({ obtener: jest.fn().mockResolvedValue({ color_primario: '#123456' }) }));
const { PassThrough } = require('stream');
const ExcelJS = require('exceljs');
const db = require('../src/config/db');
const svc = require('../src/services/reportes.service');

function respuesta() {
  const res = new PassThrough(); const trozos = []; res.headers = {};
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.on('data', (c) => trozos.push(c));
  res.terminado = new Promise((ok) => res.on('finish', () => ok(Buffer.concat(trozos))));
  return res;
}

test('una fila por clasificación vigente, con tendencia corregida y cursos aprobados', async () => {
  db.query.mockResolvedValueOnce({ rows: [
    { nombre_completo: 'Ana Pérez', cedula: '0912345678', area: 'Ops', nivel: 'OPERATIVO', cargo: 'Shopper',
      tendencia: 'estable', corregida: true, probabilidad: '0.873', atencion: 'monitoreo',
      razon_atencion: 'tendencia declive, z=-1.10', hasta_periodo: '2026-Q1',
      generado_en: '2026-11-30T15:00:00Z', cursos: 'Curso A; Curso B' },
  ] });
  const res = respuesta();
  await svc.analiticaXLSX(res);
  const sql = db.query.mock.calls[0][0];
  expect(sql).toMatch(/WHERE ct\.vigente AND c\.activo_app/);
  expect(sql).toMatch(/COALESCE\(ct\.etiqueta_corregida::text, ct\.etiqueta_modelo::text\)/);
  expect(sql).toMatch(/FROM ia_plan p/);
  expect(res.headers['Content-Disposition']).toMatch(/^attachment; filename="analitica_\d{4}-\d{2}-\d{2}\.xlsx"$/);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await res.terminado);
  const ws = wb.getWorksheet('Analítica');
  const fila = ws.getRow(2);
  expect(fila.getCell(2).value).toBe('0912345678');           // la cédula conserva su 0 inicial
  expect(fila.getCell(6).value).toBe('estable');
  expect(fila.getCell(7).value).toBe('Sí');
  expect(fila.getCell(9).value).toBe('monitoreo');
  expect(fila.getCell(12).value).toBe('Curso A; Curso B');
});

test('la ruta exige el permiso de exportar reportes', () => {
  const rutas = require('fs').readFileSync(require('path').join(__dirname, '../src/routes/index.js'), 'utf8');
  expect(rutas).toContain("router.get('/reportes/analitica', ...permitir('reportes.exportar'), reportes.analitica);");
});
