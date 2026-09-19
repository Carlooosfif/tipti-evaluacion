// ============================================================================
// services/usuarios.service.js — Gestión de usuarios por el administrador
// ----------------------------------------------------------------------------
// Modelo de autenticación (respetado aquí): el admin NO maneja contraseñas.
// Google OAuth valida la identidad; esta pantalla solo decide qué correo
// existe con qué rol y si está activo (ver auth.service.js). Reglas:
//   * rol SIEMPRE ∈ {evaluador, lectura} — nunca 'administrador' ni
//     'superadministrador' por esta vía, ni al crear ni al editar, sin
//     importar quién llame al endpoint (la validación vive aquí, no solo en
//     el RBAC del endpoint).
//   * El administrador único y el superadministrador (seed/código) nunca
//     aparecen en este listado y no pueden editarse ni desactivarse desde
//     esta pantalla.
//   * Un colaborador EVALUADO (rol NULL, la inmensa mayoría) tampoco es un
//     "usuario" para esta API: actualizar/cambiarEstado responden 404 como
//     si la cuenta no existiera, porque no existe como cuenta.
//   * correo del dominio corporativo y único (RB del login).
//   * Cada creación/edición/cambio de estado queda en bitácora (RF-07).
// ============================================================================
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const { GOOGLE_ALLOWED_DOMAIN } = require('../config/env');
const repo = require('../repositories/colaboradores.repo');
const empresaRepo = require('../repositories/empresa.repo');
const sesion = require('./sesion.service');
const asignaciones = require('./asignaciones.service');

const ROLES_GESTIONABLES = ['evaluador', 'lectura'];
const ROLES_PROTEGIDOS = ['administrador', 'superadministrador'];

// El dominio corporativo sale de config_empresa, igual que en el login
// (auth.service.js). Antes se leía de GOOGLE_ALLOWED_DOMAIN, una variable de
// entorno con 'tipti.market' por defecto: en una instalación para otro cliente,
// el login aceptaba su dominio pero la creación de usuarios seguía exigiendo el
// de Tipti. La variable queda solo como respaldo si la tabla llegara vacía.
async function validarCorreo(correo) {
  if (!correo || !correo.trim()) throw new AppError(400, 'El correo es obligatorio');
  const cfg = await empresaRepo.obtener();
  const dominio = `@${cfg?.dominio_correo || GOOGLE_ALLOWED_DOMAIN}`.toLowerCase();
  if (!correo.trim().toLowerCase().endsWith(dominio)) {
    throw new AppError(400, `El correo debe pertenecer al dominio corporativo ${dominio}`);
  }
}

function validarRol(rol) {
  if (!ROLES_GESTIONABLES.includes(rol)) {
    throw new AppError(400,
      `Rol inválido: desde esta pantalla solo se gestionan los roles ${ROLES_GESTIONABLES.join(' y ')}`);
  }
}

async function bitacora(usuario, accion, detalle) {
  await db.query(
    `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,$2,$3)`,
    [usuario, accion, JSON.stringify(detalle)]);
}

