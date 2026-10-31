// ============================================================================
// services/asignaciones.service.js — Asignación de FORMATO y EVALUADOR por el
// admin (Fase 4: generalización — antes ambas relaciones SOLO llegaban
// heredadas de la sincronización con la base maestra corporativa, RF-03).
// ----------------------------------------------------------------------------
// Las dos mitades de la EVALUABILIDAD (formato válido Y evaluador asignado,
// ver utils/evaluabilidad.util.js) se gestionan desde la misma pantalla,
// porque los colaboradores son SOLO DATA: no tienen perfil editable donde
// pudiera vivir el formato.
//
// DIFERENCIA DELIBERADA entre las dos asignaciones:
//   * Evaluador: se PROPAGA al período activo (propagarReasignacion) — cambiar
//     de evaluador no invalida nada de lo ya calificado.
//   * Formato: NO se propaga NUNCA. La evaluación ya instanciada snapshoteó su
//     formato y sus pesos; sus objetivos y competencias capturados pertenecen
//     a la estructura del formato viejo. Reescribirlo dejaría la evaluación
//     incoherente consigo misma. El formato aplica hacia adelante, a los
//     períodos que se generen después (se avisa cuando hay evaluación viva).
//
// Modelo: un evaluador por colaborador (jefe→colaborador), como ya era.
// Reutiliza EXACTAMENTE la misma propagación que la sincronización:
//   * colaboradores.correo_evaluador/jefe_reporte = fuente de verdad hacia
//     adelante (próximos períodos que se generen).
//   * Se propaga SOLO a evaluaciones del período con estado='activo'
//     (RB-05/RB-06); las cerradas/históricas conservan su evaluador intacto.
//   * Cada evaluación afectada deja una fila en historial_reasignacion.
//   * Queda bitácora del cambio (RF-07).
// "Quitar" evaluador (correo_evaluador=null): limpia la asignación para
// períodos FUTUROS únicamente. evaluaciones.correo_evaluador_actual es
// NOT NULL — no existe forma de dejar "sin evaluador" una evaluación ya
// instanciada, así que quitar NO propaga ni toca evaluaciones existentes.
// ============================================================================
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const repo = require('../repositories/colaboradores.repo');
const evaluacionesRepo = require('../repositories/evaluaciones.repo');
const { rolesCon } = require('../config/permisos');
const { mensajeEvaluadosHuerfanos } = require('../utils/evaluabilidad.util');

// ROLES QUE PUEDEN EVALUAR — predicado ÚNICO del sistema.
//
// No es una lista de preferencia: se DERIVA del permiso 'evaluaciones.editar'
// de config/permisos.js, que es el que protege PATCH /evaluaciones/:id y
// marcar-lista. Poder evaluar ES poder ejecutar esas rutas. 'lectura', el
// superadministrador y rol NULL quedan fuera porque el permiso no los incluye.
//
// Antes esta lista estaba escrita a mano (e incluía al superadministrador, que
// hoy no puede tocar evaluaciones), y antes aún convivía con otra en
// usuarios.service.js que exigía rol exactamente 'evaluador'. Derivarla hace
// imposible que vuelva a contradecir al enrutador.
const ROLES_QUE_PUEDEN_EVALUAR = rolesCon('evaluaciones.editar');
// Cuentas de sistema: gestionan el ciclo, no son sujetos de evaluación — el
// mismo criterio que colaboradores.repo.js::SUJETO_EVALUACION aplica en SQL.
const ROLES_SISTEMA = ['administrador', 'superadministrador'];

async function bitacora(client, usuario, accion, detalle) {
  await client.query(
    `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,$2,$3)`,
    [usuario, accion, JSON.stringify(detalle)]);
}

