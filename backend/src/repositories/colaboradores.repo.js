// ============================================================================
// repositories/colaboradores.repo.js — Acceso a datos de la réplica local
// ============================================================================
const db = require('../config/db');
const { cuentaPublica } = require('../utils/identidadGoogle.util');

// SUJETO DE EVALUACIÓN: colaborador al que el sistema puede llegar a
// evaluar. Excluye las cuentas de SISTEMA (administrador/superadministrador),
// que gestionan el ciclo pero no se evalúan a sí mismas — mismo criterio y
// misma razón que listarUsuarios() más arriba.
//
// Importa que esté centralizado: la pantalla de asignaciones antes se apoyaba
// en `formato_codigo IS NOT NULL` para filtrarlas de refilón (el seed las crea
// sin formato). Al dejar de filtrar por formato —justamente para poder
// asignarlo— ese efecto colateral desaparece, y sin este predicado el admin y
// el superadmin sumarían para siempre al contador de "sin formato": un aviso
// imposible de apagar.
// Requiere que `colaboradores` esté aliasada como `c` en la consulta.
const COLABORADOR_ASIGNABLE = `c.activo_app
  AND c.rol IS DISTINCT FROM 'administrador'::rol_acceso
  AND c.rol IS DISTINCT FROM 'superadministrador'::rol_acceso`;

// La cima permanece visible/editable en Asignaciones, pero no suma pendientes
// ni recibe evaluaciones; su rol puede seguir permitiéndole evaluar a otros.
const SUJETO_EVALUACION = `${COLABORADOR_ASIGNABLE} AND NOT c.no_sujeto_evaluacion`;

// Serializa los cambios del conjunto de sujetos (marca no_sujeto_evaluacion)
// con la generación de periodos.service.js::activar. Una sola definición: si
// las dos claves se separasen, la carrera marcado/activación volvería sin que
// ningún test de un solo camino lo notara. Primer bloqueo de la transacción,
// antes que períodos y colaboradores.
const bloquearSujetos = (client) => client.query('SELECT pg_advisory_xact_lock(173026, 1)');

// EVALUADOR VÁLIDO (2026-10-29): el correo_evaluador de `c` pertenece a una
// cuenta ACTIVA con un rol que puede evaluar, y no es la propia persona. Es la
// traducción SQL de utils/evaluabilidad.util.js ('evaluador_no_valido') y la
// usan los TRES sitios que deciden quién es evaluable: el INSERT de
// periodos.service.js::activar (como condición del JOIN), su aviso de no
// evaluables y la pantalla de Asignaciones. Antes el INSERT unía solo por
// correo: un correo que ya no era de nadie dejaba a esa persona SIN evaluación
// y fuera del aviso (que solo contaba correo_evaluador IS NULL), y uno de una
// cuenta inactiva o sin permiso generaba evaluaciones que nadie podía hacer.
// `rolesParam` es el placeholder del array de roles (p. ej. '$7').
const condicionEvaluadorValido = (ev, c, rolesParam) =>
  `lower(${ev}.correo) = lower(${c}.correo_evaluador) AND ${ev}.activo_app
   AND ${ev}.rol = ANY(${rolesParam}::rol_acceso[]) AND ${ev}.cedula <> ${c}.cedula`;

