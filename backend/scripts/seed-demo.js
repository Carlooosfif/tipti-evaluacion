#!/usr/bin/env node
// ============================================================================
// scripts/seed-demo.js — Base de pruebas mínima (seed 'demo', solo desarrollo)
// ----------------------------------------------------------------------------
// Construye db/seed/demo.json y db/seed/demo-colaboradores.csv. db/seed/seed.py
// (perfil 'demo') inserta el JSON tal cual: Python no calcula nada.
//
//   npm run seed:demo          escribe los dos archivos
//
// Por qué aquí y no en Python: los puntajes los calcula el MOTOR REAL
// (services/motor.service.js) y las fechas salen de utils/periodo.util.js; los
// catálogos (formatos, competencias, intervenciones, KPIs) son los mismos del
// generador de muestra (datosMuestra.service.js::catalogos). Nada se copia.
//
// Determinista: sin Math.random. tests/seedDemo.test.js vuelve a construir
// todo en memoria y exige que coincida con los archivos versionados, que cada
// puntaje sea el del motor y que se cumplan las invariantes del lote 1 de la
// auditoría (pesos > 0 y <= 100 con suma exacta 100, metas en orden estricto,
// puntajes en [0,5], 'lista' con puntaje y fecha_lista).
//
// Plan y decisiones: docs/revisiones/2026-10-29-seed-plan.md.
// ============================================================================
const fs = require('fs');
const path = require('path');
const motor = require('../src/services/motor.service');
const { catalogos } = require('../src/services/datosMuestra.service');
const { ESCALA_DEFECTO } = require('../src/repositories/config.repo');
const { fechaInicioPeriodo, fechaFinPeriodo, sumarDias, etiquetaPeriodo } = require('../src/utils/periodo.util');
const { CLAVES } = require('../src/utils/cargaColaboradores.util');
const { CLAVES_HISTORIAL } = require('../src/utils/cargaHistorial.util');

const VERSION = 'seed-demo-v1';
const DOMINIO = 'tipti-evaluacion.com';
const FRECUENCIA = 'trimestral';
const POR_ANIO = 4;
const ZONA = '-05:00';   // America/Guayaquil (sin horario de verano)

// Configuración de DEMO: 60 días en vez de 30 para poder activar 2026-Q4 en
// vivo durante noviembre. En una instalación real se deja el valor por defecto.
const DIAS_ACTIVACION_DEMO = 60;

const PERIODOS = [[2025, 3], [2025, 4], [2026, 1], [2026, 2], [2026, 3]];

const ADMIN = { cedula: 'MADMIN0001', nombre_completo: 'Administración de Talento Humano',
  correo: `admin@${DOMINIO}`, cargo: 'Administradora de Desarrollo Organizacional',
  area: 'Human Resources', rol: 'administrador' };
const SUPERADMIN = { cedula: 'M000000000', nombre_completo: 'Carlos Ochoa (Sistemas)',
  correo: `carlos.ochoa@${DOMINIO}`, cargo: 'Sistemas', area: null, rol: 'superadministrador' };

const GERENTE = { cedula: '0912345618', nombre_completo: 'Gerente General',
  correo: `gerente@${DOMINIO}`, cargo: 'Gerente General', area: 'Dirección General', nivel: 'Gerencia',
  region: 'Costa', ciudad: 'Guayaquil', fecha_ingreso: '2020-01-01', formato_codigo: null,
  correo_evaluador: null, jefe_reporte: null, rol: 'evaluador', no_sujeto_evaluacion: true };

// El evaluador también es sujeto de evaluación (D3): formato ED-5A6 y lo
// evalúa el Gerente General. Sin historia: entra en el próximo período.
const EVALUADOR = { cedula: '0912345600', nombre_completo: 'Daniela Paredes Salazar',
  correo: `evaluador@${DOMINIO}`, cargo: 'Manager de Área', area: 'Operaciones', nivel: 'Manager',
  region: 'Costa', ciudad: 'Guayaquil', fecha_ingreso: '2021-02-01', formato_codigo: 'ED-5A6',
  rol: 'evaluador', evaluador: GERENTE };