async function validarEvaluador(correo, client) {
  if (!correo || !correo.trim()) throw new AppError(400, 'Debe indicar el correo del evaluador');
  const { rows } = await client.query(
    `SELECT cedula, nombre_completo, correo, rol
       FROM colaboradores WHERE lower(correo) = lower($1) AND activo_app`, [correo.trim()]);
  const evaluador = rows[0];
  if (!evaluador) throw new AppError(400, 'El evaluador indicado no existe o está inactivo');
  if (!ROLES_QUE_PUEDEN_EVALUAR.includes(evaluador.rol)) {
    throw new AppError(400,
      `El evaluador debe tener rol ${ROLES_QUE_PUEDEN_EVALUAR.join(' o ')}; ` +
      `${evaluador.correo} tiene rol ${evaluador.rol || 'ninguno'}`);
  }
  return evaluador;
}

// ----------------------------------------------------------------------------
// NÚCLEO COMPARTIDO de la asignación de evaluador (H7).
//
// Recibe el `client` de la transacción del llamador para que CUALQUIER camino
// que cambie el evaluador —esta pantalla o la de gestión de usuarios— pase por
// aquí: valida, actualiza colaboradores, PROPAGA al período activo y deja
// bitácora. La propagación vive en una única función
// (evaluacionesRepo.propagarReasignacion) y esto garantiza que nadie la
// esquive: la pantalla de Usuarios escribía correo_evaluador por su cuenta, sin
// propagar ni registrar historial_reasignacion.
// ----------------------------------------------------------------------------
// Orden común de todas las asignaciones: período antes de cualquier colaborador.
async function bloquearPeriodoActivo(client) {
  await client.query("SELECT id FROM public.config_periodo WHERE estado='activo' FOR SHARE");
}

// Misma traducción que activación/réplica: un bloqueo temporal se puede reintentar.
async function editarEnTx(fn) {
  try {
    return await db.tx(async client => {
      await client.query("SET LOCAL lock_timeout = '5s'");
      return fn(client);
    });
  } catch (e) {
    if (['40P01', '55P03'].includes(e.code)) throw new AppError(409, 'Hay otra operación en curso; intenta de nuevo');
    throw e;
  }
}

async function aplicarEvaluador(client, { cedula, correoEvaluadorNuevo, usuario, motivo }) {
  await bloquearPeriodoActivo(client);
  const { rows } = await client.query(
    `SELECT * FROM colaboradores WHERE cedula = $1 FOR UPDATE`, [cedula]);
  const actual = rows[0];
  if (!actual) throw new AppError(404, 'Colaborador no encontrado');

  if (!correoEvaluadorNuevo) {
    await client.query(
      `UPDATE colaboradores SET correo_evaluador=NULL, jefe_reporte=NULL WHERE cedula=$1`, [cedula]);
    await bitacora(client, usuario, 'quitar_evaluador',
      { cedula, evaluador_anterior: actual.correo_evaluador });
    return { cedula, correo_evaluador: null, jefe_reporte: null, evaluaciones_actualizadas: 0 };
  }

  const evaluador = await validarEvaluador(correoEvaluadorNuevo, client);
  if (evaluador.cedula === actual.cedula) {
    throw new AppError(400, 'Un colaborador no puede ser su propio evaluador');
  }

  await client.query(
    `UPDATE colaboradores SET correo_evaluador=$2, jefe_reporte=$3 WHERE cedula=$1`,
    [cedula, evaluador.correo, evaluador.nombre_completo]);

  // El evaluador anterior de cada evaluación lo toma propagarReasignacion de
  // la propia evaluación: deducirlo de actual.correo_evaluador fallaba cuando
  // ese correo ya no era de nadie (ver evaluaciones.repo.js).
  const afectadas = await evaluacionesRepo.propagarReasignacion(client, {
    cedula, cedulaNueva: evaluador.cedula, correoNuevo: evaluador.correo,
    jefeNuevo: evaluador.nombre_completo, usuario,
    motivo: motivo || 'Asignación manual del administrador' });

  await bitacora(client, usuario, 'asignar_evaluador', {
    cedula, evaluador_anterior: actual.correo_evaluador, evaluador_nuevo: evaluador.correo,
    evaluaciones_actualizadas: afectadas.length });

  return { cedula, correo_evaluador: evaluador.correo, jefe_reporte: evaluador.nombre_completo,
            evaluaciones_actualizadas: afectadas.length };
}

