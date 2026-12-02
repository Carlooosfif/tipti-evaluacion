// ============================================================================
// services/periodos.service.js — RF-05 (períodos) y RF-01 (generación masiva)
// ----------------------------------------------------------------------------
// La activación de un período dispara la generación de evaluaciones para todos
// los colaboradores elegibles. Propiedades garantizadas:
//   * Atomicidad: todo ocurre en una transacción.
//   * Idempotencia: ON CONFLICT (anio,numero_periodo,cedula) DO NOTHING — reintentar
//     jamás duplica (regla del RF-01).
//   * Snapshot: pesos y flags de sección se copian de la configuración VIGENTE
//     al momento de activar, leída de formato_periodo_secciones para el
//     numero_periodo de ESTE período (Fase 2: ya no hay `if` de Q1/Q3 vs
//     Q2/Q4 — toda la variación vive en la matriz configurable, ver
//     config.repo.js::seccionesVigentes y periodo.util.js::configDesdeSecciones).
//   * Pre-instanciación: se crean las filas de competencias desde el catálogo,
//     con puntaje NULL: el evaluador solo califica, no construye la estructura.
//   * Fases (2026-11-07): activar ABRE LA DEFINICIÓN DE OBJETIVOS; la evaluación
//     empieza con iniciarEvaluacion. Reactivar no cambia la fase.
//   * Exclusión explícita: quien NO es evaluable (sin formato, con formato
//     desactivado, sin evaluador o con un evaluador no válido — ver
//     utils/evaluabilidad.util.js) queda fuera de la generación y se reporta
//     por motivo, en cuatro avisos separados. Nunca un fallo silencioso.
// ============================================================================
const validacion = require('../utils/evaluacionValidacion.util');
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const configRepo = require('../repositories/config.repo');
const empresaRepo = require('../repositories/empresa.repo');
const outboxRepo = require('../repositories/outbox.repo');
const { SUJETO_EVALUACION, bloquearSujetos, condicionEvaluadorValido } = require('../repositories/colaboradores.repo');
const { calcularUmbrales } = require('../utils/umbrales.util');
const plantillasObjetivos = require('./plantillasObjetivos.service');
const { ROLES_QUE_PUEDEN_EVALUAR } = require('./asignaciones.service');
const { periodosPorAnio, etiquetaPeriodo, configDesdeSecciones, fechaInicioPeriodo,
        fechaFinPeriodo, ventanaActivacion, fechaLegible } = require('../utils/periodo.util');
const { PERMISO_POR_TIPO, plantillas } = require('../utils/notificaciones.util');
const { rolesCon } = require('../config/permisos');
const { APP_URL_PUBLICA } = require('../config/env');
const zona = require('../config/zona');

// ¿Tiene `alias` un resultado importado (historial_importado) para el período
// dado por esos parámetros? Misma regla que el trigger trg_evaluacion_sin_historial.
const conHistorialImportado = (alias, anio, numero, porAnio) =>
  `EXISTS (SELECT 1 FROM historial_importado h WHERE h.cedula = ${alias}.cedula
             AND h.anio = ${anio} AND h.numero_periodo = ${numero} AND h.periodos_por_anio = ${porAnio})`;

// VENTANA DE ACTIVACIÓN (regla de negocio, bitácora 2026-10-29). Un período
// solo se activa —genera sus evaluaciones— hasta su inicio + N días
// (config_empresa.dias_activacion_periodo), con «hoy» en la zona de la empresa
// (config/zona.js). El inicio se DERIVA de (anio, numero_periodo,
// periodos_por_anio) —describir el período con su snapshot—, no de la columna
// fecha_inicio, que en filas antiguas se tecleó a mano. N es el VIGENTE:
// decidir sobre el presente se hace con la configuración de hoy.
// Reabrir un período cerrado NO pasa por aquí: no genera evaluaciones nuevas.
//
// Dentro de `activar` se lee con el client de su transacción y FOR SHARE
// (VA-01, revisión 2026-10-28-ventana-activacion): pedir otra conexión al
// pool con esta retenida podía bloquearlo entero bajo activaciones
// concurrentes, y el FOR SHARE hace que un cambio de días espere a que la
// activación termine, así que decide con el valor vigente al confirmar.
// Orden de bloqueo: config_periodo → config_empresa. actualizarCiclo solo
// bloquea config_empresa (no bloquea períodos), así que no hay ciclo.
async function diasActivacion(ejecutor, opciones) {
  const empresa = await empresaRepo.obtener(ejecutor, opciones);
  return empresa?.dias_activacion_periodo;
}

