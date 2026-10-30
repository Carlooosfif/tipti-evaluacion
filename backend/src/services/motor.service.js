// ============================================================================
// services/motor.service.js — MOTOR DE CÁLCULO DIRIGIDO POR METADATOS
// ----------------------------------------------------------------------------
//  puntaje (por objetivo) = conversión 0..5 de `resultado_alcanzado` contra
//                           los 3 umbrales propios del objetivo (mínimo, meta,
//                           supera) según su `sentido`. Ver puntajeDesdeResultado.
//  puntaje_ponderado       = puntaje * peso_objetivo / 100
//  puntaje_objetivos       = subtotal de la sección = Σ puntaje_ponderado de
//                           los objetivos ya calificados (RB-08).
//  puntaje_competencias    = promedio de los promedios por competencia
//                           (fórmula AVERAGE(L61..L96) de los archivos:
//                           media de las 6 medias, NO media de los 24 ítems).
//  puntaje_final           = Σ (puntaje_sección × peso_sección) / 100
//                           usando los PESOS SNAPSHOT de la evaluación.
//
// Las entradas se normalizan antes del cálculo. Las contribuciones conservan
// cuatro decimales; cada subtotal se redondea una vez a dos decimales. El final
// pondera esos mismos subtotales persistidos y visibles.
// Ninguna ponderación ni umbral está codificada aquí: todo llega como datos.
// ============================================================================
const { decimal, numero } = require('../utils/evaluacionValidacion.util');
const round2 = v => decimal(v, 2);
const exigirEscala = v => { if (v !== null && (!Number.isFinite(v) || v < 0 || v > 5)) throw new Error('Puntaje fuera de escala'); return v; };

// ----------------------------------------------------------------------------
// Conversión resultado_alcanzado -> puntaje 0..5, según el SENTIDO del KPI.
//
// Escala oficial (referencial en % de pago variable, NUNCA usado en el
// cálculo — solo se muestra):
//   < meta mínima                       -> 0  (0%)
//   = meta mínima                       -> 1  (70%)
//   entre meta mínima y < meta objetivo -> 2  (90%)
//   = meta objetivo                     -> 3  (100%)
//   > meta objetivo y < meta máxima     -> 4  (105%)
//   >= meta máxima (supera)             -> 5  (110%)
//
// 'directa' (más es mejor, ej. ventas): la escala de arriba se aplica tal
// cual, en orden ASCENDENTE (mínimo < meta < supera).
//
// 'indirecta' (menos es mejor, ej. mermas/quejas/tiempos): los 3 umbrales
// descienden en el mismo orden de "peor a mejor" (mínimo > meta > supera), así
// que la comparación se INVIERTE término a término — es un espejo exacto de
// la regla directa, no una tabla nueva:
//   > meta mínima                       -> 0  (peor que el peor umbral)
//   = meta mínima                       -> 1
//   entre meta objetivo y < meta mínima -> 2
//   = meta objetivo                     -> 3
//   entre meta supera y < meta objetivo -> 4
//   <= meta supera                      -> 5  (mejor que el mejor umbral)
// ----------------------------------------------------------------------------
function puntajeDesdeResultado({ resultado_alcanzado, cumplimiento_minimo,
                                  cumplimiento_meta, cumplimiento_supera, sentido }) {
  const resultado = resultado_alcanzado, minimo = cumplimiento_minimo,
        meta = cumplimiento_meta, supera = cumplimiento_supera;
  if ([resultado, minimo, meta, supera].some((v) => v === null || v === undefined)) return null;
  const [r, min, m, sup] = [resultado, minimo, meta, supera].map(v => numero(v, { almacenado: true }));
  if (!['directa', 'indirecta'].includes(sentido) || !(sentido === 'directa' ? min < m && m < sup : min > m && m > sup)) throw new Error('Metas inválidas');

  if (sentido === 'indirecta') {
    if (r > min) return 0;
    if (r === min) return 1;
    if (r > m) return 2;
    if (r === m) return 3;
    if (r > sup) return 4;
    return 5;
  }
  // 'directa' (por defecto)
  if (r < min) return 0;
  if (r === min) return 1;
  if (r < m) return 2;
  if (r === m) return 3;
  if (r < sup) return 4;
  return 5;
}

// Subtotal de la sección Objetivos: suma de los puntajes ponderados ya
// calculados (no una media renormalizada) — un objetivo sin resultado aún no
// aporta, así el subtotal "en vivo" refleja el avance real, no una proyección.
function puntajeObjetivos(objetivos, redondeado = true) {
  if (!objetivos.length) return null;
  const calificados = objetivos.filter((o) => o.puntaje !== null && o.puntaje !== undefined);
  if (!calificados.length) return null;
  for (const o of objetivos) {
    numero(o.puntaje, { almacenado: true, min: 0, max: 5 });
    if (o.peso_objetivo !== undefined && !(numero(o.peso_objetivo, { almacenado: true, min: 0, max: 100 }) > 0)) throw new Error('Peso inválido');
  }
  // Sumar diezmilésimas enteras, sin redondear las contribuciones individuales.
  const subtotal = calificados.reduce((a, o) => a + (o.peso_objetivo === undefined
    ? Math.round(Number(o.puntaje_ponderado || 0) * 10000)
    : Number(o.puntaje) * Math.round(Number(o.peso_objetivo) * 100)), 0) / 10000;
  return exigirEscala(redondeado ? round2(subtotal) : subtotal);
}

function puntajeCompetencias(items, redondeado = true) {
  const validos = items.filter((i) => i.puntaje !== null);
  if (!validos.length) return null;
  const porComp = Object.create(null);
  for (const i of validos) {
    numero(i.puntaje, { almacenado: true, decimales: 1, min: 1, max: 5 });
    (porComp[i.competencia] = porComp[i.competencia] || []).push(Number(i.puntaje));
  }
  const medias = Object.values(porComp).map((arr) => arr.reduce((a, b) => a + b, 0) / arr.length);
  const media = medias.reduce((a, b) => a + b, 0) / medias.length;
  return exigirEscala(redondeado ? round2(media) : media);
}

// Cálculo completo de la evaluación con sus pesos snapshot
function calcular(ev, detalles) {
  const pesoObjetivos = numero(ev.peso_objetivos, { almacenado: true, min: 0, max: 100 });
  const pesoCompetencias = numero(ev.peso_competencias, { almacenado: true, min: 0, max: 100 });
  if (pesoObjetivos === null || pesoCompetencias === null || Math.round(pesoObjetivos * 100) + Math.round(pesoCompetencias * 100) !== 10000 || Boolean(ev.usa_objetivos) !== (pesoObjetivos > 0) || Boolean(ev.usa_competencias) !== (pesoCompetencias > 0)) throw new Error('Snapshot de pesos inválido');
  const pObj = ev.usa_objetivos ? puntajeObjetivos(detalles.objetivos) : null;
  const pComp = ev.usa_competencias ? puntajeCompetencias(detalles.competencias) : null;

  let final = null;
  const listo = (!ev.usa_objetivos || pObj !== null) && (!ev.usa_competencias || pComp !== null);
  if (listo && (pObj !== null || pComp !== null)) {
    final = round2(
      ((pObj || 0) * Number(ev.peso_objetivos) +
       (pComp || 0) * Number(ev.peso_competencias)) / 100);
  }
  return {
    puntaje_objetivos: pObj === null ? null : round2(pObj),
    puntaje_competencias: pComp === null ? null : round2(pComp),
    puntaje_final: exigirEscala(final),
  };
}

module.exports = { puntajeDesdeResultado, puntajeObjetivos, puntajeCompetencias, calcular, round2 };
