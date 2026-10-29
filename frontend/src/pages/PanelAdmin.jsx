import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { configEmpresa, cargarConfigEmpresa } from '../empresa.js';
import { FRECUENCIAS, etiquetaPeriodo, periodosPorAnio } from '../periodos.js';
import { problemasCatalogo, describirProblema, MENSAJES, LARGO_MAXIMO_NOMBRE } from '../competencias.js';

// ============================================================================
// Panel del administrador: la FRECUENCIA del ciclo (Fase 3 — movida aquí
// desde Configuración de marca, junto con lo que ya era suyo), la creación
// de períodos (con número de período dentro de esa frecuencia), "Generar
// datos de muestra" (Fase 3 — demo/analítica), sincronización (RF-03), el
// editor de SECCIONES POR PERÍODO por formato (edición versionada; la
// validación suma=100 por período vive en la base de datos y aquí solo se
// previsualiza) y el catálogo de competencias. El modelo usa solo objetivos
// y competencias — no existe una sección de comportamientos. Pantalla del
// administrador: el superadministrador no opera el proceso (separación de
// funciones); configura marca y dominios en "Configuración del negocio".
// ============================================================================
// Resumen de quién quedó FUERA de la generación al activar un período, por
// motivo. Los cuatro van separados porque se arreglan en pantallas distintas:
// formato y evaluador en "Asignaciones", formato desactivado en "Formatos"
// (reactivándolo) — ver periodos.service.js::activar.
function resumenNoEvaluables(r) {
  const n = r.no_evaluables;
  if (!n || !n.total) return '';
  const partes = [];
  if (n.sin_formato?.total) {
    partes.push(`${n.sin_formato.total} sin formato asignado`);
  }
  if (n.formato_inactivo?.total) {
    partes.push(`${n.formato_inactivo.total} con formato desactivado`);
  }
  if (n.sin_evaluador?.total) {
    partes.push(`${n.sin_evaluador.total} sin evaluador asignado`);
  }
  // Su correo de evaluador no es de una cuenta activa con permiso de evaluar
  // (p. ej. el evaluador cambió de correo antes de 2026-10-29, o se dio de baja).
  if (n.evaluador_no_valido?.total) {
    partes.push(`${n.evaluador_no_valido.total} con un evaluador no válido`);
  }
  if (!partes.length) return '';
  const donde = n.formato_inactivo?.total
    ? ' (asígnalos en "Asignaciones"; el formato desactivado se reactiva más abajo, en Formatos)'
    : ' (asígnalos en "Asignaciones")';
  return ` · quedaron SIN evaluar: ${partes.join(', ')}${donde}`;
}

// Hasta cuándo se puede activar un período. La regla la calcula el backend
// (periodos.service.js::listar → activable_hasta / activable); aquí solo se
// muestra. A un período cerrado no le aplica: reabrirlo no tiene plazo.
const fechaLegible = (f) => (f ? f.split('-').reverse().join('/') : '');
function plazoActivacion(p) {
  if (p.estado === 'cerrado' || !p.activable_hasta) return '—';
  const fecha = fechaLegible(p.activable_hasta);
  return p.activable ? fecha : <span style={{ color: 'var(--rojo)' }}>vencido el {fecha}</span>;
}

// «Generar datos de muestra» solo existe fuera de producción; producción exige
// AUTH_MODE=google (config/validar.js), así que es el mismo indicador que
// esconde el login simulado (Login.jsx).
const DATOS_MUESTRA = import.meta.env.VITE_AUTH_MODE !== 'google';