// Precarga de objetivos desde la evaluación anterior de cada persona (ver
// activar). Umbrales: en 'auto' se RECALCULAN con los porcentajes de la
// evaluación nueva (utils/umbrales.util.js, la misma regla que el formulario y
// guardarParcial; no se duplica en SQL); si con ellos ya no se pueden calcular,
// se conservan los anteriores y el objetivo pasa a 'manual'. En 'manual' se
// copian tal cual. Con el client de la transacción de activar (VA-01).
async function precargarObjetivos(client, nuevas) {
  if (!nuevas.length) return { evaluaciones: 0, objetivos: 0 };
  const { rows } = await client.query(
    `SELECT n.id AS evaluacion_id, n.pct_minimo_meta, n.pct_supera_meta,
            d.orden, d.objetivo, d.palanca, d.unidad, d.sentido::text AS sentido,
            d.cumplimiento_minimo, d.cumplimiento_meta, d.cumplimiento_supera,
            d.peso_objetivo, d.umbrales_modo
       FROM evaluaciones n
       JOIN config_periodo pn ON pn.id = n.periodo_id
       JOIN LATERAL (
         SELECT e.id
           FROM evaluaciones e JOIN config_periodo p ON p.id = e.periodo_id
          WHERE e.cedula = n.cedula AND e.id <> n.id
            AND p.anio + (p.numero_periodo - 1)::numeric / p.periodos_por_anio
              < pn.anio + (pn.numero_periodo - 1)::numeric / pn.periodos_por_anio
          ORDER BY p.anio + (p.numero_periodo - 1)::numeric / p.periodos_por_anio DESC, e.id DESC
          LIMIT 1) anterior ON TRUE
       JOIN detalle_objetivos d ON d.evaluacion_id = anterior.id
      WHERE n.id = ANY($1::bigint[]) AND n.usa_objetivos
      ORDER BY n.id, d.orden`, [nuevas]);
  const evaluaciones = new Set();
  for (const o of rows) {
    let modo = o.umbrales_modo;
    let minimo = o.cumplimiento_minimo;
    let supera = o.cumplimiento_supera;
    if (modo === 'auto') {
      // NULL no es 0 (OS-03): un borrador automático sin meta sigue automático.
      const meta = o.cumplimiento_meta === null ? null : Number(o.cumplimiento_meta);
      const r = calcularUmbrales(meta, o.sentido,
        { pctMinimo: Number(o.pct_minimo_meta), pctSupera: Number(o.pct_supera_meta) });
      if (r.manual) modo = 'manual';
      else { minimo = r.minimo; supera = r.supera; }
    }
    await client.query(
      `INSERT INTO detalle_objetivos
         (evaluacion_id, orden, objetivo, palanca, unidad, sentido,
          cumplimiento_minimo, cumplimiento_meta, cumplimiento_supera, peso_objetivo, umbrales_modo)
       VALUES ($1,$2,$3,$4,$5,$6::sentido_objetivo,$7,$8,$9,$10,$11)`,
      [o.evaluacion_id, o.orden, o.objetivo, o.palanca, o.unidad, o.sentido,
       minimo, o.cumplimiento_meta, supera, o.peso_objetivo, modo]);
    evaluaciones.add(o.evaluacion_id);
  }
  // La marca para el aviso del formulario (OS-04, revisión 2026-10-31).
  if (evaluaciones.size) {
    await client.query('UPDATE evaluaciones SET objetivos_precargados = TRUE WHERE id = ANY($1::bigint[])',
      [[...evaluaciones]]);
  }
  return { evaluaciones: evaluaciones.size, objetivos: rows.length };
}

function rechazarSiVencida(periodo, ventana) {
  if (ventana.activable) return;
  const etiqueta = etiquetaPeriodo(periodo.anio, periodo.numero_periodo, periodo.frecuencia);
  // Sin `detalle`: el mensaje ya lleva la fecha, y la interfaz pinta el
  // detalle como JSON junto al mensaje (PanelAdmin.jsx::accion).
  throw new AppError(409,
    `El período ${etiqueta} solo podía activarse hasta el ${fechaLegible(ventana.hasta)}.`);
}

