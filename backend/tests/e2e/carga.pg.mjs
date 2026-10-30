// ============================================================================
// Carga CSV de colaboradores (2026-10-29) — contra PostgreSQL REAL y el
// backend real de la pila desechable.
//
//   A. Plantilla: UTF-8 con BOM y ';'.
//   B. Vista previa: un archivo Windows-1252 con ';' y tildes; dice qué pasará
//      con cada fila y NO escribe nada (filas y bitácora intactas).
//   C. Confirmar con una huella ajena, o tras un cambio concurrente: 409 y
//      nada escrito; repetida la vista previa, sí.
//   D. Si falla la bitácora, se revierte TODO (trigger temporal).
//   E. lock_timeout: con una fila de colaboradores bloqueada por otra
//      transacción, 409 «otra operación en curso» en ~5 s; nada escrito.
//   F. Confirmar aplica: alta con evaluador dado de alta en el mismo archivo,
//      reasignación que LLEGA al período activo por cédula (D1), baja, la
//      fila con correo de otra cédula rechazada (D2) y evento de bitácora.
//   G. Carga y asignación manual concurrentes: sin 500 y sin interbloqueo.
//   H. Origen (ajuste 2026-10-29), alrededor de la sincronización REAL de los
//      diferidos: las altas del CSV siguen activas y 'csv'; una fila 'csv' que
//      la fuente trae pasa a 'sincronizado'.
// ============================================================================
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const requerir = createRequire(import.meta.url);
const { Client } = requerir('pg');
const FUENTE = fileURLToPath(new URL('../../../db/fuente/fuente_corporativa.json', import.meta.url));
// Las altas de F, que la fuente corporativa no conoce.
const ALTAS_CSV = ['0912345675', '1710034065'];
const BASE_ESPERADA = 'tipti_eval_e2e';
const ES_UN_PLAZO = 30000;

