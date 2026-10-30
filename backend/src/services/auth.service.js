// ============================================================================
// services/auth.service.js — Emisión de sesiones
// ----------------------------------------------------------------------------
// Tres vías de autenticación, una sola forma de sesión (JWT propio,
// emitirSesion):
//
//  1. dev-login: SOLO con NODE_ENV=test (Jest y la pila de la e2e). Recibe un
//     correo existente y emite sesión. Rechaza a cualquier colaborador con rol
//     NULL: esos son colaboradores EVALUADOS (un dato, no una cuenta).
//  2. google (AUTH_MODE=google): recibe el ID token de Google Identity
//     Services y lo VERIFICA (ver googleLogin).
//  3. correo (AUTH_MODE=correo): código de 6 dígitos por correo, en
//     services/loginCorreo.service.js.
//
// En ambos casos el ROL sale de la base de datos, jamás del cliente, y nunca
// se crea una cuenta al iniciar sesión: quien no la tenga, no entra.
// ============================================================================
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const { JWT_SECRET, JWT_EXPIRES, GOOGLE_ALLOWED_DOMAIN, GOOGLE_CLIENT_ID,
        esProduccion, esTest } = require('../config/env');
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const { correoPermitido, dominioDe, dominiosParaHd, textoPermitidos } = require('../utils/dominios.util');
const { huellaSub } = require('../utils/identidadGoogle.util');
const colaboradoresRepo = require('../repositories/colaboradores.repo');
const empresaRepo = require('../repositories/empresa.repo');

// Los dos emisores que Google usa en sus ID tokens.
const EMISORES_GOOGLE = ['accounts.google.com', 'https://accounts.google.com'];

// Dominios cuyas cuentas son PROPIEDAD de Google (cuentas personales): no
// pertenecen a ningún Workspace, así que nunca traen el claim `hd`. Para
// cualquier otro dominio se exige `hd` y que pertenezca a dominios_correo.
//
// Por qué gmail.com puede quedar exento: el riesgo que cubre `hd` es que la
// dirección la controle hoy alguien distinto de quien la verificó en Google
// (un buzón corporativo reasignado, o una cuenta consumidor de Google creada
// con un correo de empresa). Google no recicla direcciones @gmail.com, y
// además el vínculo con `sub` (abajo) impide que otra cuenta de Google herede
// la del sistema. Aun así, gmail.com SOLO entra si figura en dominios_correo,
// y una instalación de cliente no debe incluirlo: ver docs/despliegue.md.
const DOMINIOS_CUENTAS_GOOGLE = ['gmail.com'];

// Transporte de la verificación. La librería descarga los certificados públicos
// de Google (y los cachea según su max-age); por defecto esa descarga NO tiene
// timeout. Con esto, el peor caso queda acotado: 2 intentos de 4 s más un
// pequeño retardo, ~8,5 s, en vez de un login colgado.
const TRANSPORTE_GOOGLE = {
  timeout: 4000,
  retryConfig: {
    retry: 1,              // un reintento ante 5xx / 429
    noResponseRetries: 1,  // un reintento si no hubo respuesta (red, timeout)
    retryDelay: 300,
  },
};

// La librería antepone este prefijo cuando NO pudo obtener los certificados de
// Google (red caída, timeout, Google respondiendo 5xx). Eso no es culpa del
// token: es una indisponibilidad del servicio.
const FALLO_CERTIFICADOS = 'Failed to retrieve verification certificates';
const CODIGOS_RED = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN',
  'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ECONNABORTED', 'ENETUNREACH', 'EHOSTUNREACH']);
const esFalloDeRed = (e) => !!e && (
  (typeof e.message === 'string' && e.message.startsWith(FALLO_CERTIFICADOS))
  || CODIGOS_RED.has(e.code));

