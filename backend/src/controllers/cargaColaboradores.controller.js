const express = require('express');
const svc = require('../services/cargaColaboradores.service');
const { AppError } = require('../middleware/error');

// El archivo llega TAL CUAL (bytes, Content-Type text/csv): la codificación la
// decide utils/csv.util.js, no el navegador ni Express. Solo en estas rutas;
// el resto del API sigue con express.json.
const cuerpoCsv = [
  express.raw({ type: ['text/csv', 'application/vnd.ms-excel', 'application/octet-stream'],
                limit: svc.limites.bytes }),
  (err, _req, _res, next) => next(err?.type === 'entity.too.large'
    ? new AppError(413, `El archivo supera el límite de ${svc.limites.bytes / 1024 / 1024} MB`)
    : err),
];

function archivoDe(req) {
  if (!Buffer.isBuffer(req.body) || !req.body.length) {
    throw new AppError(400, 'Envía el archivo CSV en el cuerpo de la petición (Content-Type: text/csv)');
  }
  return req.body;
}

function nombreDe(req) {
  const crudo = req.get('X-Nombre-Archivo');
  if (!crudo) return null;
  try { return decodeURIComponent(crudo); } catch { return crudo; }
}

module.exports = {
  cuerpoCsv,
  archivoDe,
  nombreDe,
  plantilla: (_req, res) => {
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="plantilla-colaboradores.csv"');
    res.send(svc.plantilla());
  },
  vistaPrevia: async (req, res, next) => {
    try { res.json(await svc.vistaPrevia(archivoDe(req), nombreDe(req))); } catch (e) { next(e); }
  },
  confirmar: async (req, res, next) => {
    try {
      res.json(await svc.confirmar(archivoDe(req), nombreDe(req), req.query.huella, req.user.correo));
    } catch (e) { next(e); }
  },
};
