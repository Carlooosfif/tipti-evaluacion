// ============================================================================
// config/zona.js — Zona horaria de la empresa: qué día es «hoy»
// ----------------------------------------------------------------------------
// Las reglas de negocio con fechas (p. ej. hasta cuándo se puede activar un
// período) usan el día de la EMPRESA, nunca el del servidor: un contenedor
// suele correr en UTC, y a las 19:00 de Guayaquil en UTC ya es el día
// siguiente. Constante por decisión (2026-10-29): una instalación por empresa,
// Tipti en Ecuador continental (UTC−5, sin horario de verano). Si el producto se
// instala en otra zona, esto pasaría a config_empresa.
//
// `hoy()` usa Intl con la zona explícita: no depende de la variable TZ ni de la
// zona del sistema. La imagen node:22-alpine trae ICU completo.
// ============================================================================
const ZONA_HORARIA = 'America/Guayaquil';

// 'en-CA' formatea como AAAA-MM-DD.
const formato = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONA_HORARIA, year: 'numeric', month: '2-digit', day: '2-digit',
});

// Fecha de hoy (o del instante `ahora`) en la zona de la empresa, 'AAAA-MM-DD'.
function hoy(ahora = new Date()) {
  return formato.format(ahora);
}

// El instante en que en la zona de la empresa son la `fecha` ('AAAA-MM-DD') y la
// `hora` ('HH:MM'). El desplazamiento se pregunta a Intl, no se escribe aquí.
const formatoCompleto = new Intl.DateTimeFormat('en-US', {
  timeZone: ZONA_HORARIA, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: 'numeric', second: 'numeric',
});
function instanteLocal(fecha, hora) {
  const [a, m, d] = fecha.split('-').map(Number);
  const [h, min] = hora.split(':').map(Number);
  const supuesto = Date.UTC(a, m - 1, d, h, min);
  const p = Object.fromEntries(formatoCompleto.formatToParts(new Date(supuesto)).map((x) => [x.type, Number(x.value)]));
  const enLaZona = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return new Date(supuesto + (supuesto - enLaZona));
}

module.exports = { ZONA_HORARIA, hoy, instanteLocal };
