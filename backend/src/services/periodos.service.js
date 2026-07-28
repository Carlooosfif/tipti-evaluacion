// ============================================================================
// services/periodos.service.js — RF-05 (períodos) y RF-01 (generación masiva)
// ----------------------------------------------------------------------------
// La activación de un período dispara la generación de evaluaciones para todos
// los colaboradores elegibles. Propiedades garantizadas:
//   * Atomicidad: todo ocurre en una transacción.
//   * Idempotencia: ON CONFLICT (anio,trimestre,cedula) DO NOTHING — reintentar
//     jamás duplica (regla del RF-01).
//   * Snapshot: pesos y flags de sección se copian de la configuración VIGENTE
//     al momento de activar, según la lógica trimestral (Q1/Q3 vs Q2/Q4).
//   * Pre-instanciación: en Q2/Q4 se crean las filas de competencias (y
//     comportamientos si aplica) desde el catálogo, con puntaje NULL: el
//     evaluador solo califica, no construye la estructura.
// ============================================================================
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const configRepo = require('../repositories/config.repo');

module.exports = {
  listar: async () => {
    const { rows } = await db.query(
      `SELECT p.*, (SELECT COUNT(*) FROM evaluaciones e WHERE e.periodo_id = p.id) AS evaluaciones,
              (SELECT COUNT(*) FROM evaluaciones e WHERE e.periodo_id = p.id AND e.estado='lista') AS listas
         FROM config_periodo p ORDER BY p.anio DESC, p.trimestre DESC`);
    return rows;
  },

  crear: async ({ anio, trimestre, fecha_inicio, fecha_fin,
                  mensaje_lanzamiento, mensaje_recordatorio }, usuario) => {
    if (!anio || !trimestre) throw new AppError(400, 'anio y trimestre son obligatorios');
    try {
      const { rows } = await db.query(
        `INSERT INTO config_periodo
           (anio, trimestre, fecha_inicio, fecha_fin, mensaje_lanzamiento, mensaje_recordatorio)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [anio, trimestre, fecha_inicio, fecha_fin,
         mensaje_lanzamiento || null, mensaje_recordatorio || null]);
      await db.query(`INSERT INTO bitacora (usuario, accion, detalle)
                      VALUES ($1,'crear_periodo',$2)`,
        [usuario, JSON.stringify({ anio, trimestre })]);
      return rows[0];
    } catch (e) {
      if (e.code === '23505') throw new AppError(409, `Ya existe el período ${anio}-Q${trimestre}`);
      throw e;
    }
  },

  // Activar período => generación masiva RF-01
  activar: async (id, usuario) => {
    return db.tx(async (client) => {
      const { rows: pRows } = await client.query(
        `SELECT * FROM config_periodo WHERE id = $1 FOR UPDATE`, [id]);
      const periodo = pRows[0];
      if (!periodo) throw new AppError(404, 'Período no encontrado');
      if (periodo.estado === 'cerrado') throw new AppError(409, 'El período ya está cerrado');

      try {
        await client.query(
          `UPDATE config_periodo SET estado='activo' WHERE id=$1`, [id]);
      } catch (e) {
        if (e.code === '23505') throw new AppError(409, 'Ya existe otro período activo');
        throw e;
      }

      const esQ24 = [2, 4].includes(periodo.trimestre);

      // Pesos vigentes por formato para la lógica trimestral de ESTE período
      const { rows: formatos } = await client.query(`SELECT codigo FROM formatos WHERE activo`);
      const configPorFormato = {};
      for (const f of formatos) {
        const secciones = await configRepo.seccionesVigentes(f.codigo, client);
        const cfg = { objetivos: 0, competencias: 0, comportamientos: 0 };
        for (const s of secciones) {
          const aplica = esQ24 ? s.aplica_q2_q4 : s.aplica_q1_q3;
          if (aplica) cfg[s.seccion] = Number(esQ24 ? s.peso_q2_q4 : s.peso_q1_q3);
        }
        configPorFormato[f.codigo] = cfg;
      }

      // Elegibles (RB: activo, con formato y evaluador vigentes) e inserción
      // idempotente con snapshot. Los pesos se inyectan vía CASE por formato.
      let insertadas = 0;
      for (const [codigo, cfg] of Object.entries(configPorFormato)) {
        const { rowCount } = await client.query(
          `INSERT INTO evaluaciones
             (periodo_id, anio, trimestre, cedula, nombre_colaborador, correo_colaborador,
              cargo, area, nivel, formato_codigo,
              jefe_original, correo_evaluador_original, jefe_actual, correo_evaluador_actual,
              usa_objetivos, usa_competencias, usa_comportamientos,
              peso_objetivos, peso_competencias, peso_comportamientos)
           SELECT $1, $2, $3, c.cedula, c.nombre_completo, c.correo,
                  c.cargo, c.area, c.nivel, c.formato_codigo,
                  c.jefe_reporte, c.correo_evaluador, c.jefe_reporte, c.correo_evaluador,
                  $4::numeric > 0, $5::numeric > 0, $6::numeric > 0, $4, $5, $6
             FROM colaboradores c
            WHERE c.activo_app AND c.formato_codigo = $7
              AND c.correo_evaluador IS NOT NULL
           ON CONFLICT (anio, trimestre, cedula) DO NOTHING`,
          [id, periodo.anio, periodo.trimestre,
           cfg.objetivos, cfg.competencias, cfg.comportamientos, codigo]);
        insertadas += rowCount;
      }

      // Pre-instanciar detalle de competencias/comportamientos (solo Q2/Q4)
      if (esQ24) {
        await client.query(
          `INSERT INTO detalle_competencias (evaluacion_id, competencia, orden_item, descripcion)
           SELECT e.id, cc.competencia, ci.orden, ci.descripcion
             FROM evaluaciones e
             JOIN formatos f ON f.codigo = e.formato_codigo
             JOIN catalogo_competencias cc ON cc.formato_id = f.id
             JOIN catalogo_competencia_items ci ON ci.competencia_id = cc.id
            WHERE e.periodo_id = $1 AND e.usa_competencias
           ON CONFLICT (evaluacion_id, competencia, orden_item) DO NOTHING`, [id]);
        await client.query(
          `INSERT INTO detalle_comportamientos (evaluacion_id, orden, comportamiento, descripcion)
           SELECT e.id, cb.orden, cb.comportamiento, cb.descripcion
             FROM evaluaciones e
             JOIN formatos f ON f.codigo = e.formato_codigo
             JOIN catalogo_comportamientos cb ON cb.formato_id = f.id
            WHERE e.periodo_id = $1 AND e.usa_comportamientos
           ON CONFLICT (evaluacion_id, orden) DO NOTHING`, [id]);
      }

      await client.query(
        `INSERT INTO bitacora (usuario, accion, detalle)
         VALUES ($1,'activar_periodo',$2)`,
        [usuario, JSON.stringify({ periodo: `${periodo.anio}-Q${periodo.trimestre}`,
                                   evaluaciones_generadas: insertadas })]);
      // Notificación de lanzamiento a evaluadores: se registra el evento;
      // el envío SMTP real se integra en la Fase 4.
      await client.query(
        `INSERT INTO bitacora (usuario, accion, detalle)
         VALUES ('sistema','notificar_lanzamiento',$1)`,
        [JSON.stringify({ periodo_id: id, mensaje: periodo.mensaje_lanzamiento })]);

      return { periodo: `${periodo.anio}-Q${periodo.trimestre}`, generadas: insertadas };
    });
  },

  cerrar: async (id, usuario) => {
    const { rows } = await db.query(
      `UPDATE config_periodo SET estado='cerrado', cerrado_en=now()
        WHERE id=$1 AND estado='activo' RETURNING anio, trimestre`, [id]);
    if (!rows.length) throw new AppError(409, 'Solo se puede cerrar un período activo');
    await db.query(`INSERT INTO bitacora (usuario, accion, detalle)
                    VALUES ($1,'cerrar_periodo',$2)`,
      [usuario, JSON.stringify(rows[0])]);
    return rows[0];
  },
};
