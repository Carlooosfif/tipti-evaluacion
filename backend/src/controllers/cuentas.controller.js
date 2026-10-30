// Controlador común de gestión de cuentas. /usuarios y /administradores son el
// mismo controlador con distinta POLÍTICA (qué roles puede tocar cada uno, ver
// usuarios.service.js). Se pasa el usuario autenticado COMPLETO: las reglas
// necesitan su cédula (nadie se desactiva a sí mismo) y su correo (bitácora).
const validacion = require('../utils/evaluacionValidacion.util');
const svc = require('../services/usuarios.service');

module.exports = (politica) => ({
  listar: async (req, res, next) => {
    try {
      const { area, formato, rol, estado, q, limit, offset } = req.query;
      res.json(await svc.listar(politica, {
        area, formato, rol, estado, q,
        limit: Math.min(parseInt(limit || '200', 10), 300),
        offset: parseInt(offset || '0', 10),
      }));
    } catch (e) { next(e); }
  },
  crear: async (req, res, next) => {
    try { res.status(201).json(await svc.crear(politica, req.body, req.user)); }
    catch (e) { next(e); }
  },
  actualizar: async (req, res, next) => {
    try { res.json(await svc.actualizar(politica, req.params.cedula, req.body, req.user)); }
    catch (e) { next(e); }
  },
  cambiarEstado: async (req, res, next) => {
    try { res.json(await svc.cambiarEstado(politica, req.params.cedula, validacion.booleano(req.body?.activo), req.user)); }
    catch (e) { next(e); }
  },
});
