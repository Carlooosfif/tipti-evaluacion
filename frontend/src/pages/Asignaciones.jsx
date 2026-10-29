import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';

// ============================================================================
// Asignaciones.jsx (Fase 4) — Las DOS mitades de la EVALUABILIDAD: qué formato
// le toca a cada colaborador y quién lo evalúa. Antes ambas llegaban heredadas
// de la base maestra corporativa (formato_codigo y correo_evaluador vía
// sincronización, RF-03); esta pantalla las vuelve editables, con el mismo
// respaldo de auditoría (ver backend/src/services/asignaciones.service.js).
//
// Los colaboradores son SOLO DATA: no tienen perfil editable, así que este es
// el único sitio donde puede vivir la asignación de formato.
//
// Diferencia importante entre las dos columnas, visible para el usuario:
// reasignar EVALUADOR propaga al período activo; cambiar FORMATO no toca las
// evaluaciones ya generadas (conservan su formato y sus pesos snapshot) y
// aplica desde el próximo período.
//
// Dos vistas de los MISMOS datos (una sola carga, agrupado en cliente para
// "por evaluador" — no hay endpoint separado, evita datos desincronizados).
// ============================================================================
// La CARENCIA que impide evaluar a un colaborador, con la misma precedencia
// que backend/src/utils/evaluabilidad.util.js: se señala lo que hay que
// resolver primero (asignarle evaluador a alguien sin formato no lo vuelve
// evaluable). null = evaluable.
// `evaluador_valido` lo calcula el backend con la misma condición que usa al
// activar un período (colaboradores.repo.js::condicionEvaluadorValido).
function carencia(c) {
  if (!c.formato_codigo) return 'sin_formato';
  if (!c.formato_activo) return 'formato_inactivo';
  if (!c.correo_evaluador) return 'sin_evaluador';
  if (c.evaluador_valido !== true) return 'evaluador_no_valido';
  return null;
}

// Celda de formato, compartida por las dos vistas: muestra el código y, si
// está desactivado, lo dice — esa carencia se arregla en Formatos
// (reactivándolo), no aquí.
function CeldaFormato({ c }) {
  if (!c.formato_codigo) return <span className="chip atencion_prioritaria">sin formato</span>;
  if (!c.formato_activo) {
    return <>{c.formato_codigo}<div style={{ fontSize: 12, color: 'var(--gris)' }}>desactivado</div></>;
  }
  return <>{c.formato_codigo}</>;
}

