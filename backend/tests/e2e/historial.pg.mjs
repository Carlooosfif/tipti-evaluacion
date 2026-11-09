// ============================================================================
// Historial importado (2026-11-09) — contra PostgreSQL REAL y el backend real de
// la pila desechable. Plan: docs/revisiones/2026-11-09-csv-historial-plan.md.
//
//   A. Plantilla y CSV demo por HTTP: adjuntos, solo encabezados.
//   B. Vista previa: plan con una fila válida, otra con su evaluación real
//      (rechazada) y NADA escrito; todo o nada impide confirmar.
//   C. Confirmar un archivo válido: lote, filas con los decimales exactos y
//      bitácora; repetirlo se rechaza por «ya importado».
//   D. La base, como superusuario y como app_rw: no se modifica una fila (app_rw
//      ni siquiera tiene UPDATE), no se importa para una cuenta de sistema, ni
//      en un período con evaluación, ni fuera de escala, ni con otra frecuencia,
//      y no nace una evaluación en un período ya importado. analytics_ro la lee.
//   E. Borrar el lote: motivo corto 400; con motivo, borra y deja las filas en
//      la bitácora.
//   F. Solo trimestral: PUT /config-empresa/frecuencia con 'mensual' es 400.
// Deja la base como estaba (salvo la bitácora, que es append-only).
// ============================================================================
import { createRequire } from 'node:module';

const requerir = createRequire(import.meta.url);
const { Client } = requerir('pg');
const BASE_ESPERADA = 'tipti_eval_e2e';
const ES_UN_PLAZO = 30000;
const CABECERA = 'cedula;anio;trimestre;puntaje_objetivos;puntaje_competencias;puntaje_final';

