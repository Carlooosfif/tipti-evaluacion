// ============================================================================
// H1/H2 (revisión 2026-10-21) — revocación de sesiones contra PostgreSQL REAL
// y el backend REAL de la pila desechable.
//
//   A. La secuencia del informe por HTTP, con UN mismo JWT, sobre una cuenta
//      creada solo para esto: activa → desactivada → reactivada → desvinculada
//      → otro sub → rol quitado → rol restaurado → rol cambiado → correo
//      cambiado. Debe quedar rechazado desde la primera acción sensible y no
//      revivir nunca. En cada estado válido, un login NUEVO sí entra (el
//      rechazo no es trivial). Lo que la API no permite hacer (fijar un sub,
//      dejar el rol en NULL) se hace con SQL de superusuario: así se prueba
//      además que el trigger cubre los cambios hechos fuera del backend.
//   B. Atomicidad del incremento con el cambio, en la base:
//      - otra conexión nunca ve el cambio sin el incremento (ni al revés), y
//        un ROLLBACK deshace los dos;
//      - con el servicio real de desvinculación y un fallo inyectado en su
//        bitácora: ni se desvincula ni se incrementa;
//      - app_rw no puede bajar ni fijar la generación;
//      - borrar y recrear la misma cédula no reutiliza una generación.
//
// Salvaguarda: se niega a ejecutar nada si la base no es la desechable.
// ============================================================================
import { createRequire } from 'node:module';

const requerir = createRequire(import.meta.url);
const { Pool, Client } = requerir('pg');

const BASE_ESPERADA = 'tipti_eval_e2e';
// GET de una evaluación inexistente: 404 si la sesión pasa la autenticación,
// 401 si está revocada. Lo permiten lectura y evaluador.
const SONDA = '/evaluaciones/999999';

