// ============================================================================
// Login por código de correo contra PostgreSQL REAL (base desechable de la e2e).
// Plan: docs/revisiones/2026-10-29-login-correo-plan.md.
//
// El servicio real (services/loginCorreo.service.js, con su transacción, la
// tabla codigos_acceso y sus CHECK e índice) se ejecuta en este proceso contra
// la base desechable, como app_rw. Lo único sustituido es el TRANSPORTE de
// correo: los mensajes se capturan aquí para leer el código (nada sale).
// Además, por HTTP contra el backend de la pila: la respuesta de solicitar es
// idéntica exista o no la cuenta.
//
// Salvaguarda: se niega a ejecutar nada si la base no es la desechable.
// ============================================================================
import { createRequire } from 'node:module';

const requerir = createRequire(import.meta.url);
const { Pool, Client } = requerir('pg');

const BASE_ESPERADA = 'tipti_eval_e2e';
const ACTIVA = { cedula: 'MCORREOE2E1', correo: 'codigo.e2e@tipti.market' };
const INACTIVA = { cedula: 'MCORREOE2E2', correo: 'codigo.inactiva.e2e@tipti.market' };

export async function probarLoginCorreo({ ok, api, abortar, puertoDb }) {
  const host = `127.0.0.1:${puertoDb}/${BASE_ESPERADA}`;
  const su = new Client({ connectionString: `postgresql://postgres:postgres_e2e@${host}` });
  await su.connect();
  const pool = new Pool({ connectionString: `postgresql://app_rw:app_rw_dev@${host}`, max: 6 });
  try {
    const { rows: [base] } = await su.query('SELECT current_database() AS base');
    if (base.base !== BASE_ESPERADA) abortar(`la base del login por correo es '${base.base}', no '${BASE_ESPERADA}'`);
    console.log('\n=== Login por código de correo (PostgreSQL real) ===');

    // El código real usa config/db.js: conexiones a la base desechable, como app_rw.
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
      } finally { client.release(); }
    };
    const enviados = [];
    const correoSvc = requerir('../../src/services/correo.service.js');
    correoSvc.enviar = async (m) => { enviados.push(m); return { modo: 'consola' }; };
    const svc = requerir('../../src/services/loginCorreo.service.js');
    svc._usarProgramador(() => {});   // la prueba procesa cada solicitud a mano
    const jwt = requerir('jsonwebtoken');
    const { JWT_SECRET } = requerir('../../src/config/env.js');

    for (const c of [ACTIVA, INACTIVA]) {
      await su.query(`INSERT INTO colaboradores (cedula, nombre_completo, correo, rol, activo_app, origen)
        VALUES ($1, 'Prueba código', $2, 'evaluador', $3, 'manual')`, [c.cedula, c.correo, c === ACTIVA]);
    }
    const codigoDe = (m) => m.cuerpo.match(/\b(\d{6})\b/)[1];
    const pedir = async (correo) => { svc.solicitar(correo); return svc.procesarSolicitud(correo); };
    const filas = async () => (await su.query(
      'SELECT * FROM codigos_acceso WHERE cedula = $1 ORDER BY id', [ACTIVA.cedula])).rows;
    // Los plazos se prueban moviendo el código hacia atrás (creado_en y
    // expira_en juntos: el CHECK de vigencia exige 10 min exactos como máximo).
    const atrasar = (min) => su.query(
      `UPDATE codigos_acceso SET creado_en = creado_en - make_interval(mins => $2),
              expira_en = expira_en - make_interval(mins => $2) WHERE cedula = $1`, [ACTIVA.cedula, min]);
    // Un fallo que no sea el 401 previsto (p. ej. un error de SQL) se muestra:
    // si no, la comprobación diría solo «falla» sin el porqué.
    const falla = async (p) => {
      try { await p; return null; } catch (e) {
        if (e.status !== 401) console.log(`    (error inesperado: ${e.code || ''} ${e.message})`);
        return e;
      }
    };

    // 1. Solicitud válida: un correo, con solo el código; en la base, el hash.
    await pedir(ACTIVA.correo);
    const [f1] = await filas();
    const c1 = enviados.length === 1 ? codigoDe(enviados[0]) : null;
    const minutos = (new Date(f1.expira_en) - new Date(f1.creado_en)) / 60000;
    ok(enviados.length === 1 && enviados[0].para === ACTIVA.correo && f1.hash.length === 32
       && !f1.hash.toString('hex').includes(c1) && minutos === 10
       && !/Prueba|evaluador|MCORREO/.test(enviados[0].cuerpo),
    'solicitar: un correo con solo el código; la base guarda un HMAC de 32 bytes y vence a los 10 min',
    `${enviados.length} correo(s), ${minutos} min`);

    // 2. Antes de 60 s no se genera otro; después sí, y el anterior se invalida.
    const temprano = await pedir(ACTIVA.correo);
    await atrasar(2);
    await pedir(ACTIVA.correo);
    const despues = await filas();
    const c2 = codigoDe(enviados.at(-1));
    ok(temprano.motivo === 'reenvio_temprano' && enviados.length === 2 && despues.length === 2
       && despues[0].invalidado_en && !despues[1].invalidado_en,
    'pedir otro: antes de 60 s no se genera; después sí y el anterior queda invalidado', JSON.stringify(temprano));

    // 3. Un vigente por cuenta, también para quien escriba por SQL (índice único parcial).
    let indice = null;
    try {
      await su.query(`INSERT INTO codigos_acceso (cedula, hash, expira_en)
        VALUES ($1, decode(repeat('00', 32), 'hex'), now() + interval '5 minutes')`, [ACTIVA.cedula]);
    } catch (e) { indice = e.code; }
    ok(indice === '23505', 'la base impide dos códigos vigentes para la misma cuenta (23505)', String(indice));

    // 4. El anterior no sirve; el vigente entra una sola vez, con la generación de sesión vigente.
    const viejo = await falla(svc.verificar(ACTIVA.correo, c1));
    const sesion = await svc.verificar(ACTIVA.correo.toUpperCase(), c2);
    const { rows: [cuenta] } = await su.query('SELECT sesion_generacion FROM colaboradores WHERE cedula = $1', [ACTIVA.cedula]);
    const reuso = await falla(svc.verificar(ACTIVA.correo, c2));
    ok(viejo?.status === 401 && Number(jwt.verify(sesion.token, JWT_SECRET).gen) === Number(cuenta.sesion_generacion)
       && reuso?.status === 401 && reuso.message === viejo.message,
    'verificar: el código anterior no sirve; el vigente entra UNA vez con la generación de sesión vigente');

    // 5. Cinco intentos fallidos agotan el código.
    await atrasar(2);
    await pedir(ACTIVA.correo);
    const c3 = codigoDe(enviados.at(-1));
    const malo = c3 === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i += 1) await falla(svc.verificar(ACTIVA.correo, malo));
    const agotado = (await filas()).at(-1);
    const trasAgotar = await falla(svc.verificar(ACTIVA.correo, c3));
    ok(agotado.intentos === 5 && agotado.invalidado_en && trasAgotar?.status === 401,
      'cinco intentos fallidos agotan el código: después ni el correcto entra', `intentos ${agotado.intentos}`);

    // 6. Vence a los 10 minutos (la hora es la de la base).
    await atrasar(2);
    await pedir(ACTIVA.correo);
    const c4 = codigoDe(enviados.at(-1));
    await atrasar(11);
    const vencido = await falla(svc.verificar(ACTIVA.correo, c4));
    ok(vencido?.status === 401, 'un código de hace más de 10 minutos no entra');

    // 7. Dos verificaciones simultáneas del mismo código: una sola sesión.
    await pedir(ACTIVA.correo);
    const c5 = codigoDe(enviados.at(-1));
    const simultaneas = await Promise.allSettled([1, 2, 3].map(() => svc.verificar(ACTIVA.correo, c5)));
    const entraron = simultaneas.filter((r) => r.status === 'fulfilled').length;
    ok(entraron === 1, 'tres verificaciones simultáneas del mismo código: entra UNA', `entraron ${entraron}`);

    // 7b. LC-02: el código vence MIENTRAS verificar espera su bloqueo (el
    // consultivo por el correo, LC2-01). Con now() (hora de inicio de la
    // transacción) entraba igual.
    await atrasar(2);
    await pedir(ACTIVA.correo);
    const c6 = codigoDe(enviados.at(-1));
    await su.query(`WITH reloj AS (SELECT clock_timestamp() AS t)
      UPDATE codigos_acceso SET creado_en = reloj.t - interval '599 seconds', expira_en = reloj.t + interval '1 second'
        FROM reloj WHERE cedula = $1 AND usado_en IS NULL AND invalidado_en IS NULL`, [ACTIVA.cedula]);
    const bloqueo = new Client({ connectionString: `postgresql://postgres:postgres_e2e@${host}` });
    await bloqueo.connect();
    await bloqueo.query('BEGIN');
    await bloqueo.query(`SELECT pg_advisory_xact_lock(hashtextextended('codigo-acceso:' || lower($1), 0))`, [ACTIVA.correo]);
    const enEspera = falla(svc.verificar(ACTIVA.correo, c6));
    await new Promise((r) => setTimeout(r, 2500));
    await bloqueo.query('COMMIT');
    await bloqueo.end();
    const venceEsperando = await enEspera;
    const { rows: [usado6] } = await su.query(
      'SELECT usado_en FROM codigos_acceso WHERE cedula = $1 ORDER BY id DESC LIMIT 1', [ACTIVA.cedula]);
    ok(venceEsperando?.status === 401 && usado6.usado_en === null,
      'LC-02: un código que vence mientras se espera el bloqueo no entra (hora real, no la de inicio)');

    // 7c. LC2-01: una carga o sincronización que bloquea la tabla de
    // colaboradores ya no hace esperar a verificar (antes, solo si la cuenta
    // existía). Se retiene LOCK TABLE ... EXCLUSIVE y se mide la respuesta.
    const tabla = new Client({ connectionString: `postgresql://postgres:postgres_e2e@${host}` });
    await tabla.connect();
    await tabla.query('BEGIN');
    await tabla.query('LOCK TABLE colaboradores IN EXCLUSIVE MODE');
    const medir = async (correo) => { const t = Date.now(); await falla(svc.verificar(correo, '123456')); return Date.now() - t; };
    const tExiste = await medir(ACTIVA.correo);
    const tNoExiste = await medir('nadie.e2e@tipti.market');
    await tabla.query('ROLLBACK');
    await tabla.end();
    ok(tExiste < 2000 && tNoExiste < 2000,
      'LC2-01: con la tabla de colaboradores bloqueada, verificar no espera ni para una cuenta que existe',
      `existe ${tExiste} ms, no existe ${tNoExiste} ms`);

    // 8. Sin enumeración en el servicio: cuenta inactiva o inexistente, nada se genera ni se audita.
    const antes = enviados.length;
    const { rows: [{ n: bitAntes }] } = await su.query('SELECT count(*)::int AS n FROM bitacora');
    await pedir(INACTIVA.correo);
    await pedir('nadie.e2e@tipti.market');
    const { rows: [{ n: bitDespues }] } = await su.query('SELECT count(*)::int AS n FROM bitacora');
    const { rows: [{ n: codInactiva }] } = await su.query(
      'SELECT count(*)::int AS n FROM codigos_acceso WHERE cedula = $1', [INACTIVA.cedula]);
    ok(enviados.length === antes && bitDespues === bitAntes && codInactiva === 0,
      'cuenta inactiva o inexistente: ni código, ni correo, ni evento en la bitácora');

    // 9. La bitácora nunca lleva el código.
    const { rows: eventos } = await su.query(
      `SELECT accion, detalle::text AS d FROM bitacora WHERE usuario = $1 AND accion LIKE ANY ('{codigo_acceso%,login_correo%}')`,
      [ACTIVA.correo]);
    const codigos = [c1, c2, c3, c4, c5];
    ok(eventos.length > 0 && eventos.every((e) => !codigos.some((c) => e.d.includes(c))),
      `bitácora: ${eventos.length} eventos de código y login, ninguno con el código`);

    // 10. analytics_ro no lee la tabla.
    const analitica = new Client({ connectionString: `postgresql://analytics_ro:analytics_ro_dev@${host}` });
    await analitica.connect();
    let denegado = null;
    try { await analitica.query('SELECT 1 FROM codigos_acceso LIMIT 1'); } catch (e) { denegado = e.code; }
    await analitica.end();
    ok(denegado === '42501', 'analytics_ro no puede leer codigos_acceso (42501)', String(denegado));

    // 11. Por HTTP, contra el backend de la pila: misma respuesta exista o no la cuenta.
    const r1 = await api('/auth/correo/solicitar', { method: 'POST', body: { correo: 'admin.do@tipti.market' } });
    const r2 = await api('/auth/correo/solicitar', { method: 'POST', body: { correo: 'no.existe.e2e@tipti.market' } });
    const r3 = await api('/auth/correo/solicitar', { method: 'POST', body: { correo: INACTIVA.correo } });
    ok(r1.status === 202 && r2.status === 202 && r3.status === 202
       && JSON.stringify(r1.data) === JSON.stringify(r2.data) && JSON.stringify(r2.data) === JSON.stringify(r3.data),
    'HTTP: solicitar responde 202 e idéntico para una cuenta activa, una inexistente y una inactiva',
    `${r1.status}/${r2.status}/${r3.status}`);
    const v = await api('/auth/correo/verificar', { method: 'POST', body: { correo: 'no.existe.e2e@tipti.market', codigo: '123456' } });
    ok(v.status === 401, 'HTTP: verificar sin cuenta da el mismo 401', String(v.status));
  } finally {
    await pool.end();
    await su.end();
  }
}
