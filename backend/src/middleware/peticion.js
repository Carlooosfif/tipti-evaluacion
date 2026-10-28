// ============================================================================
// middleware/peticion.js — Id de cada petición, para correlacionar sin datos
// ----------------------------------------------------------------------------
// El log de un error interno lleva este id en lugar del mensaje del error
// (middleware/error.js); el cliente lo recibe en la cabecera X-Request-Id y,
// en un 500, en `detalle.peticion`. Con eso, soporte encuentra la línea del
// log que corresponde a lo que vio el usuario sin que el log copie nada de la
// petición. Siempre se genera aquí: aceptar uno del cliente le dejaría
// escribir texto arbitrario en el log.
// ============================================================================
const crypto = require('crypto');

function asignarPeticion(req, res, next) {
  req.id = crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
}

module.exports = { asignarPeticion };
