// ============================================================================
// utils/cargaHistorial.util.js — QUÉ va a pasar al importar historial
// ----------------------------------------------------------------------------
// Resultados de períodos ANTERIORES al sistema, de personas que ya existen en la
// base maestra (plan docs/revisiones/2026-11-09-csv-historial-plan.md). Funciones
// puras, como cargaColaboradores.util.js: reciben las filas, una foto del estado
// y «hoy», y devuelven un PLAN fila por fila. Quien escribe es
// services/cargaHistorial.service.js.
//
// Una fila es (cédula, año, trimestre) con sus puntajes. El sistema es solo
// trimestral (2026-11-09): no hay columna de frecuencia y cada fila se guarda
// como trimestral (periodos_por_anio = 4).
//
// Reglas:
//   * Rechazo por FILA, con columna, valor y motivo; nunca un 500 por un dato.
//   * La cédula debe existir, no ser una cuenta de sistema ni estar marcada
//     como no sujeta a evaluación. Una persona inactiva se importa, con aviso.
//   * El período debe haber terminado (su último día es anterior a hoy, en
//     America/Guayaquil): ni el futuro ni el trimestre en curso.
//   * El mismo (año, trimestre) no puede tener ya una evaluación real ni un
//     resultado importado de esa persona (D1, igualdad). Repetido dentro del
//     archivo: se rechazan TODAS esas filas, no se sabe cuál es la buena.
//   * Puntajes en [0, 5] con hasta 2 decimales (precisión del lote 1), con
//     punto o coma decimal. No se redondea: con 3 decimales, se rechaza.
//     puntaje_final es obligatorio; los parciales, no (D3), y no se exige que
//     el final sea su ponderación: no conocemos los pesos históricos.
//   * Todo o nada (D5): el plan solo es aplicable sin ninguna fila rechazada.
// ============================================================================
const crypto = require('crypto');
const { mapeadorDeCabecera } = require('./cargaColaboradores.util');
const { fechaFinPeriodo, etiquetaPeriodo, fechaLegible } = require('./periodo.util');

const VERSION_PLAN = 'carga-historial-v1';
const FRECUENCIA = 'trimestral';
const POR_ANIO = 4;
const ANIO_MINIMO = 2000;
const ANIO_MAXIMO = 2100;
const ROLES_SISTEMA = ['administrador', 'superadministrador'];

// Una sola definición: produce la plantilla y valida la cabecera.
const COLUMNAS_HISTORIAL = [
  { clave: 'cedula', alias: ['identificacion', 'documento'], obligatoria: true },
  { clave: 'anio', alias: ['año', 'ano', 'year'], obligatoria: true },
  { clave: 'trimestre', alias: ['numero_periodo', 'periodo', 'numero_trimestre'], obligatoria: true },
  { clave: 'puntaje_objetivos', alias: ['objetivos'] },
  { clave: 'puntaje_competencias', alias: ['competencias'] },
  { clave: 'puntaje_final', alias: ['final', 'puntaje'], obligatoria: true },
];
const CLAVES_HISTORIAL = COLUMNAS_HISTORIAL.map((c) => c.clave);
const PUNTAJES = ['puntaje_objetivos', 'puntaje_competencias', 'puntaje_final'];

const mapearCabeceraHistorial = mapeadorDeCabecera(COLUMNAS_HISTORIAL,
  COLUMNAS_HISTORIAL.filter((c) => c.obligatoria).map((c) => [c.clave, `falta la columna «${c.clave}»`]));

const texto = (v) => (v === null || v === undefined ? '' : String(v).trim());

// '3,75' o '3.75' -> 3.75; vacío -> null. `error` con el motivo si no vale.
function leerPuntaje(crudo) {
  const t = texto(crudo);
  if (t === '') return { valor: null };
  if (!/^\d+([.,]\d{1,2})?$/.test(t)) {
    return { error: /^\d+[.,]\d{3,}$/.test(t)
      ? 'tiene más de 2 decimales (no se redondea)'
      : 'debe ser un número de 0 a 5, con punto o coma decimal' };
  }
  const n = Number(t.replace(',', '.'));
  if (n < 0 || n > 5) return { error: 'debe estar entre 0 y 5' };
  return { valor: n };
}

