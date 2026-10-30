// ============================================================================
// services/loginCorreo.service.js — Login por código de correo (AUTH_MODE=correo)
// ----------------------------------------------------------------------------
// Plan aprobado: docs/revisiones/2026-10-29-login-correo-plan.md (L1-L6).
//
// SOLICITAR (POST /auth/correo/solicitar). Responde SIEMPRE lo mismo, y lo
// hace ANTES de mirar la base: el resto (buscar la cuenta, generar el código,
// enviarlo) ocurre en segundo plano. Así ni el cuerpo ni el TIEMPO de la
// respuesta dicen si la cuenta existe. Solo se genera y envía un código a una
// cuenta activa, con rol y con su correo permitido en dominios_correo
// (dominios y correos exactos).
//
// VERIFICAR (POST /auth/correo/verificar). Una transacción con la cuenta y su
// código vigente bloqueados. Cualquier fallo es el MISMO 401; el motivo real
// solo queda en la bitácora. Si no hay cuenta o código, se calcula igual una
// huella y se compara, para que el tiempo no delate el caso.
//
// ENVÍO (L1): directo por correo.service, después del COMMIT y sin que la
// respuesta lo espere. No por la outbox: guarda el cuerpo del mensaje en la
// base (el código quedaría en claro), tarda hasta 10 s y sus reintentos no
// sirven para un código que vence en 10 minutos (lo correcto es pedir otro).
// correo.service sigue imponiendo TLS en producción, el plazo total y
// SMTP_DESTINATARIOS_PERMITIDOS.
//
// SESIÓN: la emite auth.service::emitirSesion, con la generación de sesión
// leída en la misma transacción, como los otros dos logins.
// ============================================================================
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const { JWT_SECRET } = require('../config/env');
const correoSvc = require('./correo.service');
const { emitirSesion } = require('./auth.service');
const { correoPermitido } = require('../utils/dominios.util');
const cod = require('../utils/codigoAcceso.util');

const CLAVE = cod.claveHmac(JWT_SECRET);
const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const RESPUESTA_SOLICITUD = 'Si el correo corresponde a una cuenta con acceso, recibirás un código en unos '
  + `segundos. Vence en ${cod.VIGENCIA_MINUTOS} minutos.`;
const RECHAZO = 'Código incorrecto o vencido. Revisa el último correo que recibiste o pide un código nuevo.';
// Contra esto se compara cuando no hay cuenta o código: mismo trabajo, nunca coincide.
const HUELLA_FICTICIA = Buffer.alloc(32);

function normalizarCorreo(correo) {
  const c = typeof correo === 'string' ? correo.trim().toLowerCase() : '';
  if (!c || c.length > 160 || !CORREO.test(c)) throw new AppError(400, 'Escribe un correo válido.');
  return c;
}

const auditar = (ejecutor, usuario, accion, detalle = {}) => ejecutor.query(
  'INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,$2,$3)', [usuario, accion, JSON.stringify(detalle)]);

