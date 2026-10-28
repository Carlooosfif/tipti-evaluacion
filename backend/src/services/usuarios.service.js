// ============================================================================
// services/usuarios.service.js — Gestión de cuentas, con POLÍTICAS por actor
// ----------------------------------------------------------------------------
// Modelo de autenticación (respetado aquí): nadie maneja contraseñas. Google
// OAuth valida la identidad; esta capa solo decide qué correo existe, con qué
// rol y si está activo (ver auth.service.js).
//
// UN SOLO NÚCLEO, DOS POLÍTICAS. Las mismas reglas sirven a dos endpoints que
// solo difieren en QUÉ ROLES pueden tocar:
//   * POLITICAS.usuarios        -> /usuarios        (administrador):
//       gestiona 'evaluador' y 'lectura'.
//   * POLITICAS.administradores -> /administradores (superadministrador):
//       gestiona 'administrador'.
// La regla es la misma para crear y para editar: tanto el rol que la cuenta
// TIENE como el que se le quiere DAR tienen que estar en la política. Por eso:
//   - el admin no puede crear ni ascender a nadie a admin;
//   - el superadmin no puede crear evaluadores, ni tampoco "degradar" un admin
//     a evaluador (sería crear un evaluador por la puerta de atrás — limitación
//     asumida y documentada en docs/matriz-rbac.md: si un admin pasa a evaluar,
//     el superadmin lo desactiva y el caso se gestiona aparte);
//   - 'superadministrador' no está en NINGUNA política: no se crea ni se
//     asigna por la API, nunca. Solo existe por seed.
//
// Otras reglas:
//   * Un colaborador EVALUADO (rol NULL, la inmensa mayoría) no es una cuenta:
//     para esta API "no existe" (404).
//   * Nadie puede desactivar su propia cuenta.
//   * El correo debe pertenecer a uno de los dominios configurados.
//   * Cada creación/edición/cambio de estado queda en bitácora (RF-07), con
//     acciones distintas por política para poder auditarlas por separado.
// ============================================================================
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const { GOOGLE_ALLOWED_DOMAIN } = require('../config/env');
const { SUPERADMIN, ADMIN, EVALUADOR, LECTURA } = require('../config/permisos');
const { correoPermitido } = require('../utils/dominios.util');
const { cuentaPublica } = require('../utils/identidadGoogle.util');
const repo = require('../repositories/colaboradores.repo');
const empresaRepo = require('../repositories/empresa.repo');
const sesion = require('./sesion.service');
const asignaciones = require('./asignaciones.service');

const POLITICAS = {
  usuarios: {
    nombre: 'usuarios',
    rolesGestionables: [EVALUADOR, LECTURA],
    // Un evaluador o lectura PUEDE ser también un colaborador evaluado: lleva
    // formato y evaluador como cualquier otro.
    admiteAsignaciones: true,
    acciones: { crear: 'crear_usuario', editar: 'editar_usuario',
                activar: 'activar_usuario', desactivar: 'desactivar_usuario' },
  },
  administradores: {
    nombre: 'administradores',
    rolesGestionables: [ADMIN],
    // Una cuenta de administrador es de SISTEMA: no es sujeto de evaluación
    // (ver colaboradores.repo::SUJETO_EVALUACION), así que no lleva formato ni
    // evaluador. Mandarlos es un error del cliente, no algo que ignorar.
    admiteAsignaciones: false,
    acciones: { crear: 'crear_administrador', editar: 'editar_administrador',
                activar: 'activar_administrador', desactivar: 'desactivar_administrador' },
  },
};

// El dominio corporativo sale de config_empresa, igual que en el login
// (auth.service.js). GOOGLE_ALLOWED_DOMAIN queda solo como respaldo si la
// tabla llegara vacía.
async function validarCorreo(correo) {
  if (!correo || !correo.trim()) throw new AppError(400, 'El correo es obligatorio');
  const cfg = await empresaRepo.obtener();
  const dominios = cfg?.dominios_correo?.length ? cfg.dominios_correo : [GOOGLE_ALLOWED_DOMAIN];
  if (!correoPermitido(correo, dominios)) {
    throw new AppError(400,
      `El correo debe pertenecer a un dominio permitido: ${dominios.map((d) => `@${d}`).join(', ')}`);
  }
}