// H5 (revisión 2026-10-21) — el log de un rechazo lleva SOLO un código
// normalizado y el id de la petición; NUNCA el mensaje de la librería.
// Antes se registraba ese mensaje "saneado" (se quitaba lo que tenía forma de
// JWT), pero varios mensajes no llevan el token sino el PAYLOAD decodificado
// en JSON —"Token used too late, …: {"email":…,"sub":…,"name":…}"—, y así
// acababan en el log el correo, el nombre y el sub de quien intentaba entrar.
// Sanear texto arbitrario de una dependencia es una carrera que se pierde con
// su siguiente versión; un código cerrado no puede filtrar nada.
// El mensaje solo se usa para CLASIFICAR, nunca se copia.
const CODIGOS_RECHAZO = [
  [/^Token used too late/, 'token_caducado'],
  [/^Token used too early/, 'token_futuro'],
  [/^Expiration time too far in future/, 'caducidad_excesiva'],
  [/^(No issue time|No expiration time|iat field|exp field)/, 'tiempos_invalidos'],
  [/^Invalid token signature/, 'firma_invalida'],
  [/^No pem found/, 'clave_desconocida'],
  [/^Wrong recipient/, 'audiencia_invalida'],
  [/^Invalid issuer/, 'emisor_invalido'],
  [/^(Wrong number of segments|Can't parse token)/, 'token_mal_formado'],
];
function codigoRechazo(e) {
  const mensaje = typeof e?.message === 'string' ? e.message : '';
  const par = CODIGOS_RECHAZO.find(([patron]) => patron.test(mensaje));
  return par ? par[1] : 'otro';
}
// El log de un fallo de red: el código de sistema (ECONNREFUSED…) o el status
// HTTP de Google, que son valores cerrados; tampoco aquí el mensaje.
const causaRed = (e) => e?.code || (e?.response?.status ? `http_${e.response.status}` : 'desconocida');
const registrar = (nivel, datos) => console[nivel]('[auth.google]', JSON.stringify(datos));

// Mismo mensaje para "no existe", "inactiva" y "sin rol": no se revela a quien
// prueba correos si una cuenta existe en la base (igual que el login de
// desarrollo).
const SIN_ACCESO = 'Tu cuenta de Google no tiene acceso a este sistema. '
  + 'Pide al administrador que te dé de alta o reactive tu cuenta.';

// El token lleva la GENERACIÓN de sesión de la cuenta tal como estaba en la
// fila leída (H1). requireAuth exige que siga siendo la vigente: si entre la
// lectura y la primera petición la cuenta se desactivó, cambió de rol, de
// correo o se desvinculó de Google, el token nace muerto. `gen` no se devuelve
// en `usuario`: el frontend no la necesita.
function emitirSesion(colab) {
  const usuario = {
    correo: colab.correo,
    nombre: colab.nombre_completo,
    rol: colab.rol,
    cedula: colab.cedula,
  };
  const token = jwt.sign({ ...usuario, gen: colab.sesion_generacion }, JWT_SECRET,
    { expiresIn: JWT_EXPIRES });
  return { token, usuario };
}

// H4 — una sola descarga de certificados en vuelo. La librería (9.x) cachea
// las claves según su max-age, pero mientras la caché está fría cada
// verificación concurrente lanza SU PROPIA descarga: el lunes a las 8:00, con
// la oficina entera entrando a la vez, eran N peticiones a Google y N logins
// esperando cada uno la suya. Esta subclase comparte la promesa en curso: los
// que llegan mientras se descarga esperan esa misma descarga. Se sobrescribe un
// método público de la librería (declarado en su .d.ts), no se parchea.
class ClienteGoogle extends OAuth2Client {
  getFederatedSignonCertsAsync() {
    if (!this.descargaEnCurso) {
      this.descargaEnCurso = super.getFederatedSignonCertsAsync()
        .finally(() => { this.descargaEnCurso = null; });
    }
    return this.descargaEnCurso;
  }
}

// `endpoints` y `transporterOptions` solo se cambian en pruebas (servidor de
// certificados local, lento o caído); en producción rigen los de Google y
// TRANSPORTE_GOOGLE.
const crearClienteGoogle = ({ endpoints, transporterOptions = TRANSPORTE_GOOGLE } = {}) =>
  new ClienteGoogle({ clientId: GOOGLE_CLIENT_ID, transporterOptions,
                      ...(endpoints ? { endpoints } : {}) });

// Un solo cliente por proceso: cachea las claves públicas de Google.
let clienteGoogle = null;
const cliente = () => {
  if (!clienteGoogle) clienteGoogle = crearClienteGoogle();
  return clienteGoogle;
};

// Bitácora de los eventos de identidad. Nunca lleva el token ni el `sub` en
// claro: solo su huella (utils/identidadGoogle.util.js). `ejecutor` es el
// client de la transacción cuando el evento debe confirmarse o revertirse
// junto con el cambio que describe (H4), o `db` cuando va por su cuenta.
async function auditarIdentidad(ejecutor, usuario, accion, detalle) {
  await ejecutor.query(`INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,$2,$3)`,
    [usuario, accion, JSON.stringify(detalle)]);
}

// Verifica el ID token y devuelve su payload. Dos clases de fallo, que NO se
// pueden confundir:
//   * no se pudo hablar con Google (red, timeout, 5xx al bajar certificados):
//     503. El token puede ser perfectamente válido; reintentar más tarde.
//   * el token no prueba quién es el usuario (firma, audiencia, emisor,
//     vencimiento, mal formado): 401.
// En los dos casos se registra en el servidor un código normalizado y el id de
// la petición (H5), que también recibe el cliente en `detalle.peticion` para
// que soporte pueda correlacionar sin que nadie copie datos del token.
async function verificarTokenGoogle(idToken, peticion) {
  let payload;
  try {
    // La librería comprueba la firma contra las claves públicas de Google, la
    // audiencia, el emisor y el vencimiento.
    const ticket = await cliente().verifyIdToken({ idToken, audience: GOOGLE_CLIENT_ID });
    payload = ticket.getPayload();
  } catch (e) {
    if (esFalloDeRed(e)) {
      registrar('error', { evento: 'google_no_disponible', peticion, codigo: 'red', causa: causaRed(e) });
      throw new AppError(503,
        'No se pudo contactar con Google para verificar el inicio de sesión. Inténtalo de nuevo en unos minutos.',
        { peticion });
    }
    registrar('warn', { evento: 'token_rechazado', peticion, codigo: codigoRechazo(e) });
    // Al cliente no se le devuelve el detalle de la librería: no aporta nada a
    // quien manda un token falso y sí información sobre la verificación.
    throw new AppError(401, 'El token de Google no es válido o ha caducado. Vuelve a iniciar sesión.',
      { peticion });
  }
  // Las mismas condiciones, comprobadas otra vez AQUÍ. No es redundancia
  // gratuita: son las garantías de seguridad del login, y así quedan en nuestro
  // código y se pueden probar, en vez de depender de que la librería (o una
  // futura versión, o un mock) las cumpla.
  if (!payload || payload.aud !== GOOGLE_CLIENT_ID) {
    throw new AppError(401, 'El token de Google no fue emitido para esta aplicación.');
  }
  if (!EMISORES_GOOGLE.includes(payload.iss)) {
    throw new AppError(401, 'El token no fue emitido por Google.');
  }
  if (!payload.exp || payload.exp * 1000 <= Date.now()) {
    throw new AppError(401, 'El token de Google ha caducado. Vuelve a iniciar sesión.');
  }
  // Sin `sub` el token no identifica a NINGUNA cuenta de Google: no hay
  // identidad a la que anclar la cuenta del sistema (H1).
  if (typeof payload.sub !== 'string' || !payload.sub) {
    throw new AppError(401, 'El token de Google no identifica la cuenta.');
  }
  return payload;
}

// H1 — el `sub` manda sobre el correo. El correo vincula la cuenta del
// sistema la PRIMERA vez que se entra con Google; desde entonces solo esa
// cuenta de Google (ese `sub`, inmutable) puede entrar como ella. Las dos
// negativas son 403 y no 401: la identidad de Google SÍ está probada, lo que
// falta es acceso — misma convención que el resto de googleLogin. Ambas
// quedan en bitácora con la huella del sub, nunca con el sub ni el token.
const SUB_DISCREPANTE = 'Esta cuenta del sistema está vinculada a otra cuenta de Google. '
  + 'Si cambiaste de cuenta, pide a Sistemas que desvincule la anterior.';
const SUB_EN_OTRA_CUENTA = 'Esta cuenta de Google ya está vinculada a otra cuenta del sistema. '
  + 'Pide a Sistemas que lo revise.';

// La decisión final del login, ATÓMICA (H4 de la revisión 2026-10-21). En una
// sola transacción:
//   1. se bloquea la cuenta (FOR UPDATE) y se RELEE: estado de autorización y
//      vínculo se deciden sobre esta lectura, no sobre la del inicio del login;
//   2. si no tiene vínculo, se fija y —solo si ESTA operación lo creó— se
//      audita `vincular_google` con el mismo client: vínculo y evento se
//      confirman o se revierten juntos. Si la auditoría falla, el vínculo se
//      revierte y no hay sesión;
//   3. un sub discrepante se audita y la transacción CONFIRMA ese evento antes
//      de denegar (si se lanzara dentro, el ROLLBACK borraría la auditoría).
// La sesión se emite DESPUÉS del COMMIT, con la fila releída.
// Dos logins simultáneos de la misma cuenta se serializan en el FOR UPDATE: el
// segundo ve el vínculo del primero y no lo vuelve a auditar.
async function decidirAccesoGoogle(cedula, payload) {
  const correo = String(payload.email).toLowerCase();
  let decision;
  try {
    decision = await db.tx(async (client) => {
      const cuenta = await colaboradoresRepo.cuentaParaLogin(client, cedula);
      if (!cuenta || !cuenta.rol || !cuenta.activo_app) return { denegar: SIN_ACCESO };
      let vinculado = cuenta.google_sub;
      if (!vinculado) {
        if (await colaboradoresRepo.vincularGoogleSub(client, cedula, payload.sub)) {
          await auditarIdentidad(client, correo, 'vincular_google',
            { cedula, sub: huellaSub(payload.sub) });
          vinculado = payload.sub;
        } else {
          // No debería ocurrir con la fila bloqueada, pero si esta operación no
          // creó el vínculo, lo creó otra: se relee y se compara, nunca se da
          // por bueno a ciegas (ni se audita algo que no hizo esta operación).
          vinculado = (await colaboradoresRepo.cuentaParaLogin(client, cedula))?.google_sub ?? null;
        }
      }
      if (vinculado !== payload.sub) {
        await auditarIdentidad(client, correo, 'login_google_sub_discrepante',
          { cedula, sub_presentado: huellaSub(payload.sub), sub_vinculado: huellaSub(vinculado) });
        return { denegar: SUB_DISCREPANTE };
      }
      return { cuenta };
    });
  } catch (e) {
    if (e.code !== '23505') throw e;
    // ESA cuenta de Google ya es de otra cédula (UNIQUE). La transacción
    // abortó y se revirtió entera, así que el evento va en una escritura
    // propia, después.
    await auditarIdentidad(db, correo, 'login_google_sub_en_otra_cuenta',
      { cedula, sub_presentado: huellaSub(payload.sub) });
    throw new AppError(403, SUB_EN_OTRA_CUENTA);
  }
  if (decision.denegar) throw new AppError(403, decision.denegar);
  return emitirSesion(decision.cuenta);
}

// Paso 1 del login con Google: ¿QUIÉN es? Devuelve el payload verificado o
// lanza 400 (petición mal formada), 503 (servidor sin configurar o Google no
// disponible) o 401 (el token no prueba ninguna identidad). Va separado del
// paso 2 porque el limitador de intentos se aplica ENTRE los dos (H2): con la
// identidad probada, cuenta por `sub`; sin ella, por IP.
// `peticion` identifica la petición en el log (H5); si no se da, se genera.
async function verificarIdentidadGoogle(idToken, { peticion = crypto.randomUUID() } = {}) {
  if (!idToken || typeof idToken !== 'string') throw new AppError(400, 'Falta id_token de Google');
  if (!GOOGLE_CLIENT_ID) {
    throw new AppError(503, 'El inicio de sesión con Google no está configurado en este servidor.');
  }
  return verificarTokenGoogle(idToken, peticion);
}

module.exports = {
  devLogin: async (correo) => {
    // Defensa en profundidad: fuera de NODE_ENV=test esta ruta ni se monta
    // (404, ver routes/index.js). Esta comprobación cubre el caso de invocar
    // el servicio directamente.
    if (!esTest || esProduccion) {
      throw new AppError(403, 'Login simulado deshabilitado: solo existe en las pruebas automáticas');
    }
    if (!correo) throw new AppError(400, 'Debe indicar un correo');
    const colab = await colaboradoresRepo.porCorreo(correo);
    // rol NULL = colaborador evaluado (no es usuario): sin acceso, igual que
    // si no existiera. El mensaje es deliberadamente el mismo en ambos casos
    // para no revelar si un correo existe en la base (RNF de seguridad).
    if (!colab || !colab.rol || !colab.activo_app) {
      throw new AppError(401, 'Correo no registrado como usuario o cuenta inactiva');
    }
    return emitirSesion(colab);
  },

  // Login con Google (A-01), en dos pasos: verificarIdentidadGoogle (arriba) y
  // autorizarGoogle. El controlador los ejecuta por separado para aplicar el
  // limitador entre ambos; googleLogin los encadena para quien no lo necesite.
  //
  // Orden de las comprobaciones de autorizarGoogle:
  //   1. correo verificado por Google (403);
  //   2. dominio permitido en config_empresa.dominios_correo, coincidencia
  //      exacta (403);
  //   3. claim `hd` (dominio de Google Workspace) presente y perteneciente a
  //      dominios_correo, salvo en dominios de cuentas propiedad de Google
  //      (gmail.com), que nunca lo traen (403);
  //   4. cuenta local existente, activa y con rol (403, mensaje único);
  //   5. vínculo con el `sub` de Google: lo fija el primer login y después
  //      se exige (403, auditado).
  // Todo es 403 y no 401: la identidad SÍ está probada, lo que falta es
  // permiso. Nunca se crea la cuenta: el alta la hace un administrador (o el
  // superadministrador, para administradores).
  //
  // Por qué `hd`: un correo verificado no prueba que la cuenta la gestione la
  // empresa. Alguien puede tener una cuenta de Google CONSUMIDOR registrada con
  // una dirección corporativa; `hd` solo lo pone Google cuando la cuenta
  // pertenece a un Workspace. Se exige que ese Workspace sea uno de los
  // dominios permitidos (no necesariamente el del correo: un dominio
  // secundario del mismo Workspace trae como `hd` el principal).
  //
  // Por qué `sub`: el correo puede cambiar de dueño (un buzón reasignado a otra
  // persona); el `sub` de una cuenta de Google no cambia nunca. Con el vínculo,
  // quien reciba un correo reasignado no hereda la cuenta del anterior. Si un
  // empleado cambia de cuenta de Google, el superadministrador desvincula la
  // anterior (POST /api/identidad/:cedula/desvincular-google).
  //
  // Lo que NO hace: quitar un dominio de la lista no revoca las sesiones ya
  // abiertas (duran JWT_EXPIRES). Los dominios deciden quién ENTRA; para cortar
  // el acceso de inmediato se desactiva la cuenta (requireAuth lo comprueba en
  // cada petición).
  verificarIdentidadGoogle,

  autorizarGoogle: async (payload) => {
    if (payload.email_verified !== true) {
      throw new AppError(403, 'Google no ha verificado el correo de esta cuenta.');
    }

    const cfg = await empresaRepo.obtener();
    const dominios = cfg?.dominios_correo?.length ? cfg.dominios_correo : [GOOGLE_ALLOWED_DOMAIN];
    if (!correoPermitido(payload.email, dominios)) {
      // Los dominios ya son públicos (GET /config-empresa): nombrarlos no
      // revela nada y le dice al usuario con qué cuenta debe entrar. Los
      // correos exactos, no: son datos de personas (textoPermitidos).
      throw new AppError(403, `Solo pueden entrar cuentas de ${textoPermitidos(dominios)}.`);
    }

    const dominio = dominioDe(payload.email);
    const hd = String(payload.hd || '').trim().toLowerCase();
    // Un correo exacto de un dominio de Workspace trae ese dominio como `hd`.
    const permitidos = dominiosParaHd(dominios);
    if (!DOMINIOS_CUENTAS_GOOGLE.includes(dominio) && (!hd || !permitidos.includes(hd))) {
      throw new AppError(403,
        `Para entrar con una cuenta de @${dominio} tiene que ser la cuenta corporativa de ` +
        'Google Workspace de la empresa, no una cuenta personal de Google con ese correo.');
    }

    // Esta lectura solo LOCALIZA la cuenta (y descarta pronto a quien no tiene
    // acceso). La decisión se vuelve a tomar sobre la fila bloqueada y
    // releída dentro de decidirAccesoGoogle.
    const colab = await colaboradoresRepo.porCorreo(payload.email);
    if (!colab || !colab.rol || !colab.activo_app) throw new AppError(403, SIN_ACCESO);

    return decidirAccesoGoogle(colab.cedula, payload);
  },

  // Los dos pasos seguidos, sin limitador en medio (pruebas y llamadas internas).
  googleLogin: async (idToken) => module.exports.autorizarGoogle(await verificarIdentidadGoogle(idToken)),

  // La comparten los tres logins (dev, Google y código de correo).
  emitirSesion,

  ClienteGoogle,
  crearClienteGoogle,
  esFalloDeRed,
  codigoRechazo,

  // Solo para pruebas: fuerza a crear un cliente nuevo (p. ej. tras cambiar el
  // mock de la librería), o usa uno construido por la prueba.
  _reiniciarCliente: () => { clienteGoogle = null; },
  _usarCliente: (c) => { clienteGoogle = c; },
};
