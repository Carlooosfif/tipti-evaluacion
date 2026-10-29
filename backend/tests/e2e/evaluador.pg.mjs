// ============================================================================
// El evaluador cambia de correo (2026-10-29) — contra PostgreSQL REAL y el
// backend real de la pila desechable.
//
//   A. Un evaluado nuevo (alta por CSV) apunta al evaluador E, todavía sin
//      evaluación en el período activo.
//   B. Se cambia el correo de E por la gestión de usuarios: TODOS sus evaluados
//      lo siguen, en la misma operación, con bitácora.
//   C. Reactivar el período (genera lo que falte): el evaluado nuevo recibe
//      su evaluación, evaluada por E (por cédula). Antes no la recibía, y el
//      aviso no lo nombraba.
//   D. Un correo de evaluador huérfano (escrito por SQL, como los que dejó el
//      comportamiento anterior) aparece como 'evaluador_no_valido' en el aviso
//      y en Asignaciones, y no genera evaluación: nada se pierde en silencio.
//   E. CE-03: nadie ocupa ese correo huérfano (crear en Usuarios o
//      Administradores, cambiar un correo hacia él, alta por CSV) sin
//      reasignar antes a sus evaluados: 400 o fila rechazada, con la lista.
// ============================================================================
import { createRequire } from 'node:module';

const requerir = createRequire(import.meta.url);
const { Client } = requerir('pg');
const BASE_ESPERADA = 'tipti_eval_e2e';
const ES_UN_PLAZO = 30000;

