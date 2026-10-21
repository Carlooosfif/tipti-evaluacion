// ============================================================================
// index.js — Punto de entrada del backend principal (Node.js / Express)
// ----------------------------------------------------------------------------
// El orden de los middlewares importa: cabeceras de seguridad y CORS antes de
// nada, límite de intentos sobre /api/auth antes de las rutas, y el manejador
// de errores al final.
// ============================================================================
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { PORT, NODE_ENV, esProduccion, CORS_ORIGINS,
        LOGIN_MAX_INTENTOS, LOGIN_VENTANA_MINUTOS } = require('./config/env');
const routes = require('./routes');
const { errorHandler } = require('./middleware/error');
const { correoSinVerificar } = require('./utils/tokenGoogle.util');

const app = express();

// El backend siempre queda detrás del nginx del frontend, que reenvía la IP
// real en X-Forwarded-For (ver frontend/nginx.conf). Sin esto, TODAS las
// peticiones se le atribuyen al proxy y el límite de intentos de abajo se
// repartiría entre todos los usuarios a la vez: el colaborador número 11 de la
// mañana se quedaría fuera 15 minutos. Es 1 (un único salto de proxy) y no
// `true`, que aceptaría una cabecera X-Forwarded-For falsificada por el
// cliente y permitiría esquivar el límite inventándose IPs.
app.set('trust proxy', 1);

// --- H12: cabeceras de seguridad ------------------------------------------
// El backend sirve API, PDF y XLSX; no sirve HTML, así que la CSP por defecto
// de helmet se desactiva (no aplica y complica las descargas) y se conserva el
// resto: nosniff, frameguard, Referrer-Policy, HSTS en producción...
// frameguard 'deny' en vez del 'sameorigin' por defecto: esta API no se
// embebe en un iframe desde ningún sitio, ni siquiera desde el propio origen.
app.use(helmet({
  contentSecurityPolicy: false,
  frameguard: { action: 'deny' },
}));

// --- H12: CORS por lista blanca -------------------------------------------
// Antes era `cors()` sin argumentos: cualquier origen. En producción la lista
// es obligatoria (el arranque falla si falta, ver config/validar.js); en
// desarrollo, vacía = reflejar el origen, que es lo cómodo en local.
app.use(cors({
  origin: CORS_ORIGINS.length ? CORS_ORIGINS : true,
  credentials: false,
}));

// 3mb: deja margen para el logo de marca en base64 (~1.5 MB de imagen real,
// que pesa ~33% más codificado, más el resto del body de config-empresa).
app.use(express.json({ limit: '3mb' }));

// --- H2: health SIN datos de configuración --------------------------------
// Antes respondía { ok, servicio, env, auth }. Publicar `auth` sin token le
// decía a cualquiera si el login simulado estaba activo — justo el dato que
// convierte H1 en un vector aprovechable. El healthcheck de Docker solo
// necesita que responda 200. El diagnóstico vive en /api/health/detalle,
// detrás del permiso 'infra.diagnostico' (ver routes/index.js).
app.get('/api/health', (_req, res) => res.json({ ok: true }));

// --- H12: límite de intentos de autenticación ------------------------------
// Solo sobre /api/auth: es el único punto donde se pueden probar credenciales
// sin tener ya un token válido.
//
// Se limita por (IP + cuenta) y no solo por IP porque en una empresa todo el
// mundo sale por la misma IP pública: un límite por IP a secas es, en la
// práctica, una denegación de servicio contra los propios colaboradores. Con
// la clave compuesta, insistir sobre UNA cuenta la bloquea a ella, sin afectar
// a quien entra con normalidad desde la misma oficina.
const ventanaMs = LOGIN_VENTANA_MINUTOS * 60 * 1000;
// La cuenta que agrupa los intentos:
//   * en /auth/google, SOLO el correo del ID token. El `correo` del cuerpo se
//     ignora: ese login no lo usa, y si contara, bastaría con mandar un `correo`
//     distinto en cada intento para estrenar contador sobre la misma cuenta.
//   * en el resto (login de desarrollo), el `correo` del cuerpo.
// `req.path` es relativo al montaje en /api/auth.
const cuentaDe = (req) => (req.path === '/google'
  ? correoSinVerificar(req.body?.id_token)
  : String(req.body?.correo || '')).toLowerCase();
const limitadorAuth = rateLimit({
  windowMs: ventanaMs,
  max: LOGIN_MAX_INTENTOS,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}:${cuentaDe(req)}`,
  message: { error: 'Demasiados intentos de autenticación para esta cuenta. Espera unos minutos.' },
});

// Techo por IP, muy por encima del uso normal: no estorba a una oficina entera
// entrando a la vez, pero corta el escaneo que va rotando correos para esquivar
// el límite por cuenta.
const limitadorAuthPorIP = rateLimit({
  windowMs: ventanaMs,
  max: LOGIN_MAX_INTENTOS * 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos de autenticación. Espera unos minutos.' },
});

app.use('/api/auth', limitadorAuthPorIP, limitadorAuth);

app.use('/api', routes);
app.use(errorHandler);

if (require.main === module) {
  app.listen(PORT, () =>
    console.log(`[backend] escuchando en :${PORT} (entorno=${NODE_ENV}` +
      `${esProduccion ? '' : ', login simulado HABILITADO'})`));
  // M-15: despacho de la outbox de notificaciones. Solo en el servidor real:
  // las pruebas importan `app` y no deben levantar un temporizador.
  require('./services/outbox.consumidor').iniciar();
}

module.exports = app; // exportado para pruebas con supertest
// Los almacenes en memoria de los limitadores mantienen un temporizador de
// limpieza; las pruebas los cierran al terminar para que Jest pueda salir.
module.exports.limitadores = [limitadorAuth, limitadorAuthPorIP];
module.exports.cuentaDe = cuentaDe; // para probar la clave del limitador
