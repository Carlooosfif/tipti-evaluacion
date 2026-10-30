// ============================================================================
// config/env.js — Configuración centralizada del backend
// ----------------------------------------------------------------------------
// Toda variable de entorno se lee UNA sola vez aquí. El resto del código
// importa este módulo; así los valores por defecto de desarrollo quedan
// documentados en un único lugar y Docker Compose los sobreescribe.
//
// SEGURIDAD (H1/H3): los valores por defecto de abajo son EXCLUSIVAMENTE para
// desarrollo. En producción, validarConfiguracion() los rechaza y el proceso
// aborta antes de escuchar en el puerto — ver validar.js, que explica por qué
// se prefiere un arranque fallido a uno abierto.
// ============================================================================
require('dotenv').config();
const { validarConfiguracion, explicarErrores, clientIdGoogleValido,
        normalizarClientIdGoogle } = require('./validar');

const NODE_ENV = process.env.NODE_ENV || 'development';
const esProduccion = NODE_ENV === 'production';

// La validación corre AL IMPORTAR el módulo: cualquier ruta de arranque que
// toque la configuración (incluido un require suelto) falla igual de pronto.
const errores = validarConfiguracion(process.env);
if (errores.length) {
  console.error(explicarErrores(errores));
  throw new Error(`Configuración insegura: ${errores.map((e) => e.variable).join(', ')}`);
}

// El client ID se normaliza UNA vez, con la misma función que usa la
// validación de arranque, y ese valor es el que se exporta y el que usa la
// verificación de tokens como audiencia.
const GOOGLE_CLIENT_ID = normalizarClientIdGoogle(process.env.GOOGLE_CLIENT_ID);

// Fuera de producción no se aborta, pero un client ID con forma de ejemplo deja
// el botón de Google roto sin ninguna pista: se avisa en el arranque.
if (!esProduccion && GOOGLE_CLIENT_ID && !clientIdGoogleValido(GOOGLE_CLIENT_ID)) {
  console.warn('[config] GOOGLE_CLIENT_ID no tiene el formato de un client ID de Google ' +
    '(<número>-<id>.apps.googleusercontent.com): el login con Google no funcionará.');
}

// En producción nunca se llega aquí con el valor de desarrollo (lo impide la
// validación de arriba); el `||` solo cubre el arranque local.
const soloDesarrollo = (valor, porDefecto) => valor || (esProduccion ? undefined : porDefecto);