module.exports = {
  // Cada período lleva su ventana calculada (`activable_hasta`, `activable`):
  // la interfaz la muestra y decide si ofrece «Activar», sin duplicar la regla.
  listar: async () => {
    const { rows } = await db.query(
      `SELECT p.*, (SELECT COUNT(*) FROM evaluaciones e WHERE e.periodo_id = p.id) AS evaluaciones,
              (SELECT COUNT(*) FROM evaluaciones e WHERE e.periodo_id = p.id AND e.estado='lista') AS listas,
              (SELECT COUNT(*) FROM evaluaciones e WHERE e.periodo_id = p.id AND e.usa_objetivos
                  AND e.objetivos_confirmados_en IS NULL) AS objetivos_sin_confirmar
         FROM config_periodo p ORDER BY p.anio DESC, p.numero_periodo DESC`);
    const dias = await diasActivacion();
    const hoy = zona.hoy();
    return rows.map((p) => {
      const ventana = ventanaActivacion(p, dias, hoy);
      return { ...p, etiqueta: etiquetaPeriodo(p.anio, p.numero_periodo, p.frecuencia),
               activable_hasta: ventana.hasta, activable: ventana.activable };
    });
  },

  // El número de período se valida y se SNAPSHOTEA junto con la frecuencia
  // VIGENTE de config_empresa al momento de crear — un período conserva para
  // siempre bajo qué cadencia nació, aunque la empresa cambie de frecuencia
  // en un año posterior (RB: eso solo puede pasar entre años, ver
  // empresa.service.js::actualizarCiclo).
  //
  // Las fechas de inicio y fin se DERIVAN de (anio, numero_periodo,
  // frecuencia): lo que mande el cliente se ignora. Y no se crea un período
  // cuya ventana de activación ya venció: nacería sin poder activarse nunca.
  crear: async ({ anio, numero_periodo, mensaje_lanzamiento, mensaje_recordatorio }, usuario) => {
    if (!anio || !numero_periodo) throw new AppError(400, 'anio y numero_periodo son obligatorios');
    if (!Number.isInteger(Number(anio)) || Number(anio) < 2000 || Number(anio) > 2100) {
      throw new AppError(400, 'anio debe ser un año entre 2000 y 2100');
    }
    const empresa = await empresaRepo.obtener();
    const frecuencia = empresa?.frecuencia_evaluacion || 'trimestral';
    const totalPeriodos = periodosPorAnio(frecuencia);
    if (!Number.isInteger(Number(numero_periodo))
        || numero_periodo < 1 || numero_periodo > totalPeriodos) {
      throw new AppError(400,
        `numero_periodo debe estar entre 1 y ${totalPeriodos} para la frecuencia ${frecuencia} vigente`);
    }
    const fecha_inicio = fechaInicioPeriodo(anio, numero_periodo, totalPeriodos);
    const fecha_fin = fechaFinPeriodo(anio, numero_periodo, totalPeriodos);
    rechazarSiVencida({ anio, numero_periodo, frecuencia },
      ventanaActivacion({ anio, numero_periodo, periodos_por_anio: totalPeriodos },
        empresa?.dias_activacion_periodo, zona.hoy()));
    try {
      const { rows } = await db.query(
        `INSERT INTO config_periodo
           (anio, numero_periodo, frecuencia, periodos_por_anio, fecha_inicio, fecha_fin,
            mensaje_lanzamiento, mensaje_recordatorio)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [anio, numero_periodo, frecuencia, totalPeriodos, fecha_inicio, fecha_fin,
         mensaje_lanzamiento || null, mensaje_recordatorio || null]);
      const periodo = rows[0];
      await db.query(`INSERT INTO bitacora (usuario, accion, detalle)
                      VALUES ($1,'crear_periodo',$2)`,
        [usuario, JSON.stringify({ anio, numero_periodo, frecuencia })]);
      return { ...periodo, etiqueta: etiquetaPeriodo(periodo.anio, periodo.numero_periodo, periodo.frecuencia) };
    } catch (e) {
      if (e.code === '23505') {
        throw new AppError(409, `Ya existe el período ${etiquetaPeriodo(anio, numero_periodo, frecuencia)}`);
      }
      throw e;
    }
  },

  // Activar período => generación masiva RF-01
  activar: async (id, usuario) => {
    return db.tx(async (client) => {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await bloquearSujetos(client);
      const { rows: pRows } = await client.query(
        `SELECT * FROM config_periodo WHERE id = $1 FOR UPDATE`, [id]);
      const periodo = pRows[0];
      if (!periodo) throw new AppError(404, 'Período no encontrado');
      if (periodo.estado === 'cerrado') throw new AppError(409, 'El período ya está cerrado');
      // Vale también para un período YA activo (decisión 2026-10-29): volver
      // a activarlo genera evaluaciones para quien se incorporó después, y
      // pasado el plazo esa persona entra en el período siguiente.
      // La configuración, UNA lectura con FOR SHARE (orden: sujetos →
      // config_periodo → config_empresa): los días de activación y los
      // porcentajes de los umbrales, que cada evaluación nueva copia.
      const empresa = await empresaRepo.obtener(client, { bloqueo: 'FOR SHARE' });
      const dias = empresa?.dias_activacion_periodo;
      rechazarSiVencida(periodo, ventanaActivacion(periodo, dias, zona.hoy()));
      const pctMinimo = Number(empresa?.pct_minimo_meta ?? 80);
      const pctSupera = Number(empresa?.pct_supera_meta ?? 120);

      try {
        await client.query(
          `UPDATE config_periodo SET estado='activo', fase=COALESCE(fase, 'definicion_objetivos')
            WHERE id=$1`, [id]);
      } catch (e) {
        if (e.code === '23505') throw new AppError(409, 'Ya existe otro período activo');
        throw e;
      }

      // Config vigente por formato para EL NÚMERO DE PERÍODO de este período
      // (Fase 2: ya no hay `if` de trimestre — configDesdeSecciones traduce
      // la matriz configurable en pesos, sea cual sea la frecuencia).
      const { rows: formatos } = await client.query(`SELECT codigo FROM formatos WHERE activo`);
      const configPorFormato = {};
      for (const f of formatos) {
        const secciones = await configRepo.seccionesVigentes(f.codigo, periodo.numero_periodo, client);
        configPorFormato[f.codigo] = configDesdeSecciones(secciones);
      }

      // Elegibles (RB: activo, con formato y evaluador vigentes) e inserción
      // idempotente con snapshot. Los pesos se inyectan vía CASE por formato.
      // Se guardan los ids de las evaluaciones CREADAS AHORA: solo esas
      // reciben detalle de competencias (ver abajo).
      let insertadas = 0;
      const nuevas = [];
      for (const [codigo, cfg] of Object.entries(configPorFormato)) {
        const { rowCount, rows: creadas } = await client.query(
          `INSERT INTO evaluaciones
             (periodo_id, anio, numero_periodo, cedula, nombre_colaborador, correo_colaborador,
              cargo, area, nivel, formato_codigo,
              jefe_original, correo_evaluador_original, cedula_evaluador_original,
              jefe_actual, correo_evaluador_actual, cedula_evaluador_actual,
              usa_objetivos, usa_competencias,
              peso_objetivos, peso_competencias, pct_minimo_meta, pct_supera_meta)
           SELECT $1, $2, $3, c.cedula, c.nombre_completo, c.correo,
                  c.cargo, c.area, c.nivel, c.formato_codigo,
                  c.jefe_reporte, c.correo_evaluador, ev.cedula,
                  c.jefe_reporte, c.correo_evaluador, ev.cedula,
                  $4::numeric > 0, $5::numeric > 0, $4, $5, $8, $9
             FROM colaboradores c
             -- El evaluador se resuelve a su CÉDULA aquí: es lo que queda
             -- grabado como identidad. El JOIN exige además que sea un
             -- evaluador VÁLIDO (cuenta activa, con permiso de evaluar, que no
             -- sea la propia persona: colaboradores.repo.js::
             -- condicionEvaluadorValido). Quien no lo tenga no genera
             -- evaluación y aparece en el aviso como 'evaluador_no_valido':
             -- la misma condición, negada, en la consulta de abajo.
             JOIN colaboradores ev ON ${condicionEvaluadorValido('ev', 'c', '$7')}
            WHERE ${SUJETO_EVALUACION} AND c.formato_codigo = $6
              AND c.correo_evaluador IS NOT NULL
              AND NOT ${conHistorialImportado('c', '$2', '$3', '$10')}
           ON CONFLICT (anio, numero_periodo, cedula) DO NOTHING
           RETURNING id`,
          [id, periodo.anio, periodo.numero_periodo,
           cfg.objetivos, cfg.competencias, codigo, ROLES_QUE_PUEDEN_EVALUAR, pctMinimo, pctSupera,
           periodo.periodos_por_anio]);
        insertadas += rowCount;
        nuevas.push(...(creadas || []).map((r) => r.id));
      }

      // Informe de exclusión: quién quedó SIN generar evaluación y POR QUÉ —
      // nunca un fallo silencioso. Los tres motivos van SEPARADOS porque se
      // arreglan en sitios distintos: asignar formato y asignar evaluador se
      // hacen en Asignaciones, pero un formato desactivado se reactiva en
      // Formatos (asignarle un evaluador a esa persona no cambiaría nada).
      // Antes este aviso solo contaba "sin evaluador" y excluía a propósito a
      // los de formato inactivo, que desaparecían sin dejar rastro.
      // La clasificación es la de utils/evaluabilidad.util.js, traducida a SQL
      // con la MISMA precedencia (sin formato > formato inactivo > sin
      // evaluador > evaluador no válido). 'evaluador_no_valido' es la
      // condición del JOIN del INSERT, negada: quien tiene un correo de
      // evaluador que no es de una cuenta activa con permiso de evaluar (p. ej.
      // un evaluador que cambió de correo) ya no se pierde en silencio.
      const valido = `EXISTS (SELECT 1 FROM colaboradores ev WHERE ${condicionEvaluadorValido('ev', 'c', '$1')})`;
      const { rows: noEvaluables } = await client.query(
        `SELECT c.cedula, c.nombre_completo, c.area, c.formato_codigo,
                CASE WHEN c.formato_codigo IS NULL THEN 'sin_formato'
                     WHEN f.activo IS NOT TRUE     THEN 'formato_inactivo'
                     WHEN c.correo_evaluador IS NULL THEN 'sin_evaluador'
                     ELSE 'evaluador_no_valido' END AS motivo
           FROM colaboradores c
           LEFT JOIN formatos f ON f.codigo = c.formato_codigo
          WHERE ${SUJETO_EVALUACION}
            AND (c.formato_codigo IS NULL OR f.activo IS NOT TRUE OR c.correo_evaluador IS NULL
                 OR NOT ${valido})
            AND NOT ${conHistorialImportado('c', '$2', '$3', '$4')}
          ORDER BY c.area, c.nombre_completo`,
        [ROLES_QUE_PUEDEN_EVALUAR, periodo.anio, periodo.numero_periodo, periodo.periodos_por_anio]);

      // D2 (historial importado, 2026-11-09): quien ya tiene un resultado
      // importado de ESTE período no recibe evaluación (el trigger
      // trg_evaluacion_sin_historial lo impediría y haría fallar la activación
      // entera). No es una carencia que corregir, así que va aparte y no en
      // no_evaluables, aunque además le falte formato o evaluador.
      const { rows: conHistorial } = await client.query(
        `SELECT c.cedula, c.nombre_completo, c.area
           FROM colaboradores c
          WHERE ${SUJETO_EVALUACION} AND ${conHistorialImportado('c', '$1', '$2', '$3')}
          ORDER BY c.area, c.nombre_completo`,
        [periodo.anio, periodo.numero_periodo, periodo.periodos_por_anio]);

      const porMotivo = (motivo) => {
        const colaboradores = noEvaluables.filter((c) => c.motivo === motivo);
        return { total: colaboradores.length, colaboradores };
      };
      const sinFormato = porMotivo('sin_formato');
      const formatoInactivo = porMotivo('formato_inactivo');
      const sinEvaluador = porMotivo('sin_evaluador');
      const evaluadorNoValido = porMotivo('evaluador_no_valido');

      // Pre-instanciar detalle de competencias para las evaluaciones que las
      // usan. El administrador puede habilitar esta sección en CUALQUIER
      // lógica trimestral desde el editor de ponderaciones (ya no está fijo
      // a Q2/Q4): el propio WHERE e.usa_competencias filtra qué evaluaciones
      // reciben detalle, así que esto corre siempre sin condición de trimestre.
      //
      // SOLO a las evaluaciones creadas en ESTA activación, y SIN ON CONFLICT
      // (bitácora 2026-10-29). Antes recorría todo el período con ON CONFLICT
      // DO NOTHING:
      //   * dos competencias con el mismo nombre chocaban en
      //     (evaluacion_id, competencia, orden_item) y los ítems de la segunda
      //     se descartaban en SILENCIO. Hoy el índice único del catálogo lo
      //     hace imposible: nombres distintos e ítems con orden distinto
      //     nunca chocan dentro de una evaluación recién creada;
      //   * reactivar un período ya activo copiaba el catálogo VIGENTE a
      //     evaluaciones en curso (competencias añadidas después aparecían en
      //     ellas), contra la regla de snapshot.
      // Una evaluación recién creada no tiene detalle, así que no hay conflicto
      // legítimo posible: si alguno apareciera, la activación entera falla en
      // vez de perder ítems.
      if (nuevas.length) {
        await client.query(
          `INSERT INTO detalle_competencias (evaluacion_id, competencia, orden_item, descripcion)
           SELECT e.id, cc.competencia, ci.orden, ci.descripcion
             FROM evaluaciones e
             JOIN formatos f ON f.codigo = e.formato_codigo
             JOIN catalogo_competencias cc ON cc.formato_id = f.id
             JOIN catalogo_competencia_items ci ON ci.competencia_id = cc.id
            WHERE e.id = ANY($1::bigint[]) AND e.usa_competencias`, [nuevas]);
      }

      // Precarga de objetivos (objetivos simplificados, 2026-10-30). Cada
      // evaluación creada AHORA (`nuevas`, como el catálogo: reactivar no toca
      // las que ya están en curso) que usa objetivos nace con los de la
      // evaluación ANTERIOR de esa misma persona: la más reciente de un período
      // anterior, en cualquier estado, por orden cronológico con la frecuencia
      // de CADA período (anio + (n − 1) / periodos_por_anio). Se copian nombre,
      // sentido, meta, peso, palanca, unidad y modo; NUNCA el resultado, el
      // puntaje ni el comentario. Si la anterior no tiene objetivos, o no hay
      // anterior, nace vacía, como antes.
      // Plantillas por cargo y nivel (2026-12-02): primero, quien tiene
      // plantilla recibe los objetivos comunes de su cargo y nivel; solo el
      // resto sigue con la precarga desde su evaluación anterior.
      const plantilla = await plantillasObjetivos.aplicarAEvaluaciones(client, nuevas);
      const precarga = await precargarObjetivos(client, nuevas.filter((id) => !plantilla.cubiertas.has(id)));

      const etiqueta = etiquetaPeriodo(periodo.anio, periodo.numero_periodo, periodo.frecuencia);

      // M-15 — notificación de lanzamiento, ENCOLADA en esta misma
      // transacción: si la activación se revierte, ningún evaluador recibe un
      // aviso de un período que no se abrió. Un correo por evaluador, agrupado
      // por CÉDULA y dirigido a su correo VIGENTE (mismo criterio que los
      // recordatorios: el snapshot dice a quién se asignó; para escribirle
      // hace falta su correo de hoy).
      // H3: solo cuentas con el permiso que el consumidor revalida al enviar
      // (PERMISO_POR_TIPO): si no, el aviso se encolaría para cancelarse.
      //
      // Solo a quien recibió evaluaciones EN ESTA llamada (2026-11-07). La
      // primera vez la clave es la de siempre; al reactivar lleva el id de su
      // primera evaluación nueva: con la clave fija, un evaluador con un
      // incorporado tardío no recibía ningún aviso. Reintentar sigue sin duplicar.
      const reactivacion = periodo.estado === 'activo';
      let encoladas = 0;
      if (nuevas.length) {
        const { rows: evaluadores } = await client.query(
          `SELECT c.cedula, c.correo, COUNT(*)::int AS asignadas,
                  COUNT(*) FILTER (WHERE e.usa_objetivos)::int AS con_objetivos,
                  MIN(e.id) AS primera
             FROM evaluaciones e
             JOIN colaboradores c ON c.cedula = e.cedula_evaluador_actual
            WHERE e.id = ANY($1::bigint[]) AND c.activo_app AND c.rol::text = ANY($2::text[])
            GROUP BY c.cedula, c.correo ORDER BY c.cedula`,
          [nuevas, rolesCon(PERMISO_POR_TIPO.lanzamiento)]);
        for (const ev of evaluadores) {
          const ok = await outboxRepo.encolar(client, {
            clave: reactivacion ? `lanzamiento:${id}:${ev.cedula}:${ev.primera}` : `lanzamiento:${id}:${ev.cedula}`,
            tipo: 'lanzamiento',
            cedula: ev.cedula,
            contexto: { periodo_id: id },
            para: ev.correo,
            ...plantillas.lanzamiento({ etiqueta, mensaje: periodo.mensaje_lanzamiento,
                                        asignadas: ev.asignadas, conObjetivos: ev.con_objetivos,
                                        url: APP_URL_PUBLICA }),
          });
          if (ok) encoladas += 1;
        }
      }

      await client.query(
        `INSERT INTO bitacora (usuario, accion, detalle)
         VALUES ($1,'activar_periodo',$2)`,
        [usuario, JSON.stringify({ periodo: etiqueta, fase: periodo.fase || 'definicion_objetivos',
                                    evaluaciones_generadas: insertadas,
                                    sin_formato: sinFormato.total,
                                    formato_inactivo: formatoInactivo.total,
                                    sin_evaluador: sinEvaluador.total,
                                    evaluador_no_valido: evaluadorNoValido.total,
                                    con_historial_importado: conHistorial.length,
                                    notificaciones_encoladas: encoladas,
                                    evaluaciones_precargadas: precarga.evaluaciones,
                                    objetivos_precargados: precarga.objetivos,
                                    evaluaciones_con_plantilla: plantilla.cubiertas.size })]);

      return {
        periodo: etiqueta, fase: periodo.fase || 'definicion_objetivos', generadas: insertadas,
        notificaciones_encoladas: encoladas,
        objetivos_precargados: precarga.objetivos, evaluaciones_precargadas: precarga.evaluaciones,
        evaluaciones_con_plantilla: plantilla.cubiertas.size,
        no_evaluables: {
          total: noEvaluables.length,
          sin_formato: sinFormato,
          formato_inactivo: formatoInactivo,
          sin_evaluador: sinEvaluador,
          evaluador_no_valido: evaluadorNoValido,
        },
        con_historial_importado: { total: conHistorial.length, colaboradores: conHistorial },
        // Se conserva en la raíz por compatibilidad con consumidores previos
        // de la respuesta de activar (ver PanelAdmin.jsx).
        sin_evaluador: sinEvaluador,
      };
    }).catch(error => {
      if (['40P01','55P03'].includes(error.code)) throw new AppError(409, 'Hay otra operación en curso; intenta de nuevo');
      throw error;
    });
  },

  // Pasa de la definición de objetivos a la evaluación. Mismo patrón que cerrar:
  // si quedan objetivos sin confirmar, 409 con el desglose, y solo procede con
  // confirmar: true. Lo que queda sin confirmar SIGUE sin confirmar (D1): el
  // evaluador lo confirma en su pantalla y hasta entonces no puede guardar
  // resultados. No hay vuelta atrás a la definición (D2); un inicio por error se
  // corrige desbloqueando evaluación por evaluación.
  //
  // La ventana de activación no aplica: esto no genera evaluaciones.
  //
  // Orden: período → colaboradores → evaluaciones. El FOR UPDATE excluye el FOR
  // SHARE de quien confirma o guarda, así que el desglose es exacto y un guardado
  // posterior ya ve la fase nueva.
  iniciarEvaluacion: async (id, usuario, { confirmar = false } = {}) => {
    validacion.booleano(confirmar);
    return db.tx(async (client) => {
      await client.query("SET LOCAL lock_timeout = '5s'");
      const { rows: pRows } = await client.query(
        `SELECT * FROM config_periodo WHERE id=$1 FOR UPDATE`, [id]);
      const periodo = pRows[0];
      if (!periodo) throw new AppError(404, 'Período no encontrado');
      if (periodo.estado !== 'activo' || periodo.fase !== 'definicion_objetivos') {
        throw new AppError(409, 'Solo se inicia la evaluación de un período en definición de objetivos');
      }
      // La outbox referencia colaboradores: su bloqueo va antes de escribir en ella.
      await client.query('LOCK TABLE public.colaboradores IN ROW SHARE MODE');
      const etiqueta = etiquetaPeriodo(periodo.anio, periodo.numero_periodo, periodo.frecuencia);

      const { rows: [conteo] } = await client.query(
        `SELECT COUNT(*) FILTER (WHERE usa_objetivos)::int AS total,
                COUNT(*) FILTER (WHERE usa_objetivos AND objetivos_confirmados_en IS NOT NULL)::int AS confirmadas
           FROM evaluaciones WHERE periodo_id=$1`, [id]);
      const total = conteo?.total || 0;
      const confirmadas = conteo?.confirmadas || 0;
      const sinConfirmar = total - confirmadas;
      if (sinConfirmar && confirmar !== true) {
        const { rows: porEvaluador } = await client.query(
          `SELECT e.cedula_evaluador_actual AS cedula,
                  COALESCE(MAX(e.jefe_actual), MAX(e.correo_evaluador_actual)) AS nombre,
                  COUNT(*)::int AS sin_confirmar
             FROM evaluaciones e
            WHERE e.periodo_id=$1 AND e.usa_objetivos AND e.objetivos_confirmados_en IS NULL
            GROUP BY e.cedula_evaluador_actual ORDER BY 3 DESC, 1`, [id]);
        throw new AppError(409,
          `El período ${etiqueta} tiene ${sinConfirmar} evaluación(es) con objetivos sin confirmar. ` +
          `Sus evaluadores podrán confirmarlos después, pero no ingresar resultados hasta hacerlo. ` +
          `Confirma explícitamente si quieres iniciar la evaluación igual.`,
          { requiere_confirmacion: true, etiqueta, total, confirmadas, sin_confirmar: sinConfirmar,
            por_evaluador: porEvaluador });
      }

      await client.query(`UPDATE config_periodo SET fase='evaluacion' WHERE id=$1`, [id]);

      const { rows: evaluadores } = await client.query(
        `SELECT c.cedula, c.correo, COUNT(*)::int AS asignadas
           FROM evaluaciones e
           JOIN colaboradores c ON c.cedula = e.cedula_evaluador_actual
          WHERE e.periodo_id = $1 AND e.estado IN ('en_progreso','reabierta')
            AND c.activo_app AND c.rol::text = ANY($2::text[])
          GROUP BY c.cedula, c.correo ORDER BY c.cedula`,
        [id, rolesCon(PERMISO_POR_TIPO.inicio_evaluacion)]);
      let encoladas = 0;
      for (const ev of evaluadores) {
        const ok = await outboxRepo.encolar(client, {
          clave: `inicio_evaluacion:${id}:${ev.cedula}`,
          tipo: 'inicio_evaluacion',
          cedula: ev.cedula,
          contexto: { periodo_id: id },
          para: ev.correo,
          ...plantillas.inicioEvaluacion({ etiqueta, asignadas: ev.asignadas, url: APP_URL_PUBLICA }),
        });
        if (ok) encoladas += 1;
      }

      await client.query(`INSERT INTO bitacora (usuario, accion, detalle)
                          VALUES ($1,'iniciar_evaluacion',$2)`,
        [usuario, JSON.stringify({ periodo: etiqueta, total, confirmadas, sin_confirmar: sinConfirmar,
                                   confirmado: !!confirmar, notificaciones_encoladas: encoladas })]);
      return { id, etiqueta, fase: 'evaluacion', total, confirmadas, sin_confirmar: sinConfirmar,
               notificaciones_encoladas: encoladas };
    }).catch((error) => {
      if (['40P01', '55P03'].includes(error.code)) throw new AppError(409, 'Hay otra operación en curso; intenta de nuevo');
      throw error;
    });
  },

  // Cerrar es la acción de MAYOR impacto del ciclo: congela el período para
  // todos. Antes no validaba ni informaba nada — se cerró un período con 292
  // evaluaciones sin terminar y devolvió 200 sin decir palabra. Ahora exige
  // confirmación EXPLÍCITA y dice antes qué se va a perder.
  cerrar: async (id, usuario, { confirmar = false } = {}) => {
    validacion.booleano(confirmar);
    return db.tx(async (client) => {
      const { rows: pRows } = await client.query(
        `SELECT * FROM config_periodo WHERE id=$1 FOR UPDATE`, [id]);
      const periodo = pRows[0];
      if (!periodo) throw new AppError(404, 'Período no encontrado');
      if (periodo.estado !== 'activo') {
        throw new AppError(409, 'Solo se puede cerrar un período activo');
      }
      // D2: para cerrar, primero se inicia la evaluación (la base tampoco admite
      // el salto: trg_periodo_transicion).
      if (periodo.fase !== 'evaluacion') {
        throw new AppError(409, 'El período está en definición de objetivos: inicia la evaluación antes de cerrarlo');
      }

      const { rows: conteo } = await client.query(
        `SELECT estado, COUNT(*)::int AS total FROM evaluaciones
          WHERE periodo_id=$1 GROUP BY estado`, [id]);
      const por = Object.fromEntries(conteo.map((c) => [c.estado, c.total]));
      const sinTerminar = (por.en_progreso || 0) + (por.reabierta || 0);
      const etiqueta = etiquetaPeriodo(periodo.anio, periodo.numero_periodo, periodo.frecuencia);
      // D5: una reabierta vencida no vuelve sola a 'lista', así que al cerrar NO
      // recibe sello. Se dice aquí, antes de que ocurra.
      const { rows: vencidas } = await client.query(
        `SELECT COUNT(*)::int AS total FROM evaluaciones
          WHERE periodo_id=$1 AND estado='reabierta' AND plazo_edicion_hasta < $2::date`, [id, zona.hoy()]);
      const reabiertasVencidas = vencidas[0]?.total || 0;

      if (sinTerminar && confirmar !== true) {
        throw new AppError(409,
          `El período ${etiqueta} tiene ${sinTerminar} evaluación(es) sin terminar. ` +
          `Al cerrarlo quedarán congeladas en ese estado y no se podrán completar ` +
          `mientras siga cerrado. Confirma explícitamente si quieres cerrarlo igual.`,
          { requiere_confirmacion: true, etiqueta, sin_terminar: sinTerminar,
            en_progreso: por.en_progreso || 0, reabiertas: por.reabierta || 0,
            reabiertas_plazo_vencido: reabiertasVencidas, listas: por.lista || 0 });
      }

      await client.query(
        `UPDATE config_periodo SET estado='cerrado', cerrado_en=now() WHERE id=$1`, [id]);

      // SELLO DE CIERRE (H8). Cada evaluación que estaba 'lista' se lleva
      // grabado cuándo se cerró y con qué puntaje: ese es el resultado oficial,
      // y a partir de aquí cualquier edición suya es una CORRECCIÓN.
      //
      // `cerrada_en IS NULL` hace el sello IDEMPOTENTE y, sobre todo, lo hace
      // valer para siempre: si el período se reabre y se vuelve a cerrar, el
      // sello original NO se pisa. De lo contrario, reabrir el período sería la
      // forma de borrar la marca y volver a cerrar dejándolo todo limpio.
      //
      // Las que no estaban 'lista' no se sellan: nunca fueron un resultado.
      const { rowCount: selladas } = await client.query(
        `UPDATE evaluaciones
            SET cerrada_en = now(), puntaje_al_cierre = puntaje_final
          WHERE periodo_id = $1 AND estado = 'lista' AND cerrada_en IS NULL`, [id]);

      await client.query(`INSERT INTO bitacora (usuario, accion, detalle)
                          VALUES ($1,'cerrar_periodo',$2)`,
        [usuario, JSON.stringify({ periodo: etiqueta, anio: periodo.anio,
          numero_periodo: periodo.numero_periodo, frecuencia: periodo.frecuencia,
          listas: por.lista || 0, sin_terminar: sinTerminar, confirmado: !!confirmar,
          reabiertas_plazo_vencido: reabiertasVencidas, selladas })]);
      return { anio: periodo.anio, numero_periodo: periodo.numero_periodo,
               frecuencia: periodo.frecuencia, etiqueta,
               listas: por.lista || 0, sin_terminar: sinTerminar, selladas };
    });
  },

  // Reapertura de un período CERRADO (RF-05). Existe por el mismo motivo que la
  // reapertura de una evaluación: el error humano es real y el cierre no puede
  // ser una trampa sin salida. NO la limita la ventana de activación: reabrir
  // no genera evaluaciones, solo devuelve a edición las que ya existían. Mismas garantías que aquella: exclusiva del
  // administrador (vía RBAC), MOTIVO obligatorio, y bitácora con quién, cuándo
  // y por qué. La restricción de un solo período activo la impone la base
  // (índice ux_periodo_activo); se comprueba antes para dar un mensaje claro
  // en vez de un error de unicidad.
  reabrir: async (id, motivo, usuario) => {
    if (typeof motivo !== 'string' || !motivo.trim()) throw new AppError(400, 'El motivo de reapertura del período es obligatorio');
    motivo = validacion.texto(motivo, 1000, true);
    return db.tx(async (client) => {
      const { rows: pRows } = await client.query(
        `SELECT * FROM config_periodo WHERE id=$1 FOR UPDATE`, [id]);
      const periodo = pRows[0];
      if (!periodo) throw new AppError(404, 'Período no encontrado');
      if (periodo.estado !== 'cerrado') {
        throw new AppError(409, `Solo se reabren períodos cerrados (este está '${periodo.estado}')`);
      }
      const { rows: activo } = await client.query(
        `SELECT anio, numero_periodo, frecuencia FROM config_periodo WHERE estado='activo'`);
      if (activo.length) {
        const otra = etiquetaPeriodo(activo[0].anio, activo[0].numero_periodo, activo[0].frecuencia);
        throw new AppError(409,
          `No se puede reabrir: el período ${otra} está activo y solo puede haber uno a la vez. ` +
          `Ciérralo primero.`);
      }

      await client.query(
        `UPDATE config_periodo SET estado='activo', cerrado_en=NULL WHERE id=$1`, [id]);
      const etiqueta = etiquetaPeriodo(periodo.anio, periodo.numero_periodo, periodo.frecuencia);
      await client.query(`INSERT INTO bitacora (usuario, accion, detalle)
                          VALUES ($1,'reabrir_periodo',$2)`,
        [usuario, JSON.stringify({ periodo: etiqueta, motivo: motivo.trim(),
          cerrado_en_previo: periodo.cerrado_en })]);
      return { id, estado: 'activo', etiqueta };
    });
  },
};