export default function PanelAdmin() {
  const [periodos, setPeriodos] = useState([]);
  const [formatos, setFormatos] = useState([]);
  const [empresa, setEmpresa] = useState(configEmpresa());
  const [frecuenciaSel, setFrecuenciaSel] = useState(empresa?.frecuencia_evaluacion || 'trimestral');
  const [diasSel, setDiasSel] = useState(String(empresa?.dias_activacion_periodo ?? 30));
  const [guardandoFrecuencia, setGuardandoFrecuencia] = useState(false);
  // Sin fechas: el backend las deriva del año y el número de período
  // (periodos.service.js::crear) e ignora las que se le manden.
  const [nuevo, setNuevo] = useState({ anio: 2026, numero_periodo: 4 });
  const [msj, setMsj] = useState(null);

  const cargar = () => Promise.all([
    api('/periodos').then(setPeriodos),
    // incluirInactivos: esta pantalla (gestión de formatos) también debe
    // poder reactivar un formato desactivado, así que necesita verlo.
    api('/formatos?incluirInactivos=1').then(setFormatos),
  ]);
  useEffect(() => { cargar(); cargarConfigEmpresa().then((cfg) => cfg && setEmpresa(cfg)); }, []);
  useEffect(() => {
    setFrecuenciaSel(empresa?.frecuencia_evaluacion || 'trimestral');
    setDiasSel(String(empresa?.dias_activacion_periodo ?? 30));
  }, [empresa]);

  const totalPeriodos = empresa?.periodos_por_anio || periodosPorAnio(empresa?.frecuencia_evaluacion) || 4;
  const frecuencia = empresa?.frecuencia_evaluacion || 'trimestral';
  const dias = empresa?.dias_activacion_periodo ?? 30;
  const cambioFrecuencia = frecuenciaSel !== frecuencia;
  const cambioDias = diasSel.trim() !== String(dias);
  const hayPeriodosEsteAnio = periodos.some((p) => p.anio === new Date().getFullYear());

  const accion = async (fn, exito) => {
    setMsj(null);
    try { const r = await fn(); setMsj({ tipo: 'ok', texto: exito(r) }); await cargar(); }
    catch (e) { setMsj({ tipo: 'error', texto: e.data?.detalle ? `${e.message}: ${JSON.stringify(e.data.detalle)}` : e.message }); }
  };

  // Cerrar un período congela el ciclo para todos. El backend responde 409 con
  // el desglose si quedan evaluaciones sin terminar; aquí se traduce en una
  // confirmación explícita que dice CUÁNTAS son antes de insistir.
  const cerrarPeriodo = async (p) => {
    setMsj(null);
    try {
      const r = await api(`/periodos/${p.id}/cerrar`, { method: 'POST', body: {} });
      setMsj({ tipo: 'ok', texto: `Período ${r.etiqueta} cerrado (${r.listas} evaluaciones listas)` });
      await cargar();
    } catch (e) {
      const d = e.data?.detalle;
      if (!d?.requiere_confirmacion) return setMsj({ tipo: 'error', texto: e.message });
      const ok = window.confirm(
        `El período ${d.etiqueta} tiene ${d.sin_terminar} evaluación(es) sin terminar ` +
        `(${d.en_progreso} en progreso, ${d.reabiertas} reabiertas) y ${d.listas} listas.\n\n` +
        `Al cerrarlo quedarán congeladas y nadie podrá completarlas mientras siga cerrado.\n\n` +
        `¿Cerrar el período de todas formas?`);
      if (!ok) return setMsj({ tipo: 'ok', texto: 'Cierre cancelado: el período sigue activo.' });
      await accion(
        () => api(`/periodos/${p.id}/cerrar`, { method: 'POST', body: { confirmar: true } }),
        (r) => `Período ${r.etiqueta} cerrado con ${r.sin_terminar} evaluaciones sin terminar`);
    }
  };

  const reabrirPeriodo = async (p) => {
    const motivo = window.prompt(
      `Reabrir el período ${p.etiqueta}.\n\nEl motivo queda registrado en la bitácora ` +
      `junto con tu usuario y la fecha. ¿Por qué se reabre?`);
    if (motivo === null) return;
    await accion(
      () => api(`/periodos/${p.id}/reabrir`, { method: 'POST', body: { motivo } }),
      (r) => `Período ${r.etiqueta} reabierto y activo de nuevo`);
  };

  // Solo se envía lo que cambió: guardar los días no debe chocar con el
  // bloqueo de frecuencia a mitad de año, ni al revés.
  const guardarCiclo = async () => {
    setGuardandoFrecuencia(true);
    setMsj(null);
    try {
      const body = {};
      if (cambioFrecuencia) body.frecuencia_evaluacion = frecuenciaSel;
      if (cambioDias) body.dias_activacion_periodo = diasSel.trim();
      const actualizado = await api('/config-empresa/frecuencia', { method: 'PUT', body });
      setEmpresa(actualizado);
      localStorage.setItem('config_empresa', JSON.stringify(actualizado));
      const partes = [];
      if (cambioFrecuencia) {
        partes.push(`frecuencia ${frecuenciaSel} (${periodosPorAnio(frecuenciaSel)} períodos/año)`);
      }
      if (cambioDias) {
        partes.push(`${actualizado.dias_activacion_periodo} días para activar un período`);
      }
      setMsj({ tipo: 'ok', texto: `Ciclo actualizado: ${partes.join(' y ')}` });
      // Los días cambian hasta cuándo se puede activar cada período.
      await cargar();
    } catch (e) {
      setMsj({ tipo: 'error', texto: e.data?.detalle || e.message });
    } finally { setGuardandoFrecuencia(false); }
  };

  return (
    <>
      <h1>Administración</h1>
      {msj && <div className={`aviso ${msj.tipo}`} role="status">{msj.texto}</div>}

      <div className="tarjeta">
        <h2>Frecuencia del ciclo de evaluación</h2>
        <p style={{ color: 'var(--gris)', marginTop: 0 }}>
          Cuántos períodos de evaluación tiene un año. Cada frecuencia define su propio número
          de períodos: <strong>anual</strong> (1), <strong>semestral</strong> (2),{' '}
          <strong>cuatrimestral</strong> (3), <strong>trimestral</strong> (4, el uso de Tipti),{' '}
          <strong>bimensual</strong> (6) o <strong>mensual</strong> (12).
        </p>
        <p style={{ color: 'var(--gris)', fontSize: 13 }}>
          Se puede cambiar de un año a otro, pero <strong>no a mitad de año</strong>: una vez que
          este año ya tiene períodos creados, la frecuencia queda fija hasta el año siguiente
          (evita mezclar dos cadencias distintas en el mismo año).
        </p>
        {hayPeriodosEsteAnio && (
          <div className="aviso error" style={{ marginBottom: 10 }}>
            Ya hay períodos creados para {new Date().getFullYear()}: no podrás cambiar la
            frecuencia hasta {new Date().getFullYear() + 1}.
          </div>
        )}
        <p style={{ color: 'var(--gris)', fontSize: 13 }}>
          Un período solo se puede <strong>activar</strong> (generar sus evaluaciones) hasta
          estos días después de su fecha de inicio, según la hora de Ecuador. Quien se incorpore
          después del plazo entra en el período siguiente. Reabrir un período cerrado no está
          sujeto a este plazo.
        </p>
        <div className="fila-form" style={{ alignItems: 'end' }}>
          <div>
            <label className="etiqueta" htmlFor="frecuencia-ciclo">Frecuencia vigente</label>
            <select id="frecuencia-ciclo" value={frecuenciaSel} onChange={(e) => setFrecuenciaSel(e.target.value)}>
              {FRECUENCIAS.map((f) => <option key={f.valor} value={f.valor}>{f.etiqueta}</option>)}
            </select>
          </div>
          <div>
            <label className="etiqueta" htmlFor="dias-activacion">Días para activar un período</label>
            <input id="dias-activacion" type="number" min="0" max="366" step="1" value={diasSel}
              onChange={(e) => setDiasSel(e.target.value)} />
          </div>
          <button className="boton" disabled={guardandoFrecuencia || (!cambioFrecuencia && !cambioDias)}
            onClick={guardarCiclo}>Guardar ciclo</button>
        </div>
      </div>

      <div className="tarjeta">
        <h2>Períodos de evaluación</h2>
        <p style={{ color: 'var(--gris)', marginTop: 0, fontSize: 13 }}>
          Frecuencia vigente: <strong>{frecuencia}</strong> ({totalPeriodos} períodos/año).
          Las fechas de inicio y fin se calculan a partir del año y el número de período,
          y cada período se puede activar hasta <strong>{dias} días</strong> después de su inicio.
        </p>
        <div className="fila-form" style={{ alignItems: 'end' }}>
          <div><label className="etiqueta">Año</label>
            <input type="number" value={nuevo.anio}
              onChange={(e) => setNuevo({ ...nuevo, anio: Number(e.target.value) })} /></div>
          <div><label className="etiqueta">Número de período</label>
            <select value={nuevo.numero_periodo}
              onChange={(e) => setNuevo({ ...nuevo, numero_periodo: Number(e.target.value) })}>
              {[...Array(totalPeriodos)].map((_, i) => i + 1).map((n) => (
                <option key={n} value={n}>{etiquetaPeriodo(nuevo.anio, n, frecuencia)}</option>
              ))}
            </select></div>
          <button className="boton" onClick={() => accion(
            () => api('/periodos', { method: 'POST', body: nuevo }),
            (r) => `Período ${r.etiqueta} creado`)}>Crear período</button>
        </div>
        <table style={{ marginTop: 12 }}>
          <thead><tr><th>Período</th><th>Estado</th><th>Activable hasta</th><th>Evaluaciones</th><th>Listas</th><th>Acciones</th></tr></thead>
          <tbody>{periodos.map((p) => (
            <tr key={p.id}>
              <td>{p.etiqueta}{' '}
                {p.es_muestra && <span className="chip manual" style={{ fontSize: 10 }}>muestra</span>}</td>
              <td><span className={`chip ${p.estado === 'activo' ? 'en_progreso' : p.estado === 'cerrado' ? 'lista' : 'reabierta'}`}>{p.estado}</span></td>
              <td>{plazoActivacion(p)}</td>
              <td>{p.evaluaciones}</td><td>{p.listas}</td>
              <td style={{ display: 'flex', gap: 6 }}>
                {p.estado === 'configuracion' && !p.activable && (
                  <span style={{ color: 'var(--gris)', fontSize: 13 }}>Plazo de activación vencido</span>)}
                {p.estado === 'configuracion' && p.activable && <button className="boton" onClick={() => accion(
                  () => api(`/periodos/${p.id}/activar`, { method: 'POST' }),
                  (r) => `Período ${r.periodo} activado: ${r.generadas} evaluaciones generadas` +
                    resumenNoEvaluables(r))}>Activar</button>}
                {p.estado === 'activo' && <>
                  <button className="boton secundario" onClick={() => accion(
                    () => api(`/periodos/${p.id}/recordatorio`, { method: 'POST' }),
                    (r) => `Recordatorio encolado para ${r.evaluadores_notificados} evaluadores (${r.total_pendientes} pendientes); se enviará en unos segundos`)}>Enviar recordatorio</button>
                  <button className="boton peligro"
                    onClick={() => cerrarPeriodo(p)}>Cerrar</button>
                </>}
                {p.estado === 'cerrado' && (
                  <button className="boton secundario"
                    onClick={() => reabrirPeriodo(p)}>Reabrir</button>)}
              </td>
            </tr>))}
          </tbody>
        </table>
      </div>

      <div className="tarjeta">
        <h2>Base maestra corporativa</h2>
        <p style={{ color: 'var(--gris)' }}>
          Sincroniza la réplica local con la base corporativa (solo lectura).
          Las reasignaciones de evaluador se propagan únicamente a las evaluaciones
          del período activo; las históricas no se modifican.
        </p>
        <button className="boton" onClick={() => accion(
          () => api('/sincronizacion', { method: 'POST' }),
          (r) => `Sincronización: ${r.resumen.altas} altas, ${r.resumen.bajas} bajas, ` +
                 `${r.resumen.reasignaciones} reasignaciones (${r.resumen.evaluaciones_actualizadas} evaluaciones actualizadas)` +
                 (r.resumen.rechazados
                   ? `; ${r.resumen.rechazados} registros rechazados: ${r.rechazadas.slice(0, 5).map((x) =>
                       `${x.cedula} (${x.motivos.map((m) => `${m.columna}: ${m.motivo}`).join('; ')})`).join(', ')}` +
                     (r.rechazadas.length > 5 ? ' y más (ver Auditoría)' : '')
                   : ''))}>
          Sincronizar ahora</button>
      </div>

      {/* Solo en desarrollo (mismo criterio que el login simulado): en
          producción la ruta ni existe y la base se carga por CSV, desde
          Colaboradores. */}
      {DATOS_MUESTRA && <div className="tarjeta">
        <h2>Datos de muestra</h2>
        <p style={{ color: 'var(--gris)' }}>
          Carga la configuración COMPLETA de Tipti (4 formatos con sus secciones y pesos,
          292 colaboradores con evaluadores asignados) si todavía no existe, y genera
          períodos históricos y evaluaciones de EJEMPLO (marcadas como datos de prueba) para
          poblar la Analítica en demostraciones. Es idempotente: si ya existe, no duplica
          nada ni toca datos reales.
        </p>
        <button className="boton secundario" onClick={() => accion(
          () => api('/datos-muestra/generar', { method: 'POST' }),
          (r) => r.mensaje)}>Generar datos de muestra</button>
      </div>}

      <FormularioCrearFormato onCreado={cargar} setMsj={setMsj} />

      {formatos.map((f) => (
        <EditorFormato key={f.codigo} formato={f} periodosPorAnio={totalPeriodos}
          onGuardado={cargar} />
      ))}
    </>
  );
}