export async function probarCarga({ ok, api, abortar, puertoDb, T }) {
  const host = `127.0.0.1:${puertoDb}/${BASE_ESPERADA}`;
  const su = new Client({ connectionString: `postgresql://postgres:postgres_e2e@${host}` });
  const otro = new Client({ connectionString: `postgresql://postgres:postgres_e2e@${host}` });
  await su.connect();
  await otro.connect();
  const como = (ruta, opciones = {}) => api(ruta, { token: T.administrador, plazo: ES_UN_PLAZO, ...opciones });
  const previa = (csv) => como('/colaboradores/carga/vista-previa', { method: 'POST', csv });
  const confirmar = (csv, huella) => como(`/colaboradores/carga/confirmar?huella=${huella}`, { method: 'POST', csv });
  const uno = async (sql, p) => (await su.query(sql, p)).rows[0];
  // La bitácora del consumidor de correos (usuario 'sistema') se escribe en
  // segundo plano, a su ritmo: contarla haría intermitente el «nada escrito».
  const foto = async () => uno(`SELECT (SELECT count(*) FROM colaboradores)::int AS colaboradores,
      (SELECT count(*) FROM bitacora WHERE usuario <> 'sistema')::int AS bitacora,
      (SELECT count(*) FROM historial_reasignacion)::int AS historial,
      (SELECT md5(string_agg(c::text, '|' ORDER BY cedula)) FROM colaboradores c) AS huella`);
  try {
    if ((await uno('SELECT current_database() AS b')).b !== BASE_ESPERADA) abortar('carga: base equivocada');

    // --- Datos de partida, de los de muestra ---------------------------------
    // X: evaluado con evaluación en el período activo; E2: otro evaluador
    // activo; Y: evaluado que no evalúa a nadie.
    const X = await uno(`SELECT c.cedula, c.correo, c.correo_evaluador, ev.cedula AS cedula_ev
        FROM colaboradores c
        JOIN evaluaciones e ON e.cedula = c.cedula JOIN config_periodo p ON p.id = e.periodo_id AND p.estado = 'activo'
        JOIN colaboradores ev ON lower(ev.correo) = lower(c.correo_evaluador)
       WHERE c.rol IS NULL AND c.activo_app ORDER BY c.cedula LIMIT 1`);
    if (!X) abortar('carga: no hay un evaluado con evaluación en el período activo');
    const E2 = await uno(`SELECT cedula, correo, nombre_completo FROM colaboradores
       WHERE rol = 'evaluador' AND activo_app AND cedula <> $1 AND lower(correo) <> lower($2)
       ORDER BY cedula LIMIT 1`, [X.cedula_ev, X.correo_evaluador]);
    const Y = await uno(`SELECT c.cedula FROM colaboradores c
       WHERE c.rol IS NULL AND c.activo_app AND c.cedula <> $1
         AND NOT EXISTS (SELECT 1 FROM colaboradores d WHERE lower(d.correo_evaluador) = lower(c.correo))
       ORDER BY c.cedula DESC LIMIT 1`, [X.cedula]);

    // Windows-1252 con ';', como lo exporta Excel en español.
    const lineas = [
      'Cédula;Nombre;Correo Electrónico;Área;Formato;Evaluador;Rol;Activo',
      `${X.cedula};;;Logística Ñ;;${E2.correo};;`,
      '0912345675;Íñigo Muñoz Peña;inigo.e2e@tipti.market;Compras;ED-3A4;jefa.e2e@tipti.market;;si',
      '1710034065;Jefa Núñez E2E;jefa.e2e@tipti.market;Compras;;;evaluador;',
      '2000000003;Choca Correo;admin.do@tipti.market;Compras;;;;',
      `${Y.cedula};;;;;;;no`,
    ];
    const ARCHIVO = Buffer.from(`${lineas.join('\r\n')}\r\n`, 'latin1');

    // --- A. Plantilla ---------------------------------------------------------
    console.log('\n=== Carga CSV · plantilla y vista previa (PostgreSQL real) ===');
    const pl = await como('/colaboradores/carga/plantilla');
    ok(pl.status === 200 && pl.tipo.startsWith('text/csv') && pl.texto.startsWith('﻿cedula;nombre_completo;correo'),
      'plantilla: CSV UTF-8 con BOM y «;»', `${pl.status} ${pl.tipo}`);

    // --- B. Vista previa: dice qué pasará y no escribe -------------------------
    const antes = await foto();
    const vp = await previa(ARCHIVO);
    const despues = await foto();
    const porCed = (r, c) => r.data?.filas?.find((f) => f.cedula === c);
    ok(vp.status === 200 && vp.data.archivo.codificacion === 'Windows-1252' && vp.data.archivo.separador === ';'
       && JSON.stringify(vp.data.resumen).includes('"nuevos":2') && vp.data.resumen.modificados === 1
       && vp.data.resumen.bajas === 1 && vp.data.resumen.rechazados === 1,
    'vista previa: 2 nuevos, 1 modificado, 1 baja, 1 rechazado, Windows-1252 con «;»',
    `${vp.status} ${JSON.stringify(vp.data?.resumen || vp.data)}`);
    ok(porCed(vp, '0912345675')?.cambios?.some((c) => c.despues === 'Íñigo Muñoz Peña')
       && porCed(vp, X.cedula)?.cambios?.some((c) => c.despues === 'Logística Ñ'),
    '... las tildes y la ñ llegan bien desde Windows-1252');
    ok(porCed(vp, '2000000003')?.motivos?.[0]?.motivo === 'ya pertenece a la cédula MADMIN0001',
      '... el correo de otra cédula se rechaza en la fila, con su motivo (D2)');
    ok(porCed(vp, X.cedula)?.avisos?.some((a) => /pasarán al nuevo evaluador/.test(a)),
      '... y avisa de las evaluaciones del período activo que cambiarán de evaluador');
    ok(JSON.stringify(antes) === JSON.stringify(despues),
      'la vista previa NO escribe: colaboradores, bitácora e historial idénticos', JSON.stringify({ antes, despues }));

    // --- C. Huella ajena y cambio concurrente: 409 sin escribir ----------------
    console.log('\n=== Carga CSV · confirmación (PostgreSQL real) ===');
    const ajena = await confirmar(ARCHIVO, '0'.repeat(64));
    ok(ajena.status === 409 && ajena.data?.detalle?.requiere_vista_previa === true
       && JSON.stringify(await foto()) === JSON.stringify(antes),
    'confirmar con una huella que no es la de este plan -> 409 y nada escrito', `${ajena.status}`);

    await su.query(`UPDATE colaboradores SET area = 'Cambiada por otro' WHERE cedula = $1`, [X.cedula]);
    const tras = await foto();
    const cambio = await confirmar(ARCHIVO, vp.data.huella);
    ok(cambio.status === 409 && /repite la vista previa/.test(cambio.data?.error || '')
       && JSON.stringify(await foto()) === JSON.stringify(tras),
    'un cambio entre la vista previa y la confirmación -> 409 «repite la vista previa» y nada escrito');

    const vp2 = await previa(ARCHIVO);
    ok(vp2.status === 200 && vp2.data.huella !== vp.data.huella
       && porCed(vp2, X.cedula)?.cambios?.some((c) => c.antes === 'Cambiada por otro'),
    'la vista previa repetida ve el cambio y da otra huella');

    // --- D. Si falla la bitácora, se revierte todo ----------------------------
    await su.query(`CREATE OR REPLACE FUNCTION public.e2e_falla_carga() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.accion = 'cargar_colaboradores_csv' THEN RAISE EXCEPTION 'fallo simulado'; END IF; RETURN NEW; END $$`);
    await su.query(`CREATE TRIGGER e2e_falla_carga BEFORE INSERT ON bitacora
      FOR EACH ROW EXECUTE FUNCTION public.e2e_falla_carga()`);
    let fallida;
    try { fallida = await confirmar(ARCHIVO, vp2.data.huella); } finally {
      await su.query('DROP TRIGGER IF EXISTS e2e_falla_carga ON bitacora');
      await su.query('DROP FUNCTION IF EXISTS public.e2e_falla_carga()');
    }
    ok(fallida.status === 500 && JSON.stringify(await foto()) === JSON.stringify(tras),
      'si el evento de bitácora falla: 500 y NADA aplicado (ni altas, ni la reasignación, ni su historial)',
      `${fallida.status}`);

    // --- E. lock_timeout: otra transacción retiene una fila -------------------
    await otro.query('BEGIN');
    await otro.query('SELECT 1 FROM colaboradores WHERE cedula = $1 FOR UPDATE', [Y.cedula]);
    const t0 = Date.now();
    let ocupada;
    try { ocupada = await confirmar(ARCHIVO, vp2.data.huella); } finally { await otro.query('ROLLBACK'); }
    const ms = Date.now() - t0;
    const trasBloqueo = await foto();
    ok(ocupada.status === 409 && ocupada.data?.error === 'Hay otra operación en curso sobre los colaboradores; intenta de nuevo'
       && ms >= 4500 && ms < 15000 && JSON.stringify(trasBloqueo) === JSON.stringify(tras),
    `con una fila bloqueada por otra transacción: 409 «otra operación en curso» en ${ms} ms (lock_timeout 5 s), nada escrito`,
    `${ocupada.status} ${JSON.stringify(ocupada.data)} ${ms} ms ${JSON.stringify({ tras, trasBloqueo })}`);

    // --- F. Confirmar aplica ---------------------------------------------------
    const bien = await confirmar(ARCHIVO, vp2.data.huella);
    ok(bien.status === 200 && bien.data.resumen.nuevos === 2 && bien.data.evaluaciones_actualizadas >= 1,
      `confirmar con la huella vigente aplica (${bien.data?.evaluaciones_actualizadas} evaluaciones del período activo reasignadas)`,
      `${bien.status} ${JSON.stringify(bien.data)}`);
    const nuevo = await uno(`SELECT origen::text, formato_codigo, correo_evaluador, jefe_reporte, nombre_completo
      FROM colaboradores WHERE cedula = '0912345675'`);
    ok(nuevo?.origen === 'csv' && nuevo.formato_codigo === 'ED-3A4' && nuevo.correo_evaluador === 'jefa.e2e@tipti.market'
       && nuevo.jefe_reporte === 'Jefa Núñez E2E' && nuevo.nombre_completo === 'Íñigo Muñoz Peña',
    'alta con origen csv, formato y un evaluador dado de alta en el mismo archivo (jefe_reporte lo pone aplicarEvaluador)', JSON.stringify(nuevo));
    const ev = await uno(`SELECT e.cedula_evaluador_actual, h.cedula_anterior, h.cedula_nueva, h.motivo
      FROM evaluaciones e JOIN config_periodo p ON p.id = e.periodo_id AND p.estado = 'activo'
      JOIN historial_reasignacion h ON h.evaluacion_id = e.id
      WHERE e.cedula = $1 ORDER BY h.id DESC LIMIT 1`, [X.cedula]);
    ok(ev?.cedula_evaluador_actual === E2.cedula && ev.cedula_anterior === X.cedula_ev && ev.cedula_nueva === E2.cedula
       && ev.motivo === 'Carga CSV de colaboradores',
    'D1: la reasignación LLEGA al período activo, por cédula, con historial', JSON.stringify(ev));
    const y = await uno('SELECT activo_app FROM colaboradores WHERE cedula = $1', [Y.cedula]);
    const choca = await uno(`SELECT count(*)::int AS n FROM colaboradores WHERE cedula = '2000000003'`);
    ok(y.activo_app === false && choca.n === 0, '«activo = no» da de baja; la fila rechazada no entra');
    const bit = await uno(`SELECT detalle FROM bitacora WHERE accion = 'cargar_colaboradores_csv' ORDER BY id DESC LIMIT 1`);
    const d = typeof bit?.detalle === 'string' ? JSON.parse(bit.detalle) : bit?.detalle;
    ok(/^[0-9a-f]{64}$/.test(d?.sha256 || '') && d.filas?.length === 5
       && d.filas.find((f) => f.cedula === '2000000003')?.accion === 'rechazada',
    'evento de bitácora con el SHA-256 del archivo y el resultado de cada fila');

    // --- F2. Reasignar a quien tiene un correo de evaluador que ya no es de nadie --
    // (pasa cuando su evaluador cambia de correo: los evaluados conservan el
    // viejo). Antes: cédula anterior NULL en el historial -> 500 en toda la
    // operación, también en Asignaciones y en la sincronización.
    const Z = await uno(`SELECT c.cedula, e.cedula_evaluador_actual AS anterior FROM colaboradores c
        JOIN evaluaciones e ON e.cedula = c.cedula JOIN config_periodo p ON p.id = e.periodo_id AND p.estado = 'activo'
       WHERE c.rol IS NULL AND c.activo_app AND c.cedula NOT IN ($1, $2) AND e.cedula_evaluador_actual <> $3
       ORDER BY c.cedula DESC LIMIT 1`, [X.cedula, Y.cedula, E2.cedula]);
    await su.query(`UPDATE colaboradores SET correo_evaluador = 'fantasma.e2e@tipti.market' WHERE cedula = $1`, [Z.cedula]);
    const reasignaZ = Buffer.from(`cedula;correo_evaluador\r\n${Z.cedula};${E2.correo}\r\n`, 'latin1');
    const vpZ = await previa(reasignaZ);
    const okZ = await confirmar(reasignaZ, vpZ.data?.huella);
    const histZ = await uno(`SELECT h.cedula_anterior, h.cedula_nueva FROM historial_reasignacion h
        JOIN evaluaciones e ON e.id = h.evaluacion_id WHERE e.cedula = $1 ORDER BY h.id DESC LIMIT 1`, [Z.cedula]);
    ok(okZ.status === 200 && histZ?.cedula_anterior === Z.anterior && histZ.cedula_nueva === E2.cedula,
      'reasignar a quien tenía un correo de evaluador huérfano: 200, y el historial toma el anterior de la evaluación (no NULL)',
      `${okZ.status} ${JSON.stringify(okZ.data)} ${JSON.stringify(histZ)}`);

    // --- G. Carga y asignación manual concurrentes -----------------------------
    console.log('\n=== Carga CSV · concurrencia con Asignaciones (PostgreSQL real) ===');
    const cambioArea = Buffer.from(`cedula;area\r\n${X.cedula};Concurrente\r\n`, 'latin1');
    const vp3 = await previa(cambioArea);
    const [c1, c2] = await Promise.all([
      confirmar(cambioArea, vp3.data.huella),
      como(`/asignaciones/${X.cedula}`, { method: 'PATCH', body: { correo_evaluador: X.correo_evaluador } }),
    ]);
    ok([200, 409].includes(c1.status) && [200, 409].includes(c2.status) && (c1.status === 200 || c2.status === 200),
      `carga y asignación manual a la vez: terminan las dos, sin 500 ni interbloqueo (${c1.status} / ${c2.status})`,
      JSON.stringify([c1.data, c2.data]));

    // Carga y ACTIVACIÓN del período a la vez (CSV-V01). La carga bloquea los
    // períodos y luego colaboradores; activar bloquea su período y, al
    // insertar evaluaciones, la FK pide KEY SHARE sobre colaboradores. El alta
    // de F (0912345675) es evaluable y aún no tiene evaluación: activar la crea
    // de verdad. Con el orden invertido esto podía interbloquearse.
    const activo = await uno(`SELECT id FROM config_periodo WHERE estado = 'activo'`);
    const sinEval = await uno(`SELECT count(*)::int AS n FROM evaluaciones WHERE cedula = '0912345675'`);
    const cambioArea2 = Buffer.from(`cedula;area\r\n${X.cedula};Concurrente 2\r\n`, 'latin1');
    const vp4 = await previa(cambioArea2);
    const [c3, c4] = await Promise.all([
      confirmar(cambioArea2, vp4.data.huella),
      como(`/periodos/${activo.id}/activar`, { method: 'POST' }),
    ]);
    const conEval = await uno(`SELECT count(*)::int AS n FROM evaluaciones WHERE cedula = '0912345675'`);
    ok([200, 409].includes(c3.status) && c4.status === 200 && sinEval.n === 0 && conEval.n === 1,
      `carga y activación del período a la vez: sin 500 ni interbloqueo (${c3.status} / ${c4.status}); la activación generó la evaluación del alta`,
      JSON.stringify([c3.data, c4.status, sinEval, conEval]));
  } finally {
    await su.query('DROP TRIGGER IF EXISTS e2e_falla_carga ON bitacora').catch(() => {});
    await su.query('DROP FUNCTION IF EXISTS public.e2e_falla_carga()').catch(() => {});
    await otro.query('ROLLBACK').catch(() => {});
    await otro.end();
    await su.end();
  }
}