// ----------------------------------------------------------------------------
// CAMBIO DE CORREO DE UNA CUENTA: sus evaluados la siguen (2026-10-29).
//
// colaboradores.correo_evaluador es un PUNTERO por correo a una persona. Si
// esa persona cambia de correo y el puntero no la sigue, sus evaluados apuntan
// a un correo que ya no es de nadie: activar() no les generaba evaluación (y
// no lo decía), y si después otra cuenta recibía ese correo, la heredaba como
// evaluadora sin que nadie lo decidiera.
//
// Lo llama, en la MISMA transacción y DESPUÉS de escribir el correo nuevo,
// todo camino que cambie el correo de una cuenta: gestión de usuarios y de
// administradores (usuarios.service.js) y la réplica (CSV y sincronización,
// replica.service.js). Cada evaluado pasa por aplicarEvaluador: validación,
// propagación al período activo (que normalmente no mueve nada: las
// evaluaciones van por CÉDULA y la persona es la misma) y su bitácora.
// Los llamadores ya tienen la tabla bloqueada (bloquearColaboradores): así dos
// cambios de correo no se interbloquean ni leen un correo anterior obsoleto.
//
// Si la cuenta ya NO puede evaluar (inactiva o sin permiso), aplicarEvaluador
// la rechazaría y el cambio de correo fallaría por algo ajeno. En ese caso el
// puntero se actualiza igual —sigue siendo la misma persona, y así nadie
// hereda el correo viejo—, con su bitácora; esos evaluados siguen sin un
// evaluador válido y activar() los informa como 'evaluador_no_valido'.
//
// Devuelve las cédulas que siguieron el cambio (la réplica las compara con su
// plan confirmado).
// ----------------------------------------------------------------------------
async function seguirCambioDeCorreo(client, { cedula, correoAnterior, usuario, motivo }) {
  const { rows: [cuenta] } = await client.query(
    `SELECT cedula, correo, nombre_completo, rol, activo_app FROM colaboradores WHERE cedula = $1`, [cedula]);
  if (!cuenta || !correoAnterior || cuenta.correo.toLowerCase() === String(correoAnterior).toLowerCase()) {
    return { seguidos: [], evaluaciones_actualizadas: 0 };
  }
  const { rows: evaluados } = await client.query(
    `SELECT cedula FROM colaboradores
      WHERE lower(correo_evaluador) = lower($1) AND cedula <> $2
      ORDER BY cedula FOR UPDATE`, [correoAnterior, cedula]);
  if (!evaluados.length) return { seguidos: [], evaluaciones_actualizadas: 0 };

  const puedeEvaluar = cuenta.activo_app && ROLES_QUE_PUEDEN_EVALUAR.includes(cuenta.rol);
  let evaluacionesActualizadas = 0;
  for (const e of evaluados) {
    if (puedeEvaluar) {
      // Normalmente no mueve nada del período activo (las evaluaciones van por
      // cédula y la persona es la misma), pero si una evaluación activa tenía
      // OTRO evaluador (p. ej. un período reabierto), pasa a esta persona, como
      // en cualquier asignación. Se cuenta, y la réplica lo exige en su plan
      // (CE-02 de la revisión 2026-10-29-correo-evaluador).
      const r = await aplicarEvaluador(client, { cedula: e.cedula, correoEvaluadorNuevo: cuenta.correo, usuario,
        motivo: motivo || 'El evaluador cambió de correo' });
      evaluacionesActualizadas += r.evaluaciones_actualizadas;
    } else {
      await client.query(
        `UPDATE colaboradores SET correo_evaluador = $2, jefe_reporte = $3 WHERE cedula = $1`,
        [e.cedula, cuenta.correo, cuenta.nombre_completo]);
    }
  }
  await bitacora(client, usuario, 'seguir_cambio_correo_evaluador', {
    cedula, evaluados: evaluados.length, evaluaciones_actualizadas: evaluacionesActualizadas,
    via: puedeEvaluar ? 'aplicarEvaluador' : 'solo_puntero_evaluador_no_valido' });
  return { seguidos: evaluados.map((e) => e.cedula), evaluaciones_actualizadas: evaluacionesActualizadas };
}

