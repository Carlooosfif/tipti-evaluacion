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

const { interpretarLista, esHostDeCaptura } = require('../utils/destinatariosPermitidos.util');

const METODOS_ACCESO = ['google', 'correo'];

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

const entero = (v, porDefecto) => {
  const n = parseInt(v === undefined || v === '' ? porDefecto : v, 10);
  return Number.isInteger(n) ? n : NaN;
};

// H7 (revisión 2026-10-21) — coherencia de los plazos de la outbox. Se exige
// en TODOS los entornos: no es un secreto de producción sino una invariante.
// Si un envío pudiera durar más que la mitad del reclamo de su fila, otro
// ciclo la reclamaría mientras el primero sigue enviando (correo duplicado).
// Antes era un aviso en consola; ahora el plazo total es un máximo REAL (se
// cierra el socket al vencer) y la relación se comprueba al arrancar.
function revisarPlazos(errores, env) {
  const reclamo = entero(env.OUTBOX_PLAZO_RECLAMO_SEGUNDOS, '120');
  const envio = entero(env.SMTP_PLAZO_TOTAL_SEGUNDOS, '60');
  const sql = entero(env.OUTBOX_PLAZO_SQL_SEGUNDOS, '10');
  for (const [nombre, valor] of [['OUTBOX_PLAZO_RECLAMO_SEGUNDOS', reclamo],
    ['SMTP_PLAZO_TOTAL_SEGUNDOS', envio], ['OUTBOX_PLAZO_SQL_SEGUNDOS', sql]]) {
    if (!(valor > 0)) {
      errores.push(error(nombre, 'invalido', 'Debe ser un número entero de segundos mayor que 0.'));
      return;
    }
  }
  if (reclamo < 2 * envio) {
    errores.push(error('OUTBOX_PLAZO_RECLAMO_SEGUNDOS', 'invalido',
      `Debe ser al menos el doble de SMTP_PLAZO_TOTAL_SEGUNDOS (${reclamo} < 2 × ${envio}): ` +
      'si no, una fila podría reclamarse otra vez mientras su envío sigue en curso.'));
  }
  // O1 (revisión 2026-10-28): OUTBOX_PLAZO_SQL_SEGUNDOS es el plazo ABSOLUTO
  // de cada operación de la cola con la base (espera de conexión, sentencias,
  // COMMIT/ROLLBACK; ver config/dbOutbox.js). Mientras una fila está
  // reclamada, el consumidor hace con ella dos operaciones (revalidar y
  // registrar el resultado) y un envío, más el margen tras cerrar un envío
  // vencido: todo eso tiene que caber en el reclamo.
  const ocupacion = envio + 2 * sql + MARGEN_TRAS_CIERRE_SEGUNDOS;
  if (reclamo <= ocupacion) {
    errores.push(error('OUTBOX_PLAZO_SQL_SEGUNDOS', 'invalido',
      `Con estos valores una fila reclamada puede tardar ${ocupacion} s (envío ${envio} s + ` +
      `2 operaciones de base de ${sql} s + ${MARGEN_TRAS_CIERRE_SEGUNDOS} s de margen), y el ` +
      `reclamo dura ${reclamo} s: debe ser mayor. Baja OUTBOX_PLAZO_SQL_SEGUNDOS o sube ` +
      'OUTBOX_PLAZO_RECLAMO_SEGUNDOS.'));
  }
}
// Margen de correo.service.js tras destruir el socket de un envío vencido.
const MARGEN_TRAS_CIERRE_SEGUNDOS = 2;

