// ============================================================================
// services/sincronizacion.service.js — RF-03: sincronización con la base
// maestra corporativa (SOLO LECTURA sobre la fuente)
// ----------------------------------------------------------------------------
// Patrón adaptador para la fuente:
//   * dev : archivo JSON exportado (FUENTE_CORPORATIVA_PATH) que simula la
//           base corporativa de Tipti.
//   * prod: conexión PostgreSQL de solo lectura (FUENTE_CORPORATIVA_URL) —
//           mismo contrato leerFuente(), distinta implementación.
// Algoritmo (transaccional):
//   1. Leer el conjunto vigente de la fuente.
//   2. Comparar contra la réplica local: ALTAS, BAJAS, MODIFICACIONES y
//      REASIGNACIONES de evaluador.
//   3. Propagar reasignaciones SOLO a evaluaciones del período ACTIVO
//      (RB-05/RB-06: las históricas conservan su evaluador intacto),
//      registrando historial_reasignacion por cada evaluación afectada.
//   4. Registrar el ciclo completo en bitácora.
//
// Convivencia con la gestión de usuarios (origen 'manual'): los usuarios
// creados a mano por el administrador (usuarios.service.js) tienen cédula
// sintética (prefijo 'M', ver seq_cedula_manual) que NUNCA coincide con una
// cédula real de la fuente corporativa. Por eso jamás aparecen como ALTA ni
// MODIFICACIÓN aquí. El único riesgo real era la "baja implícita" (todo lo
// que está en la réplica pero no en la fuente se desactiva) — ahí SÍ se
// excluye explícitamente a origen='manual' para que la sincronización nunca
// los desactive.
// ============================================================================
const fs = require('fs');
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const correo = require('./correo.service');

const CAMPOS_COMPARADOS = ['nombre_completo', 'correo', 'cargo', 'area', 'nivel',
  'region', 'ciudad', 'jefe_reporte', 'correo_evaluador', 'formato_codigo', 'rol'];

function leerFuente() {
  if (process.env.FUENTE_CORPORATIVA_URL) {
    // Producción: SELECT sobre la BD corporativa con credenciales de solo
    // lectura gestionadas como secretos (ver docker-compose / RNF-01).
    throw new AppError(501, 'Adaptador PostgreSQL corporativo se configura en despliegue');
  }
  const ruta = process.env.FUENTE_CORPORATIVA_PATH
    || `${__dirname}/../../../db/fuente/fuente_corporativa.json`;
  if (!fs.existsSync(ruta)) {
    throw new AppError(503, `Fuente corporativa no disponible en ${ruta}`);
  }
  return JSON.parse(fs.readFileSync(ruta, 'utf8'));
}

