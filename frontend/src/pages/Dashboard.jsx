import React, { useEffect, useState } from 'react';
import { api, sesion, descargarAutenticado } from '../api.js';
import SerieDesempeno from '../components/SerieDesempeno.jsx';
import { ExplicacionEstadistica, CorregirClasificacion, PlanDesarrollo } from '../components/RevisionAnalitica.jsx';

// ============================================================================
// Dashboard analítico (RF-08): tendencias por colaborador con filtro de
// atención, serie graficada, plan de desarrollo individual y el botón de
// "Corregir clasificación" que cierra el ciclo human-in-the-loop.
// ============================================================================
export default function Dashboard() {
  const u = sesion.usuario();
  const esAdmin = u.rol === 'administrador'; // 'lectura': solo consulta, sin reentrenar/corregir
  const [filas, setFilas] = useState([]);
  const [filtro, setFiltro] = useState('');
  const [area, setArea] = useState(''); // filtro de área: se aplica en cliente (el microservicio solo filtra por atención)
  // RF-08: filtros por nivel organizacional (la cohorte con la que se compara
  // el Z-score) y por tendencia, también en cliente.
  const [nivel, setNivel] = useState('');
  const [tendencia, setTendencia] = useState('');
  const [sel, setSel] = useState(null);       // detalle del colaborador elegido
  const [pdi, setPdi] = useState(null);
  const [msj, setMsj] = useState(null);
  const [modelo, setModelo] = useState(null); // versión activa (con qué se clasificó)
  const [ocupado, setOcupado] = useState(false);

  const cargar = () => api(`/analitica/tendencias${filtro ? `?atencion=${filtro}` : ''}`)
    .then(setFilas).catch((e) => setMsj({ tipo: 'error', texto: e.message }));
  useEffect(() => { cargar(); }, [filtro]);
  const cargarModelo = () => api('/analitica/modelo').then(setModelo).catch(() => setModelo(null));
  useEffect(() => { cargarModelo(); }, []);

  const areas = [...new Set(filas.map((f) => f.area).filter(Boolean))].sort();
  // RF-08: consolidado analítico en Excel (solo administrador, como los reportes).
  const exportar = async () => {
    setMsj(null);
    const resp = await descargarAutenticado('/reportes/analitica');
    if (!resp) return;
    if (!resp.ok) {
      const e = await resp.json().catch(() => ({}));
      return setMsj({ tipo: 'error', texto: e.error || `Error ${resp.status}` });
    }
    const nombre = `analitica_${new Date().toISOString().slice(0, 10)}.xlsx`;
    const url = URL.createObjectURL(await resp.blob());
    Object.assign(document.createElement('a'), { href: url, download: nombre }).click();
    URL.revokeObjectURL(url);
    setMsj({ tipo: 'ok', texto: `${nombre} descargado` });
  };

  const niveles = [...new Set(filas.map((f) => f.nivel).filter(Boolean))].sort();
  const visibles = filas.filter((f) => (!area || f.area === area) && (!nivel || f.nivel === nivel)
    && (!tendencia || f.etiqueta_vigente === tendencia));

  const elegir = async (cedula) => {
    const [det, plan] = await Promise.all([
      api(`/analitica/tendencias/${cedula}`).catch(() => null),
      api(`/analitica/pdi/${cedula}`).catch(() => null),
    ]);
    setSel(det); setPdi(plan);
  };

  const pipeline = async (entrenar = false) => {
    setOcupado(true);
    setMsj({ tipo: 'ok', texto: entrenar ? 'Reentrenando…' : 'Analizando; la explicación tiene un presupuesto de 60 segundos…' });
    try {
      if (entrenar) {
        const ent = await api('/analitica/entrenar', { method: 'POST' });
        setMsj({ tipo: ent.apto_para_produccion ? 'ok' : 'error', texto: ent.apto_para_produccion
          ? `Modelo v${ent.modelo_version_id} activado. Ejecuta un análisis para actualizar resultados.`
          : 'El candidato no cumple la calidad mínima. Se conserva el modelo activo.' });
      } else {
        const cls = await api('/analitica/clasificar', { method: 'POST' });
        setMsj({ tipo: 'ok', texto: `${cls.clasificados} colaboradores clasificados · ${cls.recomendaciones} recomendaciones guardadas para revisión humana.` });
      }
      await cargar(); await cargarModelo();
      if (sel) await elegir(sel.cedula);
    } catch (e) { setMsj({ tipo: 'error', texto: e.message }); } finally { setOcupado(false); }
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
          <strong>Modelo v{modelo.id}</strong> · accuracy {modelo.accuracy} · F1 macro {modelo.f1_macro ?? 'no registrado'} en validación cruzada ·{' '}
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
        <select style={{ width: 200 }} value={nivel} onChange={(e) => setNivel(e.target.value)}
                aria-label="Filtrar por nivel organizacional">
          <option value="">Todos los niveles</option>
          {niveles.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <select style={{ width: 190 }} value={tendencia} onChange={(e) => setTendencia(e.target.value)}
                aria-label="Filtrar por tendencia">
          <option value="">Todas las tendencias</option>
          <option value="mejora_sostenida">Mejora sostenida</option>
          <option value="estable">Estable</option>
          <option value="declive">Declive</option>
          <option value="volatil">Volátil</option>
        </select>
        <select style={{ width: 220 }} value={filtro} onChange={(e) => setFiltro(e.target.value)}
                aria-label="Filtrar por nivel de atención">
          <option value="">Toda la atención</option>
          <option value="atencion_prioritaria">Atención prioritaria</option>
          <option value="monitoreo">Monitoreo</option>
          <option value="sin_alerta">Sin alerta</option>
        </select>
        {esAdmin && <><button className="boton" disabled={ocupado} onClick={()=>pipeline()}>Ejecutar análisis</button>
          <button className="boton secundario" disabled={ocupado} onClick={()=>pipeline(true)}>Reentrenar modelo</button>
          <button className="boton secundario" onClick={exportar}>Exportar a Excel</button></>}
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
                {/* Serie (con historial importado): de feat/historial. Explicación
                    y corrección con motivo: de la revisión humana de la IA. */}
                <SerieDesempeno sel={sel} />
                <ExplicacionEstadistica sel={sel} />
                {esAdmin && <CorregirClasificacion key={sel.id} sel={sel} alGuardar={async()=>{await cargar();await elegir(sel.cedula);}} />}
              </div>
              <div className="tarjeta">
                <PlanDesarrollo pdi={pdi} admin={esAdmin} alGuardar={()=>elegir(sel.cedula)} />
              </div>
            </>
          )}
        </aside>
      </div>
    </>
  );
}
