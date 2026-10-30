// ============================================================================
// utils/dominios.util.js — Dominios de correo con acceso a la instalación
// ----------------------------------------------------------------------------
// Una instalación puede admitir varios dominios (filiales, un cambio de dominio
// a medio migrar). Funciones puras: las usan el login, la creación de cuentas y
// la configuración de dominios, y se prueban sin base de datos.
//
// La coincidencia es EXACTA sobre lo que va después de la '@'. Con un
// `endsWith('tipti.market')` a secas, 'ana@eviltipti.market' pasaría.
//
// Correos exactos (D1, plan del seed 2026-10-29). Una entrada con '@' en medio
// (`persona@gmail.com`) admite SOLO ese correo, no su dominio: así una cuenta
// personal puede entrar sin abrir gmail.com entero. Es el mismo formato que
// SMTP_DESTINATARIOS_PERMITIDOS. Un '@' INICIAL sigue significando dominio
// (`@tipti.ec` = `tipti.ec`), como siempre. Las entradas exactas son datos de
// personas: no salen en el endpoint público ni en los mensajes de error (ver
// soloDominios / textoPermitidos).
// ============================================================================

const DOMINIO_VALIDO = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;
// Parte local simple (solo ASCII): lo que se valida es lo que se compara.
const LOCAL_VALIDO = /^[a-z0-9_%+-]+(\.[a-z0-9_%+-]+)*$/;

const esCorreoExacto = (entrada) => String(entrada).includes('@');

// Normaliza una lista recibida del cliente: minúsculas, sin espacios, sin '@'
// inicial, sin vacíos ni duplicados. Devuelve { dominios, invalidos }; en
// `dominios` van también los correos exactos (es la lista que se guarda).
function normalizarDominios(lista) {
  const entrada = Array.isArray(lista) ? lista : [];
  const vistos = new Set();
  const dominios = [];
  const invalidos = [];
  for (const crudo of entrada) {
    const original = String(crudo ?? '').trim().replace(/^@/, '');
    if (!original) continue;
    // ASCII antes de pasar a minúsculas: toLowerCase() convierte algunos
    // caracteres Unicode en ASCII (U+212A -> 'k') y validaría otra cosa.
    // eslint-disable-next-line no-control-regex
    const d = /^[\x21-\x7e]+$/.test(original) ? original.toLowerCase() : null;
    let valido = false;
    if (d && esCorreoExacto(d)) {
      const partes = d.split('@');
      valido = partes.length === 2 && partes[0].length <= 64
        && LOCAL_VALIDO.test(partes[0]) && DOMINIO_VALIDO.test(partes[1]);
    } else if (d) {
      valido = DOMINIO_VALIDO.test(d);
    }
    if (!valido) { invalidos.push(String(crudo)); continue; }
    if (!vistos.has(d)) { vistos.add(d); dominios.push(d); }
  }
  return { dominios, invalidos };
}

function dominioDe(correo) {
  const s = String(correo || '').trim().toLowerCase();
  const i = s.lastIndexOf('@');
  return i === -1 ? '' : s.slice(i + 1);
}

const normalizada = (lista) => (lista || []).map((x) => String(x).trim().toLowerCase());
const soloDominios = (lista) => normalizada(lista).filter((x) => !esCorreoExacto(x));
const soloCorreos = (lista) => normalizada(lista).filter(esCorreoExacto);

// Un correo entra si su dominio está en la lista o si figura él mismo, exacto.
function correoPermitido(correo, lista) {
  const d = dominioDe(correo);
  if (!d) return false;
  const c = String(correo).trim().toLowerCase();
  return soloDominios(lista).includes(d) || soloCorreos(lista).includes(c);
}

// Dominios cuyo claim `hd` de Google se admite en el login: los dominios de la
// lista y el de cada correo exacto (la cuenta corporativa de ese correo trae
// su propio dominio como `hd`).
const dominiosParaHd = (lista) => [...new Set([...soloDominios(lista), ...soloCorreos(lista).map(dominioDe)])];

// Texto para un mensaje: los dominios, sin revelar los correos exactos.
function textoPermitidos(lista) {
  const dominios = soloDominios(lista).map((d) => `@${d}`).join(', ');
  const n = soloCorreos(lista).length;
  if (!n) return dominios;
  const extra = `${n} correo(s) autorizado(s) individualmente`;
  return dominios ? `${dominios} y ${extra}` : extra;
}

module.exports = { DOMINIO_VALIDO, normalizarDominios, dominioDe, correoPermitido,
                   soloDominios, soloCorreos, dominiosParaHd, textoPermitidos };
