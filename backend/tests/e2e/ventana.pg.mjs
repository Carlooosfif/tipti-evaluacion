// ============================================================================
// Regla de negocio «ventana de activación» (bitácora 2026-10-29) — contra
// PostgreSQL REAL y el backend real de la pila desechable.
//
//   A. GET /periodos expone activable_hasta / activable.
//   B. Crear un período que ya nacería vencido: 409 con el mensaje de la
//      regla, y no se inserta. Las fechas del cliente se ignoran.
//   C. Activar un período en configuración con la ventana vencida (una fila
//      anterior a la regla, insertada a mano): 409 y nada cambia.
//   D. Reabrir un período cerrado y vencido SÍ se puede; volver a activarlo
//      ya activo, no (409 y ninguna evaluación nueva).
//   E. dias_activacion_periodo: la API valida y el CHECK de la base también,
//      como app_rw.
//   F. La migración: idempotente; sobre una base sin la columna, la crea con
//      30 por defecto y su CHECK.
//
// Va después de las pruebas que necesitan el período activo de la
// preparación y lo deja activo otra vez al terminar.
// ============================================================================
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const requerir = createRequire(import.meta.url);
const { Pool, Client } = requerir('pg');
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const MIGRACION = path.resolve(AQUI, '..', '..', '..', 'db', 'migraciones', '2026-10-29-dias-activacion-periodo.sql');
const BASE_ESPERADA = 'tipti_eval_e2e';
const CHECK = 'config_empresa_dias_activacion_periodo_check';