export async function probarCambioCorreoEvaluador({ ok, api, abortar, puertoDb, T, excluir = [] }) {
  const su = new Client({ connectionString: `postgresql://postgres:postgres_e2e@127.0.0.1:${puertoDb}/${BASE_ESPERADA}` });
  await su.connect();
  const como = (ruta, opciones = {}) => api(ruta, { token: T.administrador, plazo: ES_UN_PLAZO, ...opciones });
  const cargar = async (lineas) => {
    const csv = Buffer.from(`${lineas.join('\r\n')}\r\n`, 'utf8');
    const vp = await como('/colaboradores/carga/vista-previa', { method: 'POST', csv });
    if (vp.status !== 200) return vp;
    return como(`/colaboradores/carga/confirmar?huella=${vp.data.huella}`, { method: 'POST', csv });
  };
  const uno = async (sql, p) => (await su.query(sql, p)).rows[0];
  try {
    if ((await uno('SELECT current_database() AS b')).b !== BASE_ESPERADA) abortar('evaluador: base equivocada');
    console.log('\n=== El evaluador cambia de correo (PostgreSQL real) ===');

    const periodo = await uno(`SELECT id FROM config_periodo WHERE estado = 'activo'`);
    if (!periodo) abortar('evaluador: no hay período activo');
    const formato = await uno(`SELECT codigo FROM formatos WHERE activo ORDER BY codigo LIMIT 1`);
    // E: evaluador activo con evaluados, que no sea una de las sesiones de la
    // prueba (cambiarle el correo las revocaría).
    const E = await uno(`SELECT ev.cedula, ev.correo FROM colaboradores ev
       WHERE ev.rol = 'evaluador' AND ev.activo_app AND NOT (lower(ev.correo) = ANY($1))
         AND EXISTS (SELECT 1 FROM colaboradores c WHERE lower(c.correo_evaluador) = lower(ev.correo) AND c.activo_app)
       ORDER BY ev.cedula LIMIT 1`, [excluir.map((c) => c.toLowerCase())]);
    if (!E || !formato) abortar('evaluador: faltan un evaluador con evaluados o un formato activo');

    // --- A. Evaluado nuevo, sin evaluación todavía ------------------------------
    const alta = await cargar(['cedula;nombre;correo;formato;correo_evaluador',
      `EVSIGUE01;Sigue Correo E2E;sigue.e2e@tipti.market;${formato.codigo};${E.correo}`]);
    const sinEval = await uno(`SELECT count(*)::int AS n FROM evaluaciones WHERE cedula = 'EVSIGUE01'`);
    ok(alta.status === 200 && sinEval.n === 0, 'alta por CSV de un evaluado de E, todavía sin evaluación',
      `${alta.status} ${JSON.stringify(alta.data)}`);

    // --- B. Cambio de correo de E: sus evaluados lo siguen -----------------------
    const antes = await uno(`SELECT count(*)::int AS n FROM colaboradores WHERE lower(correo_evaluador) = lower($1)`, [E.correo]);
    const nuevo = `e.cambia.${E.cedula}@tipti.market`.toLowerCase();
    const cambio = await como(`/usuarios/${E.cedula}`, { method: 'PUT', body: { correo: nuevo } });
    const viejo = await uno(`SELECT count(*)::int AS n FROM colaboradores WHERE lower(correo_evaluador) = lower($1)`, [E.correo]);
    const siguen = await uno(`SELECT count(*)::int AS n FROM colaboradores WHERE correo_evaluador = $1`, [nuevo]);
    const bit = await uno(`SELECT detalle FROM bitacora WHERE accion = 'seguir_cambio_correo_evaluador'
       AND detalle->>'cedula' = $1 ORDER BY id DESC LIMIT 1`, [E.cedula]);
    ok(cambio.status === 200 && antes.n >= 2 && viejo.n === 0 && siguen.n === antes.n
       && bit?.detalle?.evaluados === antes.n && bit.detalle.via === 'aplicarEvaluador',
    `cambiar el correo de un evaluador: sus ${antes.n} evaluados lo siguen en la misma operación, con bitácora`,
    `${cambio.status} antes=${antes.n} viejo=${viejo.n} siguen=${siguen.n} ${JSON.stringify(bit)}`);

    // --- C. El siguiente período (reactivación) los incluye ------------------------
    const act = await como(`/periodos/${periodo.id}/activar`, { method: 'POST' });
    const ev = await uno(`SELECT cedula_evaluador_actual, correo_evaluador_actual FROM evaluaciones e
       WHERE e.cedula = 'EVSIGUE01' AND e.periodo_id = $1`, [periodo.id]);
    const nombrados = Object.values(act.data?.no_evaluables || {}).flatMap((m) => m?.colaboradores || []).map((c) => c.cedula);
    ok(act.status === 200 && ev?.cedula_evaluador_actual === E.cedula && ev.correo_evaluador_actual === nuevo
       && !nombrados.includes('EVSIGUE01'),
    'al activar, el evaluado de E recibe su evaluación (evaluada por E, por cédula, con el correo nuevo)',
    `${act.status} ${JSON.stringify(ev)}`);

    // --- D. Un correo de evaluador huérfano se informa, no se pierde --------------
    const alta2 = await cargar(['cedula;nombre;correo;formato;correo_evaluador',
      `EVHUERF01;Huerfano E2E;huerfano.e2e@tipti.market;${formato.codigo};${nuevo}`]);
    await su.query(`UPDATE colaboradores SET correo_evaluador = 'nadie.ya.e2e@tipti.market' WHERE cedula = 'EVHUERF01'`);
    const act2 = await como(`/periodos/${periodo.id}/activar`, { method: 'POST' });
    const noValidos = act2.data?.no_evaluables?.evaluador_no_valido;
    const eval2 = await uno(`SELECT count(*)::int AS n FROM evaluaciones WHERE cedula = 'EVHUERF01'`);
    const bitAct = await uno(`SELECT detalle FROM bitacora WHERE accion = 'activar_periodo' ORDER BY id DESC LIMIT 1`);
    ok(alta2.status === 200 && act2.status === 200 && eval2.n === 0
       && noValidos?.colaboradores?.some((c) => c.cedula === 'EVHUERF01')
       && bitAct?.detalle?.evaluador_no_valido === noValidos.total,
    `un correo de evaluador huérfano: sin evaluación y NOMBRADO como «evaluador no válido» (${noValidos?.total} en total), también en bitácora`,
    `${alta2.status} ${act2.status} eval=${eval2.n} ${JSON.stringify(noValidos?.total)} ${JSON.stringify(bitAct?.detalle)}`);
    const asig = await como('/asignaciones');
    const enPantalla = (asig.data || []).find((c) => c.cedula === 'EVHUERF01');
    const deE = (asig.data || []).find((c) => c.cedula === 'EVSIGUE01');
    ok(enPantalla?.evaluador_valido === false && deE?.evaluador_valido === true,
      'Asignaciones marca el huérfano como evaluador no válido, con el mismo criterio que la activación',
      JSON.stringify({ enPantalla, deE }));

    // --- E. CE-03: nadie ocupa el correo huérfano sin reasignarlo antes ----------
    const HUERFANO = 'nadie.ya.e2e@tipti.market';
    const cuenta = async () => uno(`SELECT count(*)::int AS n FROM colaboradores WHERE lower(correo) = $1`, [HUERFANO]);
    const nombra = (r) => r.status === 400 && (r.data?.detalle?.evaluados_huerfanos || []).some((h) => h.cedula === 'EVHUERF01')
      && /reasígnalos primero desde Asignaciones/.test(r.data?.error || '');
    const crearU = await como('/usuarios', { method: 'POST', body: { correo: HUERFANO, nombre_completo: 'Ocupa E2E', rol: 'lectura' } });
    const crearA = await api('/administradores', { token: T.superadministrador, plazo: ES_UN_PLAZO, method: 'POST',
      body: { correo: HUERFANO, nombre_completo: 'Ocupa Admin E2E' } });
    ok(nombra(crearU) && nombra(crearA) && (await cuenta()).n === 0,
      'CE-03 crear (Usuarios y Administradores): 400 con la lista de huérfanos, y no se crea',
      `${crearU.status} ${crearA.status} ${JSON.stringify(crearU.data)}`);
    const mover = await como(`/usuarios/${E.cedula}`, { method: 'PUT', body: { correo: HUERFANO } });
    const deENuevo = await uno('SELECT correo FROM colaboradores WHERE cedula = $1', [E.cedula]);
    ok(nombra(mover) && deENuevo.correo === nuevo, 'CE-03 cambiar correo hacia el huérfano: 400 con la lista, y el correo no cambia',
      `${mover.status} ${JSON.stringify(mover.data)} ${deENuevo.correo}`);
    const csvOcupa = Buffer.from(`cedula;nombre;correo;rol\r\nEVOCUPA01;Ocupa CSV;${HUERFANO};evaluador\r\n`, 'utf8');
    const vpOcupa = await como('/colaboradores/carga/vista-previa', { method: 'POST', csv: csvOcupa });
    const filaOcupa = vpOcupa.data?.filas?.[0];
    ok(vpOcupa.status === 200 && filaOcupa?.accion === 'rechazada'
       && filaOcupa.motivos?.some((m) => m.columna === 'correo' && /EVHUERF01/.test(m.motivo)),
    'CE-03 alta por CSV con ese correo: fila rechazada, nombrando al huérfano', JSON.stringify(filaOcupa));
  } finally {
    await su.end();
  }
}
