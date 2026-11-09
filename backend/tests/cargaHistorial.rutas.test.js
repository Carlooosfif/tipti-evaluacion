// ============================================================================
// Historial importado a nivel HTTP (2026-11-09): las descargas son adjuntos CSV
// UTF-8, el archivo llega en bruto (mismo cuerpo que la carga de personal) y
// el motivo de borrar un lote viaja en el cuerpo JSON del DELETE. La
// autorización de estas rutas la cubren permisos.test.js, rbac.http y la e2e.
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/services/cargaHistorial.service', () => {
  const real = jest.requireActual('../src/services/cargaHistorial.service');
  return {
    limites: real.limites, plantilla: real.plantilla, demo: real.demo,
    vistaPrevia: jest.fn(async (buffer, nombre) => ({ bytes: buffer.length, nombre })),
    confirmar: jest.fn(async () => ({ lote_id: 1 })),
    listarLotes: jest.fn(async () => []),
    eliminarLote: jest.fn(async (id, motivo, usuario) => ({ id, motivo, usuario })),
  };
});

const express = require('express');
const request = require('supertest');
const svc = require('../src/services/cargaHistorial.service');
const ctrl = require('../src/controllers/cargaHistorial.controller');
const { errorHandler } = require('../src/middleware/error');
const { CLAVES_HISTORIAL } = require('../src/utils/cargaHistorial.util');

function app() {
  const a = express();
  a.use(express.json({ limit: '3mb' }));
  a.use((req, _res, next) => { req.user = { correo: 'admin.do@tipti.market' }; next(); });
  a.get('/plantilla', ctrl.plantilla);
  a.get('/demo', ctrl.demo);
  a.post('/vista-previa', ...ctrl.cuerpoCsv, ctrl.vistaPrevia);
  a.post('/confirmar', ...ctrl.cuerpoCsv, ctrl.confirmar);
  a.delete('/lotes/:id', ctrl.eliminarLote);
  a.use(errorHandler);
  return a;
}

test('la plantilla se descarga como adjunto CSV con SOLO los encabezados', async () => {
  const r = await request(app()).get('/plantilla');
  expect(r.status).toBe(200);
  expect(r.headers['content-type']).toMatch(/^text\/csv; charset=utf-8/);
  expect(r.headers['content-disposition']).toBe('attachment; filename="plantilla-historial.csv"');
  expect(r.text).toBe(`﻿${CLAVES_HISTORIAL.join(';')}\r\n`);
});

test('el CSV demo se descarga como adjunto', async () => {
  const r = await request(app()).get('/demo').buffer(true).parse((res, cb) => {
    const partes = []; res.on('data', (c) => partes.push(c)); res.on('end', () => cb(null, Buffer.concat(partes)));
  });
  expect(r.status).toBe(200);
  expect(r.headers['content-disposition']).toBe('attachment; filename="demo-historial.csv"');
  expect(r.body.equals(svc.demo())).toBe(true);
});

test('vista previa: el archivo llega en bruto con su nombre', async () => {
  const r = await request(app()).post('/vista-previa').set('Content-Type', 'text/csv')
    .set('X-Nombre-Archivo', encodeURIComponent('Histórico.csv')).send(Buffer.from('cedula\r\n'));
  expect(r.body).toEqual({ bytes: 8, nombre: 'Histórico.csv' });
});

test('confirmar sin archivo: 400', async () => {
  const r = await request(app()).post('/confirmar?huella=x').send({});
  expect(r.status).toBe(400);
  expect(svc.confirmar).not.toHaveBeenCalled();
});

test('borrar un lote: id de la ruta, motivo del cuerpo y el actor de la sesión', async () => {
  const r = await request(app()).delete('/lotes/7').send({ motivo: 'Archivo equivocado' });
  expect(r.body).toEqual({ id: '7', motivo: 'Archivo equivocado', usuario: 'admin.do@tipti.market' });
});