export async function probarVentana({ ok, api, abortar, puertoDb, T }) {
  const host = `127.0.0.1:${puertoDb}/${BASE_ESPERADA}`;
  const su = new Client({ connectionString: `postgresql://postgres:postgres_e2e@${host}` });
  await su.connect();
  const pool = new Pool({ connectionString: `postgresql://app_rw:app_rw_dev@${host}`, max: 2 });
  // Toda petición de este módulo tiene plazo (VAV-01): si el pool del backend
  // se bloqueara, la prueba falla y llega a sus finally —y al que destruye la
  // pila— en vez de esperar para siempre.
  const comoAdmin = (ruta, opciones = {}) => api(ruta, { token: T.administrador, plazo: 30000, ...opciones });
  const listar = async () => (await comoAdmin('/periodos')).data || [];
  const evaluacionesDe = async (id) => (await su.query(
    'SELECT count(*)::int AS n FROM evaluaciones WHERE periodo_id = $1', [id])).rows[0].n;
  let activoOriginal = null;
  let insertado = null;
  try {
    const { rows: [base] } = await su.query('SELECT current_database() AS base');
    if (base.base !== BASE_ESPERADA) abortar(`la base de la ventana es '${base.base}', no '${BASE_ESPERADA}'`);
    const { rows: [{ frecuencia_evaluacion: frecuencia, dias_activacion_periodo: dias }] } =
      await su.query('SELECT frecuencia_evaluacion::text, dias_activacion_periodo FROM config_empresa');
    if (frecuencia !== 'trimestral' || dias !== 30) {
      abortar(`ventana: se esperaba trimestral y 30 días, hay ${frecuencia} y ${dias}`);
    }

    // --- A. Listado ---------------------------------------------------------
    console.log('\n=== Ventana de activación · listado ===');
    const lista = await listar();
    activoOriginal = lista.find((p) => p.estado === 'activo');
    if (!activoOriginal) abortar('ventana: no hay período activo de la preparación');
    ok(lista.length && lista.every((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.activable_hasta)
                                          && typeof p.activable === 'boolean'),
      `GET /periodos: los ${lista.length} períodos traen activable_hasta y activable`);
    ok(activoOriginal.activable === true, `el período activo de la preparación (${activoOriginal.etiqueta}) está en plazo`);

    // --- B. Crear vencido ----------------------------------------------------
    console.log('\n=== Ventana de activación · crear ===');
    const crear = await comoAdmin('/periodos', { method: 'POST',
      body: { anio: 2001, numero_periodo: 1, fecha_inicio: '2099-01-01', fecha_fin: '2099-12-31' } });
    const { rows: [creado] } = await su.query('SELECT count(*)::int AS n FROM config_periodo WHERE anio = 2001');
    ok(crear.status === 409 && crear.data?.error === 'El período 2001-Q1 solo podía activarse hasta el 31/01/2001.'
       && crear.data?.detalle === null && creado.n === 0,
    'crear 2001-Q1 (fechas del cliente en 2099, ignoradas) -> 409 «solo podía activarse hasta el 31/01/2001» y no se inserta',
    `${crear.status} ${JSON.stringify(crear.data)} filas=${creado.n}`);

    // --- C. Activar una fila vencida en configuración ------------------------
    console.log('\n=== Ventana de activación · activar ===');
    // Una fila creada antes de la regla, con su fecha_inicio tecleada a mano y
    // en el futuro: la regla la ignora y deriva el inicio de (anio, número).
    ({ rows: [insertado] } = await su.query(
      `INSERT INTO config_periodo (anio, numero_periodo, frecuencia, periodos_por_anio, fecha_inicio, fecha_fin)
       VALUES (2002, 3, 'trimestral', 4, '2099-01-01', '2099-12-31') RETURNING id`));
    const act = await comoAdmin(`/periodos/${insertado.id}/activar`, { method: 'POST' });
    const { rows: [tras] } = await su.query('SELECT estado::text FROM config_periodo WHERE id = $1', [insertado.id]);
    ok(act.status === 409 && act.data?.error === 'El período 2002-Q3 solo podía activarse hasta el 31/07/2002.'
       && tras.estado === 'configuracion' && await evaluacionesDe(insertado.id) === 0,
    'activar 2002-Q3 en configuración -> 409, sigue en configuración y sin evaluaciones (la fecha_inicio guardada no cuenta)',
    `${act.status} ${JSON.stringify(act.data)} estado=${tras.estado}`);
    ok((await listar()).find((p) => p.id === insertado.id)?.activable === false,
      '... y GET /periodos lo lista como no activable');

    // --- D. Reabrir sí; reactivar vencido no ---------------------------------
    console.log('\n=== Ventana de activación · reabrir y reactivar ===');
    const cerrado = (await listar()).find((p) => p.estado === 'cerrado' && !p.activable);
    if (!cerrado) abortar('ventana: no hay un período cerrado y vencido entre los de muestra');
    const cerrar = await comoAdmin(`/periodos/${activoOriginal.id}/cerrar`, { method: 'POST', body: { confirmar: true } });
    ok(cerrar.status === 200, `se cierra ${activoOriginal.etiqueta} para poder reabrir otro (${cerrar.status})`);
    const antes = await evaluacionesDe(cerrado.id);
    const reab = await comoAdmin(`/periodos/${cerrado.id}/reabrir`, { method: 'POST',
      body: { motivo: 'Prueba e2e de la ventana de activación' } });
    ok(reab.status === 200 && reab.data?.estado === 'activo',
      `reabrir ${cerrado.etiqueta} (vencido el ${cerrado.activable_hasta}) -> 200: reabrir no tiene plazo`,
      `${reab.status} ${JSON.stringify(reab.data)}`);
    const reac = await comoAdmin(`/periodos/${cerrado.id}/activar`, { method: 'POST' });
    ok(reac.status === 409 && /solo podía activarse hasta el/.test(reac.data?.error || '')
       && await evaluacionesDe(cerrado.id) === antes,
    `... pero volver a activarlo, ya activo y vencido -> 409 y ninguna evaluación nueva (${antes})`,
    `${reac.status} ${JSON.stringify(reac.data)}`);
    const cerrar2 = await comoAdmin(`/periodos/${cerrado.id}/cerrar`, { method: 'POST', body: { confirmar: true } });
    const reab2 = await comoAdmin(`/periodos/${activoOriginal.id}/reabrir`, { method: 'POST',
      body: { motivo: 'Prueba e2e: se restaura el período activo' } });
    ok(cerrar2.status === 200 && reab2.status === 200, `${activoOriginal.etiqueta} vuelve a quedar activo`);

    // --- E. Días configurables -----------------------------------------------
    console.log('\n=== Ventana de activación · días configurables ===');
    for (const valor of [-1, 367, 2.5, '', null]) {
      const r = await comoAdmin('/config-empresa/frecuencia', { method: 'PUT', body: { dias_activacion_periodo: valor } });
      ok(r.status === 400, `dias_activacion_periodo ${JSON.stringify(valor)} -> 400`, `${r.status} ${JSON.stringify(r.data)}`);
    }
    const pon = await comoAdmin('/config-empresa/frecuencia', { method: 'PUT', body: { dias_activacion_periodo: 366 } });
    const conMas = (await listar()).find((p) => p.id === insertado.id);
    ok(pon.status === 200 && pon.data?.dias_activacion_periodo === 366 && conMas?.activable_hasta === '2003-07-02',
      '366 días -> 200, y la ventana de 2002-Q3 pasa a llegar al 02/07/2003 (se usa el valor vigente)',
      `${pon.status} ${JSON.stringify(conMas)}`);
    const viola = async (sql) => (await pool.query(sql).then(() => null, (e) => e))?.code;
    ok(await viola('UPDATE config_empresa SET dias_activacion_periodo = 367') === '23514'
       && await viola('UPDATE config_empresa SET dias_activacion_periodo = -1') === '23514'
       && await viola('UPDATE config_empresa SET dias_activacion_periodo = NULL') === '23502',
    'la base rechaza 367, -1 y NULL como app_rw (CHECK y NOT NULL)');
    const vuelve = await comoAdmin('/config-empresa/frecuencia', { method: 'PUT', body: { dias_activacion_periodo: 30 } });
    const { rows: bit } = await su.query(
      `SELECT detalle FROM bitacora WHERE accion = 'editar_dias_activacion_periodo' ORDER BY id`);
    const pares = bit.map(({ detalle: d }) => (typeof d === 'string' ? JSON.parse(d) : d))
      .map((d) => `${d.anterior}->${d.nuevo}`);
    ok(vuelve.status === 200 && pares.join(',') === '30->366,366->30',
    'cada cambio de días deja su entrada en bitácora con el anterior y el nuevo', JSON.stringify(bit));

    // --- VA-01: activaciones concurrentes no agotan el pool -------------------
    console.log('\n=== Ventana de activación · concurrencia (VA-01, VA-02) ===');
    // Más peticiones que conexiones tiene el pool del backend (10): antes, cada
    // una retenía la suya con el período bloqueado y pedía otra para leer los
    // días; con el pool lleno, ninguna terminaba.
    // Cada petición se corta a los 30 s; si alguna no terminó, la prueba
    // ABORTA (no sigue pidiendo al mismo pool bloqueado).
    const t0 = Date.now();
    const lote = await Promise.allSettled(Array.from({ length: 14 }, () =>
      comoAdmin(`/periodos/${activoOriginal.id}/activar`, { method: 'POST' }).then((r) => r.status)));
    const estados = lote.map((r) => (r.status === 'fulfilled' ? r.value : r.reason?.name || 'error'));
    const todas = estados.every((s) => s === 200);
    ok(todas, `14 activaciones concurrentes del período activo terminan todas con 200 (${Date.now() - t0} ms)`,
      JSON.stringify(estados));
    if (!todas) abortar(`ventana: las activaciones concurrentes no terminaron (${JSON.stringify(estados)})`);
    ok((await comoAdmin('/periodos')).status === 200, '... y el backend sigue respondiendo');

    // VA-02: si la bitácora falla, el cambio de días se revierte.
    // Trigger temporal de la prueba, como superusuario; se borra en el finally.
    await su.query(`CREATE OR REPLACE FUNCTION public.e2e_falla_bitacora() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.accion = 'editar_dias_activacion_periodo' THEN
        RAISE EXCEPTION 'fallo simulado de bitacora'; END IF; RETURN NEW; END $$`);
    await su.query(`CREATE TRIGGER e2e_falla_bitacora BEFORE INSERT ON bitacora
      FOR EACH ROW EXECUTE FUNCTION public.e2e_falla_bitacora()`);
    let fallida;
    try {
      fallida = await comoAdmin('/config-empresa/frecuencia', { method: 'PUT', body: { dias_activacion_periodo: 7 } });
    } finally {
      await su.query('DROP TRIGGER IF EXISTS e2e_falla_bitacora ON bitacora');
      await su.query('DROP FUNCTION IF EXISTS public.e2e_falla_bitacora()');
    }
    const { rows: [trasFallo] } = await su.query('SELECT dias_activacion_periodo FROM config_empresa');
    ok(fallida.status === 500 && trasFallo.dias_activacion_periodo === 30,
      'si el INSERT de bitácora falla: 500 y los días siguen en 30 (el UPDATE se revirtió)',
      `${fallida.status} dias=${trasFallo.dias_activacion_periodo}`);

    // VA-02: dos ediciones concurrentes se serializan; cada «anterior» es el
    // valor que de verdad reemplazó.
    const idAntes = (await su.query('SELECT max(id)::bigint AS id FROM bitacora')).rows[0].id;
    await Promise.all([40, 50].map((d) => comoAdmin('/config-empresa/frecuencia',
      { method: 'PUT', body: { dias_activacion_periodo: d } })));
    const { rows: cadena } = await su.query(
      `SELECT detalle FROM bitacora WHERE accion = 'editar_dias_activacion_periodo' AND id > $1 ORDER BY id`, [idAntes]);
    const pasos = cadena.map(({ detalle: d }) => (typeof d === 'string' ? JSON.parse(d) : d));
    const { rows: [final] } = await su.query('SELECT dias_activacion_periodo FROM config_empresa');
    ok(pasos.length === 2 && pasos[0].anterior === 30 && pasos[1].anterior === pasos[0].nuevo
       && final.dias_activacion_periodo === pasos[1].nuevo,
    `dos cambios concurrentes de días: cadena coherente ${pasos.map((p) => `${p.anterior}->${p.nuevo}`).join(', ')}`,
    JSON.stringify({ pasos, final }));
    await comoAdmin('/config-empresa/frecuencia', { method: 'PUT', body: { dias_activacion_periodo: 30 } });

    // --- F. La migración -----------------------------------------------------
    console.log('\n=== Ventana de activación · migración 2026-10-29 (PostgreSQL real) ===');
    const sql = fs.readFileSync(MIGRACION, 'utf8');
    const estado = async () => (await su.query(
      `SELECT (SELECT count(*) FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'config_empresa'
                  AND column_name = 'dias_activacion_periodo')::int AS columnas,
              (SELECT count(*) FROM pg_constraint WHERE conname = $1)::int AS checks,
              (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = $1) AS definicion`, [CHECK])).rows[0];
    const inicial = await estado();
    await su.query(sql);
    await su.query(sql);
    ok(JSON.stringify(await estado()) === JSON.stringify(inicial) && inicial.columnas === 1 && inicial.checks === 1,
      'aplicada dos veces sobre una base creada con schema.sql: no cambia nada', JSON.stringify(inicial));
    await su.query('ALTER TABLE config_empresa DROP COLUMN dias_activacion_periodo');
    await su.query(sql);
    const { rows: [rec] } = await su.query('SELECT dias_activacion_periodo FROM config_empresa');
    ok(JSON.stringify(await estado()) === JSON.stringify(inicial) && rec.dias_activacion_periodo === 30,
      'sobre una base sin la columna: la crea con 30 y el mismo CHECK');
  } finally {
    await su.query('ROLLBACK').catch(() => {});
    await su.query('DROP TRIGGER IF EXISTS e2e_falla_bitacora ON bitacora').catch(() => {});
    await su.query('DROP FUNCTION IF EXISTS public.e2e_falla_bitacora()').catch(() => {});
    // Si algo falló a mitad de D, se deja activo el período de la preparación.
    // Con plazo corto: la restauración no puede impedir llegar a la
    // destrucción de la pila.
    const restaurar = (ruta, body) => api(ruta, { token: T.administrador, method: 'POST', body, plazo: 5000 });
    if (activoOriginal) {
      const { rows: activos } = await su.query(`SELECT id FROM config_periodo WHERE estado = 'activo'`).catch(() => ({ rows: [] }));
      if (!activos.some((a) => a.id === activoOriginal.id)) {
        for (const a of activos) {
          await restaurar(`/periodos/${a.id}/cerrar`, { confirmar: true }).catch(() => {});
        }
        await restaurar(`/periodos/${activoOriginal.id}/reabrir`,
          { motivo: 'Prueba e2e: restauración tras un fallo' }).catch(() => {});
      }
    }
    if (insertado) await su.query('DELETE FROM config_periodo WHERE id = $1', [insertado.id]).catch(() => {});
    await su.query('UPDATE config_empresa SET dias_activacion_periodo = 30').catch(() => {});
    await pool.end();
    await su.end();
  }
}