// Valida el rol DESTINO. El superadministrador se rechaza con su propio
// mensaje y con 403: no es un rol "fuera de esta pantalla", es un rol que la
// API no concede a nadie.
function validarRolDestino(politica, rol) {
  if (rol === SUPERADMIN) {
    throw new AppError(403, 'El rol superadministrador no se asigna a través del sistema');
  }
  if (!politica.rolesGestionables.includes(rol)) {
    throw new AppError(403,
      `Desde aquí solo se gestionan cuentas con rol ${politica.rolesGestionables.join(' o ')}`);
  }
}

// Carga la cuenta y comprueba que su rol ACTUAL está dentro de la política.
async function cargarGestionable(politica, cedula) {
  const actual = await repo.porCedula(cedula);
  // rol NULL = colaborador evaluado, no una cuenta: "no existe" (404), no 403.
  if (!actual || !actual.rol) throw new AppError(404, 'Usuario no encontrado');
  if (!politica.rolesGestionables.includes(actual.rol)) {
    throw new AppError(403, 'Esta cuenta no se gestiona desde aquí');
  }
  return actual;
}

function rechazarAsignacionesSiNoAplican(politica, datos) {
  if (politica.admiteAsignaciones) return;
  if (datos.formato_codigo || datos.correo_evaluador) {
    throw new AppError(400,
      'Una cuenta de administrador no es sujeto de evaluación: no lleva formato ni evaluador');
  }
}

async function bitacora(usuario, accion, detalle) {
  await db.query(
    `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,$2,$3)`,
    [usuario, accion, JSON.stringify(detalle)]);
}

