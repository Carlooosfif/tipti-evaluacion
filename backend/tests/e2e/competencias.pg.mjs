// ============================================================================
// Bug «al agregar una competencia, no se guarda» (bitácora 2026-10-29) —
// contra PostgreSQL REAL y el backend real de la pila desechable.
//
//   A. La base: índice único por nombre (sin mayúsculas ni espacios) y CHECK
//      de no vacío en nombres e ítems, como app_rw.
//   B. La API: 400 con índice y campo para vacío, duplicado y nombre largo;
//      el caso válido se guarda recortado y se relee igual.
//   C. Reactivar el período activo después de cambiar el catálogo NO copia
//      el catálogo nuevo a las evaluaciones en curso (snapshot).
//   D. La migración: idempotente sobre esta base; con duplicados o vacíos,
//      FALLA con un mensaje que dice cuáles y no cambia nada.
// ============================================================================
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const requerir = createRequire(import.meta.url);
const { Pool, Client } = requerir('pg');
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const MIGRACION = path.resolve(AQUI, '..', '..', '..', 'db', 'migraciones', '2026-10-29-catalogo-competencias.sql');
const BASE_ESPERADA = 'tipti_eval_e2e';
const COD = 'ED-7A8';

export async function probarCompetencias({ ok, api, abortar, puertoDb, T }) {
  const host = `127.0.0.1:${puertoDb}/${BASE_ESPERADA}`;
  const su = new Client({ connectionString: `postgresql://postgres:postgres_e2e@${host}` });
  await su.connect();
  const pool = new Pool({ connectionString: `postgresql://app_rw:app_rw_dev@${host}`, max: 2 });
  const leer = async () => (await api(`/formatos/${COD}/competencias`, { token: T.administrador })).data;
  const poner = (competencias) => api(`/formatos/${COD}/competencias`,
    { token: T.administrador, method: 'PUT', body: { competencias } });
  let original = null;
  try {
    const { rows: [base] } = await su.query('SELECT current_database() AS base');
    if (base.base !== BASE_ESPERADA) abortar(`la base de competencias es '${base.base}', no '${BASE_ESPERADA}'`);
    original = await leer();
    if (!Array.isArray(original) || !original.length) abortar(`competencias: ${COD} no tiene catálogo`);
    const { rows: [{ id: formatoId }] } = await su.query('SELECT id FROM formatos WHERE codigo = $1', [COD]);

    // --- A. La base -----------------------------------------------------------
    console.log('\n=== Competencias · restricciones de la base (PostgreSQL real) ===');
    const viola = async (sql, params) => (await pool.query(sql, params).then(() => null, (e) => e))?.code;
    ok(await viola(`INSERT INTO catalogo_competencias (formato_id, orden, competencia) VALUES ($1, 990, $2)`,
      [formatoId, `  ${original[0].competencia.toUpperCase()} `]) === '23505',
    'un nombre repetido con otras mayúsculas y espacios -> 23505 (índice único)');
    ok(await viola(`INSERT INTO catalogo_competencias (formato_id, orden, competencia) VALUES ($1, 991, '   ')`,
      [formatoId]) === '23514', 'un nombre de solo espacios -> 23514');
    const { rows: [unaCompetencia] } = await su.query(
      'SELECT id FROM catalogo_competencias WHERE formato_id = $1 ORDER BY orden LIMIT 1', [formatoId]);
    ok(await viola(`INSERT INTO catalogo_competencia_items (competencia_id, orden, descripcion) VALUES ($1, 990, ' ')`,
      [unaCompetencia.id]) === '23514', 'un ítem de solo espacios -> 23514');
    // C1 (revisión 2026-10-28-competencias): los demás blancos, no solo el
    // espacio ordinario que quitaba btrim() a secas.
    for (const [nombre, valor] of [['tabuladores', '\t\t'], ['NBSP', ' '], ['saltos de línea', '\r\n'],
      ['espacio ideográfico', '　']]) {
      ok(await viola(`INSERT INTO catalogo_competencias (formato_id, orden, competencia) VALUES ($1, 992, $2)`,
        [formatoId, valor]) === '23514', `un nombre hecho solo de ${nombre} -> 23514`);
      ok(await viola(`INSERT INTO catalogo_competencia_items (competencia_id, orden, descripcion) VALUES ($1, 991, $2)`,
        [unaCompetencia.id, valor]) === '23514', `un ítem hecho solo de ${nombre} -> 23514`);
    }
    for (const [nombre, valor] of [['tabuladores', `\t${original[0].competencia}\t`],
      ['NBSP', ` ${original[0].competencia.toLowerCase()} `]]) {
      ok(await viola(`INSERT INTO catalogo_competencias (formato_id, orden, competencia) VALUES ($1, 993, $2)`,
        [formatoId, valor]) === '23505', `un duplicado rodeado de ${nombre} -> 23505`);
    }

    // --- B. La API --------------------------------------------------------------
    console.log('\n=== Competencias · la API (backend real) ===');
    const casos = [
      ['competencia agregada y dejada en blanco', [...original, { competencia: '', items: [''] }],
        { motivo: 'nombre_vacio', indice: original.length, campo: 'competencia' }],
      ['nombre repetido con otras mayúsculas', [...original, { competencia: ` ${original[0].competencia.toLowerCase()}`, items: ['x'] }],
        { motivo: 'nombre_duplicado', indice: original.length, campo: 'competencia', duplicado_de: 0 }],
      ['nombre de 81 caracteres', [...original, { competencia: 'N'.repeat(81), items: ['x'] }],
        { motivo: 'nombre_largo', indice: original.length, campo: 'competencia', maximo: 80 }],
      ['ítem vacío', [...original, { competencia: 'Nueva E2E', items: ['ok', ''] }],
        { motivo: 'item_vacio', indice: original.length, campo: 'items', item: 1 }],
      ['catálogo vacío', [], { motivo: 'vacio_lista', campo: 'competencias' }],
      ['nombre de solo NBSP (C1)', [...original, { competencia: '  ', items: ['x'] }],
        { motivo: 'nombre_vacio', indice: original.length, campo: 'competencia' }],
      ['carácter NUL en un ítem (C3)', [...original, { competencia: 'Nueva E2E', items: ['A\u0000B'] }],
        { motivo: 'caracter_invalido', indice: original.length, campo: 'items', item: 0 }],
    ];
    for (const [nombre, lista, detalle] of casos) {
      const r = await poner(lista);
      ok(r.status === 400 && JSON.stringify(r.data?.detalle) === JSON.stringify(detalle),
        `${nombre} -> 400 con ${JSON.stringify(detalle)}`, `${r.status} ${JSON.stringify(r.data)}`);
    }
    ok(JSON.stringify(await leer()) === JSON.stringify(original), '... y ninguno cambió el catálogo (todo o nada)');
    const r = await poner([...original, { competencia: '  Competencia E2E  ', items: ['  Ítem E2E  '] }]);
    const tras = await leer();
    ok(r.status === 200 && tras.length === original.length + 1
       && JSON.stringify(tras[tras.length - 1]) === JSON.stringify({ competencia: 'Competencia E2E', items: ['Ítem E2E'] }),
    'una competencia nueva válida se guarda, recortada, y se relee igual');

    // --- C. Reactivar no toca evaluaciones en curso ------------------------------
    console.log('\n=== Competencias · reactivar el período no altera evaluaciones en curso ===');
    const { rows: [activo] } = await su.query(`SELECT id FROM config_periodo WHERE estado = 'activo'`);
    const detalle = async () => (await su.query(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE d.competencia = 'Competencia E2E')::int AS nuevas
         FROM detalle_competencias d JOIN evaluaciones e ON e.id = d.evaluacion_id
        WHERE e.periodo_id = $1`, [activo.id])).rows[0];
    const { rows: [usan] } = await su.query(
      `SELECT count(*)::int AS n FROM evaluaciones WHERE periodo_id = $1 AND usa_competencias AND formato_codigo = $2`,
      [activo.id, COD]);
    const antes = await detalle();
    const re = await api(`/periodos/${activo.id}/activar`, { token: T.administrador, method: 'POST' });
    const despues = await detalle();
    ok(re.status === 200 && despues.n === antes.n && despues.nuevas === 0,
      `reactivar tras añadir una competencia: ${antes.n} filas de detalle antes y ${despues.n} después, ` +
      `ninguna de la competencia nueva (${usan.n} evaluaciones de ${COD} con competencias en el período)`,
      `${re.status} ${JSON.stringify(antes)} -> ${JSON.stringify(despues)}`);

    // --- D. La migración --------------------------------------------------------
    console.log('\n=== Competencias · migración 2026-10-29 (PostgreSQL real) ===');
    const sql = fs.readFileSync(MIGRACION, 'utf8');
    const restricciones = async () => (await su.query(
      `SELECT (SELECT count(*) FROM pg_constraint WHERE conname IN
                 ('catalogo_competencias_nombre_no_vacio','catalogo_competencia_items_no_vacio'))::int AS checks,
              (SELECT count(*) FROM pg_indexes WHERE indexname = 'ux_catalogo_competencias_nombre')::int AS indices`)).rows[0];
    await su.query(sql);
    const ya = await restricciones();
    ok(ya.checks === 2 && ya.indices === 1, 'aplicada sobre esta base: no cambia nada (índice y CHECK siguen)');

    // Una base que aplicó la PRIMERA versión de la migración (btrim() a
    // secas, revisión 2026-10-28-competencias C1) queda corregida.
    await su.query(`ALTER TABLE catalogo_competencias DROP CONSTRAINT catalogo_competencias_nombre_no_vacio;
      ALTER TABLE catalogo_competencias ADD CONSTRAINT catalogo_competencias_nombre_no_vacio CHECK (btrim(competencia) <> '');
      ALTER TABLE catalogo_competencia_items DROP CONSTRAINT catalogo_competencia_items_no_vacio;
      ALTER TABLE catalogo_competencia_items ADD CONSTRAINT catalogo_competencia_items_no_vacio CHECK (btrim(descripcion) <> '');
      DROP INDEX ux_catalogo_competencias_nombre;
      CREATE UNIQUE INDEX ux_catalogo_competencias_nombre ON catalogo_competencias (formato_id, lower(btrim(competencia)));`);
    const definiciones = async () => (await su.query(
      `SELECT string_agg(pg_get_constraintdef(oid), ' | ' ORDER BY conname) AS checks,
              (SELECT indexdef FROM pg_indexes WHERE indexname = 'ux_catalogo_competencias_nombre') AS indice
         FROM pg_constraint WHERE conname IN
           ('catalogo_competencias_nombre_no_vacio','catalogo_competencia_items_no_vacio')`)).rows[0];
    const viejas = await definiciones();
    await su.query(sql);
    const nuevas = await definiciones();
    ok(/btrim\(/.test(viejas.checks) && !/recortar_blancos/.test(viejas.checks)
       && (nuevas.checks.match(/recortar_blancos/g) || []).length === 2 && /recortar_blancos/.test(nuevas.indice),
    'sobre una base con la versión anterior (btrim a secas), la migración la actualiza', JSON.stringify(nuevas));
    ok(await viola(`INSERT INTO catalogo_competencias (formato_id, orden, competencia) VALUES ($1, 994, E'\\t')`,
      [formatoId]) === '23514', '... y entonces un nombre de tabuladores ya se rechaza');
    await su.query(sql);
    ok(JSON.stringify(await definiciones()) === JSON.stringify(nuevas), '... y reaplicarla deja exactamente lo mismo');

    // Estado ANTIGUO con datos inválidos: sin índice ni CHECK, un duplicado,
    // un nombre vacío y un ítem vacío.
    await su.query('DROP INDEX ux_catalogo_competencias_nombre');
    await su.query('ALTER TABLE catalogo_competencias DROP CONSTRAINT catalogo_competencias_nombre_no_vacio');
    await su.query('ALTER TABLE catalogo_competencia_items DROP CONSTRAINT catalogo_competencia_items_no_vacio');
    const { rows: [dup] } = await su.query(
      `INSERT INTO catalogo_competencias (formato_id, orden, competencia) VALUES ($1, 980, $2) RETURNING id`,
      [formatoId, ` ${original[0].competencia.toUpperCase()}`]);
    const { rows: [vacia] } = await su.query(
      `INSERT INTO catalogo_competencias (formato_id, orden, competencia) VALUES ($1, 981, '  ') RETURNING id`, [formatoId]);
    // C1: los que btrim() a secas no veía.
    const { rows: [tabulada] } = await su.query(
      `INSERT INTO catalogo_competencias (formato_id, orden, competencia) VALUES ($1, 982, E'\\t\\t') RETURNING id`, [formatoId]);
    const { rows: [dupNbsp] } = await su.query(
      `INSERT INTO catalogo_competencias (formato_id, orden, competencia) VALUES ($1, 983, $2) RETURNING id`,
      [formatoId, ` ${original[1].competencia.toLowerCase()}`]);
    // Releída: el PUT de la sección B reemplazó el catálogo (ids nuevos).
    const { rows: [conItem] } = await su.query(
      'SELECT id FROM catalogo_competencias WHERE formato_id = $1 ORDER BY orden LIMIT 1', [formatoId]);
    await su.query(`INSERT INTO catalogo_competencia_items (competencia_id, orden, descripcion) VALUES ($1, 980, '')`,
      [conItem.id]);
    const error = await su.query(sql).then(() => null, (e) => e);
    await su.query('ROLLBACK').catch(() => {});
    const msj = error?.message || '';
    const repetidas = (msj.match(/competencia repetida/g) || []).length;
    const sinNombre = (msj.match(/sin nombre/g) || []).length;
    ok(error && repetidas === 2 && sinNombre === 2 && /vacío/.test(msj)
       && msj.includes(COD) && /No se ha cambiado nada/.test(msj),
    'con duplicados y vacíos (también de tabuladores y NBSP), la migración FALLA y dice cuáles',
    `${repetidas} repetidas, ${sinNombre} sin nombre: ${msj.slice(0, 300)}`);
    const tras2 = await restricciones();
    const insertadas = [dup.id, vacia.id, tabulada.id, dupNbsp.id];
    const { rows: [quedan] } = await su.query(
      'SELECT count(*)::int AS n FROM catalogo_competencias WHERE id = ANY($1)', [insertadas]);
    ok(tras2.checks === 0 && tras2.indices === 0 && quedan.n === 4, '... y no borró ni cambió nada');
    // Corregidos los datos (como haría el administrador), se aplica.
    await su.query('DELETE FROM catalogo_competencia_items WHERE competencia_id = $1 AND orden = 980', [conItem.id]);
    await su.query('DELETE FROM catalogo_competencias WHERE id = ANY($1)', [insertadas]);
    await su.query(sql);
    const fin = await restricciones();
    ok(fin.checks === 2 && fin.indices === 1, 'corregidos los datos, la migración se aplica');
  } finally {
    await su.query('ROLLBACK').catch(() => {});
    if (original) await poner(original);
    await pool.end();
    await su.end();
  }
}
