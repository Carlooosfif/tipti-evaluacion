// ============================================================================
// utils/destinatariosPermitidos.util.js — A quién puede escribir un entorno
// que NO es producción (SMTP_DESTINATARIOS_PERMITIDOS)
// ----------------------------------------------------------------------------
// En desarrollo se puede apuntar el SMTP a un servidor real (Zoho) para probar
// la entrega. Pero la base de desarrollo está llena de datos de muestra con el
// dominio REAL de la empresa, y cualquier aviso de la outbox saldría hacia
// ellos. Esta lista dice a quién se permite escribir; el resto se cancela.
//
// Formato: entradas separadas por coma; cada una es un DOMINIO
// (`tipti-evaluacion.com`: cualquier buzón de ese dominio exacto, no de sus
// subdominios) o un CORREO exacto (`persona@gmail.com`). Sin distinguir
// mayúsculas. Un dominio de correo genérico completo (gmail.com, …) se
// rechaza: abriría el envío a millones de buzones ajenos; de esos dominios
// solo se admite el correo exacto.
//
// Funciones puras: las usan la validación de arranque (config/validar.js),
// el consumidor de la outbox y correo.service.js como última barrera.
// ============================================================================

const DOMINIOS_GENERICOS = Object.freeze(['gmail.com', 'outlook.com', 'hotmail.com', 'yahoo.com', 'icloud.com']);

// Hosts SMTP que ATRAPAN el correo sin entregarlo (Mailpit en Compose, o un
// servidor de pruebas local): con ellos no hace falta lista.
const HOSTS_DE_CAPTURA = Object.freeze(['mailpit', 'localhost', '127.0.0.1', '::1']);

// Una dirección SIMPLE y estricta, para la lista y para el destinatario. No
// basta con excluir separadores (DP-01, revisión 2026-10-29): nodemailer
// interpreta comentarios (`a(x)@d` -> `a@d`), grupos (`g:b@d` -> `b@d`) y
// quita controles, así que una dirección «permitida» podía acabar en el sobre
// SMTP como OTRA. Con solo letras, dígitos y `._%+-` en la parte local (sin
// punto al principio, al final ni doble) y un dominio de etiquetas simples,
// no hay nada que reinterpretar: lo validado es lo que va al RCPT TO.
//
// La sintaxis se comprueba sobre el texto ORIGINAL, ASCII y antes de pasarlo
// a minúsculas (DPV-01): toLowerCase() convierte caracteres Unicode en ASCII
// (U+212A, signo Kelvin -> `k`), así que validar después dejaba pasar una
// dirección que nodemailer envía tal cual, distinta de la comprobada. Las
// expresiones solo admiten ASCII; la `i` acepta mayúsculas ASCII.
const DOMINIO = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;
const LOCAL = /^[a-z0-9_%+-]+(\.[a-z0-9_%+-]+)*$/i;
function correoSimple(c) {
  const partes = c.split('@');
  return partes.length === 2 && partes[0].length <= 64 && LOCAL.test(partes[0]) && DOMINIO.test(partes[1]);
}

// Texto de la variable -> { dominios, correos, errores }. Las entradas vacías
// (comas de sobra) se ignoran.
function interpretarLista(texto) {
  const dominios = new Set();
  const correos = new Set();
  const errores = [];
  for (const crudo of String(texto ?? '').split(',')) {
    const original = crudo.trim();
    if (!original) continue;
    // Se valida el ORIGINAL; solo lo ya validado (ASCII) se pasa a minúsculas.
    const entrada = original.toLowerCase();
    if (original.includes('@')) {
      if (original.startsWith('@')) errores.push(`«${original}»: escribe el dominio sin @ (${original.slice(1)})`);
      else if (!correoSimple(original)) {
        errores.push(`«${original}» no es un correo simple (solo letras, dígitos y . _ % + - antes de la @)`);
      }
      else correos.add(entrada);
    } else if (!DOMINIO.test(original)) {
      errores.push(`«${original}» no es un dominio ni un correo válido`);
    } else if (DOMINIOS_GENERICOS.includes(entrada)) {
      errores.push(`«${entrada}» es un dominio de correo genérico: permite solo correos exactos (p. ej. persona@${entrada})`);
    } else {
      dominios.add(entrada);
    }
  }
  return { dominios, correos, errores };
}

const esHostDeCaptura = (host) => HOSTS_DE_CAPTURA.includes(String(host ?? '').trim().toLowerCase());

// ¿Se aplica el filtro? Solo fuera de producción y con una lista definida.
// (En producción debe estar vacía: lo impide el arranque.)
const filtroActivo = ({ produccion, lista }) => !produccion && (lista.dominios.size + lista.correos.size) > 0;

// ¿Puede salir un correo hacia `correo` con esta lista? Sin filtro, siempre.
// El destinatario se valida tal como se entregará a nodemailer: sin recortar
// espacios ni pasar a minúsculas antes (DPV-01).
function destinatarioPermitido(correo, { produccion, lista }) {
  if (!filtroActivo({ produccion, lista })) return true;
  const original = String(correo ?? '');
  if (!correoSimple(original)) return false;
  const c = original.toLowerCase();
  return lista.correos.has(c) || lista.dominios.has(c.slice(c.lastIndexOf('@') + 1));
}

module.exports = { DOMINIOS_GENERICOS, HOSTS_DE_CAPTURA, interpretarLista, esHostDeCaptura,
                   filtroActivo, destinatarioPermitido, correoSimple };
