// ============================================================================
// services/asignaciones.service.js — Asignación de evaluadores por el admin
// (Fase 4: generalización — antes esta relación SOLO llegaba heredada de la
// sincronización con la base maestra corporativa de Tipti, RF-03).
// ----------------------------------------------------------------------------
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

const ROLES_EVALUADOR_VALIDO = ['evaluador', 'administrador', 'superadministrador'];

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
  if (!ROLES_EVALUADOR_VALIDO.includes(evaluador.rol)) {
    throw new AppError(400,
      `El evaluador debe tener rol evaluador (o administrador/superadministrador); ${evaluador.correo} tiene rol ${evaluador.rol || 'ninguno'}`);
  }
  return evaluador;
}

module.exports = {
  listar: (filtros) => repo.listarEvaluables(filtros),
  evaluadoresValidos: () => repo.listarEvaluadoresValidos(),
  sinEvaluador: () => repo.listarEvaluables({ estado: 'sin', limit: 5000 }),

  asignarIndividual: async (cedula, correoEvaluadorNuevo, usuario, motivo) => {
    return db.tx(async (client) => {
      const { rows } = await client.query(
        `SELECT * FROM colaboradores WHERE cedula = $1 FOR UPDATE`, [cedula]);
      const actual = rows[0];
      if (!actual) throw new AppError(404, 'Colaborador no encontrado');
      if (!actual.formato_codigo) {
        throw new AppError(400, 'Este colaborador no tiene formato asignado: no es evaluable');
      }

      if (!correoEvaluadorNuevo) {
        await client.query(
          `UPDATE colaboradores SET correo_evaluador=NULL, jefe_reporte=NULL WHERE cedula=$1`, [cedula]);
        await bitacora(client, usuario, 'quitar_evaluador',
          { cedula, evaluador_anterior: actual.correo_evaluador });
        return { cedula, correo_evaluador: null, jefe_reporte: null, evaluaciones_actualizadas: 0 };
      }

      const evaluador = await validarEvaluador(correoEvaluadorNuevo, client);
      if (evaluador.correo.toLowerCase() === actual.correo.toLowerCase()) {
        throw new AppError(400, 'Un colaborador no puede ser su propio evaluador');
      }

      await client.query(
        `UPDATE colaboradores SET correo_evaluador=$2, jefe_reporte=$3 WHERE cedula=$1`,
        [cedula, evaluador.correo, evaluador.nombre_completo]);

      const afectadas = await evaluacionesRepo.propagarReasignacion(client, {
        cedula, correoAnterior: actual.correo_evaluador, correoNuevo: evaluador.correo,
        jefeNuevo: evaluador.nombre_completo, usuario,
        motivo: motivo || 'Asignación manual del administrador' });

      await bitacora(client, usuario, 'asignar_evaluador', {
        cedula, evaluador_anterior: actual.correo_evaluador, evaluador_nuevo: evaluador.correo,
        evaluaciones_actualizadas: afectadas.length });

      return { cedula, correo_evaluador: evaluador.correo, jefe_reporte: evaluador.nombre_completo,
                evaluaciones_actualizadas: afectadas.length };
    });
  },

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
        if (!actual || !actual.activo_app || !actual.formato_codigo) {
          omitidos.push({ cedula, motivo: 'no evaluable o inactivo' });
          continue;
        }
        if (actual.correo.toLowerCase() === evaluador.correo.toLowerCase()) {
          omitidos.push({ cedula, motivo: 'no puede ser su propio evaluador' });
          continue;
        }

        await client.query(
          `UPDATE colaboradores SET correo_evaluador=$2, jefe_reporte=$3 WHERE cedula=$1`,
          [cedula, evaluador.correo, evaluador.nombre_completo]);

        const afectadas = await evaluacionesRepo.propagarReasignacion(client, {
          cedula, correoAnterior: actual.correo_evaluador, correoNuevo: evaluador.correo,
          jefeNuevo: evaluador.nombre_completo, usuario,
          motivo: 'Asignación masiva del administrador' });

        asignados += 1;
        evaluacionesActualizadas += afectadas.length;
      }

      await bitacora(client, usuario, 'asignar_evaluador_masivo', {
        evaluador: evaluador.correo, asignados, omitidos: omitidos.length,
        evaluaciones_actualizadas: evaluacionesActualizadas });

      return { evaluador: evaluador.correo, asignados, omitidos,
                evaluaciones_actualizadas: evaluacionesActualizadas };
    });
  },
};
