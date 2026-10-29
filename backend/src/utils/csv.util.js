// ============================================================================
// utils/csv.util.js — Lectura de CSV tal como los exporta Excel en Windows
// ----------------------------------------------------------------------------
// Funciones puras (Buffer -> filas), sin dependencias: ver
// tests/csv.util.test.js, incluidos archivos reales exportados con Excel.
//
//   * Codificación: con BOM, UTF-8. Sin BOM se intenta UTF-8 ESTRICTO y, si
//     no es UTF-8 válido, Windows-1252 (el «CSV (delimitado por comas)» de
//     Excel en Windows). Probar UTF-8 primero es seguro: un texto en 1252 con
//     tildes casi nunca es UTF-8 válido por casualidad, y uno sin tildes se lee
//     igual en ambas. UTF-16 («Texto Unicode») y un .xlsx se rechazan con un
//     mensaje que dice qué guardar en su lugar.
//   * Separador: ';' (Excel con configuración regional en español) o ',',
//     detectado en la cabecera, fuera de comillas.
//   * Parser RFC 4180: comillas, comillas escapadas (""), separadores y saltos
//     de línea dentro de un campo, CRLF o LF.
//
// Los errores son de ARCHIVO (no se puede leer): AppError 400 con un mensaje
// para el usuario. Los errores de una FILA los decide quien interpreta los
// datos (cargaColaboradores.util.js).
// ============================================================================
const { AppError } = require('../middleware/error');

const LIMITE_BYTES = 1024 * 1024;   // 1 MB: Tipti (292 filas) ocupa ~60 KB
const LIMITE_FILAS = 5000;          // filas de datos, sin la cabecera

const decodificadorUtf8 = new TextDecoder('utf-8', { fatal: true });
const decodificador1252 = new TextDecoder('windows-1252');

function decodificar(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new AppError(400, 'El archivo está vacío');
  if (buffer.length > LIMITE_BYTES) {
    throw new AppError(413, `El archivo supera el límite de ${LIMITE_BYTES / 1024 / 1024} MB`);
  }
  if (buffer[0] === 0x50 && buffer[1] === 0x4b) {   // "PK": un ZIP, o sea un .xlsx
    throw new AppError(400,
      'El archivo es un libro de Excel (.xlsx), no un CSV. En Excel: Archivo > Guardar como > «CSV UTF-8».');
  }
  const utf16 = (buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff);
  if (utf16 || buffer.includes(0x00)) {
    throw new AppError(400,
      'El archivo está en UTF-16 («Texto Unicode»). En Excel: Archivo > Guardar como > «CSV UTF-8».');
  }
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    try {
      return { texto: decodificadorUtf8.decode(buffer.subarray(3)), codificacion: 'UTF-8 con BOM' };
    } catch {
      throw new AppError(400, 'El archivo dice ser UTF-8 pero contiene caracteres que no lo son');
    }
  }
  try {
    return { texto: decodificadorUtf8.decode(buffer), codificacion: 'UTF-8' };
  } catch {
    return { texto: decodificador1252.decode(buffer), codificacion: 'Windows-1252' };
  }
}

// Cuenta los candidatos fuera de comillas en la primera línea lógica.
function detectarSeparador(texto) {
  const cuentas = { ';': 0, ',': 0 };
  let enComillas = false;
  for (const ch of texto) {
    if (ch === '"') enComillas = !enComillas;
    else if (!enComillas && (ch === '\n' || ch === '\r')) break;
    else if (!enComillas && ch in cuentas) cuentas[ch] += 1;
  }
  if (cuentas[';'] === cuentas[',']) {
    if (cuentas[';'] === 0) return ';';   // una sola columna: el separador no importa
    throw new AppError(400,
      'No se pudo reconocer el separador: la cabecera tiene tantos ";" como ",". Usa uno solo.');
  }
  return cuentas[';'] > cuentas[','] ? ';' : ',';
}

// Devuelve los registros como arrays de campos. `numero` es la fila tal como
// la numera Excel (la cabecera es la 1), no la línea del archivo: un campo con
// salto de línea ocupa varias líneas pero es una sola fila.
function parsear(texto, separador) {
  const registros = [];
  let campo = '';
  let campos = [];
  let enComillas = false;
  let i = 0;
  const cerrarRegistro = () => {
    campos.push(campo);
    registros.push(campos);
    campos = [];
    campo = '';
  };
  // Tras la comilla de CIERRE solo vale un separador o un fin de registro
  // (CSV-04, revisión 2026-10-28-carga-csv): antes `"Ana"Maria` se leía en
  // silencio como `AnaMaria`. Un archivo mal escapado se rechaza diciendo dónde.
  let recienCerrado = false;
  while (i < texto.length) {
    const ch = texto[i];
    if (enComillas) {
      if (ch === '"') {
        if (texto[i + 1] === '"') { campo += '"'; i += 2; continue; }
        enComillas = false; recienCerrado = true; i += 1; continue;
      }
      campo += ch; i += 1; continue;
    }
    if (recienCerrado && ch !== separador && ch !== '\r' && ch !== '\n') {
      throw new AppError(400,
        `Hay texto después de unas comillas de cierre en la fila ${registros.length + 1} ` +
        `(campo ${campos.length + 1}): dentro de un campo entre comillas, una comilla se escribe "".`);
    }
    recienCerrado = false;
    if (ch === '"' && campo === '') { enComillas = true; i += 1; continue; }
    if (ch === separador) { campos.push(campo); campo = ''; i += 1; continue; }
    if (ch === '\r' || ch === '\n') {
      cerrarRegistro();
      i += (ch === '\r' && texto[i + 1] === '\n') ? 2 : 1;
      continue;
    }
    campo += ch; i += 1;
  }
  if (enComillas) {
    throw new AppError(400,
      `Hay unas comillas sin cerrar a partir de la fila ${registros.length + 1}: revisa ese campo`);
  }
  if (campo !== '' || campos.length) cerrarRegistro();
  return registros.map((c, idx) => ({ numero: idx + 1, campos: c }));
}

const registroVacio = (r) => r.campos.every((c) => c.trim() === '');

// Buffer -> { codificacion, separador, cabecera, filas: [{ numero, campos }] }.
// Las filas totalmente vacías (las que Excel deja al final, o ";;;;") se
// ignoran; las demás conservan su número de fila de Excel.
function leerCsv(buffer) {
  const { texto, codificacion } = decodificar(buffer);
  const separador = detectarSeparador(texto);
  const registros = parsear(texto, separador).filter((r) => !registroVacio(r));
  if (!registros.length) throw new AppError(400, 'El archivo está vacío');
  const [cabecera, ...filas] = registros;
  if (!filas.length) throw new AppError(400, 'El archivo solo tiene la cabecera: no hay filas que cargar');
  if (filas.length > LIMITE_FILAS) {
    throw new AppError(413, `El archivo tiene ${filas.length} filas; el máximo es ${LIMITE_FILAS}`);
  }
  return { codificacion, separador, cabecera: cabecera.campos, filas };
}

// Un campo para la PLANTILLA que se descarga: entre comillas si lo necesita.
function campoCsv(valor, separador) {
  const s = valor == null ? '' : String(valor);
  return /["\r\n]/.test(s) || s.includes(separador) ? `"${s.replace(/"/g, '""')}"` : s;
}

module.exports = { LIMITE_BYTES, LIMITE_FILAS, decodificar, detectarSeparador, parsear, leerCsv, campoCsv };