module.exports = {
  listar: async (filtros) => repo.listarUsuarios(filtros),

  crear: async (datos, admin) => {
    const { correo, nombre_completo, cargo, area, nivel, formato_codigo, rol, correo_evaluador } = datos;
    await validarCorreo(correo);
    validarRol(rol);
    if (!nombre_completo || !nombre_completo.trim()) {
      throw new AppError(400, 'El nombre completo es obligatorio');
    }

    const existente = await repo.porCorreo(correo);
    if (existente) throw new AppError(409, `Ya existe un usuario con el correo ${correo}`);

    // Mismo predicado que la pantalla de Asignaciones (H9): puede evaluar quien
    // puede editar evaluaciones según el RBAC, no solo el rol 'evaluador'.
    let jefeNombre = null;
    if (correo_evaluador) {
      const evaluador = await repo.porCorreo(correo_evaluador);
      if (!evaluador) throw new AppError(400, 'El evaluador asignado no existe en el sistema');
      if (!asignaciones.ROLES_QUE_PUEDEN_EVALUAR.includes(evaluador.rol)) {
        throw new AppError(400,
          `El evaluador asignado debe poder evaluar (rol evaluador, administrador o ` +
          `superadministrador); ${evaluador.correo} tiene rol ${evaluador.rol || 'ninguno'}`);
      }
      jefeNombre = evaluador.nombre_completo;
    }

    try {
      const creado = await repo.crear({
        nombre_completo: nombre_completo.trim(),
        correo: correo.trim(),
        cargo: cargo || null,
        area: area || null,
        nivel: nivel || null,
        formato_codigo: formato_codigo || null,
        rol,
        correo_evaluador: correo_evaluador || null,
        jefe_reporte: jefeNombre,
      });
      await bitacora(admin, 'crear_usuario',
        { cedula: creado.cedula, correo: creado.correo, rol: creado.rol, origen: 'manual' });
      return creado;
    } catch (e) {
      if (e.code === '23505') throw new AppError(409, `Ya existe un usuario con ese correo`);
      if (e.code === '23503') throw new AppError(400, 'El formato indicado no existe');
      throw e;
    }
  },

  actualizar: async (cedula, datos, admin) => {
    const actual = await repo.porCedula(cedula);
    // rol NULL = colaborador evaluado, no una cuenta: para esta API, "no
    // existe" como usuario (404), no 403 — no es que esté prohibido, es que
    // no hay nada que gestionar.
    if (!actual || !actual.rol) throw new AppError(404, 'Usuario no encontrado');
    if (ROLES_PROTEGIDOS.includes(actual.rol)) {
      throw new AppError(403, 'Esta cuenta no se gestiona desde esta pantalla');
    }

    const cambios = {};

    if (datos.correo !== undefined && datos.correo.trim().toLowerCase() !== actual.correo.toLowerCase()) {
      await validarCorreo(datos.correo);
      const otro = await repo.porCorreo(datos.correo);
      if (otro && otro.cedula !== cedula) {
        throw new AppError(409, `Ya existe un usuario con el correo ${datos.correo}`);
      }
      cambios.correo = datos.correo.trim();
    }

    if (datos.rol !== undefined && datos.rol !== actual.rol) {
      validarRol(datos.rol);
      cambios.rol = datos.rol;
    }

    if (datos.nombre_completo !== undefined) {
      if (!datos.nombre_completo.trim()) throw new AppError(400, 'El nombre completo es obligatorio');
      cambios.nombre_completo = datos.nombre_completo.trim();
    }
    for (const campo of ['cargo', 'area', 'nivel']) {
      if (datos[campo] !== undefined) cambios[campo] = datos[campo] || null;
    }

    // `formato_codigo` y `correo_evaluador` NO se escriben aquí: se delegan a
    // los núcleos compartidos de asignaciones.service (H7). Esta pantalla los
    // actualizaba por su cuenta, y por eso un cambio de evaluador desde aquí
    // NO propagaba al período activo ni dejaba historial_reasignacion, al
    // contrario que el mismo cambio hecho desde Asignaciones. Dos caminos,
    // garantías distintas; ahora hay uno solo, y toda la operación ocurre en
    // una transacción (antes eran queries sueltas).
    if (!Object.keys(cambios).length
        && datos.formato_codigo === undefined && datos.correo_evaluador === undefined) {
      return actual;
    }

    try {
      const actualizado = await db.tx(async (client) => {
        if (datos.formato_codigo !== undefined) {
          await asignaciones.aplicarFormato(client, {
            cedula, formatoCodigo: datos.formato_codigo || null, usuario: admin });
        }
        if (datos.correo_evaluador !== undefined) {
          await asignaciones.aplicarEvaluador(client, {
            cedula, correoEvaluadorNuevo: datos.correo_evaluador || null, usuario: admin,
            motivo: 'Cambio de evaluador desde la gestión de usuarios' });
        }
        if (!Object.keys(cambios).length) {
          const { rows: r } = await client.query(
            'SELECT * FROM colaboradores WHERE cedula = $1', [cedula]);
          return r[0];
        }
        return repo.actualizar(cedula, cambios, client);
      });
      // H4: tira la caché de autorización de esta cuenta. Cubre los TRES
      // campos que deciden acceso, no solo el rol: `activo_app` (más abajo),
      // `rol`, y también `correo` — el correo identifica al evaluador en el
      // filtrado de filas, así que una sesión viva debe dejar de usar el
      // anterior de inmediato. Sin esto, el cambio tardaría hasta el TTL.
      sesion.invalidar(cedula);
      await bitacora(admin, 'editar_usuario', { cedula, cambios });
      return actualizado;
    } catch (e) {
      if (e.code === '23505') throw new AppError(409, 'Ya existe un usuario con ese correo');
      if (e.code === '23503') throw new AppError(400, 'El formato indicado no existe');
      throw e;
    }
  },

  cambiarEstado: async (cedula, activo, admin) => {
    const actual = await repo.porCedula(cedula);
    if (!actual || !actual.rol) throw new AppError(404, 'Usuario no encontrado');
    if (ROLES_PROTEGIDOS.includes(actual.rol)) {
      throw new AppError(403, 'Esta cuenta no se gestiona desde esta pantalla');
    }
    // H11: desactivar a un evaluador con trabajo en curso dejaba sus
    // evaluaciones sin nadie que pudiera completarlas, en silencio. No se
    // bloquea (puede ser justo lo que el admin quiere hacer), pero se avisa —
    // el mismo patrón de aviso explícito que usa el resto del sistema.
    let advertencia = null;
    if (!activo) {
      const { rows } = await db.query(
        `SELECT COUNT(*)::int AS pendientes
           FROM evaluaciones e JOIN config_periodo p ON p.id = e.periodo_id
          WHERE e.cedula_evaluador_actual = $1 AND p.estado = 'activo'
            AND e.estado IN ('en_progreso','reabierta')`, [cedula]);
      if (rows[0].pendientes) {
        advertencia = `${actual.nombre_completo} tiene ${rows[0].pendientes} evaluación(es) ` +
          `sin terminar en el período activo. Al desactivar su cuenta nadie podrá completarlas: ` +
          `reasigna esos colaboradores a otro evaluador desde Asignaciones.`;
      }
    }

    const actualizado = await repo.cambiarEstado(cedula, activo);
    // H4: desactivar debe dejar INÚTIL el token ya emitido en la siguiente
    // petición, no cuando caduque la caché ni cuando expire el JWT.
    sesion.invalidar(cedula);
    await bitacora(admin, activo ? 'activar_usuario' : 'desactivar_usuario',
      { cedula, correo: actual.correo, evaluaciones_pendientes_afectadas: advertencia ? true : false });
    return { ...actualizado, advertencia };
  },
};
