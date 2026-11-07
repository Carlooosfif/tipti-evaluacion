// ============================================================================
// Fases del período y reapertura con plazo (plan 2026-11-07-fases-periodo) —
// contra PostgreSQL REAL y el backend real de la pila desechable.
//
//   A. Ciclo por HTTP: abrir definición, armar, confirmar, 409 con desglose,
//      iniciar, resultados, marcar lista, reabrir, plazo vencido, extender.
//   B. Correos en la outbox: tipos, contexto, programación y cancelación.
//   C. Estados imposibles como app_rw, sin pasar por el backend.
//   D. Concurrencia: iniciar frente a confirmar.
//   E. Migración sobre el esquema anterior, dos veces.
// ============================================================================
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const requerir = createRequire(import.meta.url);
const { Client } = requerir('pg');
const { VIGENCIA } = requerir('../../src/repositories/outbox.repo.js');
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, '..', '..', '..');
const BASE_ESPERADA = 'tipti_eval_e2e';
const BASE_MIGRACION = 'fases_migracion_e2e';
const PLAZO = 30000;

export async function probarFases({ ok, api, abortar, puertoDb, T, login, excluir = [] }) {
  const su = new Client({ connectionString: `postgresql://postgres:postgres_e2e@127.0.0.1:${puertoDb}/${BASE_ESPERADA}` });
  await su.connect();
  const uno = async (sql, p) => (await su.query(sql, p)).rows[0];
  const como = (ruta, opciones = {}) => api(ruta, { token: T.administrador, plazo: PLAZO, ...opciones });
  try {
    if ((await uno('SELECT current_database() AS b')).b !== BASE_ESPERADA) abortar('fases: base equivocada');
    console.log('\n=== Fases del período · ciclo por HTTP ===');

    // Se cierra el período activo y se abre el siguiente al último que exista.
    const activo = await uno(`SELECT id FROM config_periodo WHERE estado = 'activo'`);
    if (activo) {
      const c = await como(`/periodos/${activo.id}/cerrar`, { method: 'POST', body: { confirmar: true } });
      ok(c.status === 200, `se cierra el período activo para empezar un ciclo limpio (${c.status})`, JSON.stringify(c.data));
    }
    const ultimo = await uno(`SELECT anio, numero_periodo, periodos_por_anio FROM config_periodo ORDER BY anio DESC, numero_periodo DESC LIMIT 1`);
    let anio = ultimo.anio; let numero = ultimo.numero_periodo; let per;
    for (let i = 0; i < 12; i += 1) {
      if (numero >= ultimo.periodos_por_anio) { anio += 1; numero = 1; } else numero += 1;
      per = await como('/periodos', { method: 'POST', body: { anio, numero_periodo: numero } });
      if (!(per.status === 409 && /solo podía activarse/.test(per.data?.error || ''))) break;
    }
    const pid = per.data?.id;
    ok(per.status === 201 && per.data.fase === null, `período nuevo sin fase (${per.status})`, JSON.stringify(per.data));

    const act = await como(`/periodos/${pid}/activar`, { method: 'POST' });
    const pAct = await uno('SELECT estado::text, fase::text FROM config_periodo WHERE id=$1', [pid]);
    ok(act.status === 200 && act.data.generadas > 0 && pAct.estado === 'activo' && pAct.fase === 'definicion_objetivos',
      `activar abre la definición de objetivos (${act.data?.generadas} evaluaciones)`, JSON.stringify(pAct));

    const cierreDef = await como(`/periodos/${pid}/cerrar`, { method: 'POST', body: { confirmar: true } });
    ok(cierreDef.status === 409, 'cerrar en definición -> 409 aunque se confirme', `${cierreDef.status}`);

    // Una evaluación con objetivos y su evaluador real, que no sea sesión de otra prueba.
    const ev = await uno(`SELECT e.id, e.cedula_evaluador_actual AS evaluador, c.correo
        FROM evaluaciones e JOIN colaboradores c ON c.cedula = e.cedula_evaluador_actual
       WHERE e.periodo_id = $1 AND e.usa_objetivos AND c.rol = 'evaluador' AND c.activo_app
       ORDER BY e.id LIMIT 1`, [pid]);
    if (!ev) abortar('fases: no hay evaluación con objetivos y evaluador');
    const tokenEv = excluir.includes(ev.correo) ? T.evaluador : await login(ev.correo);
    const comoEv = (ruta, opciones = {}) => api(ruta, { token: tokenEv, plazo: PLAZO, ...opciones });
    const id = ev.id;

    const lista = await comoEv('/evaluaciones?objetivos=sin_confirmar');
    ok(lista.status === 200 && lista.data.some((x) => x.id === id) && lista.data.every((x) => !x.objetivos_confirmados_en),
      'el filtro de objetivos lista las sin confirmar del período en curso');
    ok((await comoEv('/evaluaciones?objetivos=nada')).status === 400, 'un filtro de objetivos inválido -> 400');

    const resDef = await comoEv(`/evaluaciones/${id}`, { method: 'PATCH', body: { observaciones: 'pronto' } });
    ok(resDef.status === 409, 'PATCH en definición -> 409, también de observaciones', `${resDef.status}`);

    const OBJ = { objetivo: 'Ventas e2e', sentido: 'directa', peso_objetivo: 60, cumplimiento_meta: 100, umbrales_modo: 'auto' };
    const OBJ2 = { objetivo: 'Mermas e2e', sentido: 'indirecta', peso_objetivo: 40, cumplimiento_meta: 40, umbrales_modo: 'auto' };
    const inc = await comoEv(`/evaluaciones/${id}/objetivos`, { method: 'PUT', body: { objetivos: [{ ...OBJ, peso_objetivo: 50 }] } });
    ok(inc.status === 200, `guardar un borrador con pesos incompletos (${inc.status})`, JSON.stringify(inc.data));
    const conf1 = await comoEv(`/evaluaciones/${id}/objetivos/confirmar`, { method: 'POST' });
    ok(conf1.status === 422 && conf1.data?.detalle?.some((f) => /suma 50%/.test(f)), 'confirmar con pesos que no suman 100 -> 422 con el faltante',
      `${conf1.status} ${JSON.stringify(conf1.data)}`);

    const idViejo = inc.data.objetivos[0].id;
    const def = await comoEv(`/evaluaciones/${id}/objetivos`, { method: 'PUT', body: { objetivos: [{ ...OBJ, id: idViejo }, OBJ2] } });
    ok(def.status === 200 && def.data.objetivos[0].id === idViejo && Number(def.data.objetivos[0].cumplimiento_minimo) === 80
       && Number(def.data.objetivos[1].cumplimiento_minimo) === 50,
    'la fila que sobrevive conserva su id y los umbrales salen de la meta en el backend', JSON.stringify(def.data));

    const conf = await comoEv(`/evaluaciones/${id}/objetivos/confirmar`, { method: 'POST' });
    ok(conf.status === 200, `confirmar (${conf.status})`, JSON.stringify(conf.data));
    ok((await comoEv(`/evaluaciones/${id}/objetivos`, { method: 'PUT', body: { objetivos: [OBJ] } })).status === 409
       && (await como(`/evaluaciones/${id}/objetivos`, { method: 'PUT', body: { objetivos: [OBJ] } })).status === 409,
    'confirmados: PUT -> 409, también para el admin');
    ok((await comoEv(`/evaluaciones/${id}/objetivos/desbloquear`, { method: 'POST', body: { motivo: 'un motivo largo' } })).status === 403,
      'el evaluador no desbloquea -> 403');
    ok((await como(`/evaluaciones/${id}/objetivos/desbloquear`, { method: 'POST', body: { motivo: 'corto' } })).status === 400,
      'desbloquear con motivo de menos de 10 caracteres -> 400');

    // --- Iniciar: 409 con desglose ------------------------------------------------
    const sinConf = await uno(`SELECT count(*)::int AS n FROM evaluaciones WHERE periodo_id=$1 AND usa_objetivos AND objetivos_confirmados_en IS NULL`, [pid]);
    const ini1 = await como(`/periodos/${pid}/iniciar-evaluacion`, { method: 'POST', body: {} });
    ok(ini1.status === 409 && ini1.data?.detalle?.requiere_confirmacion === true && ini1.data.detalle.sin_confirmar === sinConf.n
       && ini1.data.detalle.por_evaluador.reduce((a, x) => a + x.sin_confirmar, 0) === sinConf.n,
    `iniciar sin confirmar -> 409 con el desglose por evaluador (${sinConf.n} sin confirmar)`, JSON.stringify(ini1.data));
    const ini2 = await como(`/periodos/${pid}/iniciar-evaluacion`, { method: 'POST', body: { confirmar: true } });
    const pIni = await uno('SELECT fase::text FROM config_periodo WHERE id=$1', [pid]);
    ok(ini2.status === 200 && pIni.fase === 'evaluacion', `con confirmar:true inicia la evaluación (${ini2.status})`, JSON.stringify(ini2.data));
    ok((await como(`/periodos/${pid}/iniciar-evaluacion`, { method: 'POST', body: { confirmar: true } })).status === 409, 'iniciar otra vez -> 409');

    const sinConfirmar = await uno(`SELECT id FROM evaluaciones WHERE periodo_id=$1 AND usa_objetivos AND objetivos_confirmados_en IS NULL ORDER BY id LIMIT 1`, [pid]);
    if (sinConfirmar) {
      const rc = await como(`/evaluaciones/${sinConfirmar.id}`, { method: 'PATCH', body: { objetivos: [{ orden: 1, resultado_alcanzado: 1 }] } });
      ok(rc.status === 409, 'D1: sin confirmar, los resultados se rechazan aunque la evaluación ya empezó', `${rc.status}`);
    }

    // --- Resultados -------------------------------------------------------------
    const intruso = await comoEv(`/evaluaciones/${id}`, { method: 'PATCH', body: { objetivos: [{ orden: 1, cumplimiento_meta: 1 }] } });
    ok(intruso.status === 400, 'un campo de definición en el PATCH -> 400', `${intruso.status}`);
    const res = await comoEv(`/evaluaciones/${id}`, { method: 'PATCH',
      body: { objetivos: [{ orden: 1, resultado_alcanzado: 100, comentario: 'bien' }, { orden: 2, resultado_alcanzado: 40 }] } });
    ok(res.status === 200 && res.data.objetivos[0].puntaje !== null, `resultados en evaluación (${res.status})`, JSON.stringify(res.data));
    const metaIntacta = await uno(`SELECT cumplimiento_meta::float AS meta FROM detalle_objetivos WHERE evaluacion_id=$1 AND orden=1`, [id]);
    ok(metaIntacta.meta === 100, 'la meta confirmada sigue intacta');

    // Competencias, si el formato las usa: para poder marcar lista.
    await su.query(`UPDATE detalle_competencias SET puntaje = 4 WHERE evaluacion_id = $1`, [id]);
    const lst = await comoEv(`/evaluaciones/${id}/marcar-lista`, { method: 'POST' });
    ok(lst.status === 200, `marcar lista (${lst.status})`, JSON.stringify(lst.data));

    // Desbloquear una lista: primero se reabre.
    ok((await como(`/evaluaciones/${id}/objetivos/desbloquear`, { method: 'POST', body: { motivo: 'un motivo suficiente' } })).status === 409,
      'desbloquear una evaluación lista -> 409: se reabre antes');

    // --- Reapertura con plazo ----------------------------------------------------
    console.log('\n=== Reapertura con plazo ===');
    ok((await como(`/evaluaciones/${id}/reabrir`, { method: 'POST', body: { motivo: 'motivo', dias_plazo: 61 } })).status === 400, 'dias_plazo 61 -> 400');
    const hoy = (await uno(`SELECT (now() AT TIME ZONE 'America/Guayaquil')::date::text AS d`)).d;
    const reab = await como(`/evaluaciones/${id}/reabrir`, { method: 'POST', body: { motivo: 'Revisión de resultados' } });
    const fila = await uno(`SELECT estado::text, plazo_edicion_hasta::text AS plazo FROM evaluaciones WHERE id=$1`, [id]);
    const esperado = (await uno(`SELECT ($1::date + 3)::text AS d`, [hoy])).d;
    ok(reab.status === 200 && fila.estado === 'reabierta' && fila.plazo === esperado && reab.data.plazo_edicion_hasta === esperado,
      `reabrir: 3 días por defecto, en la zona de la empresa (${esperado})`, JSON.stringify(reab.data));

    const correos = async (tipo, cond = '') => (await su.query(
      `SELECT clave_idempotencia, contexto, proximo_intento, estado, cuerpo FROM notificaciones_outbox
        WHERE tipo = $1 AND contexto->>'evaluacion_id' = $2 ${cond} ORDER BY id`, [tipo, String(id)])).rows;
    const avisoR = await correos('reapertura_evaluacion');
    const recordatorio = await correos('plazo_por_vencer');
    const legible = esperado.split('-').reverse().join('/');
    const horaLocal = recordatorio[0] && (await uno(`SELECT to_char($1::timestamptz AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI') AS h`, [recordatorio[0].proximo_intento])).h;
    const diaAntes = (await uno(`SELECT ($1::date - 1)::text AS d`, [esperado])).d;
    ok(avisoR.length === 1 && avisoR[0].cuerpo.includes(legible) && avisoR[0].contexto.plazo === esperado,
      'correo de reapertura con la fecha límite, por la outbox', JSON.stringify(avisoR));
    ok(recordatorio.length === 1 && horaLocal === `${diaAntes} 08:00`,
      'recordatorio programado el día anterior a las 08:00 de Guayaquil', `${horaLocal} ${JSON.stringify(recordatorio)}`);

    // Vencido: 409 también para el admin, y extender es la salida.
    await su.query(`UPDATE evaluaciones SET plazo_edicion_hasta = '2020-03-15' WHERE id = $1`, [id]);
    const venc = await comoEv(`/evaluaciones/${id}`, { method: 'PATCH', body: { observaciones: 'tarde' } });
    const vencAdmin = await como(`/evaluaciones/${id}/marcar-lista`, { method: 'POST' });
    ok(venc.status === 409 && /venció el 15\/03\/2020/.test(venc.data?.error || '') && vencAdmin.status === 409,
      'vencido: 409 al evaluador y al admin', `${venc.status} ${vencAdmin.status} ${JSON.stringify(venc.data)}`);
    const det = await comoEv(`/evaluaciones/${id}`);
    ok(det.data.plazo_vencido === true && det.data.plazo_edicion_hasta === '2020-03-15', 'el detalle dice plazo_vencido, calculado en el backend', JSON.stringify(det.data.plazo_vencido));
    ok((await como(`/evaluaciones/${id}/extender-plazo`, { method: 'POST', body: { motivo: 'corto', dias_plazo: 2 } })).status === 400, 'extender con motivo corto -> 400');
    const ext = await como(`/evaluaciones/${id}/extender-plazo`, { method: 'POST', body: { motivo: 'Licencia del evaluador', dias_plazo: 5 } });
    const bitExt = await uno(`SELECT detalle FROM bitacora WHERE accion='extender_plazo' AND evaluacion_id=$1 ORDER BY id DESC LIMIT 1`, [id]);
    ok(ext.status === 200 && bitExt?.detalle?.plazo_anterior === '2020-03-15' && bitExt.detalle.motivo === 'Licencia del evaluador',
      'extender: bitácora con la fecha anterior, la nueva y el motivo', JSON.stringify(bitExt));
    ok((await comoEv(`/evaluaciones/${id}`, { method: 'PATCH', body: { observaciones: 'a tiempo' } })).status === 200, 'con el plazo nuevo se vuelve a poder editar');

    // Desbloquear en plena evaluación no pierde el resultado (se reabrió antes).
    const des = await como(`/evaluaciones/${id}/objetivos/desbloquear`, { method: 'POST', body: { motivo: 'Cambió la meta acordada' } });
    const delDes = await uno(`SELECT count(*)::int AS n FROM notificaciones_outbox WHERE tipo='objetivos_desbloqueados' AND contexto->>'evaluacion_id'=$1`, [String(id)]);
    ok(des.status === 200 && delDes.n === 1, `desbloquear: motivo, correo al evaluador (${des.status})`, JSON.stringify(des.data));
    const antes = (await comoEv(`/evaluaciones/${id}`)).data.objetivos;
    const redef = await comoEv(`/evaluaciones/${id}/objetivos`, { method: 'PUT', body: { objetivos: [
      { ...OBJ, id: antes[0].id, cumplimiento_meta: 90 }, { ...OBJ2, id: antes[1].id }] } });
    ok(redef.status === 200 && Number(redef.data.objetivos[0].resultado_alcanzado) === 100 && redef.data.objetivos[0].comentario === 'bien',
      'redefinir tras desbloquear conserva el resultado y el comentario', JSON.stringify(redef.data?.objetivos?.[0]));
    ok((await comoEv(`/evaluaciones/${id}/objetivos/confirmar`, { method: 'POST' })).status === 200, 'y se vuelve a confirmar');

    // --- B. El consumidor, con la lógica real de vigencia ---------------------------
    console.log('\n=== Fases · vigencia de los correos ===');
    const vig = async (tipo, contexto, cedula) => {
      const v = VIGENCIA[tipo];
      return (await su.query(v.sql, v.params({ contexto, cedula_destinatario: cedula }))).rows[0].vigente;
    };
    const plazoActual = (await uno(`SELECT plazo_edicion_hasta::text AS p FROM evaluaciones WHERE id=$1`, [id])).p;
    ok(await vig('reapertura_evaluacion', { evaluacion_id: id, plazo: plazoActual }, ev.evaluador) === true
       && await vig('reapertura_evaluacion', { evaluacion_id: id, plazo: esperado }, ev.evaluador) === (plazoActual === esperado),
    'el aviso con la fecha anterior ya no es vigente tras extender');
    ok(await vig('plazo_por_vencer', { evaluacion_id: id, plazo: '2020-03-15' }, ev.evaluador) === false, 'plazo_por_vencer con otra fecha: no sale');
    ok(await vig('inicio_evaluacion', { periodo_id: pid }, ev.evaluador) === true, 'inicio_evaluacion vigente en fase de evaluación');

    // --- C. Estados imposibles como app_rw ------------------------------------------
    console.log('\n=== Fases · estados imposibles (app_rw) ===');
    const app = new Client({ connectionString: `postgresql://app_rw:app_rw_dev@127.0.0.1:${puertoDb}/${BASE_ESPERADA}` });
    await app.connect();
    const rechaza = async (cliente, sql, p, texto) => {
      try { await cliente.query('BEGIN'); await cliente.query(sql, p); ok(false, texto, 'se aceptó'); }
      catch (e) { ok(e.code === '23514', texto, `${e.code} ${e.message}`); }
      finally { await cliente.query('ROLLBACK'); }
    };
    const c = app;
    await rechaza(c, `UPDATE config_periodo SET fase='definicion_objetivos' WHERE id=$1`, [pid], 'la fase no retrocede');
    await rechaza(c, `UPDATE config_periodo SET fase=NULL WHERE id=$1`, [pid], 'un período activo no se queda sin fase');
    await rechaza(c, `UPDATE evaluaciones SET plazo_edicion_hasta=NULL WHERE id=$1`, [id], 'una reabierta no se queda sin plazo');
    await rechaza(c, `UPDATE evaluaciones SET estado='en_progreso', plazo_edicion_hasta=NULL WHERE id=$1`, [id], 'reabierta -> en_progreso no existe');
    await rechaza(c, `UPDATE detalle_objetivos SET cumplimiento_meta=1, cumplimiento_minimo=NULL, cumplimiento_supera=NULL WHERE evaluacion_id=$1 AND orden=1`, [id], 'la meta confirmada no se edita');
    await rechaza(c, `DELETE FROM detalle_objetivos WHERE evaluacion_id=$1`, [id], 'los objetivos confirmados no se borran');
    await rechaza(c, `INSERT INTO detalle_objetivos (evaluacion_id, orden, objetivo) VALUES ($1, 99, 'Colado')`, [id], 'a los confirmados no se añade ninguno');
    await rechaza(c, `UPDATE evaluaciones SET objetivos_confirmados_por=NULL WHERE id=$1`, [id], 'la confirmación no queda sin autor');
    // FP-02: un objetivo no se traslada, tampoco DESDE una evaluación sin confirmar.
    const origen = await uno(`SELECT e.id FROM evaluaciones e WHERE e.periodo_id=$1 AND e.objetivos_confirmados_en IS NULL
        AND EXISTS (SELECT 1 FROM detalle_objetivos o WHERE o.evaluacion_id=e.id) ORDER BY e.id LIMIT 1`, [pid]);
    // (Si este período no tiene ninguna, el caso queda cubierto en la base migrada, más abajo.)
    if (origen) {
      await rechaza(c, `UPDATE detalle_objetivos SET evaluacion_id=$2, orden=orden+100 WHERE evaluacion_id=$1`, [origen.id, id],
        'FP-02: mover objetivos desde una sin confirmar a una confirmada');
    }
    // FP-03: cerrado/NULL no existe, tampoco por INSERT.
    await rechaza(c, `INSERT INTO config_periodo (anio, numero_periodo, frecuencia, periodos_por_anio, fecha_inicio, fecha_fin, estado, fase)
        VALUES (2098, 1, 'anual', 1, '2098-01-01', '2098-12-31', 'cerrado', NULL)`, [], 'FP-03: un período cerrado sin fase');
    await rechaza(c, `INSERT INTO config_periodo (anio, numero_periodo, frecuencia, periodos_por_anio, fecha_inicio, fecha_fin, estado, fase)
        VALUES (2098, 1, 'anual', 1, '2098-01-01', '2098-12-31', 'configuracion', 'evaluacion')`, [], 'una fase sin período activo');
    if (sinConfirmar) {
      await rechaza(c, `UPDATE evaluaciones SET estado='lista', fecha_lista=now(), puntaje_final=4, puntaje_objetivos=4, puntaje_competencias=CASE WHEN usa_competencias THEN 4 END WHERE id=$1`,
        [sinConfirmar.id], 'lista sin objetivos confirmados');
    }
    await c.query('BEGIN');
    const permitido = await c.query(`UPDATE detalle_objetivos SET resultado_alcanzado=1, comentario='x' WHERE evaluacion_id=$1 AND orden=1`, [id]);
    await c.query('ROLLBACK');
    ok(permitido.rowCount === 1, 'el resultado y el comentario de un confirmado sí se escriben');
    await app.end();

    // --- D. Un guardado espera al FOR UPDATE del período (el que toman iniciar y cerrar) ---
    console.log('\n=== Fases · concurrencia ===');
    const per2 = await uno(`SELECT id FROM evaluaciones WHERE periodo_id=$1 AND usa_objetivos AND objetivos_confirmados_en IS NULL ORDER BY id LIMIT 1`, [pid]);
    if (per2) {
      // Con un FOR UPDATE retenido sobre el período, el guardado espera y termina al soltarlo.
      await su.query('BEGIN');
      await su.query('SELECT id FROM config_periodo WHERE id=$1 FOR UPDATE', [pid]);
      let terminado = false;
      const pendiente = como(`/evaluaciones/${per2.id}/objetivos`, { method: 'PUT', body: { objetivos: [OBJ, OBJ2] } })
        .finally(() => { terminado = true; });
      await new Promise((r) => { setTimeout(r, 400); });
      ok(terminado === false, 'guardar objetivos espera al FOR UPDATE del período que tiene iniciar o cerrar');
      await su.query('COMMIT');
      ok((await pendiente).status === 200, 'y termina al soltarse');
    }

    // --- E. Migración sobre el esquema anterior ---------------------------------------
    console.log('\n=== Fases · migración ===');
    await probarMigracion({ ok, puertoDb, su });

    // El resto de la e2e sigue con un período activo con evaluaciones.
    const pFinal = await uno('SELECT estado::text, fase::text FROM config_periodo WHERE id=$1', [pid]);
    ok(pFinal.estado === 'activo' && pFinal.fase === 'evaluacion', 'el período queda activo, en evaluación, para el resto de la prueba');
  } finally {
    await su.end();
  }
}

