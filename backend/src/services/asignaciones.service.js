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

// ROLES QUE PUEDEN EVALUAR — predicado ÚNICO del sistema.
//
// No es una lista de preferencia: se deriva del RBAC. Poder evaluar significa
// poder ejecutar PATCH /evaluaciones/:id y marcar-lista, que en routes/index.js
// están protegidos con `evaluadorOAdmin` — exactamente estos tres roles.
// 'lectura' y rol NULL quedan fuera porque el enrutador ya se lo impide.
//
// Antes convivían DOS reglas: esta y otra en usuarios.service.js que exigía
// rol exactamente 'evaluador'. Con aquella, el administrador de Desarrollo
// Organizacional no podía figurar como evaluador de su propio equipo, aunque
// el sistema sí le dejaba abrir y completar el formulario. Era una cuarta
// lista paralela que contradecía al enrutador.
const ROLES_QUE_PUEDEN_EVALUAR = ['evaluador', 'administrador', 'superadministrador'];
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
      `El evaluador debe tener rol evaluador (o administrador/superadministrador); ${evaluador.correo} tiene rol ${evaluador.rol || 'ninguno'}`);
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
async function aplicarEvaluador(client, { cedula, correoEvaluadorNuevo, usuario, motivo }) {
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

  // Cédula del evaluador ANTERIOR: es lo que compara propagarReasignacion para
  // decidir si hubo cambio real de persona.
  const { rows: prev } = actual.correo_evaluador
    ? await client.query(`SELECT cedula FROM colaboradores WHERE lower(correo)=lower($1)`,
        [actual.correo_evaluador])
    : { rows: [] };
  const cedulaAnterior = prev[0]?.cedula || null;

  await client.query(
    `UPDATE colaboradores SET correo_evaluador=$2, jefe_reporte=$3 WHERE cedula=$1`,
    [cedula, evaluador.correo, evaluador.nombre_completo]);

  const afectadas = await evaluacionesRepo.propagarReasignacion(client, {
    cedula, cedulaAnterior, cedulaNueva: evaluador.cedula,
    correoAnterior: actual.correo_evaluador, correoNuevo: evaluador.correo,
    jefeNuevo: evaluador.nombre_completo, usuario,
    motivo: motivo || 'Asignación manual del administrador' });

  await bitacora(client, usuario, 'asignar_evaluador', {
    cedula, evaluador_anterior: actual.correo_evaluador, evaluador_nuevo: evaluador.correo,
    evaluaciones_actualizadas: afectadas.length });

  return { cedula, correo_evaluador: evaluador.correo, jefe_reporte: evaluador.nombre_completo,
            evaluaciones_actualizadas: afectadas.length };
}

// Núcleo compartido de la asignación de FORMATO (mismo motivo que arriba).
// A diferencia del evaluador, NO propaga: la evaluación ya instanciada
// snapshoteó su formato y sus pesos.
async function aplicarFormato(client, { cedula, formatoCodigo, usuario }) {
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
  listar: (filtros) => repo.listarAsignables(filtros),
  evaluadoresValidos: () => repo.listarEvaluadoresValidos(),
  sinEvaluador: () => repo.listarAsignables({ estado: 'sin_evaluador', limit: 5000 }),
  sinFormato: () => repo.listarAsignables({ estado: 'sin_formato', limit: 5000 }),
  formatoInactivo: () => repo.listarAsignables({ estado: 'formato_inactivo', limit: 5000 }),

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
  aplicarEvaluador,
  aplicarFormato,
  ROLES_QUE_PUEDEN_EVALUAR,
};
