// Mismas reglas y mismos textos que analytics/app/atencion.py (A05).
// Umbrales automáticos por cohorte: el percentil, la cohorte y el método los
// calcula el análisis y quedan en `features`; aquí solo se aplican.
const P_PRIORITARIA = 10, P_MONITOREO = 25;
const r = (x) => Math.floor(Number(x) + 0.5);
const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

// pctMinimoMeta: por defecto el que usó el análisis, guardado en features.
function atencion(etiqueta, f, pctMinimoMeta = f.pct_minimo_meta ?? null) {
  const z = Number(f.zscore), d = Number(f.declives);
  const cumplimiento = num(f.cumplimiento_metas);
  const bajoMinimo = cumplimiento !== null && pctMinimoMeta !== null && pctMinimoMeta !== undefined
    && cumplimiento * 100 < Number(pctMinimoMeta);
  if (f.metodo === 'percentil') {
    const p = Number(f.percentil);
    const donde = `${f.cohorte} (n=${Math.trunc(Number(f.cohorte_n))})`;
    if (p <= P_PRIORITARIA) return { atencion: 'atencion_prioritaria', razon: `en el ${P_PRIORITARIA} % más bajo de su cohorte ${donde}, percentil ${r(p)}` };
    if (etiqueta === 'declive' && d >= 2) return { atencion: 'atencion_prioritaria', razon: `declive sostenido (${d} períodos)` };
    if (p <= P_MONITOREO) return { atencion: 'monitoreo', razon: `entre el ${P_PRIORITARIA} % y el ${P_MONITOREO} % más bajo de su cohorte ${donde}, percentil ${r(p)}` };
    if (etiqueta === 'declive') return { atencion: 'monitoreo', razon: `tendencia declive (percentil ${r(p)} de su cohorte)` };
  } else {
    if (z <= -1.5 || (etiqueta === 'declive' && d >= 2)) return {
      atencion: 'atencion_prioritaria', razon: z <= -1.5
        ? `outlier estadístico (z=${z.toFixed(2)})` : `declive sostenido (${d} períodos)` };
    if (etiqueta === 'declive' || z <= -1) return {
      atencion: 'monitoreo', razon: `tendencia ${etiqueta}, z=${z.toFixed(2)}` };
  }
  if (bajoMinimo) return { atencion: 'monitoreo',
    razon: `cumplimiento de metas ${r(cumplimiento * 100)} % (mínimo ${r(pctMinimoMeta)} %)` };
  return { atencion: 'sin_alerta', razon: 'sin alerta' };
}
module.exports = { atencion, P_PRIORITARIA, P_MONITOREO };