async function conectar(puertoDb) {
  const su = new Client({ connectionString: `postgresql://postgres:postgres_e2e@127.0.0.1:${puertoDb}/${BASE_ESPERADA}` });
  await su.connect();
  return su;
}

// --- H. Antes de la sincronización de los diferidos ---------------------------
// Da de alta como 'csv' (como lo haría una carga) a alguien que la fuente SÍ
// trae: «una fila cargada por CSV que luego aparece en la fuente». La base e2e
// tiene datos de muestra aleatorios, que no comparten cédulas con la fuente,
// así que se elige a alguien de la fuente que aún no está y que la
// sincronización aceptará: sin rol, activo, cédula y correo libres, formato
// activo y un evaluador de la fuente que también entra sin choques.
export async function prepararOrigenAntesDeSincronizar({ ok, abortar, puertoDb }) {
  const fuente = JSON.parse(fs.readFileSync(FUENTE, 'utf8'));
  const su = await conectar(puertoDb);
  try {
    const locales = (await su.query('SELECT cedula, lower(correo) AS correo FROM colaboradores')).rows;
    const cedulas = new Set(locales.map((l) => l.cedula));
    const correos = new Set(locales.map((l) => l.correo));
    const formatos = new Set((await su.query('SELECT codigo FROM formatos WHERE activo')).rows.map((f) => f.codigo));
    const libre = (f) => !cedulas.has(String(f.cedula)) && !correos.has(String(f.correo).toLowerCase());
    const evaluadorDe = (f) => fuente.find((e) => String(e.correo).toLowerCase() === String(f.correo_evaluador).toLowerCase());
    const aceptable = (f) => f.rol == null && f.activo_app === true && f.correo && libre(f)
      && formatos.has(f.formato_codigo) && evaluadorDe(f)?.rol === 'evaluador' && evaluadorDe(f).activo_app === true
      && libre(evaluadorDe(f)) && String(evaluadorDe(f).cedula) !== String(f.cedula);
    const elegido = fuente.find(aceptable);
    if (!elegido) abortar('origen: no hay en la fuente nadie que dar de alta como csv y que la sincronización acepte');
    // BM-01: otra persona de la fuente, como dato de muestra (origen
    // sincronizado, el DEFAULT): al aceptarla, deja de ser muestra.
    const deMuestra = fuente.find((f) => aceptable(f) && String(f.cedula) !== String(elegido.cedula)
      && String(f.correo).toLowerCase() !== String(elegido.correo).toLowerCase());
    if (!deMuestra) abortar('BM-01: no hay en la fuente una segunda persona que la sincronización acepte');
    await su.query(`INSERT INTO colaboradores (cedula, nombre_completo, correo, activo_app, origen)
       VALUES ($1, $2, $3, TRUE, 'csv')`, [String(elegido.cedula), elegido.nombre_completo, elegido.correo]);
    await su.query(`INSERT INTO colaboradores (cedula, nombre_completo, correo, activo_app, es_muestra)
       VALUES ($1, $2, $3, TRUE, TRUE)`, [String(deMuestra.cedula), deMuestra.nombre_completo, deMuestra.correo]);
    // La migración, dos veces sobre esta base (creada con el schema.sql
    // nuevo): no falla y no cambia el enum.
    const migracion = fs.readFileSync(fileURLToPath(new URL('../../../db/migraciones/2026-10-29-origen-csv.sql', import.meta.url)), 'utf8');
    await su.query(migracion);
    await su.query(migracion);
    const valores = (await su.query(`SELECT enum_range(NULL::public.origen_colaborador)::text AS v`)).rows[0].v;
    ok(valores === '{manual,sincronizado,csv}',
      'migración del origen csv aplicada dos veces sobre una base nueva: sin error y el enum igual', valores);

    const altas = (await su.query(`SELECT cedula, origen::text, activo_app FROM colaboradores
       WHERE cedula = ANY($1) ORDER BY cedula`, [ALTAS_CSV])).rows;
    ok(altas.length === 2 && altas.every((a) => a.origen === 'csv' && a.activo_app),
      'antes de sincronizar: las altas del CSV son origen csv y están activas', JSON.stringify(altas));
    // Los datos de muestra (los generó la e2e al principio) activos ahora.
    // Solo los que la fuente NO trae: la regla protege de la AUSENCIA. Las
    // cédulas de muestra son aleatorias y alguna puede coincidir con una de la
    // fuente; si esta la trae inactiva, es una baja explícita, legítima.
    const enFuente = new Set(fuente.map((f) => String(f.cedula)));
    const muestra = (await su.query(`SELECT cedula FROM colaboradores WHERE es_muestra AND activo_app ORDER BY cedula`))
      .rows.map((m) => m.cedula).filter((c) => !enFuente.has(c));
    ok(muestra.length > 0, `antes de sincronizar: hay ${muestra.length} colaboradores de muestra activos`);
    return { enFuente: String(elegido.cedula), muestra, muestraEnFuente: String(deMuestra.cedula) };
  } finally {
    await su.end();
  }
}

