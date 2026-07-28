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
// Ninguna ponderación ni umbral está codificada aquí: todo llega como datos.
// ============================================================================
const round2 = (v) => Math.round(v * 100) / 100;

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
  const r = Number(resultado), min = Number(minimo), m = Number(meta), sup = Number(supera);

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
function puntajeObjetivos(objetivos) {
  if (!objetivos.length) return null;
  const calificados = objetivos.filter((o) => o.puntaje !== null && o.puntaje !== undefined);
  if (!calificados.length) return null;
  const subtotal = calificados.reduce((a, o) => a + Number(o.puntaje_ponderado || 0), 0);
  return round2(subtotal);
}

function puntajeCompetencias(items) {
  const validos = items.filter((i) => i.puntaje !== null);
  if (!validos.length) return null;
  const porComp = {};
  for (const i of validos) {
    (porComp[i.competencia] = porComp[i.competencia] || []).push(Number(i.puntaje));
  }
  const medias = Object.values(porComp).map((arr) => arr.reduce((a, b) => a + b, 0) / arr.length);
  return round2(medias.reduce((a, b) => a + b, 0) / medias.length);
}

// Cálculo completo de la evaluación con sus pesos snapshot
function calcular(ev, detalles) {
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
    puntaje_objetivos: pObj,
    puntaje_competencias: pComp,
    puntaje_final: final,
  };
}

module.exports = { puntajeDesdeResultado, puntajeObjetivos, puntajeCompetencias, calcular, round2 };
