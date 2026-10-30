// ============================================================================
// Carga CSV a nivel HTTP (2026-10-29):
//   * el archivo llega en BRUTO (bytes): la codificación la decide csv.util,
//     no Express; más de 1 MB es 413 con mensaje, no un 500;
//   * «Generar datos de muestra» no existe en producción (la ruta ni se monta).
// Los middlewares del cuerpo se prueban montados tal cual en una app mínima:
// la autorización de estas rutas ya la cubren permisos.test.js y la e2e.
// ============================================================================
jest.mock('../src/services/cargaColaboradores.service', () => ({
  limites: { bytes: 1024 * 1024, filas: 5000 },
  vistaPrevia: jest.fn(async (buffer, nombre) => ({ bytes: buffer.length, primero: buffer[0], nombre })),
  confirmar: jest.fn(async () => ({ ok: true })),
  plantilla: () => '﻿cedula\r\n',
}));

const express = require('express');
const request = require('supertest');
const svc = require('../src/services/cargaColaboradores.service');
const ctrl = require('../src/controllers/cargaColaboradores.controller');
const { errorHandler } = require('../src/middleware/error');

function app() {
  const a = express();
  a.use(express.json({ limit: '3mb' }));        // como src/index.js: no debe interferir
  a.use((req, _res, next) => { req.user = { correo: 'admin.do@tipti.market' }; next(); });
  a.post('/vista-previa', ...ctrl.cuerpoCsv, ctrl.vistaPrevia);
  a.post('/confirmar', ...ctrl.cuerpoCsv, ctrl.confirmar);
  a.get('/plantilla', ctrl.plantilla);
  a.use(errorHandler);
  return a;
}

beforeEach(() => jest.clearAllMocks());

test('los bytes llegan intactos (Windows-1252 sin tocar) y el nombre del archivo, decodificado', async () => {
  const r = await request(app()).post('/vista-previa').set('Content-Type', 'text/csv')
    .set('X-Nombre-Archivo', encodeURIComponent('Nómina 2026.csv')).send(Buffer.from([0xe9, 0x3b, 0xf1]));
  expect(r.status).toBe(200);
  expect(r.body).toEqual({ bytes: 3, primero: 0xe9, nombre: 'Nómina 2026.csv' });
});

test('más de 1 MB: 413 con mensaje en español, sin llegar al servicio', async () => {
  const r = await request(app()).post('/vista-previa').set('Content-Type', 'text/csv')
    .send(Buffer.alloc(1024 * 1024 + 10, 0x41));
  expect(r.status).toBe(413);
  expect(r.body.error).toMatch(/supera el límite de 1 MB/);
  expect(svc.vistaPrevia).not.toHaveBeenCalled();
});

test.each([
  ['JSON', (req) => req.send({ archivo: 'x' })],
  ['sin cuerpo', (req) => req.set('Content-Type', 'text/csv')],
])('%s: 400 que dice cómo enviarlo', async (_n, preparar) => {
  const r = await preparar(request(app()).post('/vista-previa'));
  expect(r.status).toBe(400);
  expect(r.body.error).toMatch(/text\/csv/);
});

test('confirmar pasa la huella de la query y el usuario de la sesión', async () => {
  await request(app()).post(`/confirmar?huella=${'a'.repeat(64)}`).set('Content-Type', 'text/csv').send(Buffer.from('cedula\n12345'));
  expect(svc.confirmar).toHaveBeenCalledWith(expect.any(Buffer), null, 'a'.repeat(64), 'admin.do@tipti.market');
});

test('la plantilla se descarga como adjunto CSV UTF-8', async () => {
  const r = await request(app()).get('/plantilla');
  expect(r.headers['content-type']).toBe('text/csv; charset=utf-8');
  expect(r.headers['content-disposition']).toBe('attachment; filename="plantilla-colaboradores.csv"');
});

describe('datos de muestra según el entorno', () => {
  // En producción env.js se niega a cargar sin secretos reales (correcto):
  // aquí solo se cambia lo que decide el montaje, `esProduccion`.
  const rutasCon = (NODE_ENV, habilitados = false) => {
    let router;
    jest.isolateModules(() => {
      const real = jest.requireActual('../src/config/env');
      jest.doMock('../src/config/env', () => ({ ...real, NODE_ENV, esProduccion: NODE_ENV === 'production',
        DATOS_MUESTRA_HABILITADOS: habilitados }));
      router = require('../src/routes');
    });
    return router.stack.filter((c) => c.route).map((c) => `${Object.keys(c.route.methods)[0].toUpperCase()} ${c.route.path}`);
  };
  test('en producción /datos-muestra/generar NO existe (aunque se pida); la carga CSV sí', () => {
    const rutas = rutasCon('production', true);
    expect(rutas).not.toContain('POST /datos-muestra/generar');
    expect(rutas).toEqual(expect.arrayContaining(['GET /colaboradores/carga/plantilla',
      'POST /colaboradores/carga/vista-previa', 'POST /colaboradores/carga/confirmar']));
  });
  test('fuera de producción solo existe con DATOS_MUESTRA_HABILITADOS (la pila de la e2e)', () => {
    expect(rutasCon('development')).not.toContain('POST /datos-muestra/generar');
    expect(rutasCon('development', true)).toContain('POST /datos-muestra/generar');
  });
});
