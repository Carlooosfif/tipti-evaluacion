// ============================================================================
// utils/catalogoCompetencias.util.js — Normaliza y valida el catálogo de
// competencias de un formato antes de reemplazarlo
// ----------------------------------------------------------------------------
// Bug «al agregar una competencia, no se guarda» (bitácora 2026-10-29): el
// editor deja crear filas vacías («Agregar competencia», «Agregar ítem»), el
// backend rechazaba el catálogo ENTERO con un mensaje genérico, y el aviso se
// pintaba fuera de la vista. Otros casos se guardaban mal: ítems vacíos,
// nombres de solo espacios, un nombre repetido (que el editor después mostraba
// fundido con el otro) o un nombre de más de 80 caracteres (un 500).
//
// Esta función es la ÚNICA regla, y es pura para poder probarla sin base. El
// frontend aplica la misma antes de enviar (PanelAdmin.jsx) para señalar el
// campo; la base la impone con CHECK y un índice único (schema.sql). El primer
// problema encontrado se devuelve con su posición exacta: { indice, campo,
// item?, motivo, duplicado_de? }, índices desde 0 como el arreglo recibido.
//
// El reemplazo sigue siendo de todo o nada (transacción en config.repo.js):
// un catálogo a medias sería peor que ninguno.
// ============================================================================
const LARGO_MAXIMO_NOMBRE = 80;   // catalogo_competencias.competencia VARCHAR(80)

const MENSAJES = {
  vacio_lista: 'El catálogo no puede quedar vacío: debe tener al menos una competencia',
  formato: 'Cada competencia debe ser un objeto con nombre e ítems',
  nombre_vacio: 'La competencia no tiene nombre',
  nombre_largo: `El nombre de la competencia supera ${LARGO_MAXIMO_NOMBRE} caracteres`,
  nombre_duplicado: 'Ya hay otra competencia con ese nombre en este formato',
  sin_items: 'La competencia no tiene ningún ítem observable',
  item_vacio: 'Hay un ítem observable vacío',
  caracter_invalido: 'El texto contiene un carácter no permitido (NUL)',
};

// «Blanco», con UNA definición compartida (revisión 2026-10-28-competencias,
// C1): es la de String.trim(), escrita EXPLÍCITAMENTE para que sea la misma
// lista que public.recortar_blancos() en schema.sql y en la migración, y que
// el espejo del frontend. Un test compara las cuatro. Antes JavaScript usaba
// trim() y la base btrim() a secas, que solo quita el espacio ordinario: un
// nombre de solo tabuladores pasaba el CHECK de la base.
const BLANCOS = [' ', '\t', '\n', '\u000B', '\f', '\r', ' ', ' ',
  ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ',
  ' ', ' ', ' ', ' ', '　', '﻿'];
const clase = BLANCOS.map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
const EXTREMOS = new RegExp(`^[${clase}]+|[${clase}]+$`, 'g');
const recortar = (v) => v.replace(EXTREMOS, '');

const texto = (v) => (typeof v === 'string' ? recortar(v) : '');
// PostgreSQL no admite el carácter NUL en un texto: rechazaría la escritura
// (22021) y sería un 500 (revisión 2026-10-28-competencias, C3).
const tieneNul = (v) => typeof v === 'string' && v.includes('\u0000');

// Devuelve { catalogo } con los textos recortados, o { error } con el primer
// problema: { mensaje, detalle: { indice, campo, item?, motivo, duplicado_de? } }.
function validarCatalogo(competencias) {
  const fallo = (motivo, detalle = {}) => ({ error: { mensaje: MENSAJES[motivo], detalle: { motivo, ...detalle } } });
  if (!Array.isArray(competencias) || !competencias.length) return fallo('vacio_lista', { campo: 'competencias' });

  const vistos = new Map();   // nombre en minúsculas -> índice
  const catalogo = [];
  for (const [indice, c] of competencias.entries()) {
    if (!c || typeof c !== 'object') return fallo('formato', { indice, campo: 'competencia' });
    if (tieneNul(c.competencia)) return fallo('caracter_invalido', { indice, campo: 'competencia' });
    const nombre = texto(c.competencia);
    if (!nombre) return fallo('nombre_vacio', { indice, campo: 'competencia' });
    if (nombre.length > LARGO_MAXIMO_NOMBRE) {
      return fallo('nombre_largo', { indice, campo: 'competencia', maximo: LARGO_MAXIMO_NOMBRE });
    }
    const clave = nombre.toLowerCase();
    if (vistos.has(clave)) {
      return fallo('nombre_duplicado', { indice, campo: 'competencia', duplicado_de: vistos.get(clave) });
    }
    vistos.set(clave, indice);
    if (!Array.isArray(c.items) || !c.items.length) return fallo('sin_items', { indice, campo: 'items' });
    const items = [];
    for (const [item, valor] of c.items.entries()) {
      if (tieneNul(valor)) return fallo('caracter_invalido', { indice, campo: 'items', item });
      const descripcion = texto(valor);
      if (!descripcion) return fallo('item_vacio', { indice, campo: 'items', item });
      items.push(descripcion);
    }
    catalogo.push({ competencia: nombre, items });
  }
  return { catalogo };
}

module.exports = { validarCatalogo, recortar, BLANCOS, LARGO_MAXIMO_NOMBRE, MENSAJES };