// Una fila -> datos interpretados y motivos de rechazo que no dependen del resto.
function interpretarFilaHistorial(crudo, hoy) {
  const motivos = [];
  const datos = { cedula: texto(crudo.cedula) };
  if (!datos.cedula) motivos.push({ columna: 'cedula', valor: '', motivo: 'falta la cédula' });

  const anioTxt = texto(crudo.anio);
  if (/^\d{4}$/.test(anioTxt) && Number(anioTxt) >= ANIO_MINIMO && Number(anioTxt) <= ANIO_MAXIMO) {
    datos.anio = Number(anioTxt);
  } else {
    motivos.push({ columna: 'anio', valor: anioTxt, motivo: `debe ser un año de ${ANIO_MINIMO} a ${ANIO_MAXIMO}` });
  }
  const trimTxt = texto(crudo.trimestre);
  if (/^[1-4]$/.test(trimTxt)) datos.trimestre = Number(trimTxt);
  else motivos.push({ columna: 'trimestre', valor: trimTxt, motivo: 'debe ser 1, 2, 3 o 4' });

  for (const campo of PUNTAJES) {
    const { valor, error } = leerPuntaje(crudo[campo]);
    if (error) motivos.push({ columna: campo, valor: texto(crudo[campo]), motivo: error });
    else datos[campo] = valor;
  }
  if (datos.puntaje_final === null) {
    motivos.push({ columna: 'puntaje_final', valor: '', motivo: 'falta el puntaje final' });
  }

  if (datos.anio && datos.trimestre) {
    datos.periodo = etiquetaPeriodo(datos.anio, datos.trimestre, FRECUENCIA);
    const fin = fechaFinPeriodo(datos.anio, datos.trimestre, POR_ANIO);
    if (fin >= hoy) {
      motivos.push({ columna: 'trimestre', valor: datos.periodo,
        motivo: `el período ${datos.periodo} termina el ${fechaLegible(fin)}: solo se importan períodos terminados` });
    }
  }
  return { datos, motivos };
}

const claveDe = (cedula, anio, trimestre) => `${cedula}|${anio}|${trimestre}`;