// ============================================================================
// Gestión de formatos (Fase 3): el administrador CREA los formatos de
// evaluación — Tipti ya no viene precargado. Cada formato define nombre,
// descripción, una etiqueta libre de niveles y, opcionalmente, un nombre
// visible propio para cada sección (la mecánica de objetivos/competencias no
// cambia: NO son tipos de sección nuevos, solo cómo se llaman en la pantalla
// del evaluador). La matriz de secciones×período y el catálogo de
// competencias se configuran DESPUÉS, con los editores de siempre — aparecen
// automáticamente debajo en cuanto el formato existe.
// ============================================================================
const FORMATO_VACIO = { codigo: '', nombre: '', descripcion: '', niveles: '',
  etiqueta_objetivos: '', etiqueta_competencias: '' };

function FormularioCrearFormato({ onCreado, setMsj }) {
  const [abierto, setAbierto] = useState(false);
  const [datos, setDatos] = useState(FORMATO_VACIO);
  const [creando, setCreando] = useState(false);
  const set = (campo, valor) => setDatos((d) => ({ ...d, [campo]: valor }));

  const crear = async () => {
    setCreando(true);
    setMsj(null);
    try {
      await api('/formatos', { method: 'POST', body: datos });
      setMsj({ tipo: 'ok', texto: `Formato ${datos.codigo} creado. Configura sus secciones y ` +
        'catálogo de competencias más abajo.' });
      setDatos(FORMATO_VACIO);
      setAbierto(false);
      await onCreado();
    } catch (e) {
      setMsj({ tipo: 'error', texto: e.data?.detalle || e.message });
    } finally { setCreando(false); }
  };

  return (
    <div className="tarjeta">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h2 style={{ margin: 0 }}>Formatos de evaluación</h2>
        <button className="boton secundario" onClick={() => setAbierto(!abierto)}>
          {abierto ? 'Cancelar' : 'Crear formato'}</button>
      </div>
      {!abierto && <p style={{ color: 'var(--gris)', marginBottom: 0 }}>
        Cada formato define qué colaboradores evalúa, qué secciones usa (objetivos y,
        opcionalmente, competencias) y sus pesos por período — configúralo debajo de crearlo.</p>}
      {abierto && (
        <>
          <div className="fila-form">
            <div>
              <label className="etiqueta" htmlFor="nf-codigo">Código</label>
              <input id="nf-codigo" value={datos.codigo} placeholder="ej. ED-1A2" maxLength={10}
                onChange={(e) => set('codigo', e.target.value.toUpperCase())} />
            </div>
            <div>
              <label className="etiqueta" htmlFor="nf-nombre">Nombre</label>
              <input id="nf-nombre" value={datos.nombre} placeholder="ej. Evaluación de Desempeño Niveles 1-2"
                onChange={(e) => set('nombre', e.target.value)} />
            </div>
            <div>
              <label className="etiqueta" htmlFor="nf-niveles">Niveles (libre)</label>
              <input id="nf-niveles" value={datos.niveles} placeholder="ej. Operativo, Administrativo"
                onChange={(e) => set('niveles', e.target.value)} />
            </div>
            <div style={{ gridColumn: 'span 2' }}>
              <label className="etiqueta" htmlFor="nf-desc">Descripción</label>
              <input id="nf-desc" value={datos.descripcion} placeholder="Opcional"
                onChange={(e) => set('descripcion', e.target.value)} />
            </div>
            <div>
              <label className="etiqueta" htmlFor="nf-eobj">Nombre visible de "Objetivos"</label>
              <input id="nf-eobj" value={datos.etiqueta_objetivos} placeholder="Objetivos"
                onChange={(e) => set('etiqueta_objetivos', e.target.value)} />
            </div>
            <div>
              <label className="etiqueta" htmlFor="nf-ecomp">Nombre visible de "Competencias"</label>
              <input id="nf-ecomp" value={datos.etiqueta_competencias} placeholder="Competencias"
                onChange={(e) => set('etiqueta_competencias', e.target.value)} />
            </div>
          </div>
          <button className="boton" disabled={creando || !datos.codigo.trim() || !datos.nombre.trim()}
            onClick={crear}>Crear formato</button>
        </>
      )}
    </div>
  );
}