async function probarMigracion({ ok, puertoDb, su }) {
  await su.query(`DROP DATABASE IF EXISTS ${BASE_MIGRACION}`);
  await su.query(`CREATE DATABASE ${BASE_MIGRACION}`);
  const m = new Client({ connectionString: `postgresql://postgres:postgres_e2e@127.0.0.1:${puertoDb}/${BASE_MIGRACION}` });
  await m.connect();
  try {
    const anterior = execFileSync('git', ['show', '4927918:db/schema.sql'], { cwd: RAIZ, encoding: 'utf8', maxBuffer: 1 << 26 })
      .replace(/^\\restrict.*$/gm, '');
    const migracion = fs.readFileSync(path.join(RAIZ, 'db/migraciones/2026-11-07-fases-periodo.sql'), 'utf8');
    await m.query(anterior);
    await m.query(`
      INSERT INTO formatos (codigo, nombre) VALUES ('MG', 'Migración');
      INSERT INTO colaboradores (cedula, nombre_completo, correo, rol) VALUES ('EV', 'Evaluador', 'ev@m.test', 'evaluador');
      INSERT INTO colaboradores (cedula, nombre_completo, correo)
        SELECT 'C' || n, 'Persona ' || n, 'c' || n || '@m.test' FROM generate_series(1, 7) n;
      INSERT INTO config_periodo (id, anio, numero_periodo, frecuencia, periodos_por_anio, fecha_inicio, fecha_fin, estado, cerrado_en) VALUES
        (1, 2026, 1, 'trimestral', 4, '2026-01-01', '2026-03-31', 'cerrado', now()),
        (2, 2026, 2, 'trimestral', 4, '2026-04-01', '2026-06-30', 'activo', NULL),
        (3, 2026, 3, 'trimestral', 4, '2026-07-01', '2026-09-30', 'configuracion', NULL);
      INSERT INTO evaluaciones (id, periodo_id, anio, numero_periodo, cedula, nombre_colaborador, formato_codigo,
        correo_evaluador_original, cedula_evaluador_original, correo_evaluador_actual, cedula_evaluador_actual,
        usa_objetivos, usa_competencias, peso_objetivos, peso_competencias, estado, fecha_lista, puntaje_objetivos, puntaje_final, cerrada_en, puntaje_al_cierre)
      VALUES
        (1, 1, 2026, 1, 'C1', 'Sellada', 'MG', 'ev@m.test', 'EV', 'ev@m.test', 'EV', true, false, 100, 0, 'lista', '2026-03-20', 4, 4, '2026-03-31', 4),
        (2, 2, 2026, 2, 'C2', 'Completa en curso', 'MG', 'ev@m.test', 'EV', 'ev@m.test', 'EV', true, false, 100, 0, 'en_progreso', NULL, NULL, NULL, NULL, NULL),
        (3, 2, 2026, 2, 'C3', 'Incompleta', 'MG', 'ev@m.test', 'EV', 'ev@m.test', 'EV', true, false, 100, 0, 'en_progreso', NULL, NULL, NULL, NULL, NULL),
        (4, 2, 2026, 2, 'C4', 'Sin objetivos', 'MG', 'ev@m.test', 'EV', 'ev@m.test', 'EV', true, false, 100, 0, 'en_progreso', NULL, NULL, NULL, NULL, NULL),
        (5, 2, 2026, 2, 'C5', 'Reabierta', 'MG', 'ev@m.test', 'EV', 'ev@m.test', 'EV', true, false, 100, 0, 'reabierta', '2026-05-01', 3, 3, NULL, NULL),
        (6, 2, 2026, 2, 'C6', 'Solo competencias', 'MG', 'ev@m.test', 'EV', 'ev@m.test', 'EV', false, true, 0, 100, 'en_progreso', NULL, NULL, NULL, NULL, NULL),
        (7, 2, 2026, 2, 'C7', 'Lista sin sellar', 'MG', 'ev@m.test', 'EV', 'ev@m.test', 'EV', true, false, 100, 0, 'lista', '2026-05-02', 5, 5, NULL, NULL);
      INSERT INTO detalle_objetivos (evaluacion_id, orden, objetivo, cumplimiento_minimo, cumplimiento_meta, cumplimiento_supera, peso_objetivo, resultado_alcanzado, puntaje, puntaje_ponderado)
      VALUES (1, 1, 'A', 1, 2, 3, 100, 2, 4, 4), (2, 1, 'B', 1, 2, 3, 100, NULL, NULL, NULL),
             (3, 1, 'C', NULL, 2, NULL, 60, NULL, NULL, NULL), (5, 1, 'D', 1, 2, 3, 100, 2, 3, 3), (7, 1, 'E', 1, 2, 3, 100, 3, 5, 5);`);
    const suma = async () => (await m.query(`SELECT md5(string_agg(evaluacion_id || ':' || orden || ':' || coalesce(cumplimiento_minimo::text,'') || ':' || coalesce(cumplimiento_meta::text,'') || ':'
        || coalesce(cumplimiento_supera::text,'') || ':' || peso_objetivo || ':' || coalesce(resultado_alcanzado::text,'') || ':' || coalesce(puntaje::text,''), ',' ORDER BY evaluacion_id, orden)) AS o,
        (SELECT md5(string_agg(id || ':' || estado || ':' || coalesce(puntaje_final::text,'') || ':' || coalesce(cerrada_en::text,'') || ':' || coalesce(puntaje_al_cierre::text,''), ',' ORDER BY id)) FROM evaluaciones) AS e
        FROM detalle_objetivos`)).rows[0];
    const antes = await suma();
    await m.query(migracion);
    const despues = await suma();
    ok(antes.o === despues.o && antes.e === despues.e, 'migrar no toca umbrales, puntajes, estados ni sellos (suma de control)');
    // FP-02 sobre la base migrada: del 3 (sin confirmar) al 2 (confirmada por la migración).
    let trasladado = 'aceptado';
    try { await m.query('BEGIN'); await m.query(`UPDATE detalle_objetivos SET evaluacion_id=2, orden=50 WHERE evaluacion_id=3`); }
    catch (e) { trasladado = e.code; } finally { await m.query('ROLLBACK'); }
    ok(trasladado === '23514', 'FP-02: en la base migrada, un objetivo no se traslada a una evaluación confirmada', trasladado);
    const per = (await m.query('SELECT id, fase::text FROM config_periodo ORDER BY id')).rows;
    ok(per[0].fase === 'evaluacion' && per[1].fase === 'evaluacion' && per[2].fase === null,
      'cerrado y activo quedan en evaluación; en configuración, sin fase', JSON.stringify(per));
    const ev = (await m.query(`SELECT id, objetivos_confirmados_por AS por, plazo_edicion_hasta::text AS plazo FROM evaluaciones ORDER BY id`)).rows;
    const por = Object.fromEntries(ev.map((e) => [e.id, e.por]));
    ok(por[1] === 'migracion' && por[2] === 'migracion' && por[3] === null && por[4] === null && por[5] === 'migracion'
       && por[6] === null && por[7] === 'migracion',
    'se confirman las listas, selladas y completas; las incompletas, sin objetivos o sin esa sección, no', JSON.stringify(por));
    const hoy3 = (await m.query(`SELECT ((now() AT TIME ZONE 'America/Guayaquil')::date + 3)::text AS d`)).rows[0].d;
    ok(ev.find((e) => e.id === 5).plazo === hoy3 && ev.filter((e) => e.plazo).length === 1, `la reabierta recibe hoy + 3 (${hoy3}); las demás, sin plazo`);
    const bit = (await m.query(`SELECT detalle FROM bitacora WHERE accion='migrar_fases_periodo'`)).rows;
    ok(bit.length === 1 && bit[0].detalle.sin_confirmar_en_periodo_activo === 2, 'una fila en bitácora con los conteos', JSON.stringify(bit));

    // Idempotente: una segunda aplicación no vuelve a confirmar lo que se desbloqueó.
    await m.query(`UPDATE evaluaciones SET objetivos_confirmados_en=NULL, objetivos_confirmados_por=NULL WHERE id=2`);
    await m.query(migracion);
    const segunda = await m.query(`SELECT objetivos_confirmados_en FROM evaluaciones WHERE id=2`);
    const bit2 = await m.query(`SELECT count(*)::int AS n FROM bitacora WHERE accion='migrar_fases_periodo'`);
    ok(segunda.rows[0].objetivos_confirmados_en === null && bit2.rows[0].n === 1,
      'aplicarla dos veces no cambia nada: no reconfirma ni repite la bitácora');
    // Migrada y nueva, iguales en restricciones y triggers.
    const consulta = `SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS d FROM pg_constraint
        WHERE conname IN ('config_periodo_fase_check','evaluaciones_confirmacion_check','evaluaciones_confirmacion_aplica_check',
          'evaluaciones_lista_confirmada_check','evaluaciones_plazo_check','config_empresa_dias_plazo_reapertura_check',
          'notificaciones_outbox_tipo_check','notificaciones_outbox_cancelacion_check','notificaciones_outbox_enviable_check') ORDER BY 2`;
    const triggers = `SELECT tgname, tgrelid::regclass::text AS t, pg_get_triggerdef(oid) AS d FROM pg_trigger
        WHERE tgname IN ('trg_periodo_transicion','trg_evaluacion_transicion','trg_detalle_objetivos_bloqueo') ORDER BY 1`;
    const funciones = `SELECT proname, md5(prosrc) AS s, proconfig FROM pg_proc WHERE proname IN ('fn_periodo_transicion','fn_evaluacion_transicion','fn_detalle_objetivos_bloqueo') ORDER BY 1`;
    for (const [nombre, q] of [['restricciones', consulta], ['triggers', triggers], ['funciones', funciones]]) {
      const a = JSON.stringify((await m.query(q)).rows);
      const b = JSON.stringify((await su.query(q)).rows);
      ok(a === b && a !== '[]', `migrada y nueva: ${nombre} iguales`, `${a}\n${b}`);
    }
    // Y sobre una base creada con el esquema nuevo no cambia nada.
    const antesNueva = (await su.query(`SELECT count(*)::int AS n FROM bitacora WHERE accion='migrar_fases_periodo'`)).rows[0].n;
    await su.query(migracion);
    ok((await su.query(`SELECT count(*)::int AS n FROM bitacora WHERE accion='migrar_fases_periodo'`)).rows[0].n === antesNueva,
      'sobre el esquema nuevo: sin relleno ni bitácora');
  } finally {
    await m.end();
    await su.query(`DROP DATABASE IF EXISTS ${BASE_MIGRACION}`).catch(() => {});
  }
}