module.exports = {
  // «Generar datos de muestra» (292 colaboradores aleatorios) salió de la
  // interfaz con la base de demo (plan del seed 2026-10-29): su ruta solo se
  // monta con DATOS_MUESTRA_HABILITADOS=1, que fija únicamente la pila de la
  // e2e (docker-compose.e2e.yml). Nunca en producción: validar.js aborta.
  DATOS_MUESTRA_HABILITADOS: !esProduccion && process.env.DATOS_MUESTRA_HABILITADOS === '1',

  PORT: parseInt(process.env.PORT || '4000', 10),
  NODE_ENV,
  esProduccion,

  // Conexión como app_rw: el backend NUNCA usa el superusuario.
  DATABASE_URL: soloDesarrollo(process.env.DATABASE_URL,
    'postgresql://app_rw:app_rw_dev@127.0.0.1:5432/tipti_eval'),

  // JWT de sesión propia (el token de Google solo se usa para autenticar;
  // la sesión del sistema es un JWT firmado por el backend). SIN valor por
  // defecto en producción: un secreto de firma conocido equivale a no tener
  // autenticación.
  JWT_SECRET: soloDesarrollo(process.env.JWT_SECRET, 'dev-secret-solo-para-desarrollo-local'),
  JWT_EXPIRES: process.env.JWT_EXPIRES || '8h',

  // Token de servicio backend -> microservicio analítico. Antes vivía suelto
  // en analitica.controller.js con su propio valor por defecto; ahora se lee
  // aquí como el resto, para que la validación de arranque lo alcance.
  SERVICE_TOKEN: soloDesarrollo(process.env.SERVICE_TOKEN, 'dev-service-token'),

  // Método de acceso de la INSTALACIÓN (2026-10-29): 'google' (OAuth 2.0) o
  // 'correo' (código de 6 dígitos por correo). Igual en desarrollo que en
  // producción: el login simulado ya no depende de esto, solo existe con
  // NODE_ENV=test (Jest y la pila de la e2e). Cualquier otro valor tumba el
  // arranque (config/validar.js), salvo en test.
  // Normalizado UNA vez, aquí (LC-03): validar.js lo decide sin espacios, y
  // las rutas y la interfaz comparan con cadenas exactas. Con " correo " el
  // arranque pasaba y no se montaba ninguna ruta de acceso.
  AUTH_MODE: (process.env.AUTH_MODE || '').trim() || 'correo',
  // Solo pruebas automáticas: monta /auth/dev-login.
  esTest: NODE_ENV === 'test',
  GOOGLE_CLIENT_ID,
  GOOGLE_ALLOWED_DOMAIN: process.env.GOOGLE_ALLOWED_DOMAIN || 'tipti.market',

  // H12 — CORS por lista blanca. En producción es obligatoria (la validación
  // aborta si falta); en desarrollo, vacío = reflejar cualquier origen.
  CORS_ORIGINS: (process.env.CORS_ORIGINS || '')
    .split(',').map((o) => o.trim()).filter(Boolean),

  // H12 — límite de intentos de autenticación por IP.
  LOGIN_MAX_INTENTOS: parseInt(process.env.LOGIN_MAX_INTENTOS || '10', 10),
  LOGIN_VENTANA_MINUTOS: parseInt(process.env.LOGIN_VENTANA_MINUTOS || '15', 10),

  // H4 — vigencia de la caché de autorización, en segundos. Ver
  // services/sesion.service.js, que documenta qué protege y qué no.
  SESION_CACHE_SEGUNDOS: parseInt(process.env.SESION_CACHE_SEGUNDOS || '15', 10),

  // URL del microservicio analítico (Fase 5)
  ANALYTICS_URL: process.env.ANALYTICS_URL || 'http://127.0.0.1:8000',

  // M-15 — transporte de correo. Sin SMTP_HOST el envío es SIMULADO (modo
  // consola), cosa que solo se admite fuera de producción: ahí la validación
  // de arranque lo exige. En desarrollo apunta a Mailpit (docker-compose.yml).
  SMTP_HOST: (process.env.SMTP_HOST || '').trim(),
  SMTP_PORT: parseInt(process.env.SMTP_PORT || '587', 10),
  // H6 (revisión 2026-10-21): 'true' = TLS implícito (465); cualquier otro
  // valor = STARTTLS, que en producción es OBLIGATORIO (requireTLS). Solo fuera
  // de producción se admite texto plano (Mailpit). Ver correo.service.js.
  SMTP_SECURE: String(process.env.SMTP_SECURE || '').trim().toLowerCase() === 'true',
  SMTP_USER: process.env.SMTP_USER || '',
  SMTP_PASS: process.env.SMTP_PASS || '',
  SMTP_FROM: process.env.SMTP_FROM || 'evaluaciones@tipti.market',
  // H7 — duración MÁXIMA de un envío, de la resolución DNS a la respuesta
  // final. Al vencer se CIERRA el socket (no se abandona la espera). Debe ser
  // como mucho la mitad del plazo de reclamo: lo exige el arranque.
  SMTP_PLAZO_TOTAL_SEGUNDOS: parseInt(process.env.SMTP_PLAZO_TOTAL_SEGUNDOS || '60', 10),
  // Fuera de producción, a quién se permite escribir (dominios o correos
  // exactos). Obligatoria con un SMTP real; vacía en producción. Ver
  // utils/destinatariosPermitidos.util.js.
  SMTP_DESTINATARIOS_PERMITIDOS: (process.env.SMTP_DESTINATARIOS_PERMITIDOS || '').trim(),

  // H3 — URL pública del sistema, para el enlace de los correos (que ya no
  // llevan datos de la evaluación: el detalle se ve entrando). En producción es
  // obligatoria y https.
  APP_URL_PUBLICA: (process.env.APP_URL_PUBLICA || 'http://localhost:8080').trim().replace(/\/+$/, ''),

  // M-15 — consumidor de la outbox (services/outbox.consumidor.js).
  OUTBOX_INTERVALO_SEGUNDOS: parseInt(process.env.OUTBOX_INTERVALO_SEGUNDOS || '10', 10),
  OUTBOX_LOTE: parseInt(process.env.OUTBOX_LOTE || '20', 10),
  OUTBOX_MAX_INTENTOS: parseInt(process.env.OUTBOX_MAX_INTENTOS || '5', 10),
  // Cuánto dura el reclamo de UNA fila 'enviando'. Debe doblar el plazo total
  // de un envío (SMTP_PLAZO_TOTAL_SEGUNDOS): si vence, la fila se da por
  // abandonada y otro ciclo la vuelve a intentar.
  OUTBOX_PLAZO_RECLAMO_SEGUNDOS: parseInt(process.env.OUTBOX_PLAZO_RECLAMO_SEGUNDOS || '120', 10),
  // Residual de H7: statement_timeout de CADA consulta del consumidor. Sin él,
  // una base colgada (o una fila bloqueada) retenía el bucle sin límite.
  OUTBOX_PLAZO_SQL_SEGUNDOS: parseInt(process.env.OUTBOX_PLAZO_SQL_SEGUNDOS || '10', 10),
};
