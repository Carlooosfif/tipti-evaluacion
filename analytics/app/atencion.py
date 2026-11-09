"""Reglas compartidas con utils/atencion.util.js. No alteran el RF."""
def calcular(etiqueta, f):
    z, declives = float(f['zscore']), int(f['declives'])
    if z <= -1.5 or (etiqueta == 'declive' and declives >= 2):
        return 'atencion_prioritaria', (f'outlier estadístico (z={z:.2f})' if z <= -1.5
                                       else f'declive sostenido ({declives} períodos)')
    if etiqueta == 'declive' or z <= -1.0:
        return 'monitoreo', f'tendencia {etiqueta}, z={z:.2f}'
    return 'sin_alerta', 'sin alerta'
