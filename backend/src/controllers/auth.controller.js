const crypto = require('crypto');
const authService = require('../services/auth.service');
const loginCorreo = require('../services/loginCorreo.service');

module.exports = {
  devLogin: async (req, res, next) => {
    try { res.json(await authService.devLogin(req.body.correo)); }
    catch (e) { next(e); }
  },

  // /auth/google, paso 1 de 3 (ver routes/index.js). Deja el resultado de la
  // verificación en la petición para que el limitador elija la clave (H2):
  //   * verificado -> req.identidadGoogle (cuenta por su `sub`);
  //   * 401        -> req.errorGoogle (cuenta por IP; se responde tras contar).
  // 400 y 503 se responden ya, sin contar: ni hubo intento de identificarse ni
  // es culpa del usuario que Google no responda.
  // El id de petición acompaña al rechazo en el log del servidor y en la
  // respuesta (`detalle.peticion`): soporte correlaciona por él sin que el log
  // tenga que guardar nada del token (H5).
  googleVerificar: async (req, _res, next) => {
    try {
      req.identidadGoogle = await authService.verificarIdentidadGoogle(req.body?.id_token,
        { peticion: crypto.randomUUID() });
    } catch (e) {
      if (e.status !== 401) return next(e);
      req.errorGoogle = e;
    }
    return next();
  },

  // Paso 3: tras pasar el limitador, el 401 pendiente se entrega o se autoriza.
  googleAutorizar: async (req, res, next) => {
    if (req.errorGoogle) return next(req.errorGoogle);
    try { return res.json(await authService.autorizarGoogle(req.identidadGoogle)); }
    catch (e) { return next(e); }
  },

  // Login por código de correo. 202: la respuesta sale antes de mirar la base
  // y es la misma exista o no la cuenta (services/loginCorreo.service.js).
  correoSolicitar: (req, res, next) => {
    try { res.status(202).json(loginCorreo.solicitar(req.body?.correo)); }
    catch (e) { next(e); }
  },
  correoVerificar: async (req, res, next) => {
    try { res.json(await loginCorreo.verificar(req.body?.correo, req.body?.codigo)); }
    catch (e) { next(e); }
  },

  // Lo que el frontend necesita para pintar la sesión (2026-12-12): el rol, el
  // correo y la cédula son los VIGENTES (requireAuth los relee de la base); sin
  // la generación ni las fechas del token.
  me: (req, res) => {
    const { correo, nombre, rol, cedula } = req.user;
    res.json({ usuario: { correo, nombre, rol, cedula } });
  },
};