// --- H. Después ----------------------------------------------------------------
export async function comprobarOrigenTrasSincronizar({ ok, puertoDb, previo, respuesta }) {
  const su = await conectar(puertoDb);
  try {
    const altas = (await su.query(`SELECT cedula, origen::text, activo_app FROM colaboradores
       WHERE cedula = ANY($1) ORDER BY cedula`, [ALTAS_CSV])).rows;
    const implicitas = (respuesta.data?.eventos || []).filter((e) => e.tipo === 'baja_implicita').map((e) => e.cedula);
    ok(respuesta.status === 200 && altas.length === 2 && altas.every((a) => a.origen === 'csv' && a.activo_app)
       && !ALTAS_CSV.some((c) => implicitas.includes(c)),
    'cargar por CSV y sincronizar: las altas del CSV siguen activas y csv (la fuente no las trae y no son baja implícita)',
    `${respuesta.status} ${JSON.stringify(altas)} bajas implícitas: ${implicitas.length}`);
    const f = (await su.query('SELECT origen::text, activo_app FROM colaboradores WHERE cedula = $1', [previo.enFuente])).rows[0];
    const rechazo = (respuesta.data?.rechazadas || []).find((x) => x.cedula === previo.enFuente);
    const evento = (respuesta.data?.eventos || []).find((e) => e.cedula === previo.enFuente);
    // Diagnóstico: los rechazos RAÍZ (no los de cascada por un evaluador que
    // a su vez se rechazó), para saber por qué si algo sale mal.
    const raices = (respuesta.data?.rechazadas || [])
      .filter((x) => !x.motivos.every((m) => /no existe en la base ni entre las filas válidas/.test(m.motivo)));
    if ((respuesta.data?.rechazadas || []).length > 5) {
      console.log(`    (rechazos raíz de la sincronización: ${JSON.stringify(raices.slice(0, 5))})`);
    }
    ok(f?.origen === 'sincronizado' && f.activo_app && !rechazo && evento?.campos?.includes('origen'),
      'una fila csv que la fuente trae pasa a sincronizado (evento con el campo origen)',
      `${JSON.stringify(f)} evento: ${JSON.stringify(evento)} rechazo: ${JSON.stringify(rechazo)}`);
    // BM-01: la fila de muestra que la fuente trae deja de ser muestra, con su
    // evento y su cuenta en la bitácora; y desde ahí cumple el WHERE de las
    // bajas implícitas.
    const m = (await su.query(`SELECT es_muestra, activo_app, origen = 'sincronizado' AND NOT es_muestra AS sujeta
       FROM colaboradores WHERE cedula = $1`, [previo.muestraEnFuente])).rows[0];
    const eventoM = (respuesta.data?.eventos || []).find((e) => e.cedula === previo.muestraEnFuente);
    const bit = (await su.query(`SELECT detalle FROM bitacora WHERE accion = 'sincronizar' ORDER BY id DESC LIMIT 1`)).rows[0]?.detalle;
    ok(m?.es_muestra === false && m.activo_app && m.sujeta && eventoM?.campos?.includes('es_muestra')
       && respuesta.data?.resumen?.dejan_de_ser_muestra >= 1 && bit?.resumen?.dejan_de_ser_muestra >= 1
       && bit?.dejan_de_ser_muestra?.includes(previo.muestraEnFuente),
    'BM-01: un dato de muestra que la fuente trae deja de ser muestra (evento, resumen y bitácora) y queda sujeto a bajas implícitas',
    `${JSON.stringify(m)} evento: ${JSON.stringify(eventoM)} bitácora: ${JSON.stringify(bit?.resumen)}`);
    // Ninguna baja implícita alcanzó a una fila que no fuera de la fuente.
    const ajenas = (await su.query(`SELECT count(*)::int AS n FROM colaboradores
       WHERE cedula = ANY($1) AND origen <> 'sincronizado'`, [implicitas])).rows[0].n;
    ok(ajenas === 0,
      `las ${implicitas.length} bajas implícitas son todas de origen sincronizado`, `ajenas: ${ajenas}`);
    // Generar datos de muestra + sincronizar: los de muestra siguen activos.
    const siguen = (await su.query(`SELECT count(*)::int AS n FROM colaboradores
       WHERE cedula = ANY($1) AND activo_app`, [previo.muestra])).rows[0].n;
    const muestraEnBajas = previo.muestra.filter((c) => implicitas.includes(c)).length;
    ok(siguen === previo.muestra.length && muestraEnBajas === 0,
      `datos de muestra + sincronizar: los ${previo.muestra.length} de muestra que la fuente no trae siguen activos, ninguno es baja implícita`,
      `siguen ${siguen}/${previo.muestra.length}, en bajas implícitas: ${muestraEnBajas}`);
  } finally {
    await su.end();
  }
}