// Evaluados HUÉRFANOS de un correo (CE-03): apuntan a él como evaluador y no
// es de ninguna cuenta. Ocupar ese correo (crear una cuenta o cambiarle el
// correo a otra) se rechaza mientras existan: la cuenta los heredaría sin que
// nadie lo decidiera. `cliente` es el client de la transacción del llamador, o
// el pool si no hay transacción (alta manual).
//
// Sin carrera práctica entre comprobar y ocupar: ningún camino de la
// aplicación crea punteros a un correo sin dueño (aplicarEvaluador exige que
// la cuenta exista y la carga valida el evaluador); solo pueden venir de datos
// anteriores a 2026-10-29 o de SQL directo.
async function evaluadosHuerfanosDe(cliente, correo) {
  const { rows } = await cliente.query(
    `SELECT c.cedula, c.nombre_completo FROM colaboradores c
      WHERE lower(c.correo_evaluador) = lower($1)
        AND NOT EXISTS (SELECT 1 FROM colaboradores ev WHERE lower(ev.correo) = lower($1))
      ORDER BY c.cedula`, [String(correo).trim()]);
  return rows;
}

async function rechazarSiHuerfanos(cliente, correo) {
  const huerfanos = await evaluadosHuerfanosDe(cliente, correo);
  if (huerfanos.length) {
    throw new AppError(400, `No se puede usar el correo ${String(correo).trim()}: ` +
      `${mensajeEvaluadosHuerfanos(huerfanos.map((h) => h.cedula))}.`,
    { evaluados_huerfanos: huerfanos.map((h) => ({ cedula: h.cedula, nombre: h.nombre_completo })) });
  }
}

// Núcleo compartido de la asignación de FORMATO (mismo motivo que arriba).
// A diferencia del evaluador, NO propaga: la evaluación ya instanciada
// snapshoteó su formato y sus pesos.
async function aplicarFormato(client, { cedula, formatoCodigo, usuario }) {
  await bloquearPeriodoActivo(client);
  const { rows } = await client.query(
    `SELECT * FROM colaboradores WHERE cedula = $1 FOR UPDATE`, [cedula]);
  const actual = rows[0];
  if (!actual) throw new AppError(404, 'Colaborador no encontrado');
  if (ROLES_SISTEMA.includes(actual.rol)) {
    throw new AppError(400,
      'Las cuentas de administración no son sujetos de evaluación: no llevan formato');
  }

  if (!formatoCodigo) {
    await repo.asignarFormato(client, cedula, null);
    await bitacora(client, usuario, 'quitar_formato',
      { cedula, formato_anterior: actual.formato_codigo });
    return { cedula, formato_codigo: null, advertencia:
      'Sin formato, este colaborador no generará evaluaciones en los próximos períodos.' };
  }

  const formato = await validarFormato(formatoCodigo, client);
  await repo.asignarFormato(client, cedula, formato.codigo);

  const enCurso = await evaluacionesEnCurso(client, cedula);
  const advertencia = enCurso.length
    ? `Tiene ${enCurso.length} evaluación(es) en el período activo con formato ` +
      `${enCurso[0].formato_codigo}: conservan ese formato y sus ponderaciones. ` +
      `El formato ${formato.codigo} aplica desde el próximo período que se genere.`
    : null;

  await bitacora(client, usuario, 'asignar_formato', {
    cedula, formato_anterior: actual.formato_codigo, formato_nuevo: formato.codigo,
    evaluaciones_en_curso_sin_tocar: enCurso.length });

  return { cedula, formato_codigo: formato.codigo, formato_nombre: formato.nombre, advertencia };
}

