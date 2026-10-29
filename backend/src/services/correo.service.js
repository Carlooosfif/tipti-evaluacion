// ============================================================================
// services/correo.service.js — Transporte de correo. SOLO transporte.
// ----------------------------------------------------------------------------
//   * SMTP_HOST definido  -> nodemailer real (producción, o Mailpit en dev)
//   * sin SMTP_HOST       -> modo consola: NO sale nada, solo se registra en
//                            el log. Fuera de producción únicamente: allí el
//                            arranque lo impide (config/validar.js).
//
// M-15: antes este módulo enviaba y además escribía 'correo_enviado' en la
// bitácora, también en modo consola — una operación podía aparentar una
// notificación que nunca llegó. Ahora nadie llama aquí desde una petición:
// las notificaciones se ENCOLAN en notificaciones_outbox dentro de la
// transacción de negocio y las despacha services/outbox.consumidor.js, que es
// quien registra en bitácora lo que de verdad pasó, distinguiendo
// 'correo_enviado' (smtp) de 'correo_simulado' (consola). Por eso enviar()
// devuelve el modo en vez de auditar por su cuenta.
//
// ----------------------------------------------------------------------------
// H6 (revisión 2026-10-21) — TLS OBLIGATORIO EN PRODUCCIÓN
// ----------------------------------------------------------------------------
// nodemailer solo usa STARTTLS si el servidor lo ANUNCIA: uno que no lo anuncie
// (o un intermediario que borre el anuncio) recibía AUTH y el mensaje en claro.
// En producción, opcionesTransporte() impone: TLS implícito si SMTP_SECURE, y
// si no, requireTLS (sin STARTTLS el envío FALLA antes de autenticarse). En
// ambos casos se verifica el certificado contra el host (rejectUnauthorized,
// servername) con TLS 1.2 como mínimo. Lo impone el CÓDIGO, no solo la
// validación de arranque: aunque esta se saltara, el transporte de producción
// no habla en claro. Mailpit sin TLS solo existe fuera de producción.
//
// ----------------------------------------------------------------------------
// H7 — PLAZO TOTAL QUE CIERRA EL TRANSPORTE
// ----------------------------------------------------------------------------
// Los plazos de nodemailer son por fase, y socketTimeout es de INACTIVIDAD: un
// servidor que gotea bytes lo reinicia sin fin, y el consumidor (secuencial)
// se quedaba ocupado indefinidamente. nodemailer 9 no acepta AbortSignal ni
// expone la conexión de un sendMail; sí ofrece el gancho público `getSocket`
// (pensado para proxies): si devuelve { connection }, la conexión SMTP usa ESE
// socket, con TLS implícito o STARTTLS montados ENCIMA de él. Así que el
// socket lo abrimos nosotros —también la resolución DNS queda dentro del
// plazo— y, al vencer SMTP_PLAZO_TOTAL_SEGUNDOS, lo DESTRUIMOS: nodemailer
// emite su error y sendMail rechaza. No es un Promise.race que deja el envío
// vivo detrás: cuando enviar() rechaza por plazo, la conexión ya está cerrada.
// Un transporte por envío (no hay pool) para que cada plazo sea de su envío.
// ============================================================================
const crypto = require('crypto');
const net = require('net');
const nodemailer = require('nodemailer');
const { SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, SMTP_FROM,
        SMTP_PLAZO_TOTAL_SEGUNDOS, SMTP_DESTINATARIOS_PERMITIDOS, esProduccion } = require('../config/env');
const { interpretarLista, destinatarioPermitido } = require('../utils/destinatariosPermitidos.util');

// Plazos por fase: siguen sirviendo para fallar PRONTO cuando una fase se
// cuelga. El máximo de un envío completo lo pone el plazo total.
const TIEMPOS_SMTP = Object.freeze({
  dnsTimeout: 5_000,
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 20_000,
});

// Tras destruir el socket, nodemailer responde en el acto. Si por un defecto
// suyo no lo hiciera, enviar() rechaza igual pasado este margen: el socket ya
// está cerrado, así que no queda nada enviando detrás.
const MARGEN_TRAS_CIERRE_MS = 2_000;

const CONFIG = Object.freeze({
  host: SMTP_HOST, port: SMTP_PORT, secure: SMTP_SECURE, user: SMTP_USER, pass: SMTP_PASS,
  from: SMTP_FROM, plazoTotalMs: SMTP_PLAZO_TOTAL_SEGUNDOS * 1000, produccion: esProduccion,
});

// Fuera de producción, a quién se permite escribir (la lista ya la validó el
// arranque). Sin lista, o en producción, a todos.
const LISTA = interpretarLista(SMTP_DESTINATARIOS_PERMITIDOS);
const permitido = (correo) => destinatarioPermitido(correo, { produccion: esProduccion, lista: LISTA });

