// ============================================================================
// services/replica.service.js — Núcleo de ESCRITURA de la réplica de
// colaboradores, compartido por la carga CSV y la sincronización (RF-03)
// ----------------------------------------------------------------------------
// utils/cargaColaboradores.util.js decide QUÉ hacer (el plan); esto lo
// escribe, dentro de la transacción del llamador, en dos pasadas:
//   1. PERSONAS: altas, campos de la persona, rol, bajas y reactivaciones.
//   2. ASIGNACIONES: formato y evaluador por los núcleos de
//      asignaciones.service (aplicarFormato / aplicarEvaluador), con sus
//      validaciones, su propagación por CÉDULA al período activo, su
//      historial y su bitácora. Va después de las personas para que un
//      evaluador dado de alta en la misma carga ya exista. Después, los
//      evaluados de quien cambió de correo lo siguen (seguirCambioDeCorreo).
// Antes la sincronización escribía formato y evaluador con su propio UPDATE:
// no validaba nada y su propagación nunca llegaba al período activo (llamaba
// a propagarReasignacion sin las cédulas, y esta comparaba null con null).
//
// Las cédulas tocadas se devuelven: quien llama invalida su caché de sesión
// DESPUÉS del COMMIT (H2). La revocación de los tokens la hace la base
// (trigger de colaboradores) en la misma sentencia.
// ============================================================================
const { AppError } = require('../middleware/error');
const asignaciones = require('./asignaciones.service');

const COLUMNAS_PERSONA = { nombre_completo: '', correo: '', cargo: '', area: '', nivel: '',
  region: '', ciudad: '', fecha_ingreso: '::date', rol: '::rol_acceso' };

// lock_timeout de la operación: si otra carga, sincronización o asignación
// retiene la tabla, se responde 409 en vez de esperar sin límite.
const ESPERA_BLOQUEO = '5s';
const OCUPADO = 'Hay otra operación en curso sobre los colaboradores; intenta de nuevo';

// EXCLUSIVE y no SHARE ROW EXCLUSIVE: este último no choca con ROW SHARE
// (SELECT … FOR UPDATE), así que una transacción que ya hubiera bloqueado una
// fila con FOR UPDATE y luego quisiera escribirla se cruzaría con nuestros
// FOR UPDATE de aplicarEvaluador: interbloqueo. EXCLUSIVE espera a que esas
// terminen y las hace esperar a ellas; las lecturas simples (requireAuth, los
// listados) no se bloquean nunca. El lock_timeout queda para TODA la
// transacción: cualquier espera de bloqueo posterior también está acotada.
//
// Antes que la tabla, los PERÍODOS (FOR SHARE, CSV-V01 de la revisión
// 2026-10-28-carga-csv-verificacion): el plan fija qué evaluaciones del
// período activo se reasignan, y ningún período puede activarse, cerrarse ni
// reabrirse hasta el COMMIT. El ORDEN importa: activar toma su período
// (FOR UPDATE) y después, al insertar evaluaciones, la FK pide KEY SHARE sobre
// colaboradores. Con el mismo orden aquí (período -> colaboradores ->
// evaluaciones) no puede haber un ciclo de esperas; al revés, sí.
async function bloquearColaboradores(client) {
  await client.query(`SET LOCAL lock_timeout = '${ESPERA_BLOQUEO}'`);
  try {
    await client.query('SELECT id FROM public.config_periodo ORDER BY id FOR SHARE');
    await client.query('LOCK TABLE public.colaboradores IN EXCLUSIVE MODE');
  } catch (e) {
    throw traducirBloqueo(e);
  }
}

// Un 55P03 (lock_timeout) o un 40P01 (interbloqueo) en cualquier punto de la
// transacción es «hay otra operación en curso», no un 500.
function traducirBloqueo(e) {
  if (e?.code === '55P03' || e?.code === '40P01') return new AppError(409, OCUPADO);
  return e;
}

// Foto del estado que necesita el planificador, leída con el client de la
// transacción (con la tabla ya bloqueada, en la confirmación).
async function leerContexto(client) {
  // En serie: un mismo client de pg no ejecuta consultas en paralelo.
  // fecha_ingreso como texto: un DATE llega como Date de JS y nunca sería
  // igual a la cadena del archivo (contaría como cambio en cada carga).
  const colaboradores = await client.query(
    `SELECT cedula, nombre_completo, correo, cargo, area, nivel, region, ciudad,
            correo_evaluador, formato_codigo, rol::text AS rol,
            to_char(fecha_ingreso, 'YYYY-MM-DD') AS fecha_ingreso,
            activo_app, origen::text AS origen, es_muestra
       FROM colaboradores ORDER BY cedula`);
  const formatos = await client.query('SELECT codigo, activo FROM formatos ORDER BY codigo');
  const empresa = await client.query('SELECT dominios_correo FROM config_empresa LIMIT 1');
  const enCurso = await client.query(
    `SELECT e.id, e.periodo_id, e.cedula, e.cedula_evaluador_actual, e.estado::text AS estado
       FROM evaluaciones e JOIN config_periodo p ON p.id = e.periodo_id
      WHERE p.estado = 'activo' ORDER BY e.id`);
  return {
    colaboradores: colaboradores.rows,
    formatos: formatos.rows,
    dominios: empresa.rows[0]?.dominios_correo || [],
    rolesQuePuedenEvaluar: asignaciones.ROLES_QUE_PUEDEN_EVALUAR,
    enCurso: enCurso.rows,
  };
}