// Los 7 empleados. Niveles con cohortes de 3 (Operativo) y 2 (Supervisor):
// el PDI y el Z-score comparan con la cohorte del MISMO nivel, y con niveles
// todos distintos no habría brechas que mostrar. `serie`: puntaje final buscado en cada período (2025-Q3 ->
// 2026-Q3); `kpis`: [índice, sentido] en los catálogos de KPIs; `pesos`:
// ENTEROS que suman 100 (con pesos enteros, puntaje × peso / 100 es exacto a
// 2 decimales: el motor actual y el del lote 1 dan lo mismo).
const EMPLEADOS = [
  { n: 1, cedula: '0912355732', nombre: 'Andrés Cevallos Vega', formato: 'ED-1A2', nivel: 'Operativo',
    cargo: 'Operador Logístico', area: 'Operaciones', ciudad: 'Guayaquil', region: 'Costa', ingreso: '2022-03-14',
    trayectoria: 'mejora_sostenida', serie: [2.4, 2.9, 3.3, 3.8, 4.3], historia: [1.6, 1.8, 2.0, 2.2],
    kpis: [[1, 'directa'], [2, 'indirecta'], [4, 'directa']], pesos: [40, 30, 30] },
  { n: 2, cedula: '0912365863', nombre: 'Gabriela Torres Andrade', formato: 'ED-3A4', nivel: 'Supervisor',
    cargo: 'Supervisor de Zona', area: 'Operaciones', ciudad: 'Quito', region: 'Sierra', ingreso: '2021-09-01',
    trayectoria: 'mejora_sostenida', serie: [3.0, 3.2, 3.6, 3.9, 4.4], historia: [2.2, 2.4, 2.6, 2.8],
    kpis: [[3, 'directa'], [1, 'indirecta'], [4, 'directa']], pesos: [50, 30, 20] },
  { n: 3, cedula: '0912375995', nombre: 'Javier Morales Ríos', formato: 'ED-1A2', nivel: 'Operativo',
    cargo: 'Shopper Coordinador', area: 'Operaciones', ciudad: 'Quito', region: 'Sierra', ingreso: '2020-06-15',
    trayectoria: 'estable', serie: [3.6, 3.5, 3.7, 3.6, 3.6], historia: [3.5, 3.7, 3.6, 3.5],
    kpis: [[4, 'directa'], [3, 'indirecta'], [1, 'directa']], pesos: [40, 40, 20] },
  { n: 4, cedula: '0912386125', nombre: 'Valeria Salazar Bravo', formato: 'ED-5A6', nivel: 'Leader',
    cargo: 'Team Leader', area: 'Operaciones', ciudad: 'Guayaquil', region: 'Costa', ingreso: '2019-11-04',
    trayectoria: 'estable', serie: [4.0, 4.1, 3.9, 4.0, 4.1], historia: [4.1, 3.9, 4.0, 4.1],
    kpis: [[0, 'directa'], [2, 'indirecta'], [1, 'directa']], pesos: [60, 20, 20] },
  { n: 5, cedula: '0912396256', nombre: 'Luis Herrera Castro', formato: 'ED-1A2', nivel: 'Operativo',
    cargo: 'Auxiliar de Bodega', area: 'Operaciones', ciudad: 'Cuenca', region: 'Sierra', ingreso: '2021-01-18',
    trayectoria: 'declive', serie: [4.4, 3.9, 3.5, 3.0, 2.5], historia: [4.9, 4.8, 4.7, 4.6],
    kpis: [[1, 'directa'], [0, 'indirecta'], [4, 'directa']], pesos: [40, 30, 30] },
  { n: 6, cedula: '0912406386', nombre: 'Paola Jiménez Guerrero', formato: 'ED-3A4', nivel: 'Supervisor',
    cargo: 'Supervisor de Turno', area: 'Care Team', ciudad: 'Quito', region: 'Sierra', ingreso: '2020-08-24',
    trayectoria: 'declive', serie: [3.8, 3.5, 3.1, 2.8, 2.4], historia: [4.6, 4.4, 4.2, 4.0],
    kpis: [[3, 'directa'], [1, 'indirecta'], [2, 'indirecta']], pesos: [50, 30, 20] },
  { n: 7, cedula: '0912416518', nombre: 'Esteban Vallejo Naranjo', formato: 'ED-7A8', nivel: 'Director',
    cargo: 'Director de Área', area: 'Marketing', ciudad: 'Quito', region: 'Sierra', ingreso: '2018-04-02',
    trayectoria: 'volatil', serie: [2.6, 4.3, 2.8, 4.4, 2.9], historia: [4.2, 2.7, 4.4, 2.5],
    kpis: [[0, 'directa'], [4, 'indirecta'], [2, 'directa']], pesos: [40, 30, 30] },
];