// Toda fila COMPLETA (SELECT * / RETURNING *) sale de este repositorio por
// cuentaPublica(): google_sub nunca llega a una respuesta (ver
// utils/identidadGoogle.util.js). porCorreo es la excepción deliberada: solo
// lo usa el login, que necesita el sub para exigirlo, y selecciona columnas.
module.exports = {
  SUJETO_EVALUACION,
  bloquearSujetos,
  condicionEvaluadorValido,

  // `cliente` opcional: el alta manual lo lee dentro de su transacción (HC-01).
  porCorreo: async (correo, cliente = db) => {
    const { rows } = await cliente.query(
      `SELECT cedula, nombre_completo, correo, cargo, area, nivel,
              formato_codigo, rol, correo_evaluador, activo_app, google_sub,
              sesion_generacion
         FROM colaboradores WHERE lower(correo) = lower($1)`, [correo]);
    return rows[0] || null;
  },

  // --- Vínculo con la cuenta de Google (H1), en la transacción del login -----
  // Las dos funciones reciben el `client` de la transacción de
  // auth.service::autorizarGoogle, que además inserta la auditoría con ese
  // mismo client: vínculo y evento se confirman o se revierten JUNTOS (H4 de
  // la revisión 2026-10-21). Antes el UPDATE se confirmaba solo y, si el
  // INSERT de bitácora fallaba, el vínculo quedaba fijado sin rastro — y el
  // reintento ya no lo auditaba porque lo encontraba hecho.

  // Bloquea la cuenta y la RELEE dentro de la transacción: estado de
  // autorización y vínculo se deciden sobre esta lectura, no sobre la del
  // inicio del login. Un segundo login simultáneo de la misma cuenta espera
  // aquí hasta que el primero confirme, y entonces ve su resultado.
  cuentaParaLogin: async (client, cedula) => {
    const { rows } = await client.query(
      `SELECT cedula, nombre_completo, correo, rol, activo_app, google_sub, sesion_generacion
         FROM colaboradores WHERE cedula = $1 FOR UPDATE`, [cedula]);
    return rows[0] || null;
  },

  // Fija el vínculo si la cuenta todavía no lo tiene. Devuelve TRUE solo si
  // ESTA llamada lo creó: es lo que decide si hay que auditar (dos logins
  // simultáneos con el mismo sub -> uno crea, el otro no, un solo evento).
  // `google_sub IS NULL` se conserva aunque la fila ya esté bloqueada y
  // releída: no cuesta nada y no depende de que el llamador la haya bloqueado.
  // Lanza 23505 si ESA cuenta de Google ya está vinculada a otra cédula.
  vincularGoogleSub: async (client, cedula, sub) => {
    const { rowCount } = await client.query(
      `UPDATE colaboradores SET google_sub = $2
        WHERE cedula = $1 AND google_sub IS NULL`, [cedula, sub]);
    return rowCount === 1;
  },

  // Estado de autorización VIVO de una cuenta (H4). Lo consulta el middleware
  // de autenticación en cada petición, a través de sesion.service.js.
  //
  // Busca por CEDULA y no por correo por dos razones: es la CLAVE PRIMARIA
  // (lookup por índice primario, que es lo que permite hacer esto en cada
  // petición sin coste apreciable), y el correo puede cambiar — un token
  // emitido antes del cambio traería el anterior y no encontraría la fila.
  // Selecciona solo lo que decide permisos, nada más: incluida la generación
  // de sesión, que requireAuth compara con la del token (H1).
  estadoAutorizacion: async (cedula) => {
    const { rows } = await db.query(
      `SELECT cedula, correo, nombre_completo, rol, activo_app, sesion_generacion
         FROM colaboradores WHERE cedula = $1`, [cedula]);
    return rows[0] || null;
  },

  // Fila completa (incluye rol/origen/activo_app): la usa la gestión de
  // usuarios para decidir permisos (nunca tocar a un 'administrador').
  porCedula: async (cedula) => {
    const { rows } = await db.query(
      `SELECT * FROM colaboradores WHERE cedula = $1`, [cedula]);
    return cuentaPublica(rows[0]) || null;
  },

  // Base maestra. Excluye al superadministrador: es una cuenta de Sistemas, no
  // un colaborador, y antes aparecía aquí (y por eso en el buscador de
  // Reportes). El administrador SÍ se queda: puede ser evaluador de su equipo y
  // la pantalla de Reportes lo necesita en el filtro de evaluadores.
  listar: async ({ area, formato, rol, limit = 50, offset = 0 }) => {
    const cond = ['activo_app = TRUE', `rol IS DISTINCT FROM 'superadministrador'::rol_acceso`];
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

  // --- Gestión de cuentas -------------------------------------------------
  // `roles` lo pone la POLÍTICA del llamador (usuarios.service.js): el
  // administrador ve evaluador/lectura; el superadministrador, administradores.
  // Nadie ve por aquí al superadministrador, ni a los colaboradores evaluados
  // (rol NULL: no son cuentas).
  listarUsuarios: async ({ roles, area, formato, rol, estado, q, limit = 200, offset = 0 }) => {
    if (!Array.isArray(roles) || !roles.length) throw new Error('listarUsuarios exige los roles de la política');
    const params = [roles];
    const cond = [`rol = ANY($1::rol_acceso[])`];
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
              fecha_ingreso, sincronizado_en,
              (google_sub IS NOT NULL) AS vinculado_google
         FROM colaboradores
        WHERE ${cond.join(' AND ')}
        ORDER BY nombre_completo
        LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return rows;
  },

  // Crea un usuario MANUAL: cédula sintética (nunca choca con la fuente
  // corporativa, ver seq_cedula_manual) y origen='manual' para que la
  // sincronización (RF-03) lo respete siempre. `cliente` opcional: el de la
  // transacción del alta (HC-01).
  crear: async ({ nombre_completo, correo, cargo, area, nivel, formato_codigo,
                  rol, correo_evaluador, jefe_reporte }, cliente = db) => {
    const { rows: cedRows } = await cliente.query(
      `SELECT 'M' || lpad(nextval('seq_cedula_manual')::text, 9, '0') AS cedula`);
    const cedula = cedRows[0].cedula;
    const { rows } = await cliente.query(
      `INSERT INTO colaboradores
         (cedula, nombre_completo, correo, cargo, area, nivel, formato_codigo,
          rol, correo_evaluador, jefe_reporte, activo_app, origen, sincronizado_en)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::rol_acceso,$9,$10,TRUE,'manual',now())
       RETURNING *`,
      [cedula, nombre_completo, correo, cargo, area, nivel, formato_codigo,
       rol, correo_evaluador, jefe_reporte]);
    return cuentaPublica(rows[0]);
  },

  // Actualización dinámica: `cambios` es un objeto { columna: valor } ya
  // validado por el service (nunca incluye 'administrador' como rol).
  // `cliente` opcional: cuando el service necesita que este UPDATE participe de
  // su transacción (gestión de usuarios, que además delega evaluador y formato
  // a asignaciones.service en la misma tx).
  actualizar: async (cedula, cambios, cliente = db) => {
    const campos = Object.keys(cambios);
    const set = campos
      .map((c, i) => `${c} = $${i + 2}${c === 'rol' ? '::rol_acceso' : ''}`)
      .join(', ');
    const { rows } = await cliente.query(
      `UPDATE colaboradores SET ${set} WHERE cedula = $1 RETURNING *`,
      [cedula, ...campos.map((c) => cambios[c])]);
    return cuentaPublica(rows[0]);
  },

  cambiarEstado: async (cedula, activo) => {
    const { rows } = await db.query(
      `UPDATE colaboradores SET activo_app = $2 WHERE cedula = $1 RETURNING *`,
      [cedula, activo]);
    return cuentaPublica(rows[0]);
  },

  // --- Asignación de formato y evaluador (Fase 4) --------------------------
  // ASIGNABLES, no "evaluables": la lista incluye a propósito a quienes
  // TODAVÍA no son evaluables (sin formato, con formato desactivado o sin
  // evaluador), porque esta pantalla existe precisamente para resolver esas
  // carencias. La versión anterior filtraba `formato_codigo IS NOT NULL` y
  // por tanto escondía a quien había que arreglar: no había forma de
  // asignarle formato a nadie desde ninguna parte del sistema.
  //
  // El LEFT JOIN trae el estado del formato: la UI (y el aviso al activar un
  // período) necesitan distinguir "no tiene formato" de "tiene uno que está
  // desactivado" — se arreglan en pantallas distintas.
  listarAsignables: async ({ area, formato, estado, rolesEvaluador = [], limit = 1000, offset = 0 } = {}) => {
    const cond = [estado ? SUJETO_EVALUACION : COLABORADOR_ASIGNABLE];
    const params = [rolesEvaluador];
    // `evaluador_valido` es la misma condición que usa activar(): la pantalla
    // muestra 'evaluador no válido' con el mismo criterio con que se excluye.
    const valido = `EXISTS (SELECT 1 FROM colaboradores ev WHERE ${condicionEvaluadorValido('ev', 'c', '$1')})`;
    if (area)    { params.push(area);    cond.push(`c.area = $${params.length}`); }
    if (formato) { params.push(formato); cond.push(`c.formato_codigo = $${params.length}`); }
    // Filtros LITERALES, no por precedencia: "sin evaluador" devuelve a todo
    // el que no tiene evaluador, tenga formato o no. La precedencia de
    // evaluabilidad.util.js se usa para CONTAR (avisos), donde el objetivo es
    // no contar dos veces a la misma persona y decir qué arreglar primero;
    // aquí el objetivo es encontrar a todos los que le faltan por X.
    // 'con'/'sin' se conservan como alias del par de evaluador (los usaba la
    // pantalla antes de incorporar el formato).
    if (estado === 'sin' || estado === 'sin_evaluador') cond.push('c.correo_evaluador IS NULL');
    if (estado === 'con' || estado === 'con_evaluador') cond.push('c.correo_evaluador IS NOT NULL');
    if (estado === 'sin_formato')      cond.push('c.formato_codigo IS NULL');
    if (estado === 'formato_inactivo') cond.push('c.formato_codigo IS NOT NULL AND f.activo IS NOT TRUE');
    if (estado === 'evaluador_no_valido') cond.push(`c.correo_evaluador IS NOT NULL AND NOT ${valido}`);
    params.push(limit, offset);
    const { rows } = await db.query(
      `SELECT c.cedula, c.nombre_completo, c.correo, c.cargo, c.area, c.nivel,
              c.formato_codigo, c.rol, c.jefe_reporte, c.correo_evaluador, c.no_sujeto_evaluacion,
              (c.correo_evaluador IS NOT NULL AND ${valido}) AS evaluador_valido,
              f.nombre AS formato_nombre, f.activo AS formato_activo
         FROM colaboradores c
         LEFT JOIN formatos f ON f.codigo = c.formato_codigo
        WHERE ${cond.join(' AND ')}
        ORDER BY c.nombre_completo
        LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return rows;
  },

  // Asignación puntual de formato. Va con `client` porque siempre corre
  // dentro de la transacción del service (patrón db.tx del proyecto); NULL
  // quita el formato. La FK a formatos(codigo) es la última línea de defensa
  // —el service valida antes, para dar un mensaje en español en vez de un
  // error de integridad.
  asignarFormato: async (client, cedula, formatoCodigo) => {
    const { rows } = await client.query(
      `UPDATE colaboradores SET formato_codigo = $2 WHERE cedula = $1 RETURNING *`,
      [cedula, formatoCodigo || null]);
    return cuentaPublica(rows[0]);
  },

  // Cuentas que pueden ser evaluadoras: las que tienen el permiso de editar
  // evaluaciones. `roles` lo pasa asignaciones.service, que lo DERIVA de
  // config/permisos.js — aquí no se repite la lista. Antes la tenía escrita a
  // mano e incluía al superadministrador.
  listarEvaluadoresValidos: async (roles) => {
    const { rows } = await db.query(
      `SELECT cedula, nombre_completo, correo, area, rol
         FROM colaboradores
        WHERE activo_app AND rol = ANY($1::rol_acceso[])
        ORDER BY nombre_completo`, [roles]);
    return rows;
  },
};