export async function probarHistorial({ ok, api, abortar, puertoDb, T }) {
  const host = `127.0.0.1:${puertoDb}/${BASE_ESPERADA}`;
  const su = new Client({ connectionString: `postgresql://postgres:postgres_e2e@${host}` });
  await su.connect();
  const como = (ruta, opciones = {}) => api(ruta, { token: T.administrador, plazo: ES_UN_PLAZO, ...opciones });
  const uno = async (sql, p) => (await su.query(sql, p)).rows[0];
  const csv = (...lineas) => Buffer.from(`﻿${[CABECERA, ...lineas].join('\r\n')}\r\n`, 'utf8');
  // Una sentencia que DEBE fallar, en su propia transacción revertida.
  const falla = async (sql, p, rol) => {
    await su.query('BEGIN');
    try {
      if (rol) await su.query(`SET LOCAL ROLE ${rol}`);
      await su.query(sql, p);
      return null;
    } catch (e) {
      return e.code;
    } finally {
      await su.query('ROLLBACK');
    }
  };
  try {
    if ((await uno('SELECT current_database() AS b')).b !== BASE_ESPERADA) abortar('historial: base equivocada');

    // P: sujeto de evaluación con al menos una evaluación (su período real).
    const P = await uno(`SELECT c.cedula, e.anio, e.numero_periodo, e.id AS evaluacion
        FROM colaboradores c JOIN evaluaciones e ON e.cedula = c.cedula
        JOIN config_periodo p ON p.id = e.periodo_id AND p.periodos_por_anio = 4
       WHERE c.rol IS NULL AND c.activo_app AND NOT c.no_sujeto_evaluacion
       ORDER BY c.cedula, e.anio, e.numero_periodo LIMIT 1`);
    // Z: otro sujeto SIN evaluación en el período de P.
    const Z = await uno(`SELECT c.cedula FROM colaboradores c
       WHERE c.rol IS NULL AND NOT c.no_sujeto_evaluacion AND c.cedula <> $1
         AND NOT EXISTS (SELECT 1 FROM evaluaciones e WHERE e.cedula = c.cedula AND e.anio = $2 AND e.numero_periodo = $3)
       ORDER BY c.cedula LIMIT 1`, [P?.cedula, P?.anio, P?.numero_periodo]);
    const ADMIN = await uno(`SELECT cedula FROM colaboradores WHERE rol = 'administrador' LIMIT 1`);
    if (!P || !Z || !ADMIN) abortar('historial: faltan datos de partida en la base e2e');
    const antes = await uno('SELECT (SELECT count(*) FROM historial_importado)::int AS filas, (SELECT count(*) FROM historial_lotes)::int AS lotes');
    ok(antes.filas === 0 && antes.lotes === 0, 'historial: la base e2e arranca sin historial importado');

    // --- A. Descargas ----------------------------------------------------------
    const pl = await como('/colaboradores/historial/plantilla');
    ok(pl.status === 200 && pl.tipo.startsWith('text/csv') && pl.texto === `﻿${CABECERA}\r\n`,
      'historial A: la plantilla es solo la cabecera, con BOM y «;»');
    const demo = await como('/colaboradores/historial/demo');
    ok(demo.status === 200 && demo.texto.startsWith(`﻿${CABECERA}`) && demo.texto.trim().split('\r\n').length === 29,
      'historial A: el CSV demo se descarga (28 filas)');

    // --- B. Vista previa con un rechazo: no escribe y no se puede confirmar ------
    const conRechazo = csv(`${P.cedula};2019;1;3,50;3;3,25`, `${P.cedula};${P.anio};${P.numero_periodo};;;4`);
    const vp = await como('/colaboradores/historial/vista-previa', { method: 'POST', csv: conRechazo });
    ok(vp.status === 200 && vp.data.resumen.validas === 1 && vp.data.resumen.rechazadas === 1 && vp.data.aplicable === false,
      'historial B: vista previa con una válida y una rechazada, no aplicable');
    ok(vp.data.filas[1].motivos.some((m) => /ya tiene una evaluación en el sistema/.test(m.motivo)),
      'historial B: el período con evaluación real se rechaza con su motivo');
    const intento = await como(`/colaboradores/historial/confirmar?huella=${vp.data.huella}`, { method: 'POST', csv: conRechazo });
    const tras = await uno('SELECT count(*)::int AS n FROM historial_importado');
    ok(intento.status === 422 && tras.n === 0, 'historial B: todo o nada, 422 y nada escrito');

    // --- C. Confirmar -------------------------------------------------------------
    const bueno = csv(`${P.cedula};2019;1;3,50;3;3,25`, `${P.cedula};2019;2;;;4.05`);
    const vp2 = await como('/colaboradores/historial/vista-previa', { method: 'POST', csv: bueno });
    const conf = await como(`/colaboradores/historial/confirmar?huella=${vp2.data.huella}`, { method: 'POST', csv: bueno });
    ok(conf.status === 200 && conf.data.resumen.validas === 2, 'historial C: confirmación aplicada');
    const lote = conf.data.lote_id;
    const filas = (await su.query(`SELECT anio, numero_periodo, frecuencia::text, periodos_por_anio,
        puntaje_objetivos::text, puntaje_competencias::text, puntaje_final::text
        FROM historial_importado WHERE lote_id = $1 ORDER BY numero_periodo`, [lote])).rows;
    ok(JSON.stringify(filas) === JSON.stringify([
      { anio: 2019, numero_periodo: 1, frecuencia: 'trimestral', periodos_por_anio: 4, puntaje_objetivos: '3.50', puntaje_competencias: '3.00', puntaje_final: '3.25' },
      { anio: 2019, numero_periodo: 2, frecuencia: 'trimestral', periodos_por_anio: 4, puntaje_objetivos: null, puntaje_competencias: null, puntaje_final: '4.05' }]),
    'historial C: filas trimestrales con los decimales exactos');
    const bit = await uno(`SELECT detalle FROM bitacora WHERE accion = 'cargar_historial_csv' ORDER BY id DESC LIMIT 1`);
    ok(bit?.detalle?.lote_id === lote && bit.detalle.filas.length === 2, 'historial C: bitácora con el lote y sus filas');
    const repetido = await como('/colaboradores/historial/vista-previa', { method: 'POST', csv: bueno });
    ok(repetido.data.filas.every((f) => f.motivos.some((m) => /ya hay un resultado importado/.test(m.motivo))),
      'historial C: volver a cargarlo se rechaza por «ya importado»');
    const lotes = await como('/colaboradores/historial/lotes');
    ok(lotes.status === 200 && lotes.data[0]?.id === lote && lotes.data[0].desde === '2019-Q1' && lotes.data[0].hasta === '2019-Q2',
      'historial C: el lote aparece con su rango');

    // --- D. La base -----------------------------------------------------------------
    const insertar = (cedula, anio, n, extra = '', valores = '') =>
      `INSERT INTO historial_importado (lote_id, cedula, anio, numero_periodo, puntaje_final${extra})
       VALUES (${lote}, '${cedula}', ${anio}, ${n}, 3${valores})`;
    ok(await falla(`UPDATE historial_importado SET puntaje_final = 1 WHERE lote_id = ${lote}`, [], 'app_rw') === '42501',
      'historial D: app_rw no tiene UPDATE sobre el historial');
    ok(await falla(`UPDATE historial_importado SET puntaje_final = 1 WHERE lote_id = ${lote}`) === '23514',
      'historial D: ni el superusuario modifica una fila (trigger)');
    ok(await falla(insertar(ADMIN.cedula, 2019, 1), [], 'app_rw') === '23514', 'historial D: cuenta de sistema, rechazada por la base');
    ok(await falla(insertar(P.cedula, P.anio, P.numero_periodo), [], 'app_rw') === '23514',
      'historial D: período con evaluación real, rechazado por la base');
    ok(await falla(insertar(P.cedula, 2019, 1), [], 'app_rw') === '23505', 'historial D: el mismo trimestre dos veces, UNIQUE');
    ok(await falla(insertar(Z.cedula, 2019, 3, ', puntaje_objetivos', ", 5.01"), [], 'app_rw') === '23514', 'historial D: 5,01 fuera de escala');
    ok(await falla(insertar(Z.cedula, 2019, 3, ', puntaje_competencias', ", 'NaN'"), [], 'app_rw') === '23514', 'historial D: NaN rechazado');
    ok(await falla(insertar(Z.cedula, 2019, 3, ', frecuencia, periodos_por_anio', ", 'mensual', 12"), [], 'app_rw') === '23514',
      'historial D: otra frecuencia rechazada (solo trimestral)');
    ok(await falla(insertar(Z.cedula, 2019, 5), [], 'app_rw') === '23514', 'historial D: trimestre 5 rechazado');
    await su.query('BEGIN');
    try {
      await su.query(`SET LOCAL ROLE app_rw`);
      await su.query(insertar(Z.cedula, P.anio, P.numero_periodo));
      let error = null;
      try { await su.query('UPDATE evaluaciones SET cedula = $1 WHERE id = $2', [Z.cedula, P.evaluacion]); } catch (e) { error = e; }
      ok(error?.code === '23514' && /resultado importado/.test(error.message),
        'historial D: no nace una evaluación en un período ya importado de esa persona');
    } finally { await su.query('ROLLBACK'); }
    // CH-01: la carrera entre las dos fuentes, con dos conexiones. A importa el
    // trimestre de P para Z y no confirma; B intenta darle a Z la evaluación de
    // ese trimestre: debe ESPERAR al bloqueo por cédula y, al confirmar A, fallar.
    const otro = new Client({ connectionString: `postgresql://postgres:postgres_e2e@${host}` });
    await otro.connect();
    try {
      await su.query('BEGIN');
      await su.query('SET LOCAL ROLE app_rw');
      await su.query(insertar(Z.cedula, P.anio, P.numero_periodo));
      await otro.query('BEGIN');
      await otro.query('SET LOCAL ROLE app_rw');
      const pidB = (await otro.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      let terminado = false;
      const carrera = otro.query('UPDATE evaluaciones SET cedula = $1 WHERE id = $2', [Z.cedula, P.evaluacion])
        .then(() => null, (e) => e).finally(() => { terminado = true; });
      // CH2-01 (segunda revisión): una pausa fija no prueba nada. Barrera real:
      // antes de confirmar A, B debe verse en pg_locks ESPERANDO el consultivo
      // por cédula (clase 173027) y bloqueada por la sesión de A.
      const pidA = (await su.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      let esperando = false;
      for (let i = 0; i < 100 && !esperando && !terminado; i += 1) {
        const { rows: [r] } = await su.query(`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid = $1
            AND locktype = 'advisory' AND classid = 173027 AND NOT granted) AS espera,
            $2 = ANY (pg_blocking_pids($1)) AS por_a`, [pidB, pidA]);
        esperando = r.espera && r.por_a;
        if (!esperando) await new Promise((res) => setTimeout(res, 50));
      }
      ok(esperando && !terminado,
        'historial CH-01: la evaluación concurrente ESPERA el consultivo por cédula retenido por el historial sin confirmar');
      await su.query('COMMIT');
      const error = await carrera;
      await otro.query('ROLLBACK');
      ok(error?.code === '23514' && /resultado importado/.test(error.message),
        'historial CH-01: confirmado el historial, la evaluación concurrente del mismo trimestre se rechaza');
      const ambos = await uno(`SELECT count(*)::int AS n FROM historial_importado h
          JOIN evaluaciones e USING (cedula, anio, numero_periodo)`);
      ok(ambos.n === 0, 'historial CH-01: no queda ningún trimestre con las dos fuentes');
    } finally {
      await su.query('ROLLBACK').catch(() => {});
      await otro.query('ROLLBACK').catch(() => {});
      // La base solo deja borrar una fila con su lote completo: retirar la fila
      // auxiliar de la prueba exige saltarse los triggers (solo superusuario).
      await su.query('BEGIN');
      await su.query('SET LOCAL session_replication_role = replica');
      await su.query('DELETE FROM historial_importado WHERE lote_id = $1 AND cedula = $2', [lote, Z.cedula]);
      await su.query('COMMIT');
      await otro.end();
    }
    ok(await (async () => {
      await su.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      try { await su.query(insertar(Z.cedula, 2019, 3)); return null; } catch (e) { return e.code; } finally { await su.query('ROLLBACK'); }
    })() === '0A000', 'historial CH-01: fuera de READ COMMITTED la base no admite escribir historial');

    const leido = await (async () => {
      await su.query('BEGIN');
      try { await su.query('SET LOCAL ROLE analytics_ro'); return (await su.query('SELECT count(*)::int AS n FROM historial_importado')).rows[0].n; }
      finally { await su.query('ROLLBACK'); }
    })();
    ok(leido === 2, 'historial D: analytics_ro lee el historial importado');
    ok(await falla(`DELETE FROM historial_importado`, [], 'analytics_ro') === '42501', 'historial D: analytics_ro no lo borra');

    // Borrado solo por el camino auditado (verificación manual 2026-11-09). Las
    // comprobaciones diferidas saltan en el COMMIT: hay que confirmar de verdad.
    const alConfirmar = async (sentencias, rol = 'app_rw') => {
      await su.query('BEGIN');
      try {
        await su.query(`SET LOCAL ROLE ${rol}`);
        for (const s of sentencias) await su.query(s);
        await su.query('COMMIT');
        return null;
      } catch (e) {
        await su.query('ROLLBACK').catch(() => {});
        return e;
      }
    };
    const filasLote = async () => (await uno('SELECT count(*)::int AS n FROM historial_importado WHERE lote_id = $1', [lote])).n;
    const fila1 = await alConfirmar([`DELETE FROM historial_importado WHERE lote_id = ${lote} AND numero_periodo = 1`]);
    ok(fila1?.code === '23514' && /solo se borra con su lote completo/.test(fila1.message) && await filasLote() === 2,
      'historial D: un DELETE directo de una fila, como app_rw, falla al confirmar y no borra nada');
    const todas = await alConfirmar([`DELETE FROM historial_importado WHERE lote_id = ${lote}`]);
    ok(todas?.code === '23514' && await filasLote() === 2,
      'historial D: borrar todas las filas sin borrar el lote también falla');
    const sinBitacora = await alConfirmar([`DELETE FROM historial_importado WHERE lote_id = ${lote}`,
      `DELETE FROM historial_lotes WHERE id = ${lote}`]);
    ok(sinBitacora?.code === '23514' && /evento en la bitácora/.test(sinBitacora.message) && await filasLote() === 2,
      'historial D: borrar filas y lote sin su evento de bitácora falla');
    const comoSu = await alConfirmar([`DELETE FROM historial_importado WHERE lote_id = ${lote} AND numero_periodo = 1`], 'postgres');
    ok(comoSu?.code === '23514' && await filasLote() === 2, 'historial D: ni el superusuario borra una fila suelta');
    const secuencias = await uno(`SELECT bool_and(has_sequence_privilege('analytics_ro', s, 'USAGE')
        AND has_sequence_privilege('analytics_ro', s, 'SELECT')) AS ok
      FROM unnest(ARRAY['public.historial_lotes_id_seq', 'public.historial_importado_id_seq']) AS s`);
    ok(secuencias.ok === true, 'historial D: analytics_ro tiene USAGE y SELECT en las secuencias nuevas, como en schema.sql');

    // --- E. Borrar el lote ------------------------------------------------------------
    const corto = await como(`/colaboradores/historial/lotes/${lote}`, { method: 'DELETE', body: { motivo: '123456789' } });
    ok(corto.status === 400, 'historial E: motivo de 9 caracteres, 400');
    const borrado = await como(`/colaboradores/historial/lotes/${lote}`, { method: 'DELETE', body: { motivo: 'Archivo equivocado (e2e)' } });
    const resto = await uno('SELECT (SELECT count(*) FROM historial_importado)::int AS filas, (SELECT count(*) FROM historial_lotes)::int AS lotes');
    ok(borrado.status === 200 && borrado.data.filas_eliminadas === 2 && resto.filas === 0 && resto.lotes === 0,
      'historial E: el lote y sus filas se borran');
    const bitB = await uno(`SELECT detalle FROM bitacora WHERE accion = 'eliminar_lote_historial' ORDER BY id DESC LIMIT 1`);
    ok(bitB?.detalle?.motivo === 'Archivo equivocado (e2e)' && bitB.detalle.filas.length === 2
      && bitB.detalle.filas[0].puntaje_final === '3.25'
      && bitB.detalle.filas.every((f) => f.frecuencia === 'trimestral'),
    'historial E: la bitácora conserva el motivo y las filas borradas, cada una con su frecuencia');
    const otraVez = await como(`/colaboradores/historial/lotes/${lote}`, { method: 'DELETE', body: { motivo: 'Archivo equivocado (e2e)' } });
    ok(otraVez.status === 404, 'historial E: borrar un lote que ya no existe, 404');

    // --- F. Solo trimestral ---------------------------------------------------------
    const mensual = await como('/config-empresa/frecuencia', { method: 'PUT', body: { frecuencia_evaluacion: 'mensual' } });
    ok(mensual.status === 400 && /solo trimestralmente/.test(mensual.data?.error || ''),
      'historial F: configurar una frecuencia distinta de trimestral, 400');
  } finally {
    await su.end();
  }
}