// Edita los campos propios del formato (nombre/descripción/niveles/etiquetas
// de sección) y su estado activo/inactivo (soft delete: nunca se borra un
// formato, se desactiva — puede tener colaboradores/evaluaciones asociados).
// Debajo, SIEMPRE la matriz de secciones×período y el catálogo de
// competencias — así crear/editar el formato y su configuración quedan en
// un mismo flujo continuo.
// El resultado de guardar o de activar/desactivar se avisa DENTRO de la
// tarjeta del formato, no arriba de la página (bitácora 2026-10-29).
function EditorFormato({ formato, periodosPorAnio: totalPeriodos, onGuardado }) {
  const [editando, setEditando] = useState(false);
  const [datos, setDatos] = useState({
    nombre: formato.nombre, descripcion: formato.descripcion || '', niveles: formato.niveles || '',
    etiqueta_objetivos: formato.etiqueta_objetivos || '', etiqueta_competencias: formato.etiqueta_competencias || '',
  });
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState(null);
  const set = (campo, valor) => setDatos((d) => ({ ...d, [campo]: valor }));

  const guardar = async () => {
    setGuardando(true);
    setAviso(null);
    try {
      await api(`/formatos/${formato.codigo}`, { method: 'PUT', body: datos });
      setEditando(false);
      await onGuardado();
      setAviso({ tipo: 'ok', texto: `Formato ${formato.codigo} actualizado` });
    } catch (e) {
      setAviso({ tipo: 'error', texto: `No se guardó. ${textoError(e)}` });
    } finally { setGuardando(false); }
  };

  const cambiarEstado = async () => {
    setGuardando(true);
    setAviso(null);
    try {
      await api(`/formatos/${formato.codigo}/estado`, { method: 'PATCH', body: { activo: !formato.activo } });
      await onGuardado();
      setAviso({ tipo: 'ok', texto: `Formato ${formato.codigo} ${formato.activo ? 'desactivado' : 'activado'}` });
    } catch (e) { setAviso({ tipo: 'error', texto: textoError(e) }); }
    finally { setGuardando(false); }
  };

  return (
    <>
      <div className="tarjeta">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <h2 style={{ margin: 0 }}>{formato.nombre} <span style={{ color: 'var(--gris)', fontWeight: 400, fontSize: 14 }}>({formato.codigo})</span></h2>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <span className={`chip ${formato.activo ? 'lista' : 'atencion_prioritaria'}`}>
              {formato.activo ? 'activo' : 'inactivo'}</span>
            {formato.es_muestra && <span className="chip manual">muestra</span>}
            <button className="boton secundario" style={{ padding: '4px 10px', fontSize: 12 }}
              disabled={guardando} onClick={() => setEditando(!editando)}>{editando ? 'Cancelar' : 'Editar'}</button>
            <button className={`boton ${formato.activo ? 'peligro' : ''}`} style={{ padding: '4px 10px', fontSize: 12 }}
              disabled={guardando} onClick={cambiarEstado}>{formato.activo ? 'Desactivar' : 'Activar'}</button>
          </div>
        </div>

        {formato.tiene_evaluaciones && (
          <div className="aviso error" style={{ marginTop: 10 }}>
            Este formato tiene evaluaciones generadas; los cambios (secciones, pesos, nombre)
            solo aplican a evaluaciones FUTURAS — las ya creadas conservan su configuración
            original (quedó copiada al generarse).
          </div>
        )}

        {!editando ? (
          <>
            {formato.descripcion && <p style={{ color: 'var(--gris)', marginTop: 10 }}>{formato.descripcion}</p>}
            {formato.niveles && <p style={{ fontSize: 13, color: 'var(--gris)' }}>Niveles: {formato.niveles}</p>}
          </>
        ) : (
          // Bloqueado mientras se guarda: lo escrito después del clic no iría
          // en esa petición (revisión 2026-10-28-competencias, C2).
          <fieldset className="bloque-editable" style={{ marginTop: 10 }} disabled={guardando} aria-busy={guardando}>
            <div className="fila-form">
              <div>
                <label className="etiqueta" htmlFor={`f-nombre-${formato.codigo}`}>Nombre</label>
                <input id={`f-nombre-${formato.codigo}`} value={datos.nombre}
                  onChange={(e) => set('nombre', e.target.value)} />
              </div>
              <div>
                <label className="etiqueta" htmlFor={`f-niveles-${formato.codigo}`}>Niveles (libre)</label>
                <input id={`f-niveles-${formato.codigo}`} value={datos.niveles}
                  onChange={(e) => set('niveles', e.target.value)} />
              </div>
              <div style={{ gridColumn: 'span 2' }}>
                <label className="etiqueta" htmlFor={`f-desc-${formato.codigo}`}>Descripción</label>
                <input id={`f-desc-${formato.codigo}`} value={datos.descripcion}
                  onChange={(e) => set('descripcion', e.target.value)} />
              </div>
              <div>
                <label className="etiqueta" htmlFor={`f-eobj-${formato.codigo}`}>Nombre visible de "Objetivos"</label>
                <input id={`f-eobj-${formato.codigo}`} value={datos.etiqueta_objetivos} placeholder="Objetivos"
                  onChange={(e) => set('etiqueta_objetivos', e.target.value)} />
              </div>
              <div>
                <label className="etiqueta" htmlFor={`f-ecomp-${formato.codigo}`}>Nombre visible de "Competencias"</label>
                <input id={`f-ecomp-${formato.codigo}`} value={datos.etiqueta_competencias} placeholder="Competencias"
                  onChange={(e) => set('etiqueta_competencias', e.target.value)} />
              </div>
            </div>
            <button className="boton" disabled={!datos.nombre.trim()} onClick={guardar}>
              {guardando ? 'Guardando…' : 'Guardar cambios'}</button>
          </fieldset>
        )}
        <AvisoLocal aviso={aviso} />
      </div>

      <EditorMatrizPeriodos formato={formato} periodosPorAnio={totalPeriodos} onGuardado={onGuardado} />
      <EditorCatalogoCompetencias formato={formato} />
    </>
  );
}

