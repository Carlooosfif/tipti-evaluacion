// Mismas reglas y mismos textos que analytics/app/atencion.py (A05).
// Umbrales automáticos por cohorte: el percentil, la cohorte y el método los
// calcula el análisis y quedan en `features`; aquí solo se aplican.
const P_PRIORITARIA = 10, P_MONITOREO = 25, NIVEL_META = 3;
// Piso absoluto (R-02): el percentil solo alerta bajo la meta del motor (3).
const r = (x) => Math.floor(Number(x) + 0.5);
const d2 = (x) => (r(Number(x) * 100) / 100).toFixed(2);
const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

// pctMinimoMeta: por defecto el que usó el análisis, guardado en features.
function atencion(etiqueta, f, pctMinimoMeta = null) {
  if (pctMinimoMeta === null || pctMinimoMeta === undefined) pctMinimoMeta = num(f.pct_minimo_meta);
  const z = num(f.zscore) ?? 0, d = Math.trunc(num(f.declives) ?? 0);
  const cumplimiento = num(f.cumplimiento_metas);
  const bajoMinimo = cumplimiento !== null && pctMinimoMeta !== null && pctMinimoMeta !== undefined
    && cumplimiento * 100 < Number(pctMinimoMeta);
  if (f.metodo === 'percentil' && num(f.percentil) !== null && num(f.cohorte_n) !== null) {
    const p = num(f.percentil);
    const donde = `${f.cohorte} (n=${Math.trunc(num(f.cohorte_n))})`;
    const ultimo = num(f.ultimo);
    const bajoMeta = ultimo !== null && ultimo < NIVEL_META;
    const piso = bajoMeta ? `, último puntaje ${d2(ultimo)} bajo la meta (${d2(NIVEL_META)})` : '';
    if (p < P_PRIORITARIA && bajoMeta) return { atencion: 'atencion_prioritaria', razon: `en el ${P_PRIORITARIA} % más bajo de su cohorte ${donde}, percentil ${r(p)}${piso}` };
    if (etiqueta === 'declive' && d >= 2) return { atencion: 'atencion_prioritaria', razon: `declive sostenido (${d} períodos)` };
    if (p < P_MONITOREO && bajoMeta) return { atencion: 'monitoreo', razon: `en el ${P_MONITOREO} % más bajo de su cohorte ${donde}, percentil ${r(p)}${piso}` };
    if (etiqueta === 'declive') return { atencion: 'monitoreo', razon: `tendencia declive (percentil ${r(p)} de su cohorte)` };
  } else {
    if (z <= -1.5 || (etiqueta === 'declive' && d >= 2)) return {
      atencion: 'atencion_prioritaria', razon: z <= -1.5
        ? `outlier estadístico (z=${d2(z)})` : `declive sostenido (${d} períodos)` };
    if (etiqueta === 'declive' || z <= -1) return {
      atencion: 'monitoreo', razon: `tendencia ${etiqueta}, z=${d2(z)}` };
  }
  if (bajoMinimo) return { atencion: 'monitoreo',
    razon: `cumplimiento de metas ${r(cumplimiento * 100)} % (mínimo ${r(pctMinimoMeta)} %)` };
  return { atencion: 'sin_alerta', razon: 'sin alerta' };
}
module.exports = { atencion, P_PRIORITARIA, P_MONITOREO, NIVEL_META };
