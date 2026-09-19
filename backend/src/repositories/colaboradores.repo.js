// ============================================================================
// repositories/colaboradores.repo.js — Acceso a datos de la réplica local
// ============================================================================
const db = require('../config/db');

module.exports = {
  porCorreo: async (correo) => {
    const { rows } = await db.query(
      `SELECT cedula, nombre_completo, correo, cargo, area, nivel,
              formato_codigo, rol, correo_evaluador, activo_app
         FROM colaboradores WHERE lower(correo) = lower($1)`, [correo]);
    return rows[0] || null;
  },

  // Fila completa (incluye rol/origen/activo_app): la usa la gestión de
  // usuarios para decidir permisos (nunca tocar a un 'administrador').
  porCedula: async (cedula) => {
    const { rows } = await db.query(
      `SELECT * FROM colaboradores WHERE cedula = $1`, [cedula]);
    return rows[0] || null;
  },

  listar: async ({ area, formato, rol, limit = 50, offset = 0 }) => {
    const cond = ['activo_app = TRUE'];
    const params = [];
    if (area)    { params.push(area);    cond.push(`area = $${params.length}`); }
    if (formato) { params.push(formato); cond.push(`formato_codigo = $${params.length}`); }
    if (rol)     { params.push(rol);     cond.push(`rol = $${params.length}::rol_acceso`); }
    params.push(limit, offset);
    const { rows } = await db.query(
      `SELECT cedula, nombre_completo, correo, cargo, area, nivel,
              formato_codigo, rol, jefe_reporte, correo_evaluador, fecha_ingreso
         FROM colaboradores
        WHERE ${cond.join(' AND ')}
        ORDER BY nombre_completo
        LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return rows;
  },

  // --- Gestión de usuarios (evaluador/lectura) por el administrador -------
  // rol IS NOT NULL filtra a los USUARIOS reales: excluye tanto a los
  // colaboradores evaluados (rol NULL, la inmensa mayoría — no son cuentas)
  // como al 'administrador' y al 'superadministrador' (esas cuentas se
  // mantienen por seed/código, no desde esta pantalla — ver usuarios.service.js).
  listarUsuarios: async ({ area, formato, rol, estado, q, limit = 200, offset = 0 }) => {
    const cond = [`rol IS NOT NULL`,
      `rol NOT IN ('administrador'::rol_acceso, 'superadministrador'::rol_acceso)`];
    const params = [];
    if (area)    { params.push(area);    cond.push(`area = $${params.length}`); }
    if (formato) { params.push(formato); cond.push(`formato_codigo = $${params.length}`); }
    if (rol)     { params.push(rol);     cond.push(`rol = $${params.length}::rol_acceso`); }
    if (estado === 'activo')   cond.push('activo_app = TRUE');
    if (estado === 'inactivo') cond.push('activo_app = FALSE');
    if (q) {
      params.push(`%${q}%`);
      cond.push(`(nombre_completo ILIKE $${params.length} OR correo ILIKE $${params.length})`);
    }
    params.push(limit, offset);
    const { rows } = await db.query(
      `SELECT cedula, nombre_completo, correo, cargo, area, nivel, formato_codigo,
              rol, jefe_reporte, correo_evaluador, activo_app, origen,
              fecha_ingreso, sincronizado_en
         FROM colaboradores
        WHERE ${cond.join(' AND ')}
        ORDER BY nombre_completo
        LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return rows;
  },

  // Crea un usuario MANUAL: cédula sintética (nunca choca con la fuente
  // corporativa, ver seq_cedula_manual) y origen='manual' para que la
  // sincronización (RF-03) lo respete siempre.
  crear: async ({ nombre_completo, correo, cargo, area, nivel, formato_codigo,
                  rol, correo_evaluador, jefe_reporte }) => {
    const { rows: cedRows } = await db.query(
      `SELECT 'M' || lpad(nextval('seq_cedula_manual')::text, 9, '0') AS cedula`);
    const cedula = cedRows[0].cedula;
    const { rows } = await db.query(
      `INSERT INTO colaboradores
         (cedula, nombre_completo, correo, cargo, area, nivel, formato_codigo,
          rol, correo_evaluador, jefe_reporte, activo_app, origen, sincronizado_en)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::rol_acceso,$9,$10,TRUE,'manual',now())
       RETURNING *`,
      [cedula, nombre_completo, correo, cargo, area, nivel, formato_codigo,
       rol, correo_evaluador, jefe_reporte]);
    return rows[0];
  },

  // Actualización dinámica: `cambios` es un objeto { columna: valor } ya
  // validado por el service (nunca incluye 'administrador' como rol).
  actualizar: async (cedula, cambios) => {
    const campos = Object.keys(cambios);
    const set = campos
      .map((c, i) => `${c} = $${i + 2}${c === 'rol' ? '::rol_acceso' : ''}`)
      .join(', ');
    const { rows } = await db.query(
      `UPDATE colaboradores SET ${set} WHERE cedula = $1 RETURNING *`,
      [cedula, ...campos.map((c) => cambios[c])]);
    return rows[0];
  },

  cambiarEstado: async (cedula, activo) => {
    const { rows } = await db.query(
      `UPDATE colaboradores SET activo_app = $2 WHERE cedula = $1 RETURNING *`,
      [cedula, activo]);
    return rows[0];
  },

  // --- Asignación de evaluadores (Fase 4) ----------------------------------
  // "Evaluable" = tiene formato asignado (es sujeto de evaluación) y está
  // activo — el MISMO criterio que periodos.service.js usa para generar
  // evaluaciones (RF-01). correo_evaluador puede venir NULL: ese es justo el
  // caso que esta pantalla existe para resolver.
  listarEvaluables: async ({ area, formato, estado, limit = 1000, offset = 0 } = {}) => {
    const cond = ['activo_app = TRUE', 'formato_codigo IS NOT NULL'];
    const params = [];
    if (area)    { params.push(area);    cond.push(`area = $${params.length}`); }
    if (formato) { params.push(formato); cond.push(`formato_codigo = $${params.length}`); }
    if (estado === 'sin') cond.push('correo_evaluador IS NULL');
    if (estado === 'con') cond.push('correo_evaluador IS NOT NULL');
    params.push(limit, offset);
    const { rows } = await db.query(
      `SELECT cedula, nombre_completo, correo, cargo, area, nivel, formato_codigo,
              rol, jefe_reporte, correo_evaluador
         FROM colaboradores
        WHERE ${cond.join(' AND ')}
        ORDER BY nombre_completo
        LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return rows;
  },

  // Usuarios que pueden ser evaluadores: rol 'evaluador' o admin/superadmin
  // (regla de esta pantalla — un evaluador válido siempre es una cuenta real
  // con acceso al sistema, nunca un colaborador evaluado sin rol).
  listarEvaluadoresValidos: async () => {
    const { rows } = await db.query(
      `SELECT cedula, nombre_completo, correo, area, rol
         FROM colaboradores
        WHERE activo_app AND rol IN ('evaluador','administrador','superadministrador')
        ORDER BY nombre_completo`);
    return rows;
  },
};
