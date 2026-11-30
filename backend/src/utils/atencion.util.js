// Mismas reglas que analytics/app/atencion.py (A05).
function atencion(etiqueta, f) {
  const z = Number(f.zscore), d = Number(f.declives);
  if (z <= -1.5 || (etiqueta === 'declive' && d >= 2)) return {
    atencion: 'atencion_prioritaria', razon: z <= -1.5
      ? `outlier estadístico (z=${z.toFixed(2)})` : `declive sostenido (${d} períodos)` };
  if (etiqueta === 'declive' || z <= -1) return {
    atencion: 'monitoreo', razon: `tendencia ${etiqueta}, z=${z.toFixed(2)}` };
  return { atencion: 'sin_alerta', razon: 'sin alerta' };
}
module.exports = { atencion };
