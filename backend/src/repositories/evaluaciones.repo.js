// ============================================================================
// repositories/evaluaciones.repo.js — Acceso a datos de evaluaciones
// ----------------------------------------------------------------------------
// El filtrado por evaluador es una cláusula WHERE aquí, en el backend:
// un evaluador jamás recibe filas ajenas aunque manipule el frontend (RF-04).
// ============================================================================
const db = require('../config/db');
const { puede } = require('../config/permisos');
const { AppError } = require('../middleware/error');

const FILTRO_OBJETIVOS = Object.freeze({
  todos: '',
  sin_confirmar: ' AND e.objetivos_confirmados_en IS NULL',
  confirmados: ' AND e.objetivos_confirmados_en IS NOT NULL',
});

const CAMPOS = `
  e.id, e.anio, e.numero_periodo, e.cedula, e.nombre_colaborador, e.cargo, e.area,
  e.nivel, e.formato_codigo, e.jefe_actual, e.correo_evaluador_actual,
  e.cedula_evaluador_actual,
  e.estado, e.usa_objetivos, e.usa_competencias,
  e.peso_objetivos, e.peso_competencias,
  e.puntaje_objetivos, e.puntaje_competencias,
  e.puntaje_final, e.fecha_lista, e.es_muestra,
  -- H8: la marca de corrección posterior al cierre viaja con la evaluación,
  -- para que la interfaz pueda mostrarla sin consultar la bitácora.
  e.cerrada_en, e.puntaje_al_cierre, e.corregida_tras_cierre, e.correcciones,
  -- Frecuencia SNAPSHOTEADA del período que generó esta evaluación. Sin ella,
  -- el frontend etiquetaba los períodos históricos con la frecuencia VIGENTE de
  -- la empresa — el mismo error ya corregido en reportes.service.js, pero del
  -- lado del cliente. Es el patrón snapshot: describir el pasado se hace con el
  -- snapshot, no con la configuración de hoy.
  p.frecuencia, p.estado AS periodo_estado, p.fase AS periodo_fase,
  -- Fases y plazo (2026-11-07). El DATE, como texto: sin desplazamientos de zona.
  e.objetivos_confirmados_en, e.objetivos_confirmados_por,
  e.plazo_edicion_hasta::text AS plazo_edicion_hasta`;

// periodo_id es NOT NULL con FK, así que este JOIN siempre resuelve.
const DESDE = `FROM evaluaciones e JOIN config_periodo p ON p.id = e.periodo_id`;