// H6 (revisión 2026-10-21) — en producción el correo no puede viajar en claro.
// correo.service.js ya IMPONE TLS en producción; esto hace que una
// configuración incoherente (que con TLS impuesto no podría enviar, o que
// apaga la verificación de certificados) falle al arrancar y no al primer
// envío.
function revisarSmtp(errores, env) {
  const secure = String(env.SMTP_SECURE || '').trim().toLowerCase();
  const puerto = entero(env.SMTP_PORT, '587');
  if (!['true', 'false'].includes(secure)) {
    errores.push(error('SMTP_SECURE', 'invalido',
      "Debe ser 'true' (TLS implícito, puerto 465) o 'false' (STARTTLS obligatorio, puerto 587). " +
      'Para Zoho Mail, ver docs/despliegue.md.'));
  } else if (secure === 'true' && puerto !== 465) {
    errores.push(error('SMTP_PORT', 'invalido',
      `Con SMTP_SECURE=true (TLS implícito) el puerto es 465, no ${puerto}.`));
  } else if (secure === 'false' && puerto === 465) {
    errores.push(error('SMTP_SECURE', 'invalido',
      'El puerto 465 es TLS implícito: usa SMTP_SECURE=true. Con STARTTLS, el puerto es 587.'));
  }
  if (String(env.NODE_TLS_REJECT_UNAUTHORIZED || '').trim() === '0') {
    errores.push(error('NODE_TLS_REJECT_UNAUTHORIZED', 'invalido',
      'Con valor 0, Node no verifica ningún certificado TLS (tampoco el del SMTP ni el de ' +
      'Google): un intermediario podría suplantarlos. Quítala del entorno.'));
  }
  if (Boolean((env.SMTP_USER || '').trim()) !== Boolean(env.SMTP_PASS || '')) {
    errores.push(error('SMTP_PASS', 'invalido',
      'SMTP_USER y SMTP_PASS van juntas: o las dos (servidor con autenticación) o ninguna.'));
  }
  if (!(env.SMTP_FROM || '').trim()) {
    errores.push(error('SMTP_FROM', 'ausente',
      'Remitente de las notificaciones. Con Zoho debe ser la misma cuenta que SMTP_USER.'));
  }
  const url = (env.APP_URL_PUBLICA || '').trim();
  if (!url) {
    errores.push(error('APP_URL_PUBLICA', 'ausente',
      'URL pública del sistema (ej. https://evaluacion.miempresa.com): es el enlace de los correos.'));
  } else if (!/^https:\/\/[^\s/]+/.test(url)) {
    errores.push(error('APP_URL_PUBLICA', 'invalido', 'Debe empezar por https://.'));
  }
}

// Destinatarios permitidos (2026-10-29). Fuera de producción, un SMTP REAL
// exige la lista: si no, la base de desarrollo —con datos de muestra del
// dominio real de la empresa— enviaría avisos de verdad a quien fuera. Con un
// host de captura (Mailpit) no hace falta. En producción debe estar VACÍA: si
// trae un valor, alguien está limitando por error los avisos reales. (Vacía y
// no «ausente»: docker-compose.yml la pasa siempre, vacía si el .env no la
// define; exigir su ausencia rompería el despliegue con Compose. DP-02 de la
// revisión 2026-10-29.) Ver utils/destinatariosPermitidos.util.js.
function revisarDestinatarios(errores, env, produccion) {
  const texto = (env.SMTP_DESTINATARIOS_PERMITIDOS || '').trim();
  if (produccion) {
    if (texto) {
      errores.push(error('SMTP_DESTINATARIOS_PERMITIDOS', 'invalido',
        'Solo se usa fuera de producción (limita a quién se escribe en desarrollo). En ' +
        'producción las notificaciones van a sus destinatarios reales: déjala vacía o quítala.'));
    }
    return;
  }
  const lista = interpretarLista(texto);
  if (lista.errores.length) {
    errores.push(error('SMTP_DESTINATARIOS_PERMITIDOS', 'invalido',
      `${lista.errores.join('; ')}. Formato: dominios o correos exactos separados por coma ` +
      '(p. ej. "miempresa-pruebas.com,persona@gmail.com").'));
    return;
  }
  const host = (env.SMTP_HOST || '').trim();
  if (host && !esHostDeCaptura(host) && !lista.dominios.size && !lista.correos.size) {
    errores.push(error('SMTP_DESTINATARIOS_PERMITIDOS', 'ausente',
      `Fuera de producción, con un servidor SMTP real (${host}), es obligatoria: la base de ` +
      'desarrollo tiene correos reales de la empresa y cualquier aviso les llegaría. Pon los ' +
      'dominios o correos de prueba (p. ej. "miempresa-pruebas.com,persona@gmail.com"), o ' +
      'vuelve a Mailpit (SMTP_HOST=mailpit).'));
  }
}

