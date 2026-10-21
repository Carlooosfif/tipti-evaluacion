// ============================================================================
// config/validar.js — El arranque FALLA si la configuración es insegura.
// ----------------------------------------------------------------------------
// Verificación por rol (H1/H3): el sistema tenía una lógica de permisos sólida
// y una frontera abierta. El despliegue por defecto traía AUTH_MODE=dev (que
// habilita el login simulado: sesión válida con solo un correo, sin credencial)
// y secretos con valor por defecto conocido, publicados además en
// .env.example. Un despliegue "que funciona" era un despliegue entrable.
//
// La defensa es que el proceso NO LEVANTE. Un endpoint que responde 403 sigue
// siendo una puerta; un proceso que no arranca no la tiene. Se prefiere un
// despliegue fallido y ruidoso a uno exitoso y abierto.
//
// Función PURA (recibe el entorno, devuelve errores) para poder probar cada
// combinación sin arrancar el proceso — ver tests/config.validar.test.js.
// ============================================================================

// Valores de .env.example y del docker-compose de desarrollo. Se rechazan
// EXPLÍCITAMENTE en producción aunque estén definidos: el fallo más probable
// en la práctica no es olvidar el secreto, es copiar el fichero de ejemplo tal
// cual — y ese fichero está en el repositorio, a la vista de cualquiera.
const VALORES_DE_EJEMPLO = [
  'dev-secret-cambiar-en-produccion',
  'dev-service-token',
  'postgres_dev',
  'app_rw_dev',
  'analytics_ro_dev',
];

// Un secreto corto es adivinable por fuerza bruta aunque sea propio.
const LONGITUD_MINIMA_SECRETO = 32;

const MOTIVOS = {
  ausente: 'no está definida',
  corto: `es más corta de ${LONGITUD_MINIMA_SECRETO} caracteres`,
  ejemplo: 'tiene el valor de ejemplo de .env.example (público en el repositorio)',
  invalido: 'tiene un valor no admitido',
};

// Cada error dice QUÉ variable y POR QUÉ se rechaza. Un arranque que falla sin
// explicar el motivo cuesta una tarde de despliegue.
function error(variable, motivo, comoArreglarlo) {
  return { variable, motivo, mensaje: `${variable} ${MOTIVOS[motivo]}. ${comoArreglarlo}` };
}

function contieneValorDeEjemplo(valor) {
  return VALORES_DE_EJEMPLO.some((v) => valor === v || valor.includes(v));
}

// Comprueba un secreto: presencia, longitud y que no sea el de ejemplo.
function revisarSecreto(errores, nombre, valor, comoArreglarlo) {
  if (!valor || !String(valor).trim()) {
    errores.push(error(nombre, 'ausente', comoArreglarlo));
    return;
  }
  if (contieneValorDeEjemplo(String(valor))) {
    errores.push(error(nombre, 'ejemplo', comoArreglarlo));
    return;
  }
  if (String(valor).length < LONGITUD_MINIMA_SECRETO) {
    errores.push(error(nombre, 'corto', comoArreglarlo));
  }
}

const GENERAR = 'Genera uno con: openssl rand -base64 48';

// Formato de un client ID de OAuth de Google: <número>-<id>.apps.googleusercontent.com.
// Sirve para detectar un valor de ejemplo copiado por error; no prueba que el
// client ID exista (eso solo lo sabe Google).
const CLIENT_ID_GOOGLE = /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
// UNA sola normalización, usada por la validación de arranque y por env.js
// (de donde la toma la verificación de tokens). Si cada sitio limpiara el valor
// a su manera, la validación podría aprobar un valor y la verificación usar
// otro distinto como audiencia.
const normalizarClientIdGoogle = (v) => (typeof v === 'string' ? v.trim() : '');
// Recibe el valor YA normalizado: no limpia nada por su cuenta.
const clientIdGoogleValido = (v) => typeof v === 'string' && CLIENT_ID_GOOGLE.test(v);

