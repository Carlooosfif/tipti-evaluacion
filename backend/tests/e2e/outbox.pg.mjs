// ============================================================================
// H3/H7 (revisión 2026-10-21) — outbox contra PostgreSQL REAL, sobre la base
// desechable de la prueba e2e, con el código real del productor (encolar) y
// del consumidor (procesarLote), conectado como app_rw.
//
//   A. Restricciones del esquema: lo que todavía puede enviarse tiene cédula
//      y el contexto de su tipo; 'cancelado' exige un motivo de la lista.
//   B. Revalidación al despachar, con cuentas reales que cambian después de
//      encolar: correo cambiado -> sale al nuevo; sin permiso, inactiva, aviso
//      que ya no aplica -> cancelado con su motivo y su evento de bitácora,
//      que no lleva ni el correo ni el asunto.
//   C. statement_timeout del consumidor: con la fila bloqueada por otra
//      transacción, registrar el resultado falla con 57014 dentro del plazo en
//      vez de quedarse esperando.
//   D. Las migraciones aplicadas sobre una base creada con schema.sql no
//      cambian nada.
//
// El correo va en modo consola (sin SMTP en este proceso): 'simulado' es el
// estado de un aviso que habría salido. El consumidor del backend e2e también
// corre; si toma una fila antes, el resultado es el mismo (mismo código), así
// que se espera a que cada fila salga de 'pendiente'/'enviando'.
//
// Salvaguarda: se niega a ejecutar nada si la base no es la desechable.
// ============================================================================
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const requerir = createRequire(import.meta.url);
const { Pool, Client } = requerir('pg');
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const MIGRACIONES = path.resolve(AQUI, '..', '..', '..', 'db', 'migraciones');
const BASE_ESPERADA = 'tipti_eval_e2e';
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