module.exports = {
  // Listado con visibilidad según rol (RF-04):
  //  - administrador: todas
  //  - evaluador: solo las asignadas a su correo
  //  - lectura: TODAS (con los mismos filtros que el admin) — es un
  //    observador de RRHH/dirección de solo consulta, no un colaborador
  //    evaluado viendo "su" evaluación (ese modelo antiguo era incorrecto:
  //    mezclaba "colaborador evaluado" con "usuario lectura").
  listarSegunRol: async (user, { anio, numero_periodo, estado, area, formato, evaluador, q, objetivos }) => {
    const cond = [];
    const params = [];
    if (anio)           { params.push(anio);           cond.push(`e.anio = $${params.length}`); }
    if (numero_periodo) { params.push(numero_periodo); cond.push(`e.numero_periodo = $${params.length}`); }
    if (estado)    { params.push(estado);    cond.push(`e.estado = $${params.length}::estado_evaluacion`); }
    if (area)      { params.push(area);      cond.push(`e.area = $${params.length}`); }
    if (formato)   { params.push(formato);   cond.push(`e.formato_codigo = $${params.length}`); }
    // Filtro de conveniencia del admin: la CÉDULA del evaluador, no su correo.
    if (evaluador) { params.push(evaluador); cond.push(`e.cedula_evaluador_actual = $${params.length}`); }
    if (q)         { params.push(`%${q}%`);  cond.push(`e.nombre_colaborador ILIKE $${params.length}`); }
    // Pantalla de definición de objetivos: las del período en curso que los usan.
    if (objetivos) {
      if (!Object.hasOwn(FILTRO_OBJETIVOS, objetivos)) throw new AppError(400, 'Filtro de objetivos inválido');
      cond.push(`p.estado = 'activo' AND e.usa_objetivos${FILTRO_OBJETIVOS[objetivos]}`);
    }

    // Filtrado de FILAS. Va por cédula: el correo del evaluador puede cambiar
    // y antes ese cambio le quitaba el acceso a todas sus asignaciones de
    // golpe (ver la nota de identidad vs contacto en schema.sql).
    // Denegado por defecto: sin la capacidad 'evaluaciones.verTodas'
    // (administrador y lectura), solo las propias.
    if (!puede(user, 'evaluaciones.verTodas')) {
      params.push(user.cedula);
      cond.push(`e.cedula_evaluador_actual = $${params.length}`);
    }

    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
    const { rows } = await db.query(
      `SELECT ${CAMPOS} ${DESDE} ${where}
        ORDER BY e.anio DESC, e.numero_periodo DESC, e.nombre_colaborador`, params);
    return rows;
  },

  // JOIN a formatos SOLO aquí (detalle de una evaluación): el evaluador
  // necesita el nombre visible de cada sección (Fase 3 — "Objetivos"/
  // "Competencias" son personalizables por formato, ej. "Metas de Ventas";
  // la mecánica no cambia, solo cómo se llama en la pantalla). NULL = usa el
  // nombre genérico (el frontend hace el fallback).
  porId: async (id) => {
    const { rows } = await db.query(
      `SELECT ${CAMPOS}, e.correo_evaluador_original, e.cedula_evaluador_original, e.observaciones,
              e.pct_minimo_meta, e.pct_supera_meta, e.objetivos_precargados, e.plantilla_objetivos_id,
              e.ultima_correccion_en, e.ultima_correccion_por, e.ultima_correccion_motivo,
              f.etiqueta_objetivos, f.etiqueta_competencias
         ${DESDE}
         JOIN formatos f ON f.codigo = e.formato_codigo
        WHERE e.id = $1`, [id]);
    return rows[0] || null;
  },

  detalles: async (id) => {
    const [obj, comp] = await Promise.all([
      db.query(`SELECT id, orden, objetivo, palanca, cumplimiento_minimo, cumplimiento_meta,
                       cumplimiento_supera, unidad, sentido, peso_objetivo, resultado_alcanzado,
                       puntaje, puntaje_ponderado, comentario, umbrales_modo
                  FROM detalle_objetivos WHERE evaluacion_id = $1 ORDER BY orden`, [id]),
      db.query(`SELECT competencia, orden_item, descripcion, puntaje, comentario
                  FROM detalle_competencias WHERE evaluacion_id = $1
                 ORDER BY competencia, orden_item`, [id]),
    ]);
    return { objetivos: obj.rows, competencias: comp.rows };
  },

  // Propaga una reasignación de evaluador a las evaluaciones del PERÍODO
  // ACTIVO de un colaborador (RB-05/RB-06: las históricas/cerradas conservan
  // su evaluador intacto) y deja una fila en historial_reasignacion por cada
  // evaluación afectada. Único punto de esta lógica en todo el backend —
  // reutilizado tanto por la sincronización con la fuente corporativa
  // (RF-03, sincronizacion.service.js) como por la asignación manual del
  // administrador (Fase 4, asignaciones.service.js). `client` participa de
  // la transacción del llamador (patrón db.tx ya usado en todo el proyecto).
  // La comparación de "¿cambió algo?" se hace por CÉDULA, no por correo: si la
  // misma persona cambió de correo no hay reasignación que propagar, y si
  // cambió la persona la hay aunque conserve el correo (caso raro, pero la
  // cédula lo resuelve sin ambigüedad).
  //
  // El evaluador ANTERIOR de cada evaluación es el que ELLA tiene (su
  // snapshot, cedula_evaluador_actual), no el que se deduce de
  // colaboradores.correo_evaluador (2026-10-29). Antes se pasaba ese correo
  // resuelto a cédula, y no siempre resuelve: cuando un evaluador cambia de
  // correo, sus evaluados conservan el viejo en correo_evaluador; al
  // reasignarlos, la cédula anterior salía NULL y el historial (NOT NULL)
  // abortaba la operación entera con un 500 — en Asignaciones, en la
  // sincronización y en la carga CSV. Se comparan y se registran evaluación
  // por evaluación: solo cambian las que no tienen ya al nuevo evaluador.
  propagarReasignacion: async (client, { cedula, cedulaNueva, correoNuevo, jefeNuevo, usuario, motivo }) => {
    if (!cedulaNueva) return [];
    // Revalidar el estado tras esperar un cierre; la CTE sola conserva su snapshot.
    await client.query("SELECT id FROM public.config_periodo WHERE estado='activo' FOR SHARE");
    const { rows: afectadas } = await client.query(
      `WITH previas AS (
         SELECT e.id, e.correo_evaluador_actual AS correo_anterior, e.cedula_evaluador_actual AS cedula_anterior
           FROM evaluaciones e JOIN config_periodo p ON p.id = e.periodo_id
          WHERE p.estado = 'activo' AND e.cedula = $1 AND e.cedula_evaluador_actual IS DISTINCT FROM $4
          FOR UPDATE OF e)
       UPDATE evaluaciones e
          SET correo_evaluador_actual=$2, jefe_actual=$3, cedula_evaluador_actual=$4
         FROM previas
        WHERE e.id = previas.id
        RETURNING e.id, previas.correo_anterior, previas.cedula_anterior`,
      [cedula, correoNuevo, jefeNuevo, cedulaNueva]);
    for (const ev of afectadas) {
      await client.query(
        `INSERT INTO historial_reasignacion
           (evaluacion_id, evaluador_anterior, evaluador_nuevo,
            cedula_anterior, cedula_nueva, motivo, usuario_admin)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [ev.id, ev.correo_anterior, correoNuevo, ev.cedula_anterior, cedulaNueva, motivo, usuario]);
    }
    return afectadas.map((ev) => ({ id: ev.id }));
  },
};