export default function Asignaciones() {
  const [colaboradores, setColaboradores] = useState([]);
  const [evaluadores, setEvaluadores] = useState([]);
  const [formatos, setFormatos] = useState([]);
  const [vista, setVista] = useState('colaborador');
  const [filtros, setFiltros] = useState({ area: '', formato: '', estado: '' });
  const [seleccionados, setSeleccionados] = useState(new Set());
  const [evaluadorMasivo, setEvaluadorMasivo] = useState('');
  const [formatoMasivo, setFormatoMasivo] = useState('');
  const [msj, setMsj] = useState(null);
  const [cargando, setCargando] = useState(true);

  // Los contadores del banner se derivan de la MISMA lista que se muestra, en
  // vez de pedir /asignaciones/sin-formato y /asignaciones/sin-evaluador por
  // separado: una sola fuente, imposible que el aviso y la tabla discrepen.
  const cargar = () => Promise.all([
    api('/asignaciones').then(setColaboradores),
    api('/asignaciones/evaluadores').then(setEvaluadores),
    api('/formatos').then(setFormatos),
  ]);
  useEffect(() => { cargar().finally(() => setCargando(false)); }, []);

  const areas = useMemo(
    () => [...new Set(colaboradores.map((c) => c.area).filter(Boolean))].sort(), [colaboradores]);
  // Los formatos salen del catálogo real, no de los datos visibles: así un
  // formato al que todavía no se asignó nadie también se puede elegir.
  const formatosActivos = useMemo(() => formatos.filter((f) => f.activo), [formatos]);

  const conteos = useMemo(() => ({
    sin_formato: colaboradores.filter((c) => carencia(c) === 'sin_formato').length,
    formato_inactivo: colaboradores.filter((c) => carencia(c) === 'formato_inactivo').length,
    sin_evaluador: colaboradores.filter((c) => carencia(c) === 'sin_evaluador').length,
    evaluador_no_valido: colaboradores.filter((c) => carencia(c) === 'evaluador_no_valido').length,
  }), [colaboradores]);

  // Los FILTROS son literales (sin evaluador = no tiene evaluador, tenga o no
  // formato), a diferencia de los CONTEOS del banner, que usan precedencia
  // para no contar dos veces a la misma persona. Es deliberado: filtrando, el
  // admin busca a todos los que le faltan por X; en el aviso quiere saber
  // cuántas personas hay y qué arreglar primero. Misma semántica literal que
  // colaboradores.repo.js::listarAsignables.
  const visibles = colaboradores
    .filter((c) => !filtros.area || c.area === filtros.area)
    .filter((c) => !filtros.formato || c.formato_codigo === filtros.formato)
    .filter((c) => {
      if (!filtros.estado) return true;
      if (filtros.estado === 'con') return !!c.correo_evaluador;
      if (filtros.estado === 'sin_evaluador') return !c.correo_evaluador;
      if (filtros.estado === 'sin_formato') return !c.formato_codigo;
      if (filtros.estado === 'formato_inactivo') return !!c.formato_codigo && !c.formato_activo;
      if (filtros.estado === 'evaluador_no_valido') return !!c.correo_evaluador && c.evaluador_valido !== true;
      return true;
    });

  const toggleSeleccion = (cedula) => setSeleccionados((prev) => {
    const next = new Set(prev);
    if (next.has(cedula)) next.delete(cedula); else next.add(cedula);
    return next;
  });
  const seleccionarTodosVisibles = () => setSeleccionados(new Set(visibles.map((c) => c.cedula)));
  const limpiarSeleccion = () => setSeleccionados(new Set());

  const asignarUno = async (cedula, correo_evaluador) => {
    setMsj(null);
    try {
      await api(`/asignaciones/${cedula}`, { method: 'PATCH', body: { correo_evaluador: correo_evaluador || null } });
      setMsj({ tipo: 'ok', texto: correo_evaluador ? 'Evaluador asignado.' : 'Evaluador quitado — aplica a próximos períodos; las evaluaciones ya generadas conservan su evaluador actual.' });
      await cargar();
    } catch (e) { setMsj({ tipo: 'error', texto: e.message }); }
  };

  const asignarFormatoUno = async (cedula, formato_codigo) => {
    setMsj(null);
    try {
      const r = await api(`/asignaciones/${cedula}/formato`, {
        method: 'PATCH', body: { formato_codigo: formato_codigo || null } });
      // La advertencia acompaña a una operación que SÍ tuvo éxito (el formato
      // se asignó), así que va como 'ok': no es un error, es el matiz de que
      // no toca el período en curso.
      setMsj({ tipo: 'ok',
        texto: (formato_codigo ? `Formato ${r.formato_codigo} asignado.` : 'Formato quitado.') +
          (r.advertencia ? ` ${r.advertencia}` : '') });
      await cargar();
    } catch (e) { setMsj({ tipo: 'error', texto: e.message }); }
  };

  const asignarMasivo = async () => {
    if (!evaluadorMasivo || !seleccionados.size) return;
    setMsj(null);
    try {
      const r = await api('/asignaciones/masiva', { method: 'POST',
        body: { cedulas: [...seleccionados], correo_evaluador: evaluadorMasivo } });
      setMsj({ tipo: 'ok', texto: `${r.asignados} colaboradores asignados a ${r.evaluador}` +
        (r.omitidos.length ? ` (${r.omitidos.length} omitidos: ${resumirOmitidos(r.omitidos)})` : '') });
      limpiarSeleccion();
      setEvaluadorMasivo('');
      await cargar();
    } catch (e) { setMsj({ tipo: 'error', texto: e.message }); }
  };

  const asignarFormatoMasivo = async () => {
    if (!formatoMasivo || !seleccionados.size) return;
    setMsj(null);
    try {
      const r = await api('/asignaciones/formato-masiva', { method: 'POST',
        body: { cedulas: [...seleccionados], formato_codigo: formatoMasivo } });
      setMsj({ tipo: 'ok', texto: `Formato ${r.formato} asignado a ${r.asignados} colaboradores` +
        (r.omitidos.length ? ` (${r.omitidos.length} omitidos: ${resumirOmitidos(r.omitidos)})` : '') +
        (r.con_evaluacion_en_curso
          ? ` · ${r.con_evaluacion_en_curso} tienen evaluación en el período activo: conservan su formato actual hasta el próximo período`
          : '') });
      limpiarSeleccion();
      setFormatoMasivo('');
      await cargar();
    } catch (e) { setMsj({ tipo: 'error', texto: e.message }); }
  };

  const porEvaluador = useMemo(() => {
    const mapa = new Map();
    for (const c of colaboradores) {
      if (!c.correo_evaluador) continue;
      if (!mapa.has(c.correo_evaluador)) {
        const ev = evaluadores.find((e) => e.correo === c.correo_evaluador);
        mapa.set(c.correo_evaluador, {
          correo: c.correo_evaluador,
          nombre: c.jefe_reporte || ev?.nombre_completo || c.correo_evaluador,
          colaboradores: [],
        });
      }
      mapa.get(c.correo_evaluador).colaboradores.push(c);
    }
    return [...mapa.values()].sort((a, b) => a.nombre.localeCompare(b.nombre));
  }, [colaboradores, evaluadores]);

  if (cargando) return <p>Cargando…</p>;

  return (
    <>
      <h1>Asignaciones</h1>
      <p style={{ color: 'var(--gris)', marginTop: -8 }}>
        Qué formato le toca a cada colaborador y quién lo evalúa. Un colaborador
        solo genera evaluación si tiene <strong>formato válido y evaluador asignado</strong>.
        Reasignar evaluador propaga al período activo; cambiar el formato no altera
        las evaluaciones ya generadas y aplica desde el próximo período.
      </p>
      {msj && <div className={`aviso ${msj.tipo}`} role="status">{msj.texto}</div>}

      {(conteos.sin_evaluador > 0 || conteos.sin_formato > 0 || conteos.formato_inactivo > 0
        || conteos.evaluador_no_valido > 0) && (
        <div className="aviso error">
          <strong>Hay colaboradores que no generarán evaluación:</strong>{' '}
          {[
            conteos.sin_formato && `${conteos.sin_formato} sin formato`,
            conteos.formato_inactivo && `${conteos.formato_inactivo} con formato desactivado`,
            conteos.sin_evaluador && `${conteos.sin_evaluador} sin evaluador`,
            conteos.evaluador_no_valido && `${conteos.evaluador_no_valido} con un evaluador no válido`,
          ].filter(Boolean).join(' · ')}
          {conteos.evaluador_no_valido > 0 && (
            <div style={{ fontSize: 13, marginTop: 4 }}>
              Evaluador no válido: su correo no es de una cuenta activa con permiso de evaluar. Asígnales otro.
            </div>)}
          {conteos.formato_inactivo > 0 && (
            <div style={{ fontSize: 13, marginTop: 4 }}>
              El formato desactivado se reactiva en Formatos; asignarles evaluador no los vuelve evaluables.
            </div>)}
        </div>
      )}

      <div className="tarjeta" style={{ display: 'flex', gap: 10 }}>
        <button className={`boton ${vista === 'colaborador' ? '' : 'secundario'}`}
          onClick={() => setVista('colaborador')}>Por colaborador</button>
        <button className={`boton ${vista === 'evaluador' ? '' : 'secundario'}`}
          onClick={() => setVista('evaluador')}>Por evaluador</button>
      </div>

      {vista === 'colaborador' && (
        <>
          <div className="tarjeta" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <select value={filtros.area} onChange={(e) => setFiltros({ ...filtros, area: e.target.value })} aria-label="Filtrar por área">
              <option value="">Todas las áreas</option>
              {areas.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
            <select value={filtros.formato} onChange={(e) => setFiltros({ ...filtros, formato: e.target.value })} aria-label="Filtrar por formato">
              <option value="">Todos los formatos</option>
              {formatos.map((f) => (
                <option key={f.codigo} value={f.codigo}>
                  {f.codigo}{f.activo ? '' : ' (desactivado)'}
                </option>))}
            </select>
            <select value={filtros.estado} onChange={(e) => setFiltros({ ...filtros, estado: e.target.value })} aria-label="Filtrar por estado de asignación">
              <option value="">Todos</option>
              <option value="con">Con evaluador</option>
              <option value="sin_evaluador">Sin evaluador</option>
              <option value="sin_formato">Sin formato</option>
              <option value="formato_inactivo">Con formato desactivado</option>
              <option value="evaluador_no_valido">Con evaluador no válido</option>
            </select>
            <span style={{ color: 'var(--gris)', fontSize: 13 }}>· {visibles.length} colaboradores</span>
          </div>

          <div className="tarjeta" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <strong>Asignación masiva</strong>
            <button className="boton secundario" style={{ padding: '4px 10px', fontSize: 12 }}
              onClick={seleccionarTodosVisibles}>Seleccionar los {visibles.length} visibles</button>
            <button className="boton secundario" style={{ padding: '4px 10px', fontSize: 12 }}
              onClick={limpiarSeleccion}>Limpiar selección</button>
            <span style={{ fontSize: 13, color: 'var(--gris)' }}>{seleccionados.size} seleccionados</span>

            <span style={{ width: '100%', height: 0 }} />

            <select value={formatoMasivo} onChange={(e) => setFormatoMasivo(e.target.value)}
              aria-label="Formato para la asignación masiva">
              <option value="">Elegir formato…</option>
              {formatosActivos.map((f) => (
                <option key={f.codigo} value={f.codigo}>{f.codigo} — {f.nombre}</option>))}
            </select>
            <button className="boton" disabled={!seleccionados.size || !formatoMasivo}
              onClick={asignarFormatoMasivo}>Asignar formato a {seleccionados.size || 0}</button>

            <select value={evaluadorMasivo} onChange={(e) => setEvaluadorMasivo(e.target.value)}
              aria-label="Evaluador para la asignación masiva">
              <option value="">Elegir evaluador…</option>
              {evaluadores.map((ev) => <option key={ev.correo} value={ev.correo}>{ev.nombre_completo}</option>)}
            </select>
            <button className="boton" disabled={!seleccionados.size || !evaluadorMasivo}
              onClick={asignarMasivo}>Asignar evaluador a {seleccionados.size || 0}</button>
          </div>

          <div className="tarjeta" style={{ padding: 0 }}>
            <table>
              <thead><tr>
                <th></th><th>Colaborador</th><th>Área</th><th>Formato</th><th>Asignar formato</th>
                <th>Evaluador actual</th><th>Reasignar</th>
              </tr></thead>
              <tbody>{visibles.map((c) => (
                <tr key={c.cedula}>
                  <td>
                    <input type="checkbox" checked={seleccionados.has(c.cedula)}
                      onChange={() => toggleSeleccion(c.cedula)}
                      aria-label={`Seleccionar ${c.nombre_completo}`} />
                  </td>
                  <td><strong>{c.nombre_completo}</strong>
                    <div style={{ fontSize: 12, color: 'var(--gris)' }}>{c.correo}</div></td>
                  <td>{c.area}</td>
                  <td><CeldaFormato c={c} /></td>
                  <td>
                    <select style={{ width: 170 }} value={c.formato_codigo || ''}
                      aria-label={`Formato de ${c.nombre_completo}`}
                      onChange={(e) => asignarFormatoUno(c.cedula, e.target.value)}>
                      <option value="">— sin formato —</option>
                      {formatosActivos.map((f) => (
                        <option key={f.codigo} value={f.codigo}>{f.codigo}</option>))}
                      {/* El formato actual, si está desactivado, no está en la
                          lista de activos: se añade para no perder el valor
                          seleccionado (elegirlo de nuevo lo rechaza el backend). */}
                      {c.formato_codigo && !c.formato_activo && (
                        <option value={c.formato_codigo}>{c.formato_codigo} (desactivado)</option>)}
                    </select>
                  </td>
                  <td>{c.correo_evaluador
                    ? <>{c.jefe_reporte}<div style={{ fontSize: 12, color: 'var(--gris)' }}>{c.correo_evaluador}</div>
                        {c.evaluador_valido !== true && <span className="chip atencion_prioritaria">evaluador no válido</span>}</>
                    : <span className="chip atencion_prioritaria">sin evaluador</span>}</td>
                  <td>
                    <select style={{ width: 200 }} value={c.correo_evaluador || ''}
                      aria-label={`Evaluador de ${c.nombre_completo}`}
                      onChange={(e) => asignarUno(c.cedula, e.target.value)}>
                      <option value="">— sin evaluador —</option>
                      {evaluadores.map((ev) => <option key={ev.correo} value={ev.correo}>{ev.nombre_completo}</option>)}
                    </select>
                  </td>
                </tr>))}
              </tbody>
            </table>
            {!visibles.length && <p style={{ padding: 16, color: 'var(--gris)' }}>Sin colaboradores para estos filtros.</p>}
          </div>
        </>
      )}

      {vista === 'evaluador' && (
        <>
          {porEvaluador.map((ev) => (
            <div key={ev.correo} className="tarjeta">
              <h2 style={{ marginTop: 0, marginBottom: 2 }}>{ev.nombre}</h2>
              <p style={{ color: 'var(--gris)', marginTop: 0, fontSize: 13 }}>
                {ev.correo} · {ev.colaboradores.length} colaboradores</p>
              <table>
                <thead><tr><th>Colaborador</th><th>Área</th><th>Formato</th><th></th></tr></thead>
                <tbody>{ev.colaboradores.map((c) => (
                  <tr key={c.cedula}>
                    <td>{c.nombre_completo}</td><td>{c.area}</td>
                    <td><CeldaFormato c={c} /></td>
                    <td>
                      <button className="boton peligro" style={{ padding: '4px 10px', fontSize: 12 }}
                        onClick={() => asignarUno(c.cedula, '')}>Quitar</button>
                    </td>
                  </tr>))}
                </tbody>
              </table>
              <div style={{ marginTop: 10 }}>
                <select style={{ width: 260 }} defaultValue="" aria-label={`Agregar colaborador a ${ev.nombre}`}
                  onChange={(e) => { if (e.target.value) { asignarUno(e.target.value, ev.correo); e.target.value = ''; } }}>
                  <option value="">+ Agregar colaborador…</option>
                  {colaboradores
                    .filter((c) => c.correo_evaluador !== ev.correo && c.correo.toLowerCase() !== ev.correo.toLowerCase())
                    .map((c) => <option key={c.cedula} value={c.cedula}>{c.nombre_completo}</option>)}
                </select>
              </div>
            </div>
          ))}
          {!porEvaluador.length && (
            <div className="tarjeta"><p style={{ color: 'var(--gris)' }}>
              Todavía no hay evaluadores con colaboradores asignados.</p></div>
          )}
        </>
      )}
    </>
  );
}

// Agrupa los omitidos por motivo para no repetir el mismo texto N veces
// ("3 inactivo, 2 ya tenía ese formato" en vez de la lista completa).
function resumirOmitidos(omitidos) {
  const porMotivo = omitidos.reduce((acc, o) => {
    acc[o.motivo] = (acc[o.motivo] || 0) + 1;
    return acc;
  }, {});
  return Object.entries(porMotivo).map(([motivo, n]) => `${n} ${motivo}`).join(', ');
}