// Toda evaluación puede tener hasta estas 2 secciones (objetivos y
// competencias — no existe comportamientos); el formato solo trae las filas
// con vigencia en formato_periodo_secciones. Completamos con valores por
// defecto las que faltan (nuevos números de período, p.ej. tras un cambio de
// frecuencia) para que el administrador pueda configurarlas: objetivos nace
// SIEMPRE aplicada (invariante del modelo, sin casilla para apagarla, igual
// que antes); competencias nace apagada, a que el admin la habilite.
const SECCIONES_CANONICAS = ['objetivos', 'competencias'];
function completarMatriz(matriz, periodosPorAnio) {
  const filas = [];
  for (const seccion of SECCIONES_CANONICAS) {
    for (let numero_periodo = 1; numero_periodo <= periodosPorAnio; numero_periodo += 1) {
      const existente = matriz.find((m) => m.seccion === seccion && m.numero_periodo === numero_periodo);
      filas.push(existente
        ? { numero_periodo, seccion, aplica: existente.aplica, peso: Number(existente.peso) }
        : { numero_periodo, seccion, aplica: seccion === 'objetivos', peso: seccion === 'objetivos' ? 100 : 0 });
    }
  }
  return filas;
}

// ============================================================================
// Editor visual de la matriz SECCIÓN × NÚMERO DE PERÍODO (Fase 2): reemplaza
// el viejo editor de "Q1/Q3 vs Q2/Q4". Para Tipti (trimestral) muestra 4
// columnas con exactamente el patrón de siempre pre-cargado (períodos 1 y 3:
// solo objetivos; 2 y 4: objetivos+competencias) — visible aquí como datos,
// no como código. Cada número de período debe sumar 100% entre sus secciones
// aplicadas (RB validada también por la base de datos).
// ============================================================================
// Nombre visible de la sección (Fase 3): personalizable por formato, la
// mecánica sigue siendo la de siempre — ver formatos.etiqueta_objetivos/
// etiqueta_competencias en schema.sql.
function etiquetaSeccion(formato, seccion) {
  const custom = seccion === 'objetivos' ? formato.etiqueta_objetivos : formato.etiqueta_competencias;
  return custom || (seccion === 'objetivos' ? 'Objetivos' : 'Competencias');
}

