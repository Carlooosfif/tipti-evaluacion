// ============================================================================
// competencias.js — Espejo de backend/src/utils/catalogoCompetencias.util.js
// ----------------------------------------------------------------------------
// La MISMA regla que el backend, para señalar el campo exacto ANTES de enviar
// (bug «al agregar una competencia, no se guarda», bitácora 2026-10-29). El
// backend sigue siendo quien decide: si este espejo se desincronizara, el
// servidor responde 400 con el mismo detalle { indice, campo, item, motivo } y
// el editor lo señala igual.
//
// A diferencia del backend, devuelve TODOS los problemas (no solo el primero):
// en pantalla se marcan todos los campos a la vez.
// ============================================================================
export const LARGO_MAXIMO_NOMBRE = 80;

export const MENSAJES = {
  vacio_lista: 'El catálogo no puede quedar vacío: debe tener al menos una competencia',
  nombre_vacio: 'La competencia no tiene nombre',
  nombre_largo: `El nombre supera ${LARGO_MAXIMO_NOMBRE} caracteres`,
  nombre_duplicado: 'Ya hay otra competencia con ese nombre en este formato',
  sin_items: 'La competencia no tiene ningún ítem observable',
  item_vacio: 'Ítem observable vacío',
  caracter_invalido: 'Contiene un carácter no permitido (NUL)',
  rechazo_base: 'La base rechazó el catálogo',
};

// Misma lista EXPLÍCITA de blancos que el backend y public.recortar_blancos()
// de la base (revisión 2026-10-28-competencias, C1); un test del backend
// comprueba que coinciden.
export const BLANCOS = [' ', '\t', '\n', '\u000B', '\f', '\r', ' ', ' ',
  ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ',
  ' ', ' ', ' ', ' ', '　', '﻿'];
const clase = BLANCOS.map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
const EXTREMOS = new RegExp(`^[${clase}]+|[${clase}]+$`, 'g');

const texto = (v) => (typeof v === 'string' ? v.replace(EXTREMOS, '') : '');
const tieneNul = (v) => typeof v === 'string' && v.includes('\u0000');

export function problemasCatalogo(competencias) {
  if (!Array.isArray(competencias) || !competencias.length) {
    return [{ motivo: 'vacio_lista', campo: 'competencias' }];
  }
  const problemas = [];
  const vistos = new Map();
  competencias.forEach((c, indice) => {
    const nombre = texto(c?.competencia);
    if (tieneNul(c?.competencia)) problemas.push({ motivo: 'caracter_invalido', indice, campo: 'competencia' });
    else if (!nombre) problemas.push({ motivo: 'nombre_vacio', indice, campo: 'competencia' });
    else if (nombre.length > LARGO_MAXIMO_NOMBRE) problemas.push({ motivo: 'nombre_largo', indice, campo: 'competencia' });
    else if (vistos.has(nombre.toLowerCase())) {
      problemas.push({ motivo: 'nombre_duplicado', indice, campo: 'competencia', duplicado_de: vistos.get(nombre.toLowerCase()) });
    } else vistos.set(nombre.toLowerCase(), indice);
    const items = Array.isArray(c?.items) ? c.items : [];
    if (!items.length) problemas.push({ motivo: 'sin_items', indice, campo: 'items' });
    items.forEach((it, item) => {
      if (tieneNul(it)) problemas.push({ motivo: 'caracter_invalido', indice, campo: 'items', item });
      else if (!texto(it)) problemas.push({ motivo: 'item_vacio', indice, campo: 'items', item });
    });
  });
  return problemas;
}

// Texto para el aviso junto al botón, con la posición en lenguaje de usuario.
export function describirProblema(p, competencias) {
  const base = MENSAJES[p.motivo] || 'Revisa el catálogo';
  if (p.indice === undefined) return base;
  const nombre = texto(competencias?.[p.indice]?.competencia);
  const donde = `competencia ${p.indice + 1}${nombre ? ` («${nombre}»)` : ''}`;
  const extra = p.item !== undefined ? `, ítem ${p.item + 1}` : '';
  const dup = p.duplicado_de !== undefined ? ` (igual que la competencia ${p.duplicado_de + 1})` : '';
  return `${base}: ${donde}${extra}${dup}.`;
}