export async function probarOutbox({ ok, api, abortar, puertoDb, T }) {
  const host = `127.0.0.1:${puertoDb}/${BASE_ESPERADA}`;
  const su = new Client({ connectionString: `postgresql://postgres:postgres_e2e@${host}` });
  await su.connect();
  const pool = new Pool({ connectionString: `postgresql://app_rw:app_rw_dev@${host}`, max: 6 });
  const poolesOutbox = [];   // los pools de la cola que crea la prueba, para cerrarlos al final
  try {
    const { rows: [base] } = await su.query('SELECT current_database() AS base');
    if (base.base !== BASE_ESPERADA) abortar(`la base de la outbox es '${base.base}', no '${BASE_ESPERADA}'`);

    const db = requerir('../../src/config/db.js');
    db.query = (texto, params) => pool.query(texto, params);
    db.tx = async (fn) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const r = await fn(client);
        await client.query('COMMIT');
        return r;
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    };
    // El consumidor usa su PROPIO pool (O1, config/dbOutbox.js), con sus plazos
    // absolutos: se le da uno contra la base desechable, como app_rw.
    const urlAppRw = `postgresql://app_rw:app_rw_dev@${host}`;
    const dbOutbox = requerir('../../src/config/dbOutbox.js');
    const usarPoolOutbox = (ms) => {
      const p = dbOutbox.crearPool(urlAppRw, ms);
      poolesOutbox.push(p);
      dbOutbox._usarPool(p, ms);
      return p;
    };
    usarPoolOutbox(10_000);
    const outboxRepo = requerir('../../src/repositories/outbox.repo.js');
    const consumidor = requerir('../../src/services/outbox.consumidor.js');
    const encolar = (fila) => db.tx((c) => outboxRepo.encolar(c, fila));
    const fila = async (clave) => (await su.query(
      'SELECT * FROM notificaciones_outbox WHERE clave_idempotencia = $1', [clave])).rows[0];
    const terminada = async (clave) => {
      for (let i = 0; i < 50; i += 1) {
        const f = await fila(clave);
        if (!['pendiente', 'enviando'].includes(f.estado)) return f;
        await consumidor.procesarLote();
        await espera(100);
      }
      return fila(clave);
    };

    // --- A. Restricciones -----------------------------------------------------
    console.log('\n=== H3 · restricciones de la outbox (PostgreSQL real) ===');
    const viola = async (sql, params) => (await pool.query(sql, params).then(() => null, (e) => e))?.code;
    ok(await viola(`INSERT INTO notificaciones_outbox (clave_idempotencia, tipo, contexto, para, asunto, cuerpo)
                    VALUES ('e2e-sin-cedula','recordatorio','{"periodo_id":1}','x@x','a','b')`) === '23514',
    'una fila pendiente SIN cédula -> 23514');
    const { rows: [algunaCuenta] } = await su.query(`SELECT cedula FROM colaboradores LIMIT 1`);
    ok(await viola(`INSERT INTO notificaciones_outbox (clave_idempotencia, tipo, cedula_destinatario, para, asunto, cuerpo)
                    VALUES ('e2e-sin-contexto','lanzamiento',$1,'x@x','a','b')`, [algunaCuenta.cedula]) === '23514',
    'un lanzamiento pendiente sin periodo_id en el contexto -> 23514');
    ok(await viola(`INSERT INTO notificaciones_outbox (clave_idempotencia, tipo, estado, para, asunto, cuerpo)
                    VALUES ('e2e-cancelado-sin-motivo','recordatorio','cancelado','x@x','a','b')`) === '23514',
    "'cancelado' sin motivo -> 23514");
    ok(await viola(`INSERT INTO notificaciones_outbox (clave_idempotencia, tipo, estado, motivo_cancelacion, para, asunto, cuerpo)
                    VALUES ('e2e-motivo-libre','recordatorio','cancelado','porque si','x@x','a','b')`) === '23514',
    'un motivo fuera de la lista cerrada -> 23514');

    // --- B. Revalidación al despachar ------------------------------------------
    console.log('\n=== H3 · el consumidor revalida al destinatario (PostgreSQL real) ===');
    const crear = async (token, ruta, body) => {
      const r = await api(ruta, { token, method: 'POST', body });
      if (r.status !== 201) abortar(`outbox: no se pudo crear ${body.correo} (${r.status})`);
      return r.data.cedula;
    };
    const X = await crear(T.administrador, '/usuarios',
      { correo: 'aviso.evaluador.e2e@tipti.market', nombre_completo: 'Aviso Evaluador', rol: 'evaluador' });
    const L = await crear(T.administrador, '/usuarios',
      { correo: 'aviso.lectura.e2e@tipti.market', nombre_completo: 'Aviso Lectura', rol: 'lectura' });
    const D = await crear(T.administrador, '/usuarios',
      { correo: 'aviso.baja.e2e@tipti.market', nombre_completo: 'Aviso Baja', rol: 'evaluador' });
    const A = await crear(T.superadministrador, '/administradores',
      { correo: 'aviso.admin.e2e@tipti.market', nombre_completo: 'Aviso Admin' });

    // X evalúa a alguien con una evaluación EN CURSO del período activo: así
    // el recordatorio y el lanzamiento siguen teniendo sentido al enviarse.
    const { rows: [enCurso] } = await su.query(
      `SELECT e.cedula, e.periodo_id FROM evaluaciones e JOIN config_periodo p ON p.id = e.periodo_id
        WHERE p.estado = 'activo' AND e.estado = 'en_progreso' ORDER BY e.id LIMIT 1`);
    if (!enCurso) abortar('outbox: no hay evaluaciones en curso en el período activo');
    ok((await api(`/asignaciones/${enCurso.cedula}`, { token: T.administrador, method: 'PATCH',
      body: { correo_evaluador: 'aviso.evaluador.e2e@tipti.market' } })).status === 200,
    'X pasa a evaluar a alguien del período activo');
    const ACTIVO = enCurso.periodo_id;
    const { rows: [cerrado] } = await su.query(
      `SELECT id FROM config_periodo WHERE estado = 'cerrado' ORDER BY id LIMIT 1`);
    const { rows: [lista] } = await su.query(`SELECT id FROM evaluaciones WHERE estado = 'lista' ORDER BY id LIMIT 1`);
    const { rows: [noLista] } = await su.query(
      `SELECT id FROM evaluaciones WHERE estado = 'en_progreso' ORDER BY id LIMIT 1`);

    const contenido = { asunto: 'Asunto e2e con Nombre Privado', cuerpo: 'Cuerpo e2e' };
    const casos = [
      ['e2e-correo-cambiado', { tipo: 'recordatorio', cedula: X, contexto: { periodo_id: ACTIVO },
                                para: 'buzon-anterior.e2e@tipti.market' }],
      ['e2e-sin-permiso', { tipo: 'recordatorio', cedula: L, contexto: { periodo_id: ACTIVO }, para: 'l@x' }],
      ['e2e-inactiva', { tipo: 'lanzamiento', cedula: D, contexto: { periodo_id: ACTIVO }, para: 'd@x' }],
      ['e2e-periodo-cerrado', { tipo: 'recordatorio', cedula: X, contexto: { periodo_id: cerrado.id }, para: 'x@x' }],
      ['e2e-lista', { tipo: 'evaluacion_lista', cedula: A, contexto: { evaluacion_id: lista.id }, para: 'a@x' }],
      ['e2e-ya-no-lista', { tipo: 'evaluacion_lista', cedula: A, contexto: { evaluacion_id: noLista.id }, para: 'a@x' }],
    ];
    // Se encolan y, en la MISMA transacción, se aplazan: así el consumidor del
    // backend e2e no puede tomarlas antes de los cambios de abajo.
    await db.tx(async (c) => {
      for (const [clave, datos] of casos) await outboxRepo.encolar(c, { clave, ...contenido, ...datos });
      await c.query(`UPDATE notificaciones_outbox SET proximo_intento = now() + interval '1 hour'
                      WHERE clave_idempotencia LIKE 'e2e-%' AND estado = 'pendiente'`);
    });

    // Cambios DESPUÉS de encolar: lo que H3 decía que el consumidor ignoraba.
    ok((await api(`/usuarios/${D}/estado`, { token: T.administrador, method: 'PATCH',
      body: { activo: false } })).status === 200, 'D se da de baja después de encolar');
    ok((await api(`/usuarios/${X}`, { token: T.administrador, method: 'PUT',
      body: { correo: 'aviso.nuevo.e2e@tipti.market' } })).status === 200, 'X cambia de correo después de encolar');
    await su.query(`UPDATE notificaciones_outbox SET proximo_intento = now()
                     WHERE clave_idempotencia LIKE 'e2e-%' AND estado = 'pendiente'`);

    await consumidor.procesarLote();
    const esperado = {
      'e2e-correo-cambiado': ['simulado', null],
      'e2e-sin-permiso': ['cancelado', 'sin_permiso'],
      'e2e-inactiva': ['cancelado', 'cuenta_inactiva'],
      'e2e-periodo-cerrado': ['cancelado', 'sin_pendientes'],
      'e2e-lista': ['simulado', null],
      'e2e-ya-no-lista': ['cancelado', 'ya_no_lista'],
    };
    for (const [clave, [estado, motivo]] of Object.entries(esperado)) {
      const f = await terminada(clave);
      ok(f.estado === estado && f.motivo_cancelacion === motivo,
        `${clave} -> ${estado}${motivo ? ` (${motivo})` : ''}`, `${f.estado}/${f.motivo_cancelacion}`);
    }
    ok((await fila('e2e-correo-cambiado')).para === 'aviso.nuevo.e2e@tipti.market',
      '... el aviso salió al correo VIGENTE, no al encolado');

    const { rows: eventos } = await su.query(
      `SELECT accion, detalle FROM bitacora
        WHERE accion IN ('correo_cancelado','correo_simulado','correo_enviado')
          AND detalle->>'clave' LIKE 'e2e-%'`);
    const cancelados = eventos.filter((e) => e.accion === 'correo_cancelado');
    ok(cancelados.length === 4 && cancelados.every((e) => e.detalle.motivo && e.detalle.cedula),
      `4 eventos correo_cancelado con motivo y cédula (${cancelados.length})`);
    ok(eventos.length === 6 && !JSON.stringify(eventos).match(/@|Nombre Privado|"para"|"asunto"/),
      'ningún evento de correo lleva el correo ni el asunto');

    // --- C. statement_timeout ---------------------------------------------------
    console.log('\n=== H7 · statement_timeout del consumidor (PostgreSQL real) ===');
    await encolar({ clave: 'e2e-bloqueada', tipo: 'recordatorio', cedula: X,
                    contexto: { periodo_id: ACTIVO }, para: 'x@x', ...contenido });
    // Reclamada "a mano" (superusuario), con plazo largo: así ni este proceso
    // ni el consumidor del backend e2e la tocan durante la prueba.
    const { rows: [reclamada] } = await su.query(
      `UPDATE notificaciones_outbox
          SET estado = 'enviando', intentos = 1, reclamado_hasta = now() + interval '10 minutes',
              reclamo = gen_random_uuid()
        WHERE clave_idempotencia = 'e2e-bloqueada' AND estado = 'pendiente'
        RETURNING *`);
    if (!reclamada) abortar('outbox: no se pudo reclamar la fila de la prueba de statement_timeout');
    const corto = usarPoolOutbox(300);
    await su.query('BEGIN');
    await su.query('SELECT id FROM notificaciones_outbox WHERE id = $1 FOR UPDATE', [reclamada.id]);
    const t0 = Date.now();
    const error = await outboxRepo.registrarError(reclamada, 'e2e', 0).then(() => null, (e) => e);
    const ms = Date.now() - t0;
    await su.query('ROLLBACK');
    // Al mismo plazo vencen el statement_timeout del servidor (57014) y el
    // reloj de la operación (EPLAZO_SQL): cualquiera de los dos es correcto.
    ok(['57014', 'EPLAZO_SQL'].includes(error?.code) && ms < 1000,
      `con la fila bloqueada, registrar el resultado aborta en el plazo (${error?.code}, ${ms} ms)`,
      `recibió ${error?.code ?? 'éxito'} en ${ms} ms`);
    ok(await outboxRepo.registrarError(reclamada, 'e2e', 0) === 'pendiente',
      '... y liberado el bloqueo, la misma operación funciona (la fila vuelve a pendiente)');
    const enCola = (await corto.query('SHOW statement_timeout')).rows[0].statement_timeout;
    const fuera = (await pool.query('SHOW statement_timeout')).rows[0].statement_timeout;
    ok(enCola === '300ms' && fuera === '0',
      `statement_timeout solo en el pool de la cola ('${enCola}'); el de las peticiones sigue en '${fuera}'`);

    // --- O1: pool de la cola SATURADO (variante A de la revisión 2026-10-28) ----
    console.log('\n=== O1 · pool de la cola saturado (PostgreSQL real) ===');
    const saturado = usarPoolOutbox(300);
    const retenidas = [await saturado.connect(), await saturado.connect()];   // max: 2
    const t1 = Date.now();
    const errorSat = await outboxRepo.recuperarAgotados().then(() => null, (e) => e);
    const ms1 = Date.now() - t1;
    ok(errorSat && ms1 < 1000, `sin conexiones libres, la operación falla en el plazo (${ms1} ms), no espera`,
      `recibió ${errorSat ? 'error' : 'éxito'} en ${ms1} ms`);
    // El bucle real: con el pool saturado, cada tick falla y libera; al liberar
    // las conexiones, el siguiente tick trabaja.
    const original = outboxRepo.recuperarAgotados;
    const llamadas = { ok: 0, error: 0 };
    outboxRepo.recuperarAgotados = () => original().then(
      (n) => { llamadas.ok += 1; return n; }, (e) => { llamadas.error += 1; throw e; });
    const silencio = [console.error, console.log];
    console.error = () => {};
    console.log = () => {};
    const parar = consumidor.iniciar({ intervaloSegundos: 0.1 });
    try {
      await espera(1200);
      const erroresSaturado = llamadas.error;
      for (const c of retenidas) c.release();
      await espera(800);
      [console.error, console.log] = silencio;
      ok(erroresSaturado >= 2 && llamadas.ok >= 1,
        `el consumidor no se queda ocupado: ${erroresSaturado} ticks fallidos con el pool saturado y ` +
        `${llamadas.ok} correctos al liberarlo`);
    } finally {
      [console.error, console.log] = silencio;
      parar();
      outboxRepo.recuperarAgotados = original;
      await espera(400);
    }
    usarPoolOutbox(10_000);
    // Se deja terminar (sale como simulada) antes de las pruebas de migración.
    await terminada('e2e-bloqueada');

    await probarMigracion({ ok, su, api, abortar, T, outboxRepo, consumidor, db, fila, terminada, ACTIVO,
                            lista: lista.id });

    // --- D. Migraciones sobre la base nueva -------------------------------------
    console.log('\n=== Migraciones sobre una base creada con schema.sql ===');
    const huella = async () => JSON.stringify((await su.query(
      `SELECT (SELECT json_agg(x ORDER BY x) FROM (SELECT estado || '/' || COALESCE(motivo_cancelacion,'') || '/' ||
                COALESCE(cedula_destinatario,'') || '/' || contexto::text AS x FROM notificaciones_outbox) t) AS outbox,
              (SELECT count(*) FROM bitacora) AS bitacora,
              (SELECT json_agg(conname ORDER BY conname) FROM pg_constraint
                WHERE conrelid = 'public.notificaciones_outbox'::regclass) AS restricciones,
              (SELECT max(sesion_generacion) FROM colaboradores) AS generacion`)).rows[0]);
    const antes = await huella();
    const archivos = fs.readdirSync(MIGRACIONES).filter((a) => a.endsWith('.sql')).sort();
    for (const a of archivos) await su.query(fs.readFileSync(path.join(MIGRACIONES, a), 'utf8'));
    ok(archivos.length >= 3 && await huella() === antes,
      `aplicar las ${archivos.length} migraciones sobre esta base no cambia nada`);
  } finally {
    await su.query('ROLLBACK').catch(() => {});
    for (const p of poolesOutbox) await p.end().catch(() => {});
    await pool.end();
    await su.end();
  }
}