function EditorMatrizPeriodos({ formato, periodosPorAnio: totalPeriodos, onGuardado }) {
  const [matriz, setMatriz] = useState(completarMatriz(formato.matriz, totalPeriodos));
  const [aviso, setAviso] = useState(null);
  const [guardando, setGuardando] = useState(false);
  // La matriz local se rehace con la del servidor solo cuando CAMBIA SU
  // CONTENIDO, no cada vez que la página recarga los formatos. Antes dependía
  // de la identidad del objeto `formato`: guardar el nombre de un formato, u
  // otra matriz, recargaba la lista y borraba en silencio los pesos que se
  // estaban editando aquí sin guardar (revisión 2026-10-28-competencias-
  // verificacion, V1).
  const matrizServidor = JSON.stringify(formato.matriz ?? null);
  useEffect(() => setMatriz(completarMatriz(formato.matriz, totalPeriodos)), [matrizServidor, totalPeriodos]);

  const set = (numeroPeriodo, seccion, cambios) =>
    setMatriz((prev) => prev.map((m) => (m.numero_periodo === numeroPeriodo && m.seccion === seccion
      ? { ...m, ...cambios } : m)));

  const periodos = [...Array(totalPeriodos)].map((_, i) => i + 1);
  const sumaPeriodo = (np) => matriz
    .filter((m) => m.numero_periodo === np && m.aplica)
    .reduce((a, m) => a + Number(m.peso || 0), 0);
  const valido = periodos.every((np) => sumaPeriodo(np) === 100);

  // Aviso junto al botón (bitácora 2026-10-29). Tras guardar se recarga desde
  // el servidor (onGuardado), y el useEffect de arriba rehace la matriz con lo
  // que quedó guardado.
  // Bloqueada mientras dura PUT + recarga: la recarga rehace la matriz con lo
  // guardado y una edición hecha durante la espera se perdería
  // (revisión 2026-10-28-competencias, C2).
  const guardar = async () => {
    setAviso(null);
    setGuardando(true);
    try {
      await api(`/formatos/${formato.codigo}/ponderaciones`, { method: 'PUT', body: { matriz } });
      await onGuardado();
      setAviso({ tipo: 'ok', texto: `Secciones por período de ${formato.codigo} guardadas (queda versión histórica en auditoría)` });
    } catch (e) {
      setAviso({ tipo: 'error', texto: `No se guardó. ${textoError(e)}` });
    } finally { setGuardando(false); }
  };

  return (
    <div className="tarjeta">
      <h2>Secciones por período — {formato.codigo}</h2>
      <p style={{ color: 'var(--gris)', marginTop: 0 }}>{formato.niveles ? `${formato.niveles}. ` : ''}Marca qué secciones
        aplican en cada número de período del ciclo y su ponderación (debe sumar 100% por período).
        Los cambios aplican a evaluaciones FUTURAS; las cerradas conservan sus pesos originales.</p>

      <fieldset className="bloque-editable" disabled={guardando} aria-busy={guardando}>
      <div style={{ overflowX: 'auto' }}>
        <table>
          <thead>
            <tr>
              <th>Sección</th>
              {periodos.map((np) => <th key={np} style={{ textAlign: 'center' }}>Período {np}</th>)}
            </tr>
          </thead>
          <tbody>
            {SECCIONES_CANONICAS.map((seccion) => (
              <tr key={seccion}>
                <td style={{ fontWeight: 600 }}>{etiquetaSeccion(formato, seccion)}</td>
                {periodos.map((np) => {
                  const fila = matriz.find((m) => m.numero_periodo === np && m.seccion === seccion);
                  const puedeApagar = seccion !== 'objetivos'; // objetivos siempre aplica
                  return (
                    <td key={np} style={{ textAlign: 'center', padding: 6 }}>
                      {puedeApagar ? (
                        <input type="checkbox" checked={fila.aplica}
                          aria-label={`Incluir ${seccion} en el período ${np}`}
                          onChange={(e) => set(np, seccion, e.target.checked
                            ? { aplica: true } : { aplica: false, peso: 0 })} />
                      ) : <div style={{ fontSize: 11, color: 'var(--gris)' }}>siempre</div>}
                      <div>
                        <input type="number" style={{ width: 64, marginTop: 4 }}
                          disabled={!fila.aplica} value={fila.peso}
                          aria-label={`Peso de ${seccion} en el período ${np}`}
                          onChange={(e) => set(np, seccion, { peso: Number(e.target.value) })} />
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="pond-resumen" style={{ flexWrap: 'wrap' }}>
        {periodos.map((np) => (
          <span key={np} style={{ color: sumaPeriodo(np) === 100 ? 'var(--verde)' : 'var(--rojo)', fontWeight: 700 }}>
            {sumaPeriodo(np) === 100 ? '✓' : '✗'} Período {np}: {sumaPeriodo(np)}%
          </span>
        ))}
      </div>

      <button className="boton" style={{ marginTop: 12 }} disabled={!valido} onClick={guardar}>
        {guardando ? 'Guardando…' : `Guardar secciones de ${formato.codigo}`}</button>
      </fieldset>
      <AvisoLocal aviso={aviso} />
    </div>
  );
}

// ============================================================================
// Catálogo de COMPETENCIAS por formato: qué competencias e ítems observables
// califica el evaluador. Se carga bajo demanda (colapsado) porque son 4
// formatos x varias competencias x varios ítems. Reemplazo completo al
// guardar; no afecta evaluaciones ya generadas (esas copiaron su detalle
// por valor al instanciarse).
// ============================================================================
// Bug «al agregar una competencia, no se guarda» (bitácora 2026-10-29): el
// resultado de guardar se pintaba arriba de la página, fuera de la vista; una
// fila en blanco hacía rechazar el catálogo entero sin que se viera; y tras
// guardar la pantalla no se recargaba, así que lo que se veía podía no ser lo
// guardado. Ahora: aviso junto al botón (role="alert"), validación previa que
// marca cada campo con problema, y recarga desde el servidor tras guardar.
function EditorCatalogoCompetencias({ formato }) {
  const [abierto, setAbierto] = useState(false);
  const [competencias, setCompetencias] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState(null);
  const [marcados, setMarcados] = useState([]);   // problemas que se señalan en los campos

  const cargarCatalogo = () => api(`/formatos/${formato.codigo}/competencias`).then(setCompetencias);
  const alternar = () => {
    if (!abierto && !competencias) cargarCatalogo();
    setAbierto(!abierto);
  };
  // Problema de un campo concreto (para aria-invalid y su mensaje).
  const problemaDe = (indice, campo, item) => marcados.find((p) => p.indice === indice && p.campo === campo
    && (item === undefined ? p.item === undefined : p.item === item));

  // Cualquier cambio invalida las marcas (los índices pueden moverse); se
  // vuelven a calcular al guardar.
  const cambiar = (fn) => { setMarcados([]); setCompetencias(fn); };
  const setComp = (i, cambios) =>
    cambiar((prev) => prev.map((c, j) => (j === i ? { ...c, ...cambios } : c)));
  const setItem = (i, j, valor) => cambiar((prev) => prev.map((c, ci) => (ci === i
    ? { ...c, items: c.items.map((it, ji) => (ji === j ? valor : it)) } : c)));

  const agregarCompetencia = () => cambiar((prev) => [...prev, { competencia: '', items: [''] }]);
  const quitarCompetencia = (i) => cambiar((prev) => prev.filter((_, j) => j !== i));
  const agregarItem = (i) => setComp(i, { items: [...competencias[i].items, ''] });
  const quitarItem = (i, j) => cambiar((prev) => prev.map((c, ci) => (ci === i
    ? { ...c, items: c.items.filter((_, ji) => ji !== j) } : c)));

  const guardar = async () => {
    setAviso(null);
    // Validación previa: la misma regla que el backend (competencias.js). Si
    // hay problemas no se envía nada y se marcan TODOS los campos afectados.
    const problemas = problemasCatalogo(competencias);
    setMarcados(problemas);
    if (problemas.length) {
      setAviso({ tipo: 'error', texto: `No se guardó. ${describirProblema(problemas[0], competencias)}` +
        (problemas.length > 1 ? ` (${problemas.length} campos por revisar, marcados en rojo)` : '') });
      return;
    }
    setGuardando(true);
    try {
      await api(`/formatos/${formato.codigo}/competencias`, { method: 'PUT', body: { competencias } });
      // Lo que se ve es lo que quedó guardado: se relee del servidor (que
      // además recorta los espacios).
      await cargarCatalogo();
      setAviso({ tipo: 'ok', texto: `Catálogo de competencias de ${formato.codigo} guardado (aplica a evaluaciones futuras).` });
    } catch (e) {
      // El backend responde 400 con el mismo detalle { indice, campo, item }.
      const d = e.data?.detalle;
      if (d && typeof d === 'object' && d.motivo) setMarcados([d]);
      setAviso({ tipo: 'error', texto: `No se guardó. ${d?.motivo ? describirProblema(d, competencias) : e.message}` });
    } finally { setGuardando(false); }
  };

  return (
    <div className="tarjeta">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <h2 style={{ margin: 0 }}>Catálogo de competencias — {formato.codigo}</h2>
        <button className="boton secundario" onClick={alternar}>{abierto ? 'Ocultar' : 'Editar catálogo'}</button>
      </div>
      {abierto && !competencias && <p style={{ color: 'var(--gris)' }}>Cargando…</p>}
      {abierto && competencias && (
        <>
          {/* Mientras dura el guardado (PUT y recarga) todo el editor queda
              bloqueado: la recarga reemplaza el estado con lo guardado, y una
              edición hecha durante la espera se perdería mostrando «guardado»
              (revisión 2026-10-28-competencias, C2). */}
          <fieldset className="bloque-editable" disabled={guardando} aria-busy={guardando}>
          <p style={{ fontSize: 13, color: 'var(--gris)' }}>
            Los cambios aplican a evaluaciones futuras; las ya generadas conservan su detalle original.</p>
          {competencias.map((c, i) => {
            const pNombre = problemaDe(i, 'competencia');
            const pItems = problemaDe(i, 'items');
            return (
              <div key={i} className="tarjeta" style={{ background: 'var(--fondo)' }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: pNombre ? 0 : 8 }}>
                  <input style={{ flex: 1 }} value={c.competencia} placeholder="Nombre de la competencia"
                    maxLength={LARGO_MAXIMO_NOMBRE + 20}
                    aria-invalid={pNombre ? 'true' : undefined}
                    aria-label={`Nombre de la competencia ${i + 1}`}
                    onChange={(e) => setComp(i, { competencia: e.target.value })} />
                  <button className="boton peligro" style={{ padding: '4px 10px', fontSize: 12 }}
                    onClick={() => quitarCompetencia(i)}>Quitar competencia</button>
                </div>
                {pNombre && <p className="campo-error">{MENSAJES[pNombre.motivo]}</p>}
                {c.items.map((item, j) => {
                  const pItem = problemaDe(i, 'items', j);
                  return (
                    <div key={j}>
                      <div style={{ display: 'flex', gap: 8, marginBottom: pItem ? 0 : 6 }}>
                        <input style={{ flex: 1 }} value={item} placeholder={`Ítem observable ${j + 1}`}
                          aria-invalid={pItem ? 'true' : undefined}
                          aria-label={`Ítem ${j + 1} de la competencia ${i + 1}`}
                          onChange={(e) => setItem(i, j, e.target.value)} />
                        <button className="boton peligro" style={{ padding: '4px 10px', fontSize: 12 }}
                          onClick={() => quitarItem(i, j)}>×</button>
                      </div>
                      {pItem && <p className="campo-error">{MENSAJES[pItem.motivo]}</p>}
                    </div>
                  );
                })}
                {pItems && <p className="campo-error">{MENSAJES[pItems.motivo]}</p>}
                <button className="boton secundario" style={{ padding: '4px 10px', fontSize: 12 }}
                  onClick={() => agregarItem(i)}>Agregar ítem</button>
              </div>
            );
          })}
          <button className="boton secundario" onClick={agregarCompetencia}>Agregar competencia</button>
          <button className="boton" style={{ marginLeft: 8 }} onClick={guardar}>
            {guardando ? 'Guardando…' : 'Guardar catálogo de competencias'}</button>
          </fieldset>
          <AvisoLocal aviso={aviso} />
        </>
      )}
    </div>
  );
}

// Aviso del resultado JUNTO al botón que lo provocó. El aviso general de la
// página se pinta arriba del todo, a miles de píxeles de estos editores: el
// usuario guardaba y no veía ni el éxito ni el error (bitácora 2026-10-29).
// role="alert": los lectores de pantalla lo anuncian sin tener que buscarlo.
function AvisoLocal({ aviso }) {
  if (!aviso) return null;
  return <div className={`aviso ${aviso.tipo}`} role="alert">{aviso.texto}</div>;
}

// El detalle de un error del backend puede ser un texto o un objeto
// estructurado; un objeto no se puede pintar tal cual (React fallaría).
const textoError = (e) => (typeof e.data?.detalle === 'string' ? e.data.detalle : e.message);
