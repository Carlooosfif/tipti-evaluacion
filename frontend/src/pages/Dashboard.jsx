import React, { useEffect, useState } from 'react';
import { api, descargarAutenticado } from '../api.js';
import { useAuth } from '../auth.jsx';
import SerieDesempeno from '../components/SerieDesempeno.jsx';
import { ExplicacionEstadistica, CorregirClasificacion, EstadoPersona, CompetenciasYCursos } from '../components/RevisionAnalitica.jsx';

// ============================================================================
// Dashboard analítico (RF-08): tendencias por colaborador con filtro de
// atención, serie graficada, cursos sugeridos de Coursera y Udemy para sus
// brechas (2026-12-09) y la corrección auditada de la clasificación (no entrena
// el modelo).
// ============================================================================
export default function Dashboard() {
  const u = useAuth().usuario;
  const esAdmin = u.rol === 'administrador'; // 'lectura': solo consulta, sin analizar/corregir
  const [filas, setFilas] = useState([]);
  const [filtro, setFiltro] = useState('');
  const [area, setArea] = useState(''); // filtro de área: se aplica en cliente (el microservicio solo filtra por atención)
  // RF-08: filtros por nivel organizacional (la cohorte con la que se compara
  // el Z-score) y por tendencia, también en cliente.
  const [nivel, setNivel] = useState('');
  const [tendencia, setTendencia] = useState('');
  const [sel, setSel] = useState(null);       // detalle del colaborador elegido
  const [msj, setMsj] = useState(null);
  const [modelo, setModelo] = useState(null); // versión activa (con qué se clasificó)
  const [ocupado, setOcupado] = useState(false);
  const [corrigiendo, setCorrigiendo] = useState(false);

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
    setCorrigiendo(false);
    setSel(await api(`/analitica/tendencias/${cedula}`).catch(() => null));
  };

  // 2026-12-09: sin botón de reentrenar. Al analizar, el modelo se reentrena
  // solo si cambiaron los datos objetivos; las correcciones no lo entrenan.
  const pipeline = async () => {
    setOcupado(true);
    setMsj({ tipo: 'ok', texto: 'Analizando…' });
    try {
      const cls = await api('/analitica/clasificar', { method: 'POST' });
      const re = cls.reentrenamiento || {};
      const modeloTxt = re.reentrenado
        ? (re.activado ? ` · modelo reentrenado con los datos nuevos (v${re.modelo_version_id})`
          : ' · se probó un modelo con los datos nuevos, pero no alcanzó la calidad mínima: se conserva el activo')
        : (re.motivo ? ` · modelo sin cambios (${re.motivo})` : '');
      setMsj({ tipo: 'ok', texto: `${cls.clasificados} colaboradores clasificados${modeloTxt}.` });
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
            Selecciona un colaborador para ver cómo va, en qué competencias reforzar
            y qué cursos se le sugieren.</div>}
          {sel && (
            <>
              {/* Ficha para RRHH (2026-12-10): estado en una frase, resultados,
                  todas las competencias y qué hacer. El detalle estadístico y la
                  corrección quedan plegados: el humano sigue en el ciclo, pero
                  sin un formulario en primer plano. */}
              <div className="tarjeta">
                <h2 style={{ marginTop: 0, marginBottom: 6 }}>{filas.find((f) => f.cedula === sel.cedula)?.nombre_completo || sel.cedula}</h2>
                <EstadoPersona sel={sel} />
                <SerieDesempeno sel={sel} />
              </div>
              <div className="tarjeta">
                <CompetenciasYCursos cedula={sel.cedula} />
              </div>
              <div className="tarjeta">
                <details>
                  <summary>Ver detalle del modelo</summary>
                  <ExplicacionEstadistica sel={sel} />
                </details>
                {esAdmin && (corrigiendo
                  ? <CorregirClasificacion key={sel.id} sel={sel} alGuardar={async()=>{await cargar();await elegir(sel.cedula);}} />
                  : <button className="enlace" style={{ fontSize: 13, marginTop: 8 }} onClick={() => setCorrigiendo(true)}>
                      ¿No coincide con lo que ves? Revisar la clasificación</button>)}
              </div>
            </>
          )}
        </aside>
      </div>
    </>
  );
}
