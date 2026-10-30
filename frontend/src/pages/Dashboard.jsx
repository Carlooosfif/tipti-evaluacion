import React, { useEffect, useState } from 'react';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer,
         ReferenceLine } from 'recharts';
import { api, sesion } from '../api.js';
import { etiquetaDesdeSnapshot } from '../periodos.js';

// ============================================================================
// Dashboard analítico (RF-08): tendencias por colaborador con filtro de
// atención, serie graficada, plan de desarrollo individual y el botón de
// "Corregir clasificación" que cierra el ciclo human-in-the-loop.
// ============================================================================
const ETIQUETAS = ['mejora_sostenida', 'estable', 'declive', 'volatil'];

export default function Dashboard() {
  const u = sesion.usuario();
  const esAdmin = u.rol === 'administrador'; // 'lectura': solo consulta, sin reentrenar/corregir
  const [filas, setFilas] = useState([]);
  const [filtro, setFiltro] = useState('');
  const [area, setArea] = useState(''); // filtro de área: se aplica en cliente (el microservicio solo filtra por atención)
  const [sel, setSel] = useState(null);       // detalle del colaborador elegido
  const [pdi, setPdi] = useState(null);
  const [msj, setMsj] = useState(null);
  const [modelo, setModelo] = useState(null); // versión activa (con qué se clasificó)

  const cargar = () => api(`/analitica/tendencias${filtro ? `?atencion=${filtro}` : ''}`)
    .then(setFilas).catch((e) => setMsj({ tipo: 'error', texto: e.message }));
  useEffect(() => { cargar(); }, [filtro]);
  const cargarModelo = () => api('/analitica/modelo').then(setModelo).catch(() => setModelo(null));
  useEffect(() => { cargarModelo(); }, []);

  const areas = [...new Set(filas.map((f) => f.area).filter(Boolean))].sort();
  const visibles = area ? filas.filter((f) => f.area === area) : filas;

  const elegir = async (cedula) => {
    const [det, plan] = await Promise.all([
      api(`/analitica/tendencias/${cedula}`),
      api(`/analitica/pdi/${cedula}`).catch(() => null),
    ]);
    setSel(det); setPdi(plan);
  };

  const corregir = async (etiqueta) => {
    try {
      await api('/analitica/correccion', { method: 'POST',
        body: { cedula: sel.cedula, hasta_periodo: sel.hasta_periodo, etiqueta } });
      setMsj({ tipo: 'ok',
        texto: `Clasificación corregida a "${etiqueta}". La corrección se usará como verdad de referencia en el próximo reentrenamiento.` });
      await cargar(); await elegir(sel.cedula);
    } catch (e) { setMsj({ tipo: 'error', texto: e.message }); }
  };

  const pipeline = async () => {
    setMsj({ tipo: 'ok', texto: 'Entrenando y clasificando…' });
    try {
      const ent = await api('/analitica/entrenar', { method: 'POST' });
      const cls = await api('/analitica/clasificar', { method: 'POST' });
      setMsj({ tipo: 'ok',
        texto: `Modelo v${ent.modelo_version_id} (accuracy ${ent.metricas.accuracy}, ` +
               `${ent.metricas.correcciones_hitl_usadas} correcciones humanas) · ` +
               `${cls.clasificados} colaboradores clasificados` });
      await cargar(); await cargarModelo();
    } catch (e) { setMsj({ tipo: 'error', texto: e.message }); }
  };

  const conteo = (a) => visibles.filter((f) => f.atencion === a).length;

  return (
    <>
      <h1>Analítica de desempeño</h1>
      {msj && <div className={`aviso ${msj.tipo}`} role="status">{msj.texto}</div>}

      {/* Con qué modelo se clasificó. Si se preentrenó con una cohorte
          sintética (base de demo), se dice aquí: no describe a personas reales. */}
      {modelo && (
        <div className={`aviso ${modelo.datos_entrenamiento === 'sinteticos' ? 'error' : ''}`} role="note">
          <strong>Modelo v{modelo.id}</strong> · accuracy {modelo.accuracy} en validación cruzada ·{' '}
          {modelo.n_registros} registros · entrenado el {new Date(modelo.entrenado_en).toLocaleDateString('es-EC')}
          {modelo.datos_entrenamiento === 'sinteticos' && (
            <><br /><strong>Entrenado con datos sintéticos.</strong> {modelo.nota}</>
          )}
        </div>
      )}

      <div className="tarjeta" style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        <span><span className="chip atencion_prioritaria">{conteo('atencion_prioritaria')} atención prioritaria</span></span>
        <span><span className="chip monitoreo">{conteo('monitoreo')} monitoreo</span></span>
        <span><span className="chip sin_alerta">{conteo('sin_alerta')} sin alerta</span></span>
        <span style={{ flex: 1 }} />
        <select style={{ width: 180 }} value={area} onChange={(e) => setArea(e.target.value)}
                aria-label="Filtrar por área">
          <option value="">Todas las áreas</option>
          {areas.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <select style={{ width: 220 }} value={filtro} onChange={(e) => setFiltro(e.target.value)}
                aria-label="Filtrar por nivel de atención">
          <option value="">Todos los niveles</option>
          <option value="atencion_prioritaria">Atención prioritaria</option>
          <option value="monitoreo">Monitoreo</option>
          <option value="sin_alerta">Sin alerta</option>
        </select>
        {esAdmin && <button className="boton secundario" onClick={pipeline}>Reentrenar y clasificar</button>}
      </div>

      <div className="grid-2">
        <div className="tarjeta" style={{ padding: 0, maxHeight: 520, overflow: 'auto' }}>
          <table>
            <thead><tr><th>Colaborador</th><th>Tendencia</th><th>Atención</th><th>Razón</th></tr></thead>
            <tbody>{visibles.map((f) => (
              <tr key={f.cedula} className="clicable" onClick={() => elegir(f.cedula)}>
                <td><strong>{f.nombre_completo}</strong>
                  <div style={{ fontSize: 12, color: 'var(--gris)' }}>{f.area} · {f.nivel}</div></td>
                <td><span className={`chip ${f.etiqueta_vigente}`}>{f.etiqueta_vigente.replace('_', ' ')}</span>
                  {f.etiqueta_corregida && <div style={{ fontSize: 11, color: 'var(--gris)' }}>corregida por admin</div>}</td>
                <td><span className={`chip ${f.atencion}`}>{f.atencion.replace(/_/g, ' ')}</span></td>
                <td style={{ fontSize: 12.5 }}>{f.razon_atencion}</td>
              </tr>))}
            </tbody>
          </table>
        </div>

        <aside>
          {!sel && <div className="tarjeta" style={{ color: 'var(--gris)' }}>
            Selecciona un colaborador para ver su serie de desempeño, su plan de
            desarrollo y corregir la clasificación si no estás de acuerdo.</div>}
          {sel && (
            <>
              <div className="tarjeta">
                <h3 style={{ marginTop: 0 }}>Serie de desempeño</h3>
                <ResponsiveContainer width="100%" height={170}>
                  <LineChart data={sel.serie.map((s) => ({
                    // La analítica ya manda `etiqueta` calculada con la frecuencia
                    // snapshoteada del período. El respaldo la recalcula a partir
                    // de la misma frecuencia que viene en la fila; antes tenía la
                    // 'Q' cableada y habría mentido en cualquier cadencia no
                    // trimestral.
                    periodo: s.etiqueta || etiquetaDesdeSnapshot(s), puntaje: s.puntaje_final }))}>
                    <XAxis dataKey="periodo" fontSize={11} />
                    <YAxis domain={[1, 5]} fontSize={11} width={26} />
                    <Tooltip />
                    <ReferenceLine y={3} stroke="#E6E2DD" />
                    <Line dataKey="puntaje" stroke="#F26A21" strokeWidth={2.5} dot={{ r: 4 }} />
                  </LineChart>
                </ResponsiveContainer>
                <div style={{ fontSize: 12.5, color: 'var(--gris)' }}>
                  pendiente {sel.features.slope} · MK tau {sel.features.mk_tau} (p={sel.features.mk_pvalue}) ·
                  z {sel.features.zscore} · varianza {sel.features.varianza}
                </div>
                {esAdmin && (
                  <>
                    <p className="etiqueta" style={{ marginBottom: 4 }}>Corregir clasificación (human-in-the-loop)</p>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {ETIQUETAS.map((e) => (
                        <button key={e} className="boton secundario" style={{ padding: '5px 10px', fontSize: 12.5 }}
                          onClick={() => corregir(e)}>{e.replace('_', ' ')}</button>))}
                    </div>
                  </>
                )}
              </div>
              <div className="tarjeta">
                <h3 style={{ marginTop: 0 }}>Plan de desarrollo individual sugerido</h3>
                {!pdi && <p style={{ color: 'var(--gris)' }}>Sin período cerrado con competencias.</p>}
                {pdi && !pdi.brechas.length && <p className="aviso ok">Sin brechas frente a su cohorte.</p>}
                {pdi && pdi.brechas.slice(0, 4).map((b) => (
                  <div key={b.competencia} style={{ fontSize: 13.5, marginBottom: 4 }}>
                    <strong>{b.competencia}</strong>: {b.puntaje} vs cohorte {b.promedio_cohorte}
                    <span style={{ color: 'var(--rojo)' }}> ({b.brecha})</span>
                  </div>))}
                {pdi?.recomendaciones.map((r) => (
                  <div key={r.codigo} className="tarjeta" style={{ background: 'var(--fondo)', padding: '10px 12px', marginBottom: 8 }}>
                    <span className="chip en_progreso" style={{ marginRight: 6 }}>{r.tipo}</span>
                    <strong style={{ fontSize: 13.5 }}>{r.nombre}</strong>
                    <div style={{ fontSize: 12, color: 'var(--gris)' }}>
                      Aborda: {r.competencias_cubiertas.join(', ')}</div>
                  </div>))}
              </div>
            </>
          )}
        </aside>
      </div>
    </>
  );
}
