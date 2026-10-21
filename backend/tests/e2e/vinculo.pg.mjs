// ============================================================================
// H4 (revisión 2026-10-21) — atomicidad del vínculo Google contra PostgreSQL
// REAL, sobre la base desechable de la prueba e2e.
//
// Ejecuta el código real del login (auth.service::autorizarGoogle, con su
// repositorio y su transacción) contra las tablas reales, con sus triggers,
// su UNIQUE y su bitácora append-only. La verificación del token de Google no
// es lo que se prueba aquí (la cubren otras pruebas): se le entrega un payload
// ya verificado.
//
//   A. Fallo inyectado en el INSERT de bitácora (un CHECK temporal, puesto con
//      la conexión de superusuario) -> el login falla y google_sub sigue NULL.
//      Sin el fallo, el reintento -> vínculo + EXACTAMENTE un evento.
//   B. Tres logins SIMULTÁNEOS con el mismo sub (conexiones distintas del
//      pool) -> los tres entran y hay UN solo evento de vinculación.
//   C. Dos logins simultáneos con subs DISTINTOS -> entra uno, el otro 403;
//      un evento de vinculación y uno de discrepancia.
//
// Salvaguarda: se niega a ejecutar nada si la base no es la desechable.
// ============================================================================
import { createRequire } from 'node:module';

const requerir = createRequire(import.meta.url);
const { Pool, Client } = requerir('pg');

const BASE_ESPERADA = 'tipti_eval_e2e';

export async function probarVinculoAtomico({ ok, puertoDb, abortar }) {
  const host = `127.0.0.1:${puertoDb}/${BASE_ESPERADA}`;
  const superusuario = new Client({ connectionString: `postgresql://postgres:postgres_e2e@${host}` });
  await superusuario.connect();
  const pool = new Pool({ connectionString: `postgresql://app_rw:app_rw_dev@${host}`, max: 6 });
  try {
    const { rows: [base] } = await superusuario.query('SELECT current_database() AS base');
    if (base.base !== BASE_ESPERADA) abortar(`la base de H4 es '${base.base}', no '${BASE_ESPERADA}'`);

    // El código real usa config/db.js: se le dan conexiones a la base
    // desechable, como app_rw (los mismos privilegios que el backend).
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
    const auth = requerir('../../src/services/auth.service.js');

    const { rows: cuentas } = await pool.query(
      `SELECT cedula, correo FROM colaboradores
        WHERE rol = 'evaluador' AND activo_app AND google_sub IS NULL
          AND correo LIKE '%@tipti.market'
        ORDER BY cedula LIMIT 3`);
    if (cuentas.length < 3) abortar('la base e2e no tiene 3 evaluadores sin vincular para H4');
    const [A, B, C] = cuentas;

    const payload = (cuenta, sub) => ({
      iss: 'https://accounts.google.com', aud: 'e2e', exp: Math.floor(Date.now() / 1000) + 600,
      email: cuenta.correo, email_verified: true, hd: 'tipti.market', sub });
    const subDe = async (cedula) => (await pool.query(
      'SELECT google_sub FROM colaboradores WHERE cedula = $1', [cedula])).rows[0].google_sub;
    const eventos = async (accion, cedula) => (await pool.query(
      `SELECT count(*)::int AS n FROM bitacora WHERE accion = $1 AND detalle->>'cedula' = $2`,
      [accion, cedula])).rows[0].n;

    // --- A. Fallo de auditoría -> sin vínculo; reintento -> vínculo + 1 evento
    console.log('\n=== H4 · vínculo Google atómico (PostgreSQL real) ===');
    await superusuario.query(
      `ALTER TABLE bitacora ADD CONSTRAINT e2e_h4_falla_auditoria
         CHECK (accion <> 'vincular_google') NOT VALID`);
    let primerError;
    try {
      primerError = await auth.autorizarGoogle(payload(A, 'sub-e2e-A')).then(() => null, (e) => e);
    } finally {
      await superusuario.query('ALTER TABLE bitacora DROP CONSTRAINT e2e_h4_falla_auditoria');
    }
    ok(primerError?.code === '23514',
      'falla el INSERT de auditoría -> el login falla sin emitir sesión', `recibió ${primerError?.code ?? 'sesión'}`);
    ok(await subDe(A.cedula) === null, '... y google_sub sigue NULL (el vínculo se revirtió)');
    ok(await eventos('vincular_google', A.cedula) === 0, '... y no quedó ningún evento');

    const reintento = await auth.autorizarGoogle(payload(A, 'sub-e2e-A')).catch((e) => e);
    ok(typeof reintento?.token === 'string', 'reintento sin el fallo -> sesión emitida');
    ok(await subDe(A.cedula) === 'sub-e2e-A', '... con el vínculo fijado');
    ok(await eventos('vincular_google', A.cedula) === 1, '... y EXACTAMENTE un evento vincular_google');

    // --- B. Tres logins simultáneos con el MISMO sub -> un solo evento --------
    const mismos = await Promise.allSettled([1, 2, 3].map(() => auth.autorizarGoogle(payload(B, 'sub-e2e-B'))));
    ok(mismos.every((r) => r.status === 'fulfilled' && r.value.token),
      '3 logins simultáneos con el mismo sub -> los 3 entran',
      mismos.map((r) => r.status).join(','));
    ok(await subDe(B.cedula) === 'sub-e2e-B', '... vinculados a ese sub');
    ok(await eventos('vincular_google', B.cedula) === 1, '... con UN solo evento de vinculación');

    // --- C. Dos logins simultáneos con subs DISTINTOS -> entra uno ------------
    const distintos = await Promise.allSettled(
      ['sub-e2e-C1', 'sub-e2e-C2'].map((s) => auth.autorizarGoogle(payload(C, s))));
    const ganadores = distintos.filter((r) => r.status === 'fulfilled');
    const perdedores = distintos.filter((r) => r.status === 'rejected');
    ok(ganadores.length === 1 && perdedores.length === 1 && perdedores[0].reason?.status === 403,
      '2 logins simultáneos con subs distintos -> uno entra, el otro 403',
      distintos.map((r) => r.status === 'fulfilled' ? 'ok' : r.reason?.status).join(','));
    const vinculadoC = await subDe(C.cedula);
    ok(['sub-e2e-C1', 'sub-e2e-C2'].includes(vinculadoC), '... la cuenta queda vinculada al ganador');
    ok(await eventos('vincular_google', C.cedula) === 1
       && await eventos('login_google_sub_discrepante', C.cedula) === 1,
      '... un evento de vinculación y uno de discrepancia');
  } finally {
    await pool.end();
    await superusuario.end();
  }
}