const r2 = motor.round2;
const fechaHora = (fecha, hora) => `${fecha}T${hora}${ZONA}`;

// Matriz real (numero_periodo 1-4) desde el patrón compacto q13/q24 del
// catálogo, igual que datosMuestra.service::cargarConfiguracionTipti.
function matrizDe(secciones) {
  const matriz = [];
  for (const [seccion, q13, q24, p13, p24] of secciones) {
    for (const [numero_periodo, aplica, peso] of [[1, q13, p13], [3, q13, p13], [2, q24, p24], [4, q24, p24]]) {
      matriz.push({ numero_periodo, seccion, aplica, peso });
    }
  }
  return matriz.sort((a, b) => a.numero_periodo - b.numero_periodo || a.seccion.localeCompare(b.seccion));
}

function pesosDe(formato, numeroPeriodo) {
  const cfg = { objetivos: 0, competencias: 0 };
  for (const m of formato.matriz) if (m.numero_periodo === numeroPeriodo && m.aplica) cfg[m.seccion] = m.peso;
  return cfg;
}

// Resultado alcanzado que da exactamente `puntaje` con esas metas; se
// comprueba contra el motor (si no coincidiera, el seed no se genera).
function resultadoPara(puntaje, [min, meta, sup], sentido) {
  const dir = sentido === 'directa';
  const valor = {
    0: dir ? min * 0.8 : min * 1.2,
    1: min,
    2: (min + meta) / 2,
    3: meta,
    4: (meta + sup) / 2,
    5: dir ? sup * 1.05 : sup * 0.8,
  }[puntaje];
  const r = r2(valor);
  const calculado = motor.puntajeDesdeResultado({ resultado_alcanzado: r, cumplimiento_minimo: min,
    cumplimiento_meta: meta, cumplimiento_supera: sup, sentido });
  if (calculado !== puntaje) throw new Error(`resultadoPara: ${r} da ${calculado}, no ${puntaje}`);
  return r;
}

// Puntajes enteros 0..5 por objetivo cuyo subtotal (Σ puntaje × peso / 100)
// se acerque más al objetivo; desempate: menos dispersión, luego orden fijo.
function puntajesObjetivos(pesos, objetivo) {
  let mejor = null;
  const combos = [[]];
  for (let i = 0; i < pesos.length; i += 1) {
    const sig = [];
    for (const c of combos) for (let s = 0; s <= 5; s += 1) sig.push([...c, s]);
    combos.splice(0, combos.length, ...sig);
  }
  for (const c of combos) {
    const sub = c.reduce((a, s, i) => a + s * pesos[i], 0) / 100;
    const clave = [Math.abs(sub - objetivo), Math.max(...c) - Math.min(...c)];
    if (!mejor || clave[0] < mejor.clave[0] - 1e-9
        || (Math.abs(clave[0] - mejor.clave[0]) < 1e-9 && clave[1] < mejor.clave[1])) mejor = { c, clave };
  }
  return mejor.c;
}