// Opciones de nodemailer para una configuración. Pura: la prueban los tests
// tal cual (H6).
function opcionesTransporte(cfg) {
  const conTls = cfg.produccion || cfg.secure;
  return {
    host: cfg.host,
    port: cfg.port,
    secure: !!cfg.secure,
    // STARTTLS obligatorio en producción cuando no hay TLS implícito: sin el
    // anuncio del servidor, el envío falla antes de mandar AUTH.
    requireTLS: !!cfg.produccion && !cfg.secure,
    ignoreTLS: false,
    auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
    // `ca` solo lo pasan las pruebas (servidor TLS local con su propio
    // certificado); CONFIG nunca lo lleva, así que en producción valen las CA
    // del sistema.
    ...(conTls ? { tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2', servername: cfg.host,
                          ...(cfg.ca ? { ca: cfg.ca } : {}) } } : {}),
    ...TIEMPOS_SMTP,
  };
}

const modo = () => (CONFIG.host ? 'smtp' : 'consola');

// Message-ID estable derivado de la clave de idempotencia de la outbox: si un
// correo se reenvía (el proceso murió entre enviar y registrar el resultado),
// sale con el MISMO identificador y el receptor puede reconocer el duplicado.
// Se usa un hash porque la clave lleva ':' y una cédula, que no caben (ni
// deben exponerse) en la parte izquierda de un Message-ID.
function messageIdDesdeClave(clave, from = CONFIG.from) {
  const hash = crypto.createHash('sha256').update(String(clave)).digest('hex').slice(0, 32);
  const dominio = (String(from).split('@')[1] || 'evaluaciones.local').trim();
  return `<${hash}@${dominio}>`;
}

const errorPlazo = () => Object.assign(
  new Error('Plazo total de envío SMTP vencido: conexión cerrada'), { code: 'EPLAZO_TOTAL' });

// Envío con plazo total. `cfg` y `lookup` solo cambian en pruebas (servidor
// SMTP local, DNS que no responde); en producción rige CONFIG.
function enviarConPlazo(cfg, mensaje, { lookup } = {}) {
  return new Promise((resolve, reject) => {
    let socket = null;
    let vencido = false;
    let terminado = false;
    let margen = null;
    const terminar = (err) => {
      if (terminado) return;
      terminado = true;
      clearTimeout(plazo);
      clearTimeout(margen);
      if (err) reject(err); else resolve({ modo: 'smtp' });
    };
    const plazo = setTimeout(() => {
      vencido = true;
      if (socket) socket.destroy(errorPlazo());
      margen = setTimeout(() => terminar(errorPlazo()), MARGEN_TRAS_CIERRE_MS);
      margen.unref();
    }, cfg.plazoTotalMs);
    plazo.unref();

    const transporte = nodemailer.createTransport({
      ...opcionesTransporte(cfg),
      getSocket(_opts, devolver) {
        if (vencido) return devolver(errorPlazo());
        socket = net.connect({ host: cfg.host, port: cfg.port, ...(lookup ? { lookup } : {}) });
        // Tras el handshake TLS, nodemailer retira sus manejadores de este
        // socket plano. Destruirlo con un error sin nadie escuchando sería una
        // excepción no capturada: este manejador permanente lo evita. El error
        // en sí le llega a nodemailer por el cierre del socket TLS de encima.
        socket.on('error', () => {});
        let entregado = false;
        const entregar = (err) => {
          if (entregado) return;
          entregado = true;
          clearTimeout(conexion);
          if (err) devolver(err); else devolver(null, { connection: socket });
        };
        // Con un socket propio, nodemailer no aplica su connectionTimeout:
        // se aplica aquí, con el mismo valor.
        const conexion = setTimeout(() => socket.destroy(Object.assign(
          new Error('Tiempo de conexión agotado'), { code: 'ETIMEDOUT' })), TIEMPOS_SMTP.connectionTimeout);
        conexion.unref();
        socket.once('connect', () => entregar(null));
        socket.once('error', (e) => entregar(vencido ? errorPlazo() : e));
        return undefined;
      },
    });
    transporte.sendMail(mensaje).then(() => terminar(null), (e) => terminar(vencido ? errorPlazo() : e));
  });
}

async function enviar({ para, asunto, cuerpo, clave }) {
  // Última barrera de SMTP_DESTINATARIOS_PERMITIDOS: el consumidor de la
  // outbox ya cancela antes de llegar aquí, pero ningún otro camino puede
  // escribir a un destinatario no permitido. Sin el destinatario en el error.
  if (!permitido(para)) {
    throw Object.assign(new Error('Destinatario no permitido en este entorno (SMTP_DESTINATARIOS_PERMITIDOS)'),
      { code: 'EDESTINO_NO_PERMITIDO' });
  }
  if (!CONFIG.host) {
    // Sin destinatario ni asunto en el log: el asunto puede llevar el nombre
    // de un evaluado.
    console.log('[correo:consola] SIMULADO (sin SMTP_HOST)');
    return { modo: 'consola' };
  }
  return enviarConPlazo(CONFIG, {
    from: CONFIG.from,
    to: para, subject: asunto, text: cuerpo,
    ...(clave ? { messageId: messageIdDesdeClave(clave) } : {}),
  });
}

module.exports = { enviar, enviarConPlazo, opcionesTransporte, modo, messageIdDesdeClave, permitido,
                   TIEMPOS_SMTP, MARGEN_TRAS_CIERRE_MS, CONFIG };