// Serializa las operaciones sobre UN correo con un bloqueo consultivo cuya
// clave es el correo ENVIADO, exista o no la cuenta (LC2-01, revisión
// 2026-10-30-login-correo). Antes era FOR UPDATE sobre la fila de la cuenta:
// solo esperaba si la cuenta existía (y también tras una carga CSV o una
// sincronización, que bloquean la tabla), y esa espera la delataba. Ahora la
// espera es la misma para cualquier correo y solo la provocan peticiones
// simultáneas sobre ese mismo texto. La cuenta se lee después, sin bloquearla:
// si cambia a la vez (baja, rol, correo), su generación de sesión cambia y el
// token nace revocado (requireAuth), y el código está ligado al correo.
async function cuentaBloqueada(client, correo) {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('codigo-acceso:' || lower($1), 0))`, [correo]);
  const { rows } = await client.query(
    `SELECT cedula, nombre_completo, correo, rol, activo_app, sesion_generacion
       FROM colaboradores WHERE lower(correo) = lower($1)`, [correo]);
  return rows[0] || null;
}

async function tieneAcceso(client, cuenta) {
  if (!cuenta || !cuenta.rol || !cuenta.activo_app) return false;
  const { rows } = await client.query('SELECT dominios_correo FROM config_empresa LIMIT 1');
  return correoPermitido(cuenta.correo, rows[0]?.dominios_correo || []);
}

// Lo que pasa después de responder. Devuelve qué hizo (para las pruebas y el
// log); nunca lanza hacia la petición, que ya terminó.
async function procesarSolicitud(correo) {
  const preparado = await db.tx(async (client) => {
    const cuenta = await cuentaBloqueada(client, correo);
    if (!(await tieneAcceso(client, cuenta))) return { generado: false, motivo: 'sin_acceso' };

    // Reenvío: con un código vigente de menos de 60 s no se genera otro (la
    // interfaz ya lo impide; esto lo hace valer también por la API).
    const { rows: [reciente] } = await client.query(
      `SELECT 1 FROM codigos_acceso
        WHERE cedula = $1 AND usado_en IS NULL AND invalidado_en IS NULL
          AND creado_en > now() - make_interval(secs => $2)`, [cuenta.cedula, cod.REENVIO_SEGUNDOS]);
    if (reciente) return { generado: false, motivo: 'reenvio_temprano' };

    // Higiene: lo de más de un día de esta cuenta ya no sirve para nada.
    await client.query(`DELETE FROM codigos_acceso WHERE cedula = $1 AND creado_en < now() - interval '1 day'`,
      [cuenta.cedula]);
    // Uno vigente por cuenta: el anterior deja de valer (índice único parcial).
    await client.query(
      `UPDATE codigos_acceso SET invalidado_en = now()
        WHERE cedula = $1 AND usado_en IS NULL AND invalidado_en IS NULL`, [cuenta.cedula]);
    const codigo = cod.generarCodigo();
    await client.query(
      `INSERT INTO codigos_acceso (cedula, hash, expira_en)
       VALUES ($1, $2, now() + make_interval(mins => $3))`,
      [cuenta.cedula, cod.huella(CLAVE, { cedula: cuenta.cedula, correo: cuenta.correo, codigo }),
       cod.VIGENCIA_MINUTOS]);
    await auditar(client, cuenta.correo, 'codigo_acceso_solicitado');
    const { rows: [empresa] } = await client.query('SELECT nombre_sistema FROM config_empresa LIMIT 1');
    return { generado: true, para: cuenta.correo, codigo, nombreSistema: empresa?.nombre_sistema };
  });
  if (!preparado.generado) return preparado;

  // Después del COMMIT: si el envío falla, el código existe pero nadie lo
  // recibió; la persona pide otro a los 60 s.
  const { asunto, cuerpo } = cod.plantilla({ codigo: preparado.codigo, nombreSistema: preparado.nombreSistema });
  try {
    const r = await correoSvc.enviar({ para: preparado.para, asunto, cuerpo });
    await auditar(db, preparado.para, 'codigo_acceso_enviado', { modo: r?.modo || 'smtp' });
    return { generado: true, enviado: true };
  } catch (e) {
    const motivo = e.code === 'EDESTINO_NO_PERMITIDO' ? 'destinatario_no_permitido' : 'error_envio';
    // Sin destinatario ni mensaje del servidor SMTP en el log.
    console.error(`[login-correo] código no enviado: ${motivo}${e.code ? ` (${e.code})` : ''}`);
    await auditar(db, preparado.para, 'codigo_acceso_no_enviado', { motivo }).catch(() => {});
    return { generado: true, enviado: false, motivo };
  }
}

// Programador del trabajo en segundo plano (las pruebas lo sustituyen).
let programar = (fn) => setImmediate(fn);

// Verificar hace SIEMPRE las mismas sentencias, exista o no la cuenta, tenga o
// no código y sea cual sea el resultado (LC-01, revisión 2026-10-29-login-
// correo): bloquear y leer la cuenta, leer y bloquear su ÚLTIMO código, leer
// los dominios, UN UPDATE del código (sin fila si no hay) y UN evento en la
// bitácora. Antes, una cuenta inexistente hacía 2 consultas y una existente 4,
// y el tiempo distinguía unas de otras. Además, verificar() tarda al menos
// PISO_MS (abajo) en cualquier caso.
//
// Vencimiento con la hora REAL tras los bloqueos (LC-02): now() es la hora de
// INICIO de la transacción, y si la espera por el bloqueo de la cuenta cruzaba
// el vencimiento, el código seguía «en plazo». Se decide con clock_timestamp()
// al leer el código (ya con los bloqueos) y se vuelve a exigir al consumirlo.
// La espera por bloqueos está acotada (lock_timeout): si vence, el mismo 401.
async function verificarEnTx(correo, codigo) {
  return db.tx(async (client) => {
    await client.query(`SET LOCAL lock_timeout = '5s'`);
    const cuenta = await cuentaBloqueada(client, correo);
    const { rows: [ultimo] } = await client.query(
      `SELECT id, hash, intentos, usado_en IS NOT NULL AS usado, invalidado_en IS NOT NULL AS invalidado,
              expira_en > clock_timestamp() AS en_plazo
         FROM codigos_acceso WHERE cedula = $1 ORDER BY creado_en DESC, id DESC LIMIT 1 FOR UPDATE`,
      [cuenta?.cedula ?? '']);
    const { rows: [empresa] } = await client.query('SELECT dominios_correo FROM config_empresa LIMIT 1');
    const acceso = !!cuenta && !!cuenta.rol && cuenta.activo_app
      && correoPermitido(cuenta.correo, empresa?.dominios_correo || []);
    const vigente = ultimo && !ultimo.usado && !ultimo.invalidado ? ultimo : null;
    const calculada = cod.huella(CLAVE, { cedula: cuenta?.cedula || '', correo, codigo });
    const igual = cod.coincide(vigente ? vigente.hash : HUELLA_FICTICIA, calculada);

    // Decidir sin más consultas; después, una sola escritura del código.
    let motivo = null;
    let intentos = vigente ? vigente.intentos : 0;
    let invalidar = false;
    let consumir = false;
    if (!cuenta) motivo = 'sin_cuenta';
    else if (!vigente) {
      motivo = !ultimo ? 'sin_codigo' : ultimo.usado ? 'usado'
        : ultimo.intentos >= cod.MAX_INTENTOS ? 'agotado' : 'sin_codigo';
    } else if (!vigente.en_plazo) { motivo = 'vencido'; invalidar = true; }
    else if (!igual) {
      intentos += 1;
      invalidar = intentos >= cod.MAX_INTENTOS;
      motivo = invalidar ? 'agotado' : 'incorrecto';
    } else if (!acceso) { motivo = 'sin_acceso'; invalidar = true; }   // la cuenta tiene que tener acceso AHORA
    else consumir = true;

    // Tipos explícitos: el mismo $n como valor y en una comparación hace que
    // PostgreSQL deduzca tipos distintos (42P08; lo encontró la e2e). Sin
    // código vigente, id 0: no toca ninguna fila, pero cuesta lo mismo.
    const { rowCount } = await client.query(
      `UPDATE codigos_acceso
          SET intentos = $2::smallint,
              invalidado_en = CASE WHEN $3::boolean THEN now() ELSE invalidado_en END,
              usado_en = CASE WHEN $4::boolean THEN now() ELSE usado_en END
        WHERE id = $1 AND usado_en IS NULL AND invalidado_en IS NULL
          AND (NOT $4::boolean OR expira_en > clock_timestamp())`,
      [vigente ? vigente.id : 0, intentos, invalidar, consumir]);
    if (consumir && !rowCount) { consumir = false; motivo = 'vencido'; }

    if (consumir) {
      await auditar(client, cuenta.correo, 'login_correo');
      return { ok: true, sesion: emitirSesion(cuenta) };
    }
    await auditar(client, cuenta ? cuenta.correo : 'desconocido', 'login_correo_fallido', { motivo });
    return { ok: false };
  });
}

// Duración mínima de verificar(), con éxito o sin él (LC-01): tapa las
// diferencias de tiempo que queden (el bloqueo de una fila que existe, la
// emisión del token). No sustituye a hacer el mismo trabajo en todos los
// caminos: lo complementa.
let PISO_MS = 300;
const esperarHasta = (t) => new Promise((r) => setTimeout(r, Math.max(0, t - Date.now())));

module.exports = {
  RESPUESTA_SOLICITUD,
  RECHAZO,

  // Responde ya; el trabajo va detrás. Solo un correo mal escrito da 400.
  solicitar: (correoEntrada) => {
    const correo = normalizarCorreo(correoEntrada);
    programar(() => procesarSolicitud(correo).catch((e) => {
      console.error(`[login-correo] fallo al procesar una solicitud${e.code ? ` (${e.code})` : ''}`);
    }));
    return { mensaje: RESPUESTA_SOLICITUD };
  },

  verificar: async (correoEntrada, codigoEntrada) => {
    const correo = normalizarCorreo(correoEntrada);
    const codigo = typeof codigoEntrada === 'string' ? codigoEntrada.trim() : '';
    if (!cod.FORMATO_CODIGO.test(codigo)) throw new AppError(400, 'El código son 6 dígitos.');
    const inicio = Date.now();
    let r;
    try {
      r = await verificarEnTx(correo, codigo);
    } catch (e) {
      // Bloqueo que no llegó a tiempo: el mismo rechazo (el código no se tocó).
      if (e.code !== '55P03') throw e;
      r = { ok: false };
    } finally {
      await esperarHasta(inicio + PISO_MS);
    }
    if (!r.ok) throw new AppError(401, RECHAZO);
    return r.sesion;
  },

  procesarSolicitud,
  // Solo para pruebas.
  _usarProgramador: (fn) => { programar = fn; },
  _usarPiso: (ms) => { PISO_MS = ms; },
};