// 24 ítems (6 competencias × 4) enteros 1..5 cuya media se acerque al
// objetivo: total S = round(objetivo × n) repartido en orden fijo.
function puntajesCompetencias(items, objetivo, { debil, fuerte }) {
  const n = items.length;
  const total = Math.min(5 * n, Math.max(n, Math.round(objetivo * n)));
  const base = Math.floor(total / n);
  const resto = total - base * n;
  // El +1 se reparte saltando de competencia en competencia (ítem k de cada
  // una antes que el k+1), para que las medias por competencia queden parejas.
  const orden = items.map((it, i) => ({ i, k: it.orden_item, c: it.competencia_orden }))
    .sort((a, b) => a.k - b.k || a.c - b.c);
  const extra = new Set(orden.slice(0, resto).map((o) => o.i));
  const out = items.map((it, i) => ({ ...it, puntaje: base + (extra.has(i) ? 1 : 0) }));
  // Una competencia más débil y otra más fuerte, sin mover la media: el ítem k
  // de la débil cede un punto al ítem k de la fuerte (si ambos pueden). Da al
  // PDI brechas concretas que recomendar.
  for (let k = 1; k <= 4; k += 1) {
    const d = out.find((it) => it.competencia_orden === debil && it.orden_item === k);
    const f = out.find((it) => it.competencia_orden === fuerte && it.orden_item === k);
    if (d && f && d.puntaje > 1 && f.puntaje < 5) { d.puntaje -= 1; f.puntaje += 1; }
  }
  return out;
}

// Etiqueta débil de una serie con las reglas de analytics/app/features.py
// (etiqueta_debil): pendiente de regresión, signo de Mann-Kendall y varianza
// poblacional. Solo para comprobar que la historia sembrada dice lo que debe.
function etiquetaDebil(serie) {
  const n = serie.length;
  const mx = (n - 1) / 2;
  const my = serie.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0;
  serie.forEach((y, x) => { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; });
  const slope = sxy / sxx;
  let s = 0;
  for (let i = 0; i < n; i += 1) for (let j = i + 1; j < n; j += 1) s += Math.sign(serie[j] - serie[i]);
  const varianza = serie.reduce((a, y) => a + (y - my) ** 2, 0) / n;
  const subiendo = slope > 0.15 && s > 0;
  const bajando = slope < -0.15 && s < 0;
  if (varianza > 0.18 && !(subiendo || bajando)) return 'volatil';
  if (subiendo) return 'mejora_sostenida';
  if (bajando) return 'declive';
  return 'estable';
}

