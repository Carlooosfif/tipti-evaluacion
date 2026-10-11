// ============================================================================
// utils/dominios.util.js — Dominios de correo con acceso a la instalación
// ----------------------------------------------------------------------------
// Una instalación puede admitir varios dominios (filiales, un cambio de dominio
// a medio migrar). Funciones puras: las usan el login, la creación de cuentas y
// la configuración de dominios, y se prueban sin base de datos.
//
// La coincidencia es EXACTA sobre lo que va después de la '@'. Con un
// `endsWith('tipti.market')` a secas, 'ana@eviltipti.market' pasaría.
// ============================================================================

const DOMINIO_VALIDO = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;

// Normaliza una lista recibida del cliente: minúsculas, sin espacios, sin '@'
// inicial, sin vacíos ni duplicados. Devuelve { dominios, invalidos }.
function normalizarDominios(lista) {
  const entrada = Array.isArray(lista) ? lista : [];
  const vistos = new Set();
  const dominios = [];
  const invalidos = [];
  for (const crudo of entrada) {
    const d = String(crudo ?? '').trim().toLowerCase().replace(/^@/, '');
    if (!d) continue;
    if (!DOMINIO_VALIDO.test(d)) { invalidos.push(String(crudo)); continue; }
    if (!vistos.has(d)) { vistos.add(d); dominios.push(d); }
  }
  return { dominios, invalidos };
}

function dominioDe(correo) {
  const s = String(correo || '').trim().toLowerCase();
  const i = s.lastIndexOf('@');
  return i === -1 ? '' : s.slice(i + 1);
}

function correoPermitido(correo, dominios) {
  const d = dominioDe(correo);
  return !!d && (dominios || []).map((x) => String(x).toLowerCase()).includes(d);
}

module.exports = { DOMINIO_VALIDO, normalizarDominios, dominioDe, correoPermitido };