// Espejo de validarEvaluador para el formato. La FK colaboradores.formato_codigo
// -> formatos(codigo) ya impide apuntar a un formato inexistente, pero un error
// de integridad no es un mensaje para el usuario: la validación explícita da el
// motivo en español y distingue "no existe" de "está desactivado".
async function validarFormato(codigo, client) {
  if (!codigo || !codigo.trim()) throw new AppError(400, 'Debe indicar el código del formato');
  const { rows } = await client.query(
    `SELECT codigo, nombre, activo FROM formatos WHERE codigo = $1`, [codigo.trim()]);
  const formato = rows[0];
  if (!formato) throw new AppError(400, `El formato ${codigo} no existe`);
  if (!formato.activo) {
    throw new AppError(400,
      `El formato ${formato.codigo} está desactivado: reactívalo en Formatos antes de asignarlo`);
  }
  return formato;
}

// Evaluaciones YA instanciadas del colaborador en el período activo. No se
// tocan al cambiar el formato (ver cabecera): solo se informan, para que el
// admin sepa que el cambio no afecta al período en curso.
async function evaluacionesEnCurso(client, cedula) {
  const { rows } = await client.query(
    `SELECT e.id, e.formato_codigo, p.anio, p.numero_periodo
       FROM evaluaciones e JOIN config_periodo p ON p.id = e.periodo_id
      WHERE e.cedula = $1 AND p.estado = 'activo'`, [cedula]);
  return rows;
}