// Devuelve la lista de errores (vacía = configuración admisible).
// FUERA de producción solo exige la coherencia de los plazos y la lista de
// destinatarios con un SMTP real: los valores de desarrollo son legítimos ahí,
// y es lo que permite que `docker compose --profile dev up` siga funcionando
// sin secretos reales.
function validarConfiguracion(env = process.env) {
  const errores = [];
  revisarPlazos(errores, env);
  const produccion = (env.NODE_ENV || 'development') === 'production';
  revisarDestinatarios(errores, env, produccion);
  // Método de acceso (2026-10-29): 'google' o 'correo' en TODOS los entornos.
  // El antiguo 'dev' (login simulado) ya no existe fuera de NODE_ENV=test: en
  // desarrollo se entra con el mismo método que en producción. Sin definir,
  // fuera de producción vale 'correo' (config/env.js).
  const metodo = (env.AUTH_MODE || '').trim();
  if (!produccion && env.NODE_ENV !== 'test' && metodo && !METODOS_ACCESO.includes(metodo)) {
    errores.push(error('AUTH_MODE', 'invalido',
      `Debe ser 'google' o 'correo' (recibido: '${metodo}'). El login simulado ('dev') ya no ` +
      'existe en desarrollo: pon AUTH_MODE=correo y lee los códigos en Mailpit ' +
      '(http://127.0.0.1:8025) o en tu buzón.'));
  }
  if (!produccion) return errores;

  // --- El generador de datos de muestra no existe en producción ------------
  if ((env.DATOS_MUESTRA_HABILITADOS || '').trim()) {
    errores.push(error('DATOS_MUESTRA_HABILITADOS', 'invalido',
      'Solo la usa la pila de pruebas (docker-compose.e2e.yml) para generar datos aleatorios. ' +
      'En producción déjala vacía o quítala.'));
  }

  // --- H1: método de acceso explícito; nunca el login simulado ------------
  if (!METODOS_ACCESO.includes(metodo)) {
    errores.push(error('AUTH_MODE', 'invalido',
      `En producción debe ser 'google' o 'correo' (recibido: '${metodo || 'sin definir'}'). ` +
      'Es el método con el que se entra a la instalación.'));
  }
  // Con 'correo', sin un SMTP REAL nadie podría entrar: el código no llegaría.
  // El TLS y su coherencia ya los exige revisarSmtp (más abajo).
  if (metodo === 'correo') {
    const host = (env.SMTP_HOST || '').trim();
    if (host && esHostDeCaptura(host)) {
      errores.push(error('SMTP_HOST', 'invalido',
        `Con AUTH_MODE=correo los códigos de acceso tienen que llegar a buzones reales; ${host} ` +
        'solo los atrapa. Configura el servidor SMTP de la empresa (ver docs/despliegue.md, Zoho Mail).'));
    }
    if (!(env.SMTP_USER || '').trim()) {
      errores.push(error('SMTP_USER', 'ausente',
        'Con AUTH_MODE=correo hace falta un SMTP autenticado (usuario y contraseña) para enviar los códigos.'));
    }
  }
  const clientId = normalizarClientIdGoogle(env.GOOGLE_CLIENT_ID);
  // Con el modo NORMALIZADO, como lo usan las rutas (LC2-02): con " google "
  // se montaba Google y se saltaba esta exigencia.
  if (metodo === 'google' && !clientId) {
    errores.push(error('GOOGLE_CLIENT_ID', 'ausente',
      'Es el client_id de OAuth 2.0 contra el que se valida el id_token de Google.'));
  } else if (metodo === 'google' && !clientIdGoogleValido(clientId)) {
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
  revisarSmtp(errores, env);

  return errores;
}

// Mensaje de varias líneas para volcar en consola antes de abortar.
function explicarErrores(errores) {
  return [
    'CONFIGURACION INSEGURA O INCOHERENTE: el backend no puede arrancar.',
    ...errores.map((e) => `  - ${e.mensaje}`),
    '',
    'Corrige estas variables de entorno y vuelve a desplegar.',
    'Para desarrollo local, arranca con NODE_ENV=development (ver docker-compose.yml).',
  ].join('\n');
}

module.exports = { validarConfiguracion, explicarErrores, clientIdGoogleValido, normalizarClientIdGoogle,
                   MARGEN_TRAS_CIERRE_SEGUNDOS,
                   VALORES_DE_EJEMPLO, LONGITUD_MINIMA_SECRETO, MOTIVOS };