// contexto: { personas: [{ cedula, nombre_completo, rol, no_sujeto_evaluacion,
//   activo_app }], evaluaciones: [{ cedula, anio, numero_periodo }] (de períodos
//   trimestrales), importados: [{ cedula, anio, numero_periodo, lote_id }] }.
// `hoy`: 'AAAA-MM-DD' en la zona de la empresa (config/zona.js::hoy()).
function planificarHistorial(entradas, contexto, { hoy }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(hoy || ''))) throw new Error('planificarHistorial: falta «hoy»');
  const personas = new Map(contexto.personas.map((p) => [p.cedula, p]));
  const reales = new Set(contexto.evaluaciones.map((e) => claveDe(e.cedula, e.anio, e.numero_periodo)));
  const importados = new Map(contexto.importados.map((h) => [claveDe(h.cedula, h.anio, h.numero_periodo), h]));

  const filas = entradas.map(({ fila, crudo, sobrantes = [] }) => {
    const { datos, motivos } = interpretarFilaHistorial(crudo, hoy);
    for (const s of sobrantes) {
      motivos.push({ columna: `columna ${s.columna}`, valor: s.valor,
        motivo: 'hay un dato en una columna sin título en la cabecera (¿una celda desplazada?)' });
    }
    return { fila, datos, motivos, avisos: [] };
  });

  // Mismo período repetido en el archivo: se rechazan todas esas filas.
  const grupos = new Map();
  for (const f of filas) {
    const { cedula, anio, trimestre } = f.datos;
    if (!cedula || !anio || !trimestre) continue;
    const k = claveDe(cedula, anio, trimestre);
    grupos.set(k, [...(grupos.get(k) || []), f]);
  }
  for (const grupo of grupos.values()) {
    if (grupo.length < 2) continue;
    const donde = grupo.map((g) => g.fila).join(', ');
    for (const g of grupo) {
      g.motivos.push({ columna: 'trimestre', valor: g.datos.periodo,
        motivo: `el período está repetido para esta cédula en el archivo (filas ${donde})` });
    }
  }

  for (const f of filas) {
    const { cedula, anio, trimestre, periodo } = f.datos;
    if (!cedula) continue;
    const p = personas.get(cedula);
    if (!p) {
      f.motivos.push({ columna: 'cedula', valor: cedula,
        motivo: 'no existe en la base maestra: cárgala antes en la pestaña Personal' });
      continue;
    }
    f.nombre = p.nombre_completo;
    if (ROLES_SISTEMA.includes(p.rol)) {
      f.motivos.push({ columna: 'cedula', valor: cedula, motivo: 'es una cuenta de sistema, no un sujeto de evaluación' });
    }
    if (p.no_sujeto_evaluacion) {
      f.motivos.push({ columna: 'cedula', valor: cedula, motivo: 'está marcada como no sujeta a evaluación' });
    }
    if (!p.activo_app) f.avisos.push('La persona está inactiva: se importa, pero la analítica no la muestra.');
    if (anio && trimestre) {
      const k = claveDe(cedula, anio, trimestre);
      if (reales.has(k)) {
        f.motivos.push({ columna: 'trimestre', valor: periodo,
          motivo: `ya tiene una evaluación en el sistema para ${periodo}` });
      }
      const previo = importados.get(k);
      if (previo) {
        f.motivos.push({ columna: 'trimestre', valor: periodo,
          motivo: `ya hay un resultado importado para ${periodo} (lote ${previo.lote_id})` });
      }
    }
  }

  for (const f of filas) {
    if (!f.motivos.length && f.datos.puntaje_objetivos === null && f.datos.puntaje_competencias === null) {
      f.avisos.push('Sin puntaje de objetivos ni de competencias: solo se importa el final.');
    }
  }

  const salida = filas.map((f) => ({
    fila: f.fila,
    cedula: f.datos.cedula,
    nombre: f.nombre || null,
    anio: f.datos.anio ?? null,
    trimestre: f.datos.trimestre ?? null,
    periodo: f.datos.periodo ?? null,
    puntaje_objetivos: f.datos.puntaje_objetivos ?? null,
    puntaje_competencias: f.datos.puntaje_competencias ?? null,
    puntaje_final: f.datos.puntaje_final ?? null,
    accion: f.motivos.length ? 'rechazada' : 'valida',
    motivos: f.motivos,
    avisos: f.avisos,
  }));
  const validas = salida.filter((f) => f.accion === 'valida');
  const resumen = {
    total: salida.length,
    validas: validas.length,
    rechazadas: salida.length - validas.length,
    con_avisos: salida.filter((f) => f.avisos.length).length,
    personas: new Set(validas.map((f) => f.cedula)).size,
  };
  return { filas: salida, resumen, aplicable: resumen.rechazadas === 0 && resumen.validas > 0 };
}

function huellaHistorial(plan, shaArchivo) {
  return crypto.createHash('sha256')
    .update(JSON.stringify({ v: VERSION_PLAN, archivo: shaArchivo, plan }))
    .digest('hex');
}

// Texto para la base: NUMERIC(4,2) recibe la cadena exacta, sin pasar por coma flotante.
const puntajeSql = (n) => (n === null || n === undefined ? null : n.toFixed(2));

module.exports = {
  VERSION_PLAN, FRECUENCIA, POR_ANIO, COLUMNAS_HISTORIAL, CLAVES_HISTORIAL,
  mapearCabeceraHistorial, leerPuntaje, interpretarFilaHistorial, planificarHistorial,
  huellaHistorial, puntajeSql,
};
