// ============================================================================
// utils/codigoAcceso.util.js — Código de acceso por correo (AUTH_MODE=correo)
// ----------------------------------------------------------------------------
// Funciones puras: generar el código, su huella y la comparación, y el texto
// del correo. El servicio (services/loginCorreo.service.js) decide cuándo.
// Plan: docs/revisiones/2026-10-29-login-correo-plan.md.
//
// Por qué HMAC y no un hash simple: el código tiene 6 dígitos, un millón de
// valores. Con SHA-256 a secas, quien obtuviera la tabla los probaría todos en
// un instante. Con HMAC hace falta además la CLAVE, que no está en la base: se
// deriva de JWT_SECRET con HKDF y una etiqueta propia (separación de claves:
// la misma clave de firma no se usa para dos cosas).
//
// La huella une cédula, correo y código: un código solo vale para la cuenta y
// el correo a los que se envió. Si el correo de la cuenta cambia, deja de valer.
// ============================================================================
const crypto = require('crypto');

const DIGITOS = 6;
const VIGENCIA_MINUTOS = 10;
const MAX_INTENTOS = 5;
const REENVIO_SEGUNDOS = 60;
const FORMATO_CODIGO = /^\d{6}$/;

const ETIQUETA_CLAVE = 'tipti-evaluacion/codigo-acceso/v1';

function claveHmac(secreto) {
  if (!secreto) throw new Error('codigoAcceso: falta el secreto para derivar la clave');
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(String(secreto)), Buffer.alloc(0),
    Buffer.from(ETIQUETA_CLAVE), 32));
}

// Uniforme en [0, 10^6): randomInt evita el sesgo del módulo.
const generarCodigo = () => String(crypto.randomInt(0, 10 ** DIGITOS)).padStart(DIGITOS, '0');

function huella(clave, { cedula, correo, codigo }) {
  return crypto.createHmac('sha256', clave)
    .update(`${cedula}\n${String(correo).trim().toLowerCase()}\n${codigo}`)
    .digest();
}

// Comparación en tiempo constante. Las dos huellas miden siempre 32 bytes; si
// la guardada no (no debería: CHECK en la base), falla sin comparar.
function coincide(guardada, calculada) {
  const a = Buffer.isBuffer(guardada) ? guardada : Buffer.from(guardada || []);
  return a.length === calculada.length && crypto.timingSafeEqual(a, calculada);
}

// El correo: solo el código y su vigencia. Ni nombre, ni rol, ni enlace con
// datos de la cuenta.
function plantilla({ codigo, nombreSistema }) {
  return {
    asunto: 'Tu código de acceso',
    cuerpo: `Tu código para entrar en ${nombreSistema || 'el sistema de evaluación'} es: ${codigo}\n\n`
      + `Vence en ${VIGENCIA_MINUTOS} minutos y solo sirve una vez.\n`
      + 'Si no lo pediste, ignora este mensaje: nadie puede entrar sin el código.\n',
  };
}

module.exports = { DIGITOS, VIGENCIA_MINUTOS, MAX_INTENTOS, REENVIO_SEGUNDOS, FORMATO_CODIGO,
                   claveHmac, generarCodigo, huella, coincide, plantilla };