export async function probarRevocacion({ ok, api, abortar, puertoDb, T }) {
  const host = `127.0.0.1:${puertoDb}/${BASE_ESPERADA}`;
  const su = new Client({ connectionString: `postgresql://postgres:postgres_e2e@${host}` });
  await su.connect();
  const pool = new Pool({ connectionString: `postgresql://app_rw:app_rw_dev@${host}`, max: 4 });
  const temporales = [];
  try {
    const { rows: [base] } = await su.query('SELECT current_database() AS base');
    if (base.base !== BASE_ESPERADA) abortar(`la base de H1 es '${base.base}', no '${BASE_ESPERADA}'`);

    const gen = async (cedula) => (await su.query(
      'SELECT sesion_generacion FROM colaboradores WHERE cedula = $1', [cedula])).rows[0]?.sesion_generacion;
    const login = async (correo) => {
      const r = await api('/auth/dev-login', { method: 'POST', body: { correo } });
      if (r.status !== 200) abortar(`H1: no se pudo iniciar sesión como ${correo} (${r.status})`);
      return r.data.token;
    };
    const pasa = async (token) => (await api(SONDA, { token })).status !== 401;

    // ======================================================================
    console.log('\n=== H1 · la secuencia del informe, con un mismo JWT (API real) ===');
    const correo1 = 'revoca.e2e@tipti.market';
    const alta = await api('/usuarios', { token: T.administrador, method: 'POST',
      body: { correo: correo1, nombre_completo: 'Revocación E2E', rol: 'lectura' } });
    if (alta.status !== 201) abortar(`H1: no se pudo crear la cuenta de prueba (${alta.status})`);
    const X = alta.data.cedula;
    ok(!('sesion_generacion' in alta.data), 'la cuenta creada no expone sesion_generacion');

    const J0 = await login(correo1);
    const historial = [];   // estado de J0 tras cada paso
    const paso = async (nombre) => {
      const r = await api(SONDA, { token: J0 });
      historial.push(`${nombre}:${r.status === 401 ? 401 : 200}`);
      return r;
    };
    const g0 = await gen(X);

    ok(await pasa(J0), 'activa: el JWT original entra');
    await paso('activa');

    ok((await api(`/usuarios/${X}/estado`, { token: T.administrador, method: 'PATCH',
      body: { activo: false } })).status === 200, 'desactivada por el admin');
    const r1 = await paso('desactivada');
    // S3: el mismo mensaje que un token caducado, y sin detalle de la causa.
    ok(r1.status === 401 && r1.data?.error === 'Tu sesión ya no es válida. Vuelve a iniciar sesión.'
       && r1.data?.detalle == null,
    '... el JWT original -> 401 con el mensaje neutral, sin detalle', JSON.stringify(r1.data));
    const caducado = await api(SONDA, { token: `${J0.slice(0, -2)}xx` });
    ok(caducado.status === 401 && caducado.data?.error === r1.data?.error,
      '... un token con firma inválida recibe exactamente el mismo mensaje');
    const g1 = await gen(X);
    ok(g1 > g0, `... la generación subió (${g0} -> ${g1})`);

    ok((await api(`/usuarios/${X}/estado`, { token: T.administrador, method: 'PATCH',
      body: { activo: true } })).status === 200, 'reactivada');
    await paso('reactivada');
    ok(await gen(X) === g1, '... reactivar NO toca la generación');
    const J1 = await login(correo1);
    ok(await pasa(J1), '... un login nuevo sí entra');

    await su.query("UPDATE colaboradores SET google_sub = 'sub-e2e-rev-1' WHERE cedula = $1", [X]);
    ok(await gen(X) === g1, 'primer vínculo con Google (simulado en SQL): no revoca');
    ok(await pasa(J1), '... y la sesión de ese momento sigue en pie');

    ok((await api(`/identidad/${X}/desvincular-google`, { token: T.superadministrador, method: 'POST',
      body: { motivo: 'Prueba e2e de revocación de sesiones' } })).status === 200, 'desvinculada por el superadmin');
    await paso('desvinculada');
    ok(!(await pasa(J1)), '... la sesión del titular anterior (J1) -> 401');
    const g4 = await gen(X);
    ok(g4 > g1, `... la generación subió (${g1} -> ${g4})`);

    await su.query("UPDATE colaboradores SET google_sub = 'sub-e2e-rev-2' WHERE cedula = $1", [X]);
    await paso('otro sub');
    ok(!(await pasa(J1)), 'otra cuenta de Google vinculada: J1 sigue en 401');
    const J2 = await login(correo1);
    ok(await pasa(J2), '... un login nuevo sí entra');

    await su.query('UPDATE colaboradores SET rol = NULL WHERE cedula = $1', [X]);
    await paso('rol quitado');
    const g6 = await gen(X);
    ok(g6 > g4, `rol quitado (SQL): la generación subió (${g4} -> ${g6})`);
    await su.query("UPDATE colaboradores SET rol = 'lectura' WHERE cedula = $1", [X]);
    await paso('rol restaurado');
    const g7 = await gen(X);
    ok(g7 > g6, `rol restaurado (SQL): la generación vuelve a subir, no baja (${g6} -> ${g7})`);
    // Estos dos cambios no pasaron por el backend: su caché no se invalidó y
    // puede guardar la generación de J2. El login nuevo trae una MÁS NUEVA, que
    // salió de la base: el backend relee en vez de rechazarla.
    const J3 = await login(correo1);
    ok(await pasa(J3), '... un login nuevo entra aunque la caché del backend estuviera atrasada');
    ok(!(await pasa(J2)), '... y tras esa relectura, J2 (anterior a los cambios en SQL) -> 401');

    ok((await api(`/usuarios/${X}`, { token: T.administrador, method: 'PUT',
      body: { rol: 'evaluador' } })).status === 200, 'rol cambiado por el admin (lectura -> evaluador)');
    await paso('rol cambiado');
    ok(!(await pasa(J3)), '... la sesión con el rol anterior (J3) -> 401');
    const J4 = await login(correo1);
    ok(await pasa(J4), '... un login nuevo sí entra');

    const g8 = await gen(X);
    ok((await api(`/usuarios/${X}`, { token: T.administrador, method: 'PUT',
      body: { cargo: 'Analista' } })).status === 200, 'cambio de cargo (no decide acceso)');
    ok(await gen(X) === g8 && await pasa(J4), '... no revoca: misma generación y J4 sigue en pie');

    const correo2 = 'revoca2.e2e@tipti.market';
    ok((await api(`/usuarios/${X}`, { token: T.administrador, method: 'PUT',
      body: { correo: correo2 } })).status === 200, 'correo cambiado por el admin');
    await paso('correo cambiado');
    ok(!(await pasa(J4)), '... la sesión anterior (J4) -> 401');
    ok(await pasa(await login(correo2)), '... un login con el correo nuevo sí entra');

    ok(historial.join(' ') === ['activa:200', 'desactivada:401', 'reactivada:401', 'desvinculada:401',
      'otro sub:401', 'rol quitado:401', 'rol restaurado:401', 'rol cambiado:401', 'correo cambiado:401'].join(' '),
    'el JWT original: rechazado desde la primera acción sensible y nunca revive', historial.join(' '));

    // ======================================================================
    console.log('\n=== H1 · el incremento es atómico con el cambio (PostgreSQL real) ===');
    // Una cuenta propia para esta parte, creada por la API como todas.
    const alta2 = await api('/usuarios', { token: T.administrador, method: 'POST',
      body: { correo: 'atomica.e2e@tipti.market', nombre_completo: 'Atómica E2E', rol: 'lectura' } });
    if (alta2.status !== 201) abortar(`H1: no se pudo crear la segunda cuenta (${alta2.status})`);
    const Y = alta2.data.cedula;
    const leer = async (c, cedula) => (await c.query(
      'SELECT activo_app, sesion_generacion FROM colaboradores WHERE cedula = $1', [cedula])).rows[0];

    // --- a. Visibilidad y ROLLBACK -------------------------------------------
    const antes = await leer(su, Y);
    const c1 = await pool.connect();
    try {
      await c1.query('BEGIN');
      await c1.query('UPDATE colaboradores SET activo_app = FALSE WHERE cedula = $1', [Y]);
      const dentro = await leer(c1, Y);
      const fuera = await leer(su, Y);
      ok(!dentro.activo_app && dentro.sesion_generacion > antes.sesion_generacion,
        'dentro de la transacción (app_rw): baja e incremento juntos');
      ok(fuera.activo_app && fuera.sesion_generacion === antes.sesion_generacion,
        '... otra conexión no ve ninguno de los dos antes del COMMIT');
      await c1.query('ROLLBACK');
    } finally {
      c1.release();
    }
    const tras = await leer(su, Y);
    ok(tras.activo_app && tras.sesion_generacion === antes.sesion_generacion,
      '... ROLLBACK: ni baja ni incremento');

    // --- b. Servicio real con fallo inyectado en su bitácora -----------------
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
    const identidad = requerir('../../src/services/identidad.service.js');
    const SUPER = { correo: 'superadmin@tipti.market', rol: 'superadministrador', cedula: 'M000000000' };

    await su.query("UPDATE colaboradores SET google_sub = 'sub-e2e-atomica' WHERE cedula = $1", [Y]);
    const gV = await gen(Y);
    await su.query(`ALTER TABLE bitacora ADD CONSTRAINT e2e_h1_falla_auditoria
                      CHECK (accion <> 'desvincular_google') NOT VALID`);
    let error;
    try {
      error = await identidad.desvincular(Y, 'Fallo inyectado en la auditoría', SUPER).then(() => null, (e) => e);
    } finally {
      await su.query('ALTER TABLE bitacora DROP CONSTRAINT e2e_h1_falla_auditoria');
    }
    const sub = async () => (await su.query('SELECT google_sub FROM colaboradores WHERE cedula = $1', [Y]))
      .rows[0].google_sub;
    ok(error?.code === '23514', 'desvincular con la auditoría fallando -> error', `recibió ${error?.code ?? 'éxito'}`);
    ok(await sub() === 'sub-e2e-atomica' && await gen(Y) === gV,
      '... ni se desvinculó ni subió la generación');
    await identidad.desvincular(Y, 'Reintento sin el fallo inyectado', SUPER);
    ok(await sub() === null && await gen(Y) > gV, '... el reintento desvincula Y sube la generación');

    // --- c. app_rw no puede tocar la generación ------------------------------
    const gY = await gen(Y);
    await pool.query('UPDATE colaboradores SET sesion_generacion = 0 WHERE cedula = $1', [Y]);
    await pool.query('UPDATE colaboradores SET sesion_generacion = sesion_generacion + 1000 WHERE cedula = $1', [Y]);
    ok(await gen(Y) === gY, 'un UPDATE de app_rw no baja ni fija la generación');

    // --- d. Borrar y recrear la misma cédula no reutiliza la generación -------
    const Z = 'E2EREV0001';
    temporales.push(Z);
    const insertar = () => su.query(
      `INSERT INTO colaboradores (cedula, nombre_completo, correo, rol, origen, sesion_generacion)
       VALUES ($1, 'Recreada E2E', 'recreada.e2e@tipti.market', 'lectura', 'manual', 1)`, [Z]);
    await insertar();
    const gZ1 = await gen(Z);
    ok(gZ1 > 1, `un INSERT ignora la generación que se le dé (pidió 1, recibió ${gZ1})`);
    await su.query('DELETE FROM colaboradores WHERE cedula = $1', [Z]);
    await insertar();
    const gZ2 = await gen(Z);
    ok(gZ2 > gZ1, `borrar y recrear la misma cédula da una generación nueva (${gZ1} -> ${gZ2})`);

    // ======================================================================
    await probarS1({ ok, su, pool, gen, temporales });
  } finally {
    for (const c of temporales) await su.query('DELETE FROM colaboradores WHERE cedula = $1', [c]).catch(() => {});
    await pool.end();
    await su.end();
  }
}

