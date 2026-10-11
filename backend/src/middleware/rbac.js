// ============================================================================
// middleware/rbac.js — Control de acceso por PERMISOS (RF-04)
// ----------------------------------------------------------------------------
// Las rutas no nombran roles: declaran el permiso que exigen,
//
//   router.put('/config-empresa', ...permitir('marca.editar'), handler)
//
// y config/permisos.js decide qué roles lo tienen. Así la matriz rol × capacidad
// vive en un único sitio y se puede leer, probar y documentar entera.
//
// Toda ruta del enrutador declara o un permiso o que es pública (publica()).
// Un test recorre el enrutador y falla si alguna no declara ninguna de las dos:
// una ruta nueva no puede quedar abierta por olvido.
//
// IMPORTANTE: esto autoriza el ACCESO al endpoint; el filtrado de FILAS (qué
// evaluaciones ve cada evaluador) se aplica en los repositorios — nunca en el
// frontend (RNF-01).
//
// `req.user.rol` llega ya resuelto CONTRA LA BASE por requireAuth (H4), no
// leído del token: por eso degradar un rol surte efecto en la petición
// siguiente en vez de esperar a que expire la sesión.
// ============================================================================
const { AppError } = require('./error');
const { requireAuth } = require('./auth');
const { definicion } = require('../config/permisos');

function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(new AppError(401, 'No autenticado'));
    if (!roles.includes(req.user.rol)) {
      return next(new AppError(403, 'No autorizado para esta operación', { rolActual: req.user.rol }));
    }
    return next();
  };
}

// Devuelve [requireAuth, guarda]. El permiso se valida AL DECLARAR la ruta: un
// nombre mal escrito tumba el arranque en vez de dejar la ruta sin proteger.
function permitir(permiso) {
  const { roles, rutas } = definicion(permiso);
  if (rutas === false) {
    throw new Error(`'${permiso}' es una capacidad de servicio, no protege rutas`);
  }
  const guarda = requireRole(...roles);
  guarda.permiso = permiso;
  return [requireAuth, guarda];
}

// Marca explícita de ruta SIN autenticación, con el motivo. No hace nada en
// tiempo de ejecución: existe para que "pública" sea una decisión escrita y
// visible en la matriz, no la ausencia de un middleware.
function publica(motivo) {
  if (!motivo) throw new Error('publica() exige el motivo por el que la ruta no pide sesión');
  const marca = (_req, _res, next) => next();
  marca.publica = motivo;
  return marca;
}

// Recorre un Router de Express y devuelve cada ruta con lo que declara. La usan
// el generador de la matriz (scripts/generar-matriz-rbac.js), sus tests y la
// prueba e2e.
function listarRutas(router, prefijo = '/api') {
  const rutas = [];
  for (const capa of router.stack) {
    if (!capa.route) continue;
    const manejadores = capa.route.stack.map((s) => s.handle);
    const guarda = manejadores.find((h) => h.permiso);
    const marca = manejadores.find((h) => h.publica);
    for (const metodo of Object.keys(capa.route.methods)) {
      rutas.push({
        metodo: metodo.toUpperCase(),
        ruta: `${prefijo}${capa.route.path}`,
        permiso: guarda ? guarda.permiso : null,
        publica: marca ? marca.publica : null,
      });
    }
  }
  return rutas;
}

module.exports = { requireRole, permitir, publica, listarRutas };