// Escribe el plan. Si un núcleo de asignaciones rechaza algo que el plan dio
// por bueno (p. ej. un formato desactivado justo ahora), lanza y la
// transacción entera se revierte: nunca un plan aplicado a medias.
// `tocadas` (opcional) es el Set del llamador y se llena A MEDIDA que se
// escribe: si algo falla a mitad, el llamador invalida igual lo que alcanzó a
// tocarse (invalidar de más solo cuesta una consulta).
async function aplicarPlan(client, plan, { usuario, motivo, tocadas = new Set() }) {
  const aplicables = plan.filas.filter((f) => f.aplicar && f.accion !== 'sin_cambios');

  // 1. Personas. El origen lo decide el plan: el de la operación en un alta;
  // en una modificación, solo la transición csv -> sincronizado. Igual
  // es_muestra: solo la transición true -> false de la sincronización (BM-01).
  for (const f of aplicables) {
    const { persona, activo, origen } = f.aplicar;
    if (f.accion === 'alta') {
      if (!origen) throw new Error(`El alta de ${f.cedula} no trae origen en el plan`);
      const cols = Object.keys(COLUMNAS_PERSONA);
      await client.query(
        `INSERT INTO colaboradores (cedula, ${cols.join(', ')}, activo_app, origen, sincronizado_en)
         VALUES ($1, ${cols.map((c, i) => `$${i + 2}${COLUMNAS_PERSONA[c]}`).join(', ')},
                 $${cols.length + 2}, $${cols.length + 3}::origen_colaborador, now())`,
        [f.cedula, ...cols.map((c) => persona[c] ?? null), activo, origen]);
    } else {
      const cols = Object.keys(persona);
      const valores = cols.map((c) => persona[c]);
      const sets = cols.map((c, i) => `${c} = $${i + 2}${COLUMNAS_PERSONA[c]}`);
      sets.push(`activo_app = $${cols.length + 2}`, 'sincronizado_en = now()');
      if (origen) sets.push(`origen = $${cols.length + 3}::origen_colaborador`);
      if (f.aplicar.deja_de_ser_muestra) sets.push('es_muestra = FALSE');
      await client.query(`UPDATE colaboradores SET ${sets.join(', ')} WHERE cedula = $1`,
        [f.cedula, ...valores, activo, ...(origen ? [origen] : [])]);
    }
    tocadas.add(f.cedula);
  }

  // 2. Asignaciones, por los núcleos compartidos.
  let evaluacionesActualizadas = 0;
  for (const f of aplicables) {
    if (f.aplicar.formato) {
      await asignaciones.aplicarFormato(client, { cedula: f.cedula, formatoCodigo: f.aplicar.formato, usuario });
    }
    if (f.aplicar.evaluador) {
      const r = await asignaciones.aplicarEvaluador(client, {
        cedula: f.cedula, correoEvaluadorNuevo: f.aplicar.evaluador, usuario, motivo });
      // Invariante (CSV-03/CSV-V01): con períodos y colaboradores bloqueados,
      // el núcleo resuelve la misma persona y mueve las mismas evaluaciones
      // que fijó el plan. Si no, algo lo esquivó: se revierte todo.
      const esperadas = f.aplicar.evaluaciones_reasignadas || [];
      if (String(r.correo_evaluador).toLowerCase() !== f.aplicar.evaluador
          || r.evaluaciones_actualizadas !== esperadas.length) {
        throw new Error(`La reasignación de ${f.cedula} no coincide con el plan confirmado`);
      }
      evaluacionesActualizadas += r.evaluaciones_actualizadas;
    }
  }

  // 2b. Cambios de correo: quienes tenían a esa persona como evaluadora la
  // siguen (asignaciones.service::seguirCambioDeCorreo, 2026-10-29). Después
  // de las asignaciones explícitas del archivo, que mandan sobre esto: así,
  // quien recibió un evaluador en su propia fila ya no apunta al correo viejo.
  // Invariante como en CSV-V01: arrastra exactamente a quienes fijó el plan.
  const ordenadas = (l) => [...l].sort();
  for (const f of aplicables) {
    if (f.accion === 'alta' || f.aplicar.persona?.correo === undefined) continue;
    const anterior = f.cambios.find((c) => c.campo === 'correo')?.antes;
    const r = await asignaciones.seguirCambioDeCorreo(client, {
      cedula: f.cedula, correoAnterior: anterior, usuario, motivo: `${motivo}: el evaluador cambió de correo` });
    if (JSON.stringify(ordenadas(r.seguidos)) !== JSON.stringify(ordenadas(f.aplicar.evaluados_siguen || []))
        || r.evaluaciones_actualizadas !== (f.aplicar.evaluaciones_por_seguimiento || []).length) {
      throw new Error(`El cambio de correo de ${f.cedula} no arrastra a los evaluados del plan confirmado`);
    }
    evaluacionesActualizadas += r.evaluaciones_actualizadas;
  }

  // 3. Bajas implícitas (solo la sincronización las pide). `origen` y
  // `es_muestra` en el WHERE repiten la regla del plan: con la tabla
  // bloqueada no debería cambiar nada, pero si una fila que no es de la
  // fuente llegara aquí, no se toca y se revierte todo.
  for (const b of plan.bajasImplicitas) {
    const r = await client.query(
      `UPDATE colaboradores SET activo_app = FALSE, sincronizado_en = now()
        WHERE cedula = $1 AND origen = 'sincronizado' AND NOT es_muestra`, [b.cedula]);
    if (r.rowCount !== 1) throw new Error(`La baja implícita de ${b.cedula} no coincide con el plan confirmado`);
    tocadas.add(b.cedula);
  }
  return { tocadas, evaluacionesActualizadas };
}

module.exports = { ESPERA_BLOQUEO, OCUPADO, bloquearColaboradores, traducirBloqueo, leerContexto, aplicarPlan };