// ============================================================================
// S1 (revisión 2026-10-28) — app_rw creaba pg_temp.seq_sesion_generacion, le
// hacía setval a una generación vieja y el trigger, que nombraba la secuencia
// sin esquema, la usaba: el JWT revocado revivía (200 → 401 → 200).
//
// Dos barreras independientes, y se prueba cada una por separado:
//   1. app_rw no tiene TEMPORARY: crear la secuencia temporal falla (42501).
//   2. Aunque lo tuviera (se le concede un momento, con superusuario), la
//      función nombra public.seq_sesion_generacion: la secuencia temporal no
//      se usa, la generación no retrocede y el JWT original sigue rechazado.
// El JWT se comprueba con requireAuth y sesion.service REALES, en este
// proceso, leyendo la fila real (como en la revisión), e invalidando después
// de cada cambio: así lo decisivo es la generación persistida, no la caché.
// ============================================================================
async function probarS1({ ok, su, pool, gen, temporales }) {
  console.log('\n=== S1 · secuencia temporal de app_rw (PostgreSQL real) ===');
  const BASE = (await su.query('SELECT current_database() AS b')).rows[0].b;

  // --- Catálogo -------------------------------------------------------------
  const { rows: [fn] } = await su.query(
    `SELECT proconfig, prosrc FROM pg_catalog.pg_proc
      WHERE oid = 'public.fn_revocar_sesiones()'::regprocedure`);
  const sp = (fn.proconfig || []).find((c) => c.startsWith('search_path='));
  const esquemas = sp ? sp.slice('search_path='.length).split(',').map((s) => s.trim()) : [];
  ok(esquemas.length > 0 && esquemas[esquemas.length - 1] === 'pg_temp' && esquemas[0] === 'pg_catalog',
    `la función fija search_path con pg_catalog primero y pg_temp al final (${sp})`);
  ok((fn.prosrc.match(/pg_catalog\.nextval\('public\.seq_sesion_generacion'::regclass\)/g) || []).length === 2
     && !/nextval\('seq_sesion_generacion'/.test(fn.prosrc),
  '... y nombra la secuencia con esquema en las dos ramas');
  // El DEFAULT guarda la secuencia por OID: se comprueba por la dependencia
  // registrada, no por cómo se imprime (que depende del search_path).
  const { rows: [def] } = await su.query(
    `SELECT pg_catalog.pg_get_expr(d.adbin, d.adrelid, true) AS expr,
            EXISTS (SELECT 1 FROM pg_catalog.pg_depend dep
                     WHERE dep.classid = 'pg_catalog.pg_attrdef'::regclass AND dep.objid = d.oid
                       AND dep.refobjid = 'public.seq_sesion_generacion'::regclass) AS publica
       FROM pg_catalog.pg_attrdef d
       JOIN pg_catalog.pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
      WHERE d.adrelid = 'public.colaboradores'::regclass AND a.attname = 'sesion_generacion'`);
  ok(def?.publica === true, `el DEFAULT de la columna depende de la secuencia pública (${def?.expr})`);
  for (const rol of ['app_rw', 'analytics_ro']) {
    const { rows: [p] } = await su.query(
      'SELECT has_database_privilege($1, current_database(), \'TEMPORARY\') AS t', [rol]);
    ok(p.t === false, `${rol} no tiene TEMPORARY sobre la base`);
  }

  // --- Middleware real, leyendo la fila real -------------------------------
  const requerirLocal = createRequire(import.meta.url);
  const db = requerirLocal('../../src/config/db.js');
  db.query = (texto, params) => pool.query(texto, params);
  const jwt = requerirLocal('jsonwebtoken');
  const { JWT_SECRET } = requerirLocal('../../src/config/env.js');
  const sesion = requerirLocal('../../src/services/sesion.service.js');
  const { requireAuth } = requerirLocal('../../src/middleware/auth.js');
  const autoriza = async (cedula, token) => {
    sesion.invalidar(cedula);   // tras cada cambio confirmado, como un productor
    let error = null;
    await requireAuth({ headers: { authorization: `Bearer ${token}` } }, {}, (e) => { error = e || null; });
    return error ? error.status : 200;
  };

  // --- Barrera 1: sin TEMPORARY no hay secuencia temporal --------------------
  const c1 = await pool.connect();
  try {
    const e = await c1.query('CREATE TEMP SEQUENCE seq_sesion_generacion AS integer').then(() => null, (x) => x);
    ok(e?.code === '42501', 'app_rw: CREATE TEMP SEQUENCE -> 42501 (sin permiso)', `recibió ${e?.code ?? 'éxito'}`);
  } finally {
    c1.release(true);   // no devolver al pool una conexión con estado temporal
  }

  // --- Barrera 2: con TEMPORARY concedido, la secuencia temporal no se usa ---
  // La secuencia SQL exacta del informe, en UNA conexión app_rw nueva.
  const ced = 'REVTEST';
  temporales.push(ced, 'REVTEST2');
  await su.query(`GRANT TEMPORARY ON DATABASE "${BASE}" TO app_rw`);
  const c2 = await pool.connect();
  try {
    const { rows: [ins] } = await c2.query(
      `INSERT INTO public.colaboradores (cedula, nombre_completo, correo, rol)
       VALUES ($1, 'Prueba', 'revtest@example.test', 'lectura')
       RETURNING sesion_generacion AS gen_original`, [ced]);
    const genOriginal = ins.gen_original;
    const J = jwt.sign({ cedula: ced, rol: 'lectura', gen: genOriginal }, JWT_SECRET, { expiresIn: '10m' });
    const resultados = [await autoriza(ced, J)];

    await c2.query(`UPDATE public.colaboradores SET rol = 'evaluador' WHERE cedula = $1`, [ced]);
    const genRevocada = await gen(ced);
    resultados.push(await autoriza(ced, J));

    const creada = await c2.query('CREATE TEMP SEQUENCE seq_sesion_generacion AS integer').then(() => true, () => false);
    ok(creada, '(con TEMPORARY concedido para la prueba) app_rw crea pg_temp.seq_sesion_generacion');
    await c2.query(`SELECT setval('pg_temp.seq_sesion_generacion', $1, false)`, [genOriginal]);
    await c2.query(`UPDATE public.colaboradores SET rol = 'lectura' WHERE cedula = $1`, [ced]);
    const genTras = await gen(ced);
    resultados.push(await autoriza(ced, J));

    // La rama INSERT del trigger, con la secuencia temporal todavía presente.
    const { rows: [ins2] } = await c2.query(
      `INSERT INTO public.colaboradores (cedula, nombre_completo, correo, rol)
       VALUES ('REVTEST2', 'Prueba 2', 'revtest2@example.test', 'lectura')
       RETURNING sesion_generacion AS g`);
    const temporal = (await c2.query('SELECT last_value, is_called FROM pg_temp.seq_sesion_generacion')).rows[0];

    ok(genTras > genRevocada && genTras > genOriginal,
      `la generación no retrocede (${genOriginal} -> ${genRevocada} -> ${genTras})`);
    // Mayor que TODAS las vistas: con la secuencia temporal, saldría
    // genOriginal + 1, que ya existía.
    ok(ins2.g > Math.max(genOriginal, genRevocada, genTras),
      `un INSERT tampoco usa la secuencia temporal (${ins2.g})`);
    ok(temporal.is_called === false && Number(temporal.last_value) === genOriginal,
      '... que el trigger nunca llegó a consumir');
    ok(resultados.join(',') === '200,401,401',
      'el JWT original: 200 -> 401 -> sigue en 401 (la revisión obtuvo 200 -> 401 -> 200)', resultados.join(','));
  } finally {
    c2.release(true);
    await su.query(`REVOKE TEMPORARY ON DATABASE "${BASE}" FROM app_rw`);
  }
  const { rows: [p] } = await su.query(
    'SELECT has_database_privilege(\'app_rw\', current_database(), \'TEMPORARY\') AS t');
  ok(p.t === false, '... y app_rw vuelve a quedar sin TEMPORARY');
}