module.exports = {
  guardar: async (cedula, datos, usuario) => {
    if (!Object.hasOwn(datos, 'formato_codigo') || !Object.hasOwn(datos, 'correo_evaluador')
        || Object.keys(datos).some(k => !['formato_codigo', 'correo_evaluador'].includes(k))
        || ![datos.formato_codigo, datos.correo_evaluador].every(v => v === null || (typeof v === 'string' && v.trim()))) {
      throw new AppError(400, 'Indique formato y evaluador (texto o null)');
    }
    return editarEnTx(async client => {
      await bloquearPeriodoActivo(client);
      await client.query('SELECT id FROM public.config_periodo ORDER BY id FOR SHARE');
      await client.query('LOCK TABLE public.colaboradores IN EXCLUSIVE MODE');
      const { rows: [actual] } = await client.query('SELECT * FROM colaboradores WHERE cedula=$1 FOR UPDATE', [cedula]);
      if (!actual) throw new AppError(404, 'Colaborador no encontrado');
      if (ROLES_SISTEMA.includes(actual.rol)) throw new AppError(400, 'Cuenta de sistema');
      // Comparación normalizada como la de los núcleos (trim; el correo sin
      // distinguir mayúsculas): un valor igual no debe dejar en bitácora un
      // cambio que no ocurrió.
      const formatoNuevo = datos.formato_codigo?.trim() || null;
      const correoNuevo = datos.correo_evaluador?.trim() || null;
      let formato = {};
      if ((actual.formato_codigo || null) !== formatoNuevo) formato = await aplicarFormato(client, { cedula, formatoCodigo: formatoNuevo, usuario });
      if ((actual.correo_evaluador || '').toLowerCase() !== (correoNuevo || '').toLowerCase()) {
        await aplicarEvaluador(client, { cedula, correoEvaluadorNuevo: correoNuevo, usuario });
      }
      return { cedula, advertencia: formato.advertencia || null };
    });
  },
  marcarNoSujeto: async (cedula, datos, usuario) => {
    if (typeof datos.no_sujeto_evaluacion !== 'boolean' || typeof datos.motivo !== 'string'
        || datos.motivo.trim().length < 10 || datos.motivo.length > 1000
        || Object.keys(datos).some(k => !['no_sujeto_evaluacion', 'motivo'].includes(k))) {
      throw new AppError(400, 'Indique una marca booleana y un motivo de 10 a 1000 caracteres');
    }
    return editarEnTx(async client => {
      // Compartido con activar(): también cubre el caso sin período activo aún.
      await repo.bloquearSujetos(client);
      await bloquearPeriodoActivo(client);
      await client.query('SELECT id FROM public.config_periodo ORDER BY id FOR SHARE');
      await client.query('LOCK TABLE public.colaboradores IN EXCLUSIVE MODE');
      const { rows: [actual] } = await client.query('SELECT * FROM colaboradores WHERE cedula=$1 FOR UPDATE', [cedula]);
      if (!actual) throw new AppError(404, 'Colaborador no encontrado');
      if (ROLES_SISTEMA.includes(actual.rol)) throw new AppError(400, 'Cuenta de sistema');
      if (actual.no_sujeto_evaluacion === datos.no_sujeto_evaluacion) return { cedula, no_sujeto_evaluacion: actual.no_sujeto_evaluacion };
      if (datos.no_sujeto_evaluacion && (await evaluacionesEnCurso(client, cedula)).length) {
        throw new AppError(409, 'Tiene una evaluación en el período activo; resuelva ese período antes de marcarlo');
      }
      await client.query('UPDATE colaboradores SET no_sujeto_evaluacion=$2 WHERE cedula=$1', [cedula, datos.no_sujeto_evaluacion]);
      await bitacora(client, usuario, 'cambiar_no_sujeto_evaluacion', { cedula, anterior: actual.no_sujeto_evaluacion, nuevo: datos.no_sujeto_evaluacion, motivo: datos.motivo.trim() });
      return { cedula, no_sujeto_evaluacion: datos.no_sujeto_evaluacion };
    });
  },
  listar: (filtros) => repo.listarAsignables({ ...filtros, rolesEvaluador: ROLES_QUE_PUEDEN_EVALUAR }),
  evaluadoresValidos: () => repo.listarEvaluadoresValidos(ROLES_QUE_PUEDEN_EVALUAR),
  sinEvaluador: () => repo.listarAsignables({ estado: 'sin_evaluador', limit: 5000, rolesEvaluador: ROLES_QUE_PUEDEN_EVALUAR }),
  sinFormato: () => repo.listarAsignables({ estado: 'sin_formato', limit: 5000, rolesEvaluador: ROLES_QUE_PUEDEN_EVALUAR }),
  formatoInactivo: () => repo.listarAsignables({ estado: 'formato_inactivo', limit: 5000, rolesEvaluador: ROLES_QUE_PUEDEN_EVALUAR }),

  // NO se exige formato previo: imponía un orden artificial (formato primero,
  // evaluador después) sobre datos que el admin está construyendo en la misma
  // pantalla. La evaluabilidad se decide al activar el período, que avisa de
  // las dos carencias por separado.
  asignarIndividual: async (cedula, correoEvaluadorNuevo, usuario, motivo) =>
    db.tx((client) => aplicarEvaluador(client, { cedula, correoEvaluadorNuevo, usuario, motivo })),

  // Asignación masiva: misma lógica, colaborador por colaborador, dentro de
  // UNA transacción. Cédulas inelegibles (no evaluables, inactivas, o el
  // propio evaluador) se omiten sin abortar el resto — se informan en `omitidos`.
  asignarMasivo: async (cedulas, correoEvaluadorNuevo, usuario) => {
    if (!Array.isArray(cedulas) || !cedulas.length) {
      throw new AppError(400, 'Debe indicar al menos un colaborador');
    }
    return db.tx(async (client) => {
      await bloquearPeriodoActivo(client);
      const evaluador = await validarEvaluador(correoEvaluadorNuevo, client);
      let asignados = 0;
      let evaluacionesActualizadas = 0;
      const omitidos = [];

      for (const cedula of cedulas) {
        const { rows } = await client.query(
          `SELECT * FROM colaboradores WHERE cedula = $1 FOR UPDATE`, [cedula]);
        const actual = rows[0];
        if (!actual || !actual.activo_app) {
          omitidos.push({ cedula, motivo: !actual ? 'no existe' : 'inactivo' });
          continue;
        }
        if (actual.cedula === evaluador.cedula) {
          omitidos.push({ cedula, motivo: 'no puede ser su propio evaluador' });
          continue;
        }

        // Mismo núcleo que la asignación individual: una sola implementación
        // de la propagación para todos los caminos (H7).
        const r = await aplicarEvaluador(client, {
          cedula, correoEvaluadorNuevo: evaluador.correo, usuario,
          motivo: 'Asignación masiva del administrador' });

        asignados += 1;
        evaluacionesActualizadas += r.evaluaciones_actualizadas;
      }

      await bitacora(client, usuario, 'asignar_evaluador_masivo', {
        evaluador: evaluador.correo, asignados, omitidos: omitidos.length,
        evaluaciones_actualizadas: evaluacionesActualizadas });

      return { evaluador: evaluador.correo, asignados, omitidos,
                evaluaciones_actualizadas: evaluacionesActualizadas };
    });
  },

  // --- Formato ------------------------------------------------------------
  // Mismo patrón que la asignación de evaluador (db.tx + FOR UPDATE +
  // bitácora), con la diferencia de fondo: NO propaga (ver cabecera). Pasar
  // formato_codigo = null quita el formato.
  asignarFormatoIndividual: async (cedula, formatoCodigo, usuario) =>
    db.tx((client) => aplicarFormato(client, { cedula, formatoCodigo, usuario })),

  // Asignación masiva de formato: UNA transacción, omitidos con motivo
  // explícito, UNA sola entrada de bitácora con el resumen.
  asignarFormatoMasivo: async (cedulas, formatoCodigo, usuario) => {
    if (!Array.isArray(cedulas) || !cedulas.length) {
      throw new AppError(400, 'Debe indicar al menos un colaborador');
    }
    return db.tx(async (client) => {
      await bloquearPeriodoActivo(client);
      const formato = await validarFormato(formatoCodigo, client);
      let asignados = 0;
      const omitidos = [];
      const conEvaluacionEnCurso = [];

      for (const cedula of cedulas) {
        const { rows } = await client.query(
          `SELECT * FROM colaboradores WHERE cedula = $1 FOR UPDATE`, [cedula]);
        const actual = rows[0];
        if (!actual) { omitidos.push({ cedula, motivo: 'no existe' }); continue; }
        if (!actual.activo_app) { omitidos.push({ cedula, motivo: 'inactivo' }); continue; }
        if (ROLES_SISTEMA.includes(actual.rol)) {
          omitidos.push({ cedula, motivo: 'cuenta de sistema, no se evalúa' });
          continue;
        }
        if (actual.formato_codigo === formato.codigo) {
          omitidos.push({ cedula, motivo: 'ya tenía ese formato' });
          continue;
        }

        await repo.asignarFormato(client, cedula, formato.codigo);
        const enCurso = await evaluacionesEnCurso(client, cedula);
        if (enCurso.length) conEvaluacionEnCurso.push(cedula);
        asignados += 1;
      }

      await bitacora(client, usuario, 'asignar_formato_masivo', {
        formato: formato.codigo, asignados, omitidos: omitidos.length,
        con_evaluacion_en_curso: conEvaluacionEnCurso.length });

      return { formato: formato.codigo, asignados, omitidos,
                con_evaluacion_en_curso: conEvaluacionEnCurso.length };
    });
  },

  // Núcleos compartidos: los usa la gestión de usuarios dentro de SU
  // transacción, para que no exista un segundo camino con garantías distintas.
  bloquearPeriodoActivo,
  aplicarEvaluador,
  aplicarFormato,
  seguirCambioDeCorreo,
  evaluadosHuerfanosDe,
  rechazarSiHuerfanos,
  ROLES_QUE_PUEDEN_EVALUAR,
};