function construirDemo() {
  const { FORMATOS_TIPTI, COMPETENCIAS, ITEMS_COMPETENCIA, INTERVENCIONES,
          OBJETIVOS_DIRECTOS, OBJETIVOS_INDIRECTOS } = catalogos;

  const formatos = FORMATOS_TIPTI.map(([codigo, nombre, niveles, secciones]) => ({
    codigo, nombre, niveles, matriz: matrizDe(secciones),
    competencias: COMPETENCIAS.map((c) => ({ competencia: c, items: ITEMS_COMPETENCIA[c] })),
  }));
  const porCodigo = new Map(formatos.map((f) => [f.codigo, f]));

  const colaboradores = [
    { cedula: EVALUADOR.cedula, nombre_completo: EVALUADOR.nombre_completo, correo: EVALUADOR.correo,
      cargo: EVALUADOR.cargo, area: EVALUADOR.area, nivel: EVALUADOR.nivel, region: EVALUADOR.region,
      ciudad: EVALUADOR.ciudad, fecha_ingreso: EVALUADOR.fecha_ingreso, formato_codigo: EVALUADOR.formato_codigo,
      correo_evaluador: GERENTE.correo, jefe_reporte: GERENTE.nombre_completo, rol: 'evaluador' },
    ...EMPLEADOS.map((e) => ({
      cedula: e.cedula, nombre_completo: e.nombre, correo: `empleado${e.n}@${DOMINIO}`, cargo: e.cargo,
      area: e.area, nivel: e.nivel, region: e.region, ciudad: e.ciudad, fecha_ingreso: e.ingreso,
      formato_codigo: e.formato, correo_evaluador: EVALUADOR.correo, jefe_reporte: EVALUADOR.nombre_completo,
      rol: null })),
    { ...GERENTE },
  ];

  const periodos = PERIODOS.map(([anio, numero], idx) => {
    const inicio = fechaInicioPeriodo(anio, numero, POR_ANIO);
    const fin = fechaFinPeriodo(anio, numero, POR_ANIO);
    const cerradoEn = fechaHora(sumarDias(fin, 10), '18:00:00');
    const evaluaciones = EMPLEADOS.map((e, ie) => {
      const colab = colaboradores.find((c) => c.cedula === e.cedula);
      const formato = porCodigo.get(e.formato);
      const pesos = pesosDe(formato, numero);
      const objetivoFinal = e.serie[idx];

      const sObj = puntajesObjetivos(e.pesos, objetivoFinal);
      const objetivos = e.kpis.map(([i, sentido], k) => {
        const [objetivo, palanca, unidad, metas] = (sentido === 'directa' ? OBJETIVOS_DIRECTOS : OBJETIVOS_INDIRECTOS)[i];
        const puntaje = sObj[k];
        return { orden: k + 1, objetivo, palanca, unidad, sentido,
          cumplimiento_minimo: metas[0], cumplimiento_meta: metas[1], cumplimiento_supera: metas[2],
          peso_objetivo: e.pesos[k], resultado_alcanzado: resultadoPara(puntaje, metas, sentido),
          puntaje, puntaje_ponderado: r2((puntaje * e.pesos[k]) / 100) };
      });

      let competencias = [];
      if (pesos.competencias > 0) {
        const items = formato.competencias.flatMap((c, ic) => c.items.map((descripcion, k) => ({
          competencia: c.competencia, competencia_orden: ic + 1, orden_item: k + 1, descripcion })));
        competencias = puntajesCompetencias(items, objetivoFinal,
          { debil: (e.n % 6) + 1, fuerte: ((e.n + 3) % 6) + 1 })
          .map(({ competencia_orden: _o, ...it }) => it);
      }

      const ev = { usa_objetivos: pesos.objetivos > 0, usa_competencias: pesos.competencias > 0,
        peso_objetivos: pesos.objetivos, peso_competencias: pesos.competencias };
      const p = motor.calcular(ev, { objetivos, competencias });
      const fechaLista = fechaHora(sumarDias(fin, -8 + ie), '16:00:00');
      return {
        cedula: e.cedula, nombre_colaborador: colab.nombre_completo, correo_colaborador: colab.correo,
        cargo: colab.cargo, area: colab.area, nivel: colab.nivel, formato_codigo: e.formato,
        jefe: EVALUADOR.nombre_completo, correo_evaluador: EVALUADOR.correo, cedula_evaluador: EVALUADOR.cedula,
        ...ev, estado: 'lista',
        fecha_creacion: fechaHora(sumarDias(inicio, 5), '09:00:00'),
        fecha_lista: fechaLista,
        puntaje_objetivos: p.puntaje_objetivos, puntaje_competencias: p.puntaje_competencias,
        puntaje_final: p.puntaje_final,
        // Definición confirmada al arrancar el período, como en el ciclo real.
        objetivos_confirmados_en: ev.usa_objetivos ? fechaHora(sumarDias(inicio, 6), '10:00:00') : null,
        objetivos_confirmados_por: ev.usa_objetivos ? EVALUADOR.correo : null,
        // Sello de cierre, como lo deja periodos.service::cerrar.
        cerrada_en: cerradoEn, puntaje_al_cierre: p.puntaje_final,
        objetivos, competencias,
      };
    });
    return { anio, numero_periodo: numero, frecuencia: FRECUENCIA, periodos_por_anio: POR_ANIO,
      etiqueta: etiquetaPeriodo(anio, numero, FRECUENCIA), fase: 'evaluacion', fecha_inicio: inicio, fecha_fin: fin,
      creado_en: fechaHora(inicio, '08:00:00'), cerrado_en: cerradoEn, evaluaciones };
  });

  const trayectorias = EMPLEADOS.map((e) => {
    const serie = periodos.map((p) => p.evaluaciones.find((x) => x.cedula === e.cedula).puntaje_final);
    return { cedula: e.cedula, correo: `empleado${e.n}@${DOMINIO}`, prevista: e.trayectoria,
      serie, etiqueta_debil: etiquetaDebil(serie) };
  });

  return {
    version: VERSION,
    generado_por: 'backend/scripts/seed-demo.js (npm run seed:demo)',
    empresa: { nombre_empresa: 'Tipti S.A.', nombre_sistema: 'Evaluación de Desempeño',
      color_primario: '#F26A21', logo_texto: 'tipti', frecuencia_evaluacion: FRECUENCIA,
      dias_activacion_periodo: DIAS_ACTIVACION_DEMO, dominios_correo: [DOMINIO] },
    cuentas: [SUPERADMIN, ADMIN],
    escala: ESCALA_DEFECTO.map(([orden, descripcion, pct, puntaje]) =>
      ({ orden, descripcion, pct_pago_variable: pct, puntaje })),
    formatos,
    intervenciones: INTERVENCIONES.map(([codigo, nombre, tipo, competencias]) => ({ codigo, nombre, tipo, competencias })),
    colaboradores,
    periodos,
    trayectorias,
  };
}

