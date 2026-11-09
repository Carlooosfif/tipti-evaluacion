const svc = require('../services/cargaHistorial.service');
// El archivo llega en bruto, igual que en la carga de personal: mismo cuerpo,
// mismo límite y mismos lectores (cargaColaboradores.controller.js).
const { cuerpoCsv, archivoDe, nombreDe } = require('./cargaColaboradores.controller');

const adjuntoCsv = (res, nombre, contenido) => {
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${nombre}"`);
  res.send(contenido);
};

module.exports = {
  cuerpoCsv,
  plantilla: (_req, res) => adjuntoCsv(res, 'plantilla-historial.csv', svc.plantilla()),
  demo: (_req, res, next) => {
    try { adjuntoCsv(res, 'demo-historial.csv', svc.demo()); } catch (e) { next(e); }
  },
  vistaPrevia: async (req, res, next) => {
    try { res.json(await svc.vistaPrevia(archivoDe(req), nombreDe(req))); } catch (e) { next(e); }
  },
  confirmar: async (req, res, next) => {
    try {
      res.json(await svc.confirmar(archivoDe(req), nombreDe(req), req.query.huella, req.user.correo));
    } catch (e) { next(e); }
  },
  lotes: async (_req, res, next) => {
    try { res.json(await svc.listarLotes()); } catch (e) { next(e); }
  },
  eliminarLote: async (req, res, next) => {
    try { res.json(await svc.eliminarLote(req.params.id, req.body?.motivo, req.user.correo)); } catch (e) { next(e); }
  },
};