module.exports = {
  POLITICAS,

  listar: async (politica, filtros) => {
    if (filtros.rol && !politica.rolesGestionables.includes(filtros.rol)) return [];
    return repo.listarUsuarios({ ...filtros, roles: politica.rolesGestionables });
  },

  crear: async (politica, datos, actor) => {
    const { correo, nombre_completo, cargo, area, nivel, formato_codigo, correo_evaluador } = datos;
    // Si la política gestiona un solo rol (administradores), el rol es
    // implícito: pedírselo al cliente sería redundante. Si gestiona varios, es
    // obligatorio — y su ausencia es un dato que falta (400), no un permiso
    // denegado (403).
    let { rol } = datos;
    if (rol === undefined || rol === null || rol === '') {
      if (politica.rolesGestionables.length !== 1) throw new AppError(400, 'El rol es obligatorio');
      [rol] = politica.rolesGestionables;
    }
    validarRolDestino(politica, rol);
    rechazarAsignacionesSiNoAplican(politica, datos);
    await validarCorreo(correo);
    if (!nombre_completo || !nombre_completo.trim()) {
      throw new AppError(400, 'El nombre completo es obligatorio');
    }

    const existente = await repo.porCorreo(correo);
    if (existente) throw new AppError(409, `Ya existe un usuario con el correo ${correo}`);

    // Mismo predicado que la pantalla de Asignaciones (H9): puede evaluar quien
    // tiene el permiso de editar evaluaciones, no solo el rol 'evaluador'.
    let jefeNombre = null;
    if (correo_evaluador) {
      const evaluador = await repo.porCorreo(correo_evaluador);
      if (!evaluador) throw new AppError(400, 'El evaluador asignado no existe en el sistema');
      if (!asignaciones.ROLES_QUE_PUEDEN_EVALUAR.includes(evaluador.rol)) {
        throw new AppError(400,
          `El evaluador asignado debe poder evaluar (rol ${asignaciones.ROLES_QUE_PUEDEN_EVALUAR.join(' o ')}); ` +
          `${evaluador.correo} tiene rol ${evaluador.rol || 'ninguno'}`);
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
        formato_codigo: politica.admiteAsignaciones ? (formato_codigo || null) : null,
        rol,
        correo_evaluador: politica.admiteAsignaciones ? (correo_evaluador || null) : null,
        jefe_reporte: jefeNombre,
      });
      // S2 (revisión 2026-10-28): el INSERT ya está confirmado (autocommit).
      // Si algo cacheó la ausencia de esta cédula, deja de valer ya.
      sesion.invalidar(creado.cedula);
      await bitacora(actor.correo, politica.acciones.crear,
        { cedula: creado.cedula, correo: creado.correo, rol: creado.rol, origen: 'manual' });
      return creado;
    } catch (e) {
      if (e.code === '23505') throw new AppError(409, 'Ya existe un usuario con ese correo');
      if (e.code === '23503') throw new AppError(400, 'El formato indicado no existe');
      throw e;
    }
  },

  actualizar: async (politica, cedula, datos, actor) => {
    const actual = await cargarGestionable(politica, cedula);
    rechazarAsignacionesSiNoAplican(politica, datos);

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
      validarRolDestino(politica, datos.rol);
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
    // los núcleos compartidos de asignaciones.service (H7), para que el cambio
    // propague y deje historial igual que desde la pantalla de Asignaciones.
    const tocaAsignaciones = politica.admiteAsignaciones
      && (datos.formato_codigo !== undefined || datos.correo_evaluador !== undefined);
    if (!Object.keys(cambios).length && !tocaAsignaciones) return actual;

    try {
      const actualizado = await db.tx(async (client) => {
        if (politica.admiteAsignaciones && datos.formato_codigo !== undefined) {
          await asignaciones.aplicarFormato(client, {
            cedula, formatoCodigo: datos.formato_codigo || null, usuario: actor.correo });
        }
        if (politica.admiteAsignaciones && datos.correo_evaluador !== undefined) {
          await asignaciones.aplicarEvaluador(client, {
            cedula, correoEvaluadorNuevo: datos.correo_evaluador || null, usuario: actor.correo,
            motivo: 'Cambio de evaluador desde la gestión de usuarios' });
        }
        if (!Object.keys(cambios).length) {
          const { rows: r } = await client.query(
            'SELECT * FROM colaboradores WHERE cedula = $1', [cedula]);
          return cuentaPublica(r[0]);
        }
        return repo.actualizar(cedula, cambios, client);
      });
      // H4: tira la caché de autorización de esta cuenta (rol, activo_app y
      // correo deciden acceso). Sin esto, el cambio tardaría hasta el TTL.
      // Va DESPUÉS del COMMIT (H2). Un cambio de rol o de correo, además,
      // revoca las sesiones abiertas: lo hace el trigger de colaboradores.
      sesion.invalidar(cedula);
      await bitacora(actor.correo, politica.acciones.editar, { cedula, cambios });
      return actualizado;
    } catch (e) {
      if (e.code === '23505') throw new AppError(409, 'Ya existe un usuario con ese correo');
      if (e.code === '23503') throw new AppError(400, 'El formato indicado no existe');
      throw e;
    }
  },

  cambiarEstado: async (politica, cedula, activo, actor) => {
    // Antes que nada: nadie se desactiva a sí mismo. Con las políticas
    // actuales ya es inalcanzable (cada rol gestiona roles distintos del
    // suyo), pero esta comprobación no depende de que eso siga siendo cierto.
    if (!activo && actor.cedula && actor.cedula === cedula) {
      throw new AppError(400, 'No puedes desactivar tu propia cuenta');
    }
    const actual = await cargarGestionable(politica, cedula);
    // H11: desactivar a quien tiene evaluaciones en curso las deja sin nadie
    // que pueda completarlas. No se bloquea, pero se avisa. Aplica también a
    // los administradores: pueden ser evaluadores de su propio equipo.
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
    // petición, no cuando caduque la caché ni cuando expire el JWT. Y para
    // siempre: la baja incrementa la generación de sesión (trigger), así que
    // reactivar la cuenta no revive ese token (H1).
    sesion.invalidar(cedula);
    await bitacora(actor.correo, activo ? politica.acciones.activar : politica.acciones.desactivar,
      { cedula, correo: actual.correo, evaluaciones_pendientes_afectadas: !!advertencia });
    return { ...actualizado, advertencia };
  },
};