module.exports = {
  ejecutar: async (usuario) => {
    const fuente = leerFuente();
    return db.tx(async (client) => {
      const { rows: replica } = await client.query('SELECT * FROM colaboradores');
      const replicaPorCedula = Object.fromEntries(replica.map((r) => [r.cedula, r]));
      const fuentePorCedula = Object.fromEntries(fuente.map((r) => [r.cedula, r]));

      const resumen = { altas: 0, bajas: 0, modificados: 0,
                        reasignaciones: 0, evaluaciones_actualizadas: 0 };
      const eventos = [];

      for (const f of fuente) {
        const r = replicaPorCedula[f.cedula];

        // Los usuarios MANUALES nunca se pisan: en la práctica esto nunca
        // debería disparar (su cédula sintética no puede coincidir con una
        // cédula real de la fuente), pero queda como defensa explícita.
        if (r && r.origen === 'manual') continue;

        if (!r) {
          // ---- ALTA ----
          await client.query(
            `INSERT INTO colaboradores (cedula, nombre_completo, correo, cargo, area,
               nivel, region, ciudad, jefe_reporte, correo_evaluador, formato_codigo,
               rol, fecha_ingreso, activo_app, origen, sincronizado_en)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::rol_acceso,$13,$14,'sincronizado',now())`,
            [f.cedula, f.nombre_completo, f.correo, f.cargo, f.area, f.nivel,
             f.region, f.ciudad, f.jefe_reporte, f.correo_evaluador,
             f.formato_codigo, f.rol || 'lectura', f.fecha_ingreso, f.activo_app !== false]);
          resumen.altas += 1;
          eventos.push({ tipo: 'alta', cedula: f.cedula });
          continue;
        }

        // ---- BAJA (la fuente lo marca inactivo) ----
        if (f.activo_app === false && r.activo_app) {
          await client.query(
            `UPDATE colaboradores SET activo_app=FALSE, sincronizado_en=now()
              WHERE cedula=$1`, [f.cedula]);
          resumen.bajas += 1;
          eventos.push({ tipo: 'baja', cedula: f.cedula });
          continue;
        }

        // ---- MODIFICACIONES / REASIGNACIÓN ----
        const cambios = CAMPOS_COMPARADOS.filter(
          (c) => (f[c] ?? null) !== (r[c] ?? null));
        if (!cambios.length) continue;

        await client.query(
          `UPDATE colaboradores SET nombre_completo=$2, correo=$3, cargo=$4, area=$5,
             nivel=$6, region=$7, ciudad=$8, jefe_reporte=$9, correo_evaluador=$10,
             formato_codigo=$11, rol=$12::rol_acceso, sincronizado_en=now()
           WHERE cedula=$1`,
          [f.cedula, f.nombre_completo, f.correo, f.cargo, f.area, f.nivel,
           f.region, f.ciudad, f.jefe_reporte, f.correo_evaluador,
           f.formato_codigo, f.rol || r.rol]);
        resumen.modificados += 1;

        if (cambios.includes('correo_evaluador')) {
          // Propagación SOLO a evaluaciones del período activo
          const { rows: afectadas } = await client.query(
            `UPDATE evaluaciones e
                SET correo_evaluador_actual=$2, jefe_actual=$3
               FROM config_periodo p
              WHERE p.id = e.periodo_id AND p.estado='activo' AND e.cedula=$1
              RETURNING e.id, e.correo_evaluador_original`,
            [f.cedula, f.correo_evaluador, f.jefe_reporte]);
          for (const ev of afectadas) {
            await client.query(
              `INSERT INTO historial_reasignacion
                 (evaluacion_id, evaluador_anterior, evaluador_nuevo, motivo, usuario_admin)
               VALUES ($1,$2,$3,'Sincronización con base maestra corporativa',$4)`,
              [ev.id, r.correo_evaluador, f.correo_evaluador, usuario]);
          }
          resumen.reasignaciones += 1;
          resumen.evaluaciones_actualizadas += afectadas.length;
          eventos.push({ tipo: 'reasignacion', cedula: f.cedula,
                         de: r.correo_evaluador, a: f.correo_evaluador,
                         evaluaciones: afectadas.length });
        } else {
          eventos.push({ tipo: 'modificacion', cedula: f.cedula, campos: cambios });
        }
      }

      // ---- BAJAS implícitas: en réplica pero ausentes de la fuente ----
      // IMPORTANTE: excluye origen='manual'. Sin este filtro, TODO usuario
      // creado a mano por el admin se desactivaría en la próxima sincronización
      // (la fuente corporativa jamás lo conoce, así que siempre "está ausente").
      for (const r of replica) {
        if (!fuentePorCedula[r.cedula] && r.activo_app && r.origen !== 'manual') {
          await client.query(
            `UPDATE colaboradores SET activo_app=FALSE, sincronizado_en=now()
              WHERE cedula=$1`, [r.cedula]);
          resumen.bajas += 1;
          eventos.push({ tipo: 'baja_implicita', cedula: r.cedula });
        }
      }

      await client.query(
        `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'sincronizar',$2)`,
        [usuario, JSON.stringify({ resumen, eventos: eventos.slice(0, 50) })]);
      return { resumen, eventos };
    });
  },
};