// ============================================================================
// O2/O3 (revisión 2026-10-28) — la migración de la outbox sobre filas LEGADAS.
//
// Se recrea el estado de una base antigua sin salir de la desechable: se
// retiran (con superusuario) los dos CHECK que la migración vuelve a poner y
// se insertan filas como las dejaba el código anterior —sin cédula, contexto
// vacío, claves con el formato de sus productores—, aplazadas para que el
// consumidor del backend e2e no las toque. Junto a ellas, avisos NUEVOS
// válidos (con cédula), que la migración no debe tocar.
//
//   O2: un aviso de lista nuevo y pendiente sigue pendiente tras aplicarla;
//       reaplicarla tras encolar otro no toca ninguno.
//   O3: la cédula sale de la CLAVE, no del correo: correo cambiado sin
//       reasignar; correo reasignado a otra cuenta (el caso de la revisión);
//       destinatario original inactivo. Sin cédula reconstruible: cancelado.
// ============================================================================
async function probarMigracion({ ok, su, api, abortar, T, outboxRepo, consumidor, db, fila, terminada,
                                 ACTIVO, lista }) {
  console.log('\n=== O2/O3 · migración de la outbox sobre filas legadas (PostgreSQL real) ===');
  const MIGRACION = path.join(MIGRACIONES, '2026-10-28-outbox-destinatario.sql');
  const aplicar = () => su.query(fs.readFileSync(MIGRACION, 'utf8'));

  // Cuentas: A, C y D evaluadores con una asignación del período activo; B
  // también, y además se queda con el correo ANTERIOR de A.
  const crear = async (correo, nombre) => {
    const r = await api('/usuarios', { token: T.administrador, method: 'POST',
      body: { correo, nombre_completo: nombre, rol: 'evaluador' } });
    if (r.status !== 201) abortar(`migración: no se pudo crear ${correo} (${r.status})`);
    return r.data.cedula;
  };
  const A = await crear('mig.a.viejo.e2e@tipti.market', 'Mig A');
  const C = await crear('mig.c.viejo.e2e@tipti.market', 'Mig C');
  const D = await crear('mig.d.e2e@tipti.market', 'Mig D');
  const { rows: evaluados } = await su.query(
    `SELECT e.cedula FROM evaluaciones e JOIN config_periodo p ON p.id = e.periodo_id
      WHERE p.estado = 'activo' AND e.estado = 'en_progreso' ORDER BY e.id DESC LIMIT 4`);
  if (evaluados.length < 4) abortar('migración: faltan evaluaciones en curso para asignar');
  const asignar = async (cedulaEvaluado, correo) => {
    const r = await api(`/asignaciones/${cedulaEvaluado}`, { token: T.administrador, method: 'PATCH',
      body: { correo_evaluador: correo } });
    if (r.status !== 200) abortar(`migración: no se pudo asignar a ${correo} (${r.status})`);
  };
  await asignar(evaluados[0].cedula, 'mig.a.viejo.e2e@tipti.market');
  await asignar(evaluados[1].cedula, 'mig.c.viejo.e2e@tipti.market');
  await asignar(evaluados[2].cedula, 'mig.d.e2e@tipti.market');
  // A y C cambian de correo (directamente en la base: es preparación). B nace
  // con el buzón que fue de A y también evalúa en el período: si la migración
  // atribuyera por correo, el aviso de A le llegaría a B.
  await su.query(`UPDATE colaboradores SET correo = 'mig.a.nuevo.e2e@tipti.market' WHERE cedula = $1`, [A]);
  await su.query(`UPDATE colaboradores SET correo = 'mig.c.nuevo.e2e@tipti.market' WHERE cedula = $1`, [C]);
  // Sus evaluados los siguen, como hace la aplicación desde 2026-10-29
  // (seguirCambioDeCorreo). Si no, quedarían huérfanos en el correo viejo de A
  // y crear B con él se rechazaría (CE-03): lo que esta prueba necesita es que
  // B reutilice el BUZÓN, no que herede evaluados.
  await su.query(`UPDATE colaboradores SET correo_evaluador = 'mig.a.nuevo.e2e@tipti.market'
                   WHERE lower(correo_evaluador) = 'mig.a.viejo.e2e@tipti.market'`);
  await su.query(`UPDATE colaboradores SET correo_evaluador = 'mig.c.nuevo.e2e@tipti.market'
                   WHERE lower(correo_evaluador) = 'mig.c.viejo.e2e@tipti.market'`);
  await su.query('UPDATE colaboradores SET activo_app = FALSE WHERE cedula = $1', [D]);
  const B = await crear('mig.a.viejo.e2e@tipti.market', 'Mig B');
  await asignar(evaluados[3].cedula, 'mig.a.viejo.e2e@tipti.market');
  const { rows: [admin] } = await su.query(
    `SELECT cedula FROM colaboradores WHERE rol = 'administrador' AND activo_app ORDER BY cedula LIMIT 1`);

  // Avisos NUEVOS (código actual), aplazados.
  const aplazar = (c, clave) => c.query(
    `UPDATE notificaciones_outbox SET proximo_intento = now() + interval '1 hour' WHERE clave_idempotencia = $1`, [clave]);
  const encolarNuevo = (clave, datos) => db.tx(async (c) => {
    await outboxRepo.encolar(c, { clave, asunto: 'Nuevo', cuerpo: 'Aviso sin puntaje', ...datos });
    await aplazar(c, clave);
  });
  await encolarNuevo('mig-nueva-lista-1', { tipo: 'evaluacion_lista', cedula: admin.cedula,
                                            contexto: { evaluacion_id: lista }, para: 'admin@x' });

  // Estado ANTIGUO: sin los dos CHECK, filas sin cédula ni contexto.
  await su.query('ALTER TABLE notificaciones_outbox DROP CONSTRAINT notificaciones_outbox_enviable_check');
  await su.query('ALTER TABLE notificaciones_outbox DROP CONSTRAINT notificaciones_outbox_cancelacion_check');
  const uuid = (n) => `0000000${n}-0000-4000-8000-000000000000`;
  const legadas = {
    'L-reasignado': [`lanzamiento:${ACTIVO}:${A}`, 'lanzamiento', 'pendiente', 'mig.a.viejo.e2e@tipti.market'],
    'L-cambiado': [`recordatorio:${ACTIVO}:${C}:${uuid(1)}`, 'recordatorio', 'pendiente', 'mig.c.viejo.e2e@tipti.market'],
    'L-inactivo': [`recordatorio:${ACTIVO}:${D}:${uuid(2)}`, 'recordatorio', 'pendiente', 'mig.d.e2e@tipti.market'],
    'L-lista': [`lista:${lista}:${admin.cedula}:2026-10-12T15:00:00.000Z`, 'evaluacion_lista', 'pendiente', 'admin@x'],
    'L-no-existe': [`recordatorio:${ACTIVO}:NOEXISTE9:${uuid(3)}`, 'recordatorio', 'pendiente', 'mig.a.viejo.e2e@tipti.market'],
    'L-mal-formada': [`lanzamiento:abc:${A}`, 'lanzamiento', 'pendiente', 'mig.a.viejo.e2e@tipti.market'],
    'L-historica': [`lanzamiento:${ACTIVO}:${C}`, 'lanzamiento', 'enviado', 'mig.c.viejo.e2e@tipti.market'],
  };
  for (const [clave, tipo, estado, para] of Object.values(legadas)) {
    await su.query(
      `INSERT INTO notificaciones_outbox (clave_idempotencia, tipo, estado, para, asunto, cuerpo, proximo_intento)
       VALUES ($1,$2,$3,$4,'Antiguo','Puntaje final: 4.9', now() + interval '1 hour')`, [clave, tipo, estado, para]);
  }
  const claveDe = (k) => legadas[k][0];
  const eventosMigracion = async () => Number((await su.query(
    `SELECT count(*) FROM bitacora WHERE accion = 'correo_cancelado'
        AND detalle->>'origen' = 'migracion_2026-10-28'`)).rows[0].count);
  const antesEventos = await eventosMigracion();

  await aplicar();

  const esperado = {
    'L-reasignado': [A, 'pendiente', null],
    'L-cambiado': [C, 'pendiente', null],
    'L-inactivo': [D, 'pendiente', null],
    'L-lista': [admin.cedula, 'cancelado', 'plantilla_retirada'],
    'L-no-existe': [null, 'cancelado', 'sin_destinatario'],
    'L-mal-formada': [null, 'cancelado', 'sin_destinatario'],
    'L-historica': [C, 'enviado', null],
  };
  for (const [k, [cedula, estado, motivo]] of Object.entries(esperado)) {
    const f = await fila(claveDe(k));
    ok(f.cedula_destinatario === cedula && f.estado === estado && f.motivo_cancelacion === motivo,
      `O3 · ${k}: cédula ${cedula ?? 'ninguna'}, ${estado}${motivo ? ` (${motivo})` : ''}`,
      `${f.cedula_destinatario}/${f.estado}/${f.motivo_cancelacion}`);
  }
  ok((await fila(claveDe('L-reasignado'))).cedula_destinatario !== B,
    'O3 · el aviso de A NO se atribuye a B, aunque B tenga hoy el buzón al que se encoló');
  ok((await fila(claveDe('L-reasignado'))).contexto.periodo_id === ACTIVO, '... y su contexto sale de la clave');
  ok(await eventosMigracion() - antesEventos === 3, 'tres cancelaciones, cada una con su evento de bitácora');
  ok((await fila('mig-nueva-lista-1')).estado === 'pendiente',
    'O2 · un aviso de lista NUEVO y pendiente sigue pendiente tras aplicar la migración');
  const { rows: restricciones } = await su.query(
    `SELECT conname FROM pg_constraint WHERE conname IN
       ('notificaciones_outbox_enviable_check','notificaciones_outbox_cancelacion_check')`);
  ok(restricciones.length === 2, 'la migración vuelve a poner los dos CHECK');

  // O2 — reaplicar con avisos nuevos en cola: no toca nada.
  await encolarNuevo('mig-nueva-lista-2', { tipo: 'evaluacion_lista', cedula: admin.cedula,
                                            contexto: { evaluacion_id: lista }, para: 'admin@x' });
  const foto = async () => JSON.stringify((await su.query(
    `SELECT clave_idempotencia, estado, motivo_cancelacion, cedula_destinatario, contexto
       FROM notificaciones_outbox WHERE clave_idempotencia LIKE 'mig-%' OR clave_idempotencia LIKE ANY($1)
      ORDER BY 1`, [Object.values(legadas).map(([c]) => c)])).rows);
  const fotoAntes = await foto();
  await aplicar();
  ok(await foto() === fotoAntes && await eventosMigracion() - antesEventos === 3,
    'O2 · reaplicarla tras encolar avisos nuevos no cambia ninguna fila ni añade eventos');

  // Y el consumidor, sobre lo que dejó la migración: cada aviso a SU cuenta.
  await su.query(`UPDATE notificaciones_outbox SET proximo_intento = now()
                   WHERE estado = 'pendiente' AND (clave_idempotencia LIKE 'mig-%' OR clave_idempotencia LIKE ANY($1))`,
  [Object.values(legadas).map(([c]) => c)]);
  const reasignado = await terminada(claveDe('L-reasignado'));
  ok(reasignado.estado === 'simulado' && reasignado.para === 'mig.a.nuevo.e2e@tipti.market',
    'O3 · el consumidor envía el aviso de A al correo ACTUAL de A, no al buzón que hoy tiene B',
    `${reasignado.estado} -> ${reasignado.para}`);
  const cambiado = await terminada(claveDe('L-cambiado'));
  ok(cambiado.estado === 'simulado' && cambiado.para === 'mig.c.nuevo.e2e@tipti.market',
    'O3 · correo cambiado sin reasignar: sale al correo nuevo de la misma cuenta');
  const inactivo = await terminada(claveDe('L-inactivo'));
  ok(inactivo.estado === 'cancelado' && inactivo.motivo_cancelacion === 'cuenta_inactiva',
    'O3 · destinatario original inactivo: cancelado (cuenta_inactiva), no se envía a nadie');
  for (const clave of ['mig-nueva-lista-1', 'mig-nueva-lista-2']) {
    const f = await terminada(clave);
    ok(f.estado === 'simulado', `O2 · ${clave} se despacha con normalidad (${f.estado})`);
  }
  void consumidor;
}