// Campo CSV con comillas solo si hace falta (RFC 4180), como la plantilla.
const campo = (v) => {
  const s = v == null ? '' : String(v);
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const ddmmaaaa = (iso) => { const [a, m, d] = iso.split('-'); return `${d}/${m}/${a}`; };

// El CSV de ejemplo: mismas columnas y formato que la plantilla de la carga
// (UTF-8 con BOM, ';'). Sale de los MISMOS datos que el seed.
function csvDemo(demo = construirDemo()) {
  const filas = demo.colaboradores.map((c) => ({
    ...c, formato: c.formato_codigo, fecha_ingreso: ddmmaaaa(c.fecha_ingreso),
    rol: c.rol || '', activo: 'si' }));
  const lineas = [CLAVES.join(';'), ...filas.map((f) => CLAVES.map((k) => campo(f[k])).join(';'))];
  return `﻿${lineas.join('\r\n')}\r\n`;
}

// --- Historial importado de demo (2026-11-09) ---------------------------------
// Los cuatro trimestres ANTERIORES a la base de demo (2024-Q3 a 2025-Q2) de los 7
// empleados, para «Descargar CSV demo» de la pestaña Historial. No entra en
// demo.json: la demo arranca sin historial y la carga se muestra en vivo.
// Coherente con cada trayectoria: la serie de 9 puntos (4 importados + 5 reales)
// debe dar la MISMA etiqueta débil prevista que la de 5 (el script falla si no).
// Los parciales usan los pesos del formato de ESE trimestre (pesosDe): el final es
// exactamente su ponderación, redondeada como la redondea el motor.
const PERIODOS_HISTORIA = [[2024, 3], [2024, 4], [2025, 1], [2025, 2]];

function historialDemo(demo = construirDemo()) {
  const porCodigo = new Map(demo.formatos.map((f) => [f.codigo, f]));
  return EMPLEADOS.flatMap((e) => PERIODOS_HISTORIA.map(([anio, trimestre], i) => {
    const pesos = pesosDe(porCodigo.get(e.formato), trimestre);
    const meta = e.historia[i];
    let objetivos = null;
    let competencias = null;
    if (pesos.objetivos > 0 && pesos.competencias > 0) {
      objetivos = Math.min(5, r2(meta + 0.2));
      competencias = r2((meta * 100 - objetivos * pesos.objetivos) / pesos.competencias);
    } else if (pesos.objetivos > 0) {
      objetivos = meta;
    } else {
      competencias = meta;
    }
    const final = r2(((objetivos ?? 0) * pesos.objetivos + (competencias ?? 0) * pesos.competencias) / 100);
    return { cedula: e.cedula, anio, trimestre, puntaje_objetivos: objetivos,
             puntaje_competencias: competencias, puntaje_final: final };
  }));
}

// Coma decimal, como lo escribe Excel en español con ';'. La carga acepta las dos.
const decimal = (v) => (v === null ? '' : v.toFixed(2).replace('.', ','));

function csvHistorialDemo(demo = construirDemo()) {
  const lineas = [CLAVES_HISTORIAL.join(';'), ...historialDemo(demo).map((h) =>
    [h.cedula, h.anio, h.trimestre, decimal(h.puntaje_objetivos), decimal(h.puntaje_competencias),
     decimal(h.puntaje_final)].join(';'))];
  return `﻿${lineas.join('\r\n')}\r\n`;
}

// Serie de 9 puntos por empleado: historia importada y después la real.
function seriesCompletas(demo = construirDemo()) {
  const historial = historialDemo(demo);
  return demo.trayectorias.map((t) => {
    const serie = [...historial.filter((h) => h.cedula === t.cedula).map((h) => h.puntaje_final), ...t.serie];
    return { ...t, serie, etiqueta_debil: etiquetaDebil(serie) };
  });
}

const RUTA_JSON = path.join(__dirname, '..', '..', 'db', 'seed', 'demo.json');
const RUTA_CSV = path.join(__dirname, '..', '..', 'db', 'seed', 'demo-colaboradores.csv');
// En src/: la imagen del backend solo copia src/, y la ruta de descarga lo sirve.
const RUTA_CSV_HISTORIAL = path.join(__dirname, '..', 'src', 'recursos', 'demo-historial.csv');
const serializar = (demo) => `${JSON.stringify(demo, null, 2)}\n`;

module.exports = { construirDemo, csvDemo, serializar, etiquetaDebil, RUTA_JSON, RUTA_CSV,
                   historialDemo, csvHistorialDemo, seriesCompletas, RUTA_CSV_HISTORIAL, PERIODOS_HISTORIA,
                   DOMINIO, EMPLEADOS, EVALUADOR, DIAS_ACTIVACION_DEMO };

if (require.main === module) {
  const demo = construirDemo();
  const completas = seriesCompletas(demo);
  const malas = [...demo.trayectorias, ...completas].filter((t) => t.etiqueta_debil !== t.prevista);
  if (malas.length) {
    console.error('Trayectorias que no dan la etiqueta prevista:', JSON.stringify(malas));
    process.exit(1);
  }
  fs.writeFileSync(RUTA_JSON, serializar(demo));
  fs.writeFileSync(RUTA_CSV, csvDemo(demo));
  fs.mkdirSync(path.dirname(RUTA_CSV_HISTORIAL), { recursive: true });
  fs.writeFileSync(RUTA_CSV_HISTORIAL, csvHistorialDemo(demo));
  for (const t of completas) console.log(`${t.correo}: ${t.serie.join(' · ')} -> ${t.etiqueta_debil}`);
  console.log(`Escritos ${[RUTA_JSON, RUTA_CSV, RUTA_CSV_HISTORIAL].map((r) => path.relative(process.cwd(), r)).join(', ')}`);
}