// Devuelve la lista de errores (vacía = configuración admisible).
// FUERA de producción no exige nada: los valores de desarrollo son legítimos
// ahí, y es lo que permite que `docker compose --profile dev up` siga
// funcionando sin secretos reales.
function validarConfiguracion(env = process.env) {
  const errores = [];
  if ((env.NODE_ENV || 'development') !== 'production') return errores;

  // --- H1: el login simulado no puede existir en producción ---------------
  if (env.AUTH_MODE !== 'google') {
    errores.push(error('AUTH_MODE', 'invalido',
      `En producción debe ser 'google' (recibido: '${env.AUTH_MODE || 'sin definir'}'). ` +
      `Con cualquier otro valor se habilitaría el login simulado, que emite una ` +
      `sesión válida con solo un correo, sin credencial.`));
  }
  const clientId = normalizarClientIdGoogle(env.GOOGLE_CLIENT_ID);
  if (env.AUTH_MODE === 'google' && !clientId) {
    errores.push(error('GOOGLE_CLIENT_ID', 'ausente',
      'Es el client_id de OAuth 2.0 contra el que se valida el id_token de Google.'));
  } else if (env.AUTH_MODE === 'google' && !clientIdGoogleValido(clientId)) {
    // Un valor de ejemplo (p. ej. '123456-abc.apps…') arranca sin error y
    // deja el login roto: Google rechaza el botón y nadie puede entrar.
    errores.push(error('GOOGLE_CLIENT_ID', 'invalido',
      'No tiene el formato de un client ID de Google ' +
      '(<número>-<identificador>.apps.googleusercontent.com). Cópialo tal cual de ' +
      'Google Cloud Console > APIs y servicios > Credenciales.'));
  }

  // --- H3: secretos sin valor por defecto ---------------------------------
  revisarSecreto(errores, 'JWT_SECRET', env.JWT_SECRET,
    `Firma las sesiones: con un valor conocido, cualquiera emite un token con el rol que quiera. ${GENERAR}`);
  revisarSecreto(errores, 'SERVICE_TOKEN', env.SERVICE_TOKEN,
    `Autentica al backend frente al microservicio analítico. ${GENERAR}`);

  // DATABASE_URL no se mide por longitud (es una URL, no un secreto suelto),
  // pero sí se rechaza si arrastra una contraseña de desarrollo.
  if (!(env.DATABASE_URL || '').trim()) {
    errores.push(error('DATABASE_URL', 'ausente',
      'Cadena de conexión a PostgreSQL como app_rw (nunca como superusuario).'));
  } else if (contieneValorDeEjemplo(env.DATABASE_URL)) {
    errores.push(error('DATABASE_URL', 'ejemplo',
      'Contiene una contraseña de desarrollo. Usa credenciales propias del despliegue.'));
  }

  // --- H12: CORS explícito ------------------------------------------------
  if (!(env.CORS_ORIGINS || '').trim()) {
    errores.push(error('CORS_ORIGINS', 'ausente',
      'Lista blanca de orígenes separados por coma (ej. https://evaluacion.miempresa.com). ' +
      'Sin ella el API quedaría abierta a peticiones desde cualquier sitio.'));
  }

  // --- M-15: correo real obligatorio --------------------------------------
  // Sin SMTP_HOST el correo queda en modo consola: activar un período o pedir
  // un recordatorio "notificaría" sin que salga nada. En producción eso es una
  // operación que aparenta haber avisado a 292 personas y no avisó a nadie.
  if (!(env.SMTP_HOST || '').trim()) {
    errores.push(error('SMTP_HOST', 'ausente',
      'Servidor SMTP por el que salen las notificaciones (lanzamiento, evaluación lista, ' +
      'recordatorios). Sin él, los correos solo se simularían. Define también SMTP_PORT, ' +
      'SMTP_USER/SMTP_PASS si el servidor exige autenticación, y SMTP_FROM.'));
  }

  return errores;
}

// Mensaje de varias líneas para volcar en consola antes de abortar.
function explicarErrores(errores) {
  return [
    'CONFIGURACION INSEGURA: el backend no puede arrancar en produccion.',
    ...errores.map((e) => `  - ${e.mensaje}`),
    '',
    'Corrige estas variables de entorno y vuelve a desplegar.',
    'Para desarrollo local, arranca con NODE_ENV=development (ver docker-compose.yml).',
  ].join('\n');
}

module.exports = { validarConfiguracion, explicarErrores, clientIdGoogleValido, normalizarClientIdGoogle,
                   VALORES_DE_EJEMPLO, LONGITUD_MINIMA_SECRETO, MOTIVOS };
