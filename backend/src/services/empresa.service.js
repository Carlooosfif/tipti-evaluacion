// ============================================================================
// services/empresa.service.js — Configuración de empresa (marca del cliente)
// ----------------------------------------------------------------------------
// Fase 1 de generalización del producto: Tipti es el primer cliente, no algo
// fijo en el código. Esta configuración (una sola fila, sembrada con los
// valores de Tipti) reemplaza lo que antes vivía como texto/color fijo.
//
// RESPONSABILIDADES SEPARADAS POR ENDPOINT (ver routes/index.js):
//   * `actualizar()` (PUT /config-empresa, permiso 'marca.editar'): SOLO
//     identidad visual — nombre_empresa/nombre_sistema -> header, login, PDF;
//     color_primario -> variable CSS --naranja y acento del PDF/XLSX;
//     logo_imagen (PNG/JPG en base64) con logo_texto como FALLBACK.
//   * `actualizarDominios()` (PUT /config-empresa/dominios, permiso
//     'dominios.editar'): quién puede iniciar sesión. Va aparte de la marca
//     porque cambiar quién entra no es lo mismo que cambiar un color: tiene su
//     propia validación —no se puede guardar una lista que deje fuera a quien
//     la guarda— y su propia acción en la bitácora, con la lista anterior y la
//     nueva.
//   * `actualizarCiclo()` (PUT /config-empresa/frecuencia, permiso
//     'ciclo.configurar'): periodos_por_anio del ciclo (RF-05) y los días para
//     activar un período. Se BLOQUEA el cambio de frecuencia si el año EN
//     CURSO ya tiene períodos creados — cada período conserva su propio
//     snapshot de frecuencia (config_periodo), así que esto solo evita crear,
//     DENTRO del mismo año, períodos bajo dos cadencias distintas y ambiguas.
// Cada edición queda en bitácora (RF-07), con acciones distintas para poder
// auditar quién tocó qué.
// ============================================================================
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const repo = require('../repositories/empresa.repo');
const { FRECUENCIAS, periodosPorAnio } = require('../utils/periodo.util');

// La única frecuencia que se puede configurar (2026-11-09). Ver actualizarCiclo.
const FRECUENCIA_UNICA = 'trimestral';
const zona = require('../config/zona');
const { AUTH_MODE } = require('../config/env');
const { normalizarDominios, dominioDe, correoPermitido, soloDominios, soloCorreos } = require('../utils/dominios.util');

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;
const LOGO_IMAGEN_VALIDO = /^data:image\/(png|jpe?g);base64,/i;
const LOGO_IMAGEN_MAX_BYTES = 2_000_000; // ~1.5 MB de imagen real (base64 pesa ~33% más)
const CAMPOS_EDITABLES = ['nombre_empresa', 'nombre_sistema', 'color_primario',
  'logo_texto', 'logo_imagen'];

function validar(datos) {
  // Los dominios NO se aceptan por esta vía. Antes iban en el mismo formulario
  // que el color: se rechazan con un mensaje que dice dónde van, en vez de
  // ignorarlos en silencio, porque un cliente que los mande aquí cree que los
  // ha cambiado.
  if (datos.dominios_correo !== undefined || datos.dominio_correo !== undefined) {
    throw new AppError(400,
      'Los dominios de acceso se configuran aparte, en PUT /config-empresa/dominios');
  }
  if (datos.nombre_empresa !== undefined && !datos.nombre_empresa.trim()) {
    throw new AppError(400, 'El nombre de la empresa es obligatorio');
  }
  if (datos.nombre_sistema !== undefined && !datos.nombre_sistema.trim()) {
    throw new AppError(400, 'El nombre del sistema es obligatorio');
  }
  if (datos.color_primario !== undefined && !HEX_COLOR.test(datos.color_primario.trim())) {
    throw new AppError(400, 'El color primario debe ser un hexadecimal válido, ej. #F26A21');
  }
  if (datos.logo_texto !== undefined && datos.logo_texto && datos.logo_texto.length > 20) {
    throw new AppError(400, 'El texto del logo debe tener máximo 20 caracteres');
  }
  if (datos.logo_imagen !== undefined && datos.logo_imagen) {
    if (!LOGO_IMAGEN_VALIDO.test(datos.logo_imagen)) {
      throw new AppError(400, 'El logo debe ser una imagen PNG o JPG');
    }
    if (datos.logo_imagen.length > LOGO_IMAGEN_MAX_BYTES) {
      throw new AppError(400, 'La imagen del logo es demasiado grande (máximo ~1.5 MB)');
    }
  }
}

// La configuración que devuelve CUALQUIER endpoint (el GET es público, y la
// interfaz cachea las respuestas de los PUT en localStorage) se proyecta
// explícitamente: los campos de marca y ciclo que usa la interfaz y solo los
// DOMINIOS. Nunca la fila entera: con `...cfg` salía `actualizado_por`, el
// correo de quien guardó por última vez, que puede ser uno autorizado
// individualmente (SD-01 y SD2-01, revisión 2026-10-29-seed-demo). Los correos
// exactos de dominios_correo (D1) solo salen por los endpoints de dominios.
// pct_minimo_meta / pct_supera_meta: política del ciclo, como los días de
// activación; los necesita la configuración del ciclo del panel del admin.
const CAMPOS_PUBLICOS = ['nombre_empresa', 'nombre_sistema', 'color_primario', 'logo_texto',
  'logo_imagen', 'frecuencia_evaluacion', 'dias_activacion_periodo', 'pct_minimo_meta', 'pct_supera_meta',
  'dias_plazo_reapertura'];
function publica(cfg) {
  const out = Object.fromEntries(CAMPOS_PUBLICOS.map((c) => [c, cfg[c] ?? null]));
  // metodo_acceso: con qué se entra ('google' o 'correo'). La interfaz lo lee
  // aquí, en tiempo de ejecución, en vez de fijarlo al construir: así frontend
  // y backend no pueden discrepar (plan del login por correo, L3).
  return { ...out, dominios_correo: soloDominios(cfg.dominios_correo),
           periodos_por_anio: periodosPorAnio(cfg.frecuencia_evaluacion), metodo_acceso: AUTH_MODE };
}

module.exports = {
  // Lectura pública (sin autenticación): el login la necesita ANTES de que
  // exista una sesión. No expone nada sensible — es marca, no secretos.
  obtener: async () => {
    const cfg = await repo.obtener();
    if (cfg) return publica(cfg);
    // Fallback defensivo si la tabla llegara vacía (no debería pasar tras el seed)
    return publica({
      nombre_empresa: 'Tipti S.A.', nombre_sistema: 'Evaluación de Desempeño',
      color_primario: '#F26A21', dominios_correo: ['tipti.market'], logo_texto: 'tipti',
      logo_imagen: null, frecuencia_evaluacion: 'trimestral',
    });
  },

  // Lista COMPLETA de dominios y correos exactos (permiso 'dominios.editar'):
  // el editor la necesita entera, o al guardar borraría los correos exactos.
  obtenerDominios: async () => {
    const cfg = await repo.obtener();
    return { dominios_correo: cfg?.dominios_correo || [] };
  },

  // Identidad visual. Nunca toca frecuencia_evaluacion (fuera de
  // CAMPOS_EDITABLES): si el body la trae por error, se ignora.
  actualizar: async (datos, usuario) => {
    validar(datos);
    const cambios = {};
    for (const campo of CAMPOS_EDITABLES) {
      if (datos[campo] !== undefined) {
        cambios[campo] = typeof datos[campo] === 'string' ? datos[campo].trim() : datos[campo];
      }
    }
    if (!Object.keys(cambios).length) return publica(await repo.obtener());

    const actualizado = await repo.actualizar(cambios, usuario);
    if (!actualizado) throw new AppError(404, 'No existe configuración de empresa (revisa el seed)');
    await db.query(
      `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'editar_config_empresa',$2)`,
      [usuario, JSON.stringify({ cambios: Object.keys(cambios) })]);
    return publica(actualizado);
  },

  // Dominios de acceso. Dos reglas, de distinto peso:
  //
  //  1. BLOQUEANTE: no se puede guardar una lista que excluya el dominio de
  //     quien la guarda. Sería dejarse fuera del sistema, y como solo el
  //     superadministrador edita los dominios, nadie podría deshacerlo desde la
  //     aplicación.
  //  2. AVISO, NO BLOQUEANTE: cuántas cuentas activas quedarían fuera con la
  //     lista nueva. Puede ser justo lo que se quiere (retirar un dominio
  //     antiguo), pero dejar fuera a todo RRHH sin enterarse es el tipo de fallo
  //     silencioso que el sistema evita en todas partes.
  //
  // `actor` es el usuario autenticado completo: hace falta su correo.
  actualizarDominios: async (dominiosEntrada, actor) => {
    if (!Array.isArray(dominiosEntrada)) {
      throw new AppError(400, 'Envía los dominios como una lista, ej. ["empresa.com"]');
    }
    const { dominios, invalidos } = normalizarDominios(dominiosEntrada);
    if (invalidos.length) {
      throw new AppError(400, `Dominio(s) no válido(s): ${invalidos.join(', ')}. Ej. empresa.com`);
    }
    if (!dominios.length) {
      throw new AppError(400, 'Debe quedar al menos un dominio con acceso al sistema');
    }
    if (!correoPermitido(actor.correo, dominios)) {
      throw new AppError(400,
        `Esta lista dejaría fuera tu propia cuenta (${actor.correo}): perderías el acceso y ` +
        `nadie podría devolvértelo desde el sistema. Incluye «${dominioDe(actor.correo)}» en la lista.`,
        { dominio_requerido: dominioDe(actor.correo) });
    }

    const anterior = await repo.obtener();
    const { rows: fuera } = await db.query(
      `SELECT rol::text AS rol, COUNT(*)::int AS total
         FROM colaboradores
        WHERE rol IS NOT NULL AND activo_app
          AND NOT (lower(substring(correo from '@([^@]*)$')) = ANY($1::text[])
                   OR lower(correo) = ANY($2::text[]))
        GROUP BY rol ORDER BY rol`, [soloDominios(dominios), soloCorreos(dominios)]);
    const totalFuera = fuera.reduce((a, f) => a + f.total, 0);

    const actualizado = await repo.actualizar({ dominios_correo: dominios }, actor.correo);
    if (!actualizado) throw new AppError(404, 'No existe configuración de empresa (revisa el seed)');
    await db.query(
      `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'editar_dominios',$2)`,
      [actor.correo, JSON.stringify({
        anteriores: anterior?.dominios_correo || [], nuevos: dominios, cuentas_fuera: totalFuera })]);

    const advertencia = totalFuera
      ? `${totalFuera} cuenta(s) activa(s) quedan fuera de los dominios permitidos y no podrán ` +
        `iniciar sesión: ${fuera.map((f) => `${f.total} ${f.rol}`).join(', ')}.`
      : null;
    // Al superadministrador se le devuelve la lista completa (la edita él).
    return { ...publica(actualizado), dominios_correo: dominios, advertencia, cuentas_fuera: fuera };
  },

  // Configuración del ciclo (permiso 'ciclo.configurar', administrador): la
  // frecuencia y los días para activar un período. Acepta cualquiera de los
  // dos campos, o ambos.
  //   * frecuencia: bloqueada si el año en curso ya tiene períodos. El «año en
  //     curso» es el de la zona de la empresa (config/zona.js), no el del
  //     servidor.
  //   * dias_activacion_periodo: entero de 0 a 366 (también lo impone la base).
  actualizarCiclo: async ({ frecuencia_evaluacion, dias_activacion_periodo,
                            pct_minimo_meta, pct_supera_meta, dias_plazo_reapertura } = {}, usuario) => {
    const cambios = {};
    // Porcentajes de los umbrales automáticos (objetivos simplificados,
    // 2026-10-30): número con hasta 2 decimales, 0 < mínimo < 100 < supera ≤ 500
    // (los mismos CHECK de la base). Solo afectan a evaluaciones que se creen
    // después: cada una guarda los suyos al crearse.
    const porcentaje = (valor, nombre, valido, regla) => {
      const n = typeof valor === 'number' ? valor
        : (typeof valor === 'string' && /^\s*\d+(\.\d{1,2})?\s*$/.test(valor) ? Number(valor) : NaN);
      if (!Number.isFinite(n) || Math.round(n * 100) / 100 !== n || !valido(n)) {
        throw new AppError(400, `${nombre}: ${regla}`);
      }
      return n;
    };
    if (pct_minimo_meta !== undefined) {
      cambios.pct_minimo_meta = porcentaje(pct_minimo_meta, 'El mínimo (% de la meta)', (n) => n > 0 && n < 100,
        'debe ser mayor que 0 y menor que 100, con hasta 2 decimales');
    }
    if (pct_supera_meta !== undefined) {
      cambios.pct_supera_meta = porcentaje(pct_supera_meta, 'El supera (% de la meta)', (n) => n > 100 && n <= 500,
        'debe ser mayor que 100 y como máximo 500, con hasta 2 decimales');
    }
    // SOLO TRIMESTRAL (decisión 2026-11-09, alineada con el anteproyecto: las
    // evaluaciones son trimestrales). Solo se impide CONFIGURAR otra frecuencia:
    // el soporte interno (periodos_por_anio snapshoteado, analítica adaptativa,
    // FRECUENCIAS) se conserva, y los períodos ya creados con otra frecuencia se
    // siguen describiendo con la suya.
    if (frecuencia_evaluacion !== undefined) {
      if (frecuencia_evaluacion !== FRECUENCIA_UNICA) {
        throw new AppError(400, FRECUENCIAS.includes(frecuencia_evaluacion)
          ? `El sistema evalúa solo trimestralmente: la frecuencia '${frecuencia_evaluacion}' no se puede configurar`
          : `Frecuencia inválida: la única admitida es '${FRECUENCIA_UNICA}'`);
      }
      cambios.frecuencia_evaluacion = frecuencia_evaluacion;
    }
    if (dias_activacion_periodo !== undefined) {
      // Number(null) y Number('') valen 0: sin este filtro, un campo vacío
      // dejaría la ventana en cero días sin que nadie lo pidiera.
      const esNumero = typeof dias_activacion_periodo === 'number'
        || (typeof dias_activacion_periodo === 'string' && /^\s*\d+\s*$/.test(dias_activacion_periodo));
      const dias = esNumero ? Number(dias_activacion_periodo) : NaN;
      if (!Number.isInteger(dias) || dias < 0 || dias > 366) {
        throw new AppError(400, 'Los días para activar un período deben ser un número entero entre 0 y 366');
      }
      cambios.dias_activacion_periodo = dias;
    }
    // Días de plazo de una reapertura si el administrador no indica otros: solo
    // afecta a las reaperturas futuras (cada una guarda su fecha).
    if (dias_plazo_reapertura !== undefined) {
      const esNumero = typeof dias_plazo_reapertura === 'number'
        || (typeof dias_plazo_reapertura === 'string' && /^\s*\d+\s*$/.test(dias_plazo_reapertura));
      const dias = esNumero ? Number(dias_plazo_reapertura) : NaN;
      if (!Number.isInteger(dias) || dias < 1 || dias > 60) {
        throw new AppError(400, 'Los días de plazo de una reapertura deben ser un número entero entre 1 y 60');
      }
      cambios.dias_plazo_reapertura = dias;
    }
    if (!Object.keys(cambios).length) {
      throw new AppError(400, 'Indica la frecuencia de evaluación, los días para activar un período, los porcentajes de los umbrales o los días de plazo de una reapertura');
    }
    // Todo en UNA transacción, con la fila bloqueada (VA-02, revisión
    // 2026-10-28-ventana-activacion): si la bitácora falla, el cambio se
    // revierte —una política del ciclo no cambia sin dejar rastro—, y dos
    // ediciones concurrentes se serializan, así que `anterior` es el valor que
    // de verdad se reemplaza. El FOR UPDATE espera además a las activaciones
    // en curso (que leen con FOR SHARE, ver periodos.service.js).
    return db.tx(async (client) => {
      const actual = await repo.obtener(client, { bloqueo: 'FOR UPDATE' });
      if (!actual) throw new AppError(404, 'No existe configuración de empresa (revisa el seed)');
      if (cambios.frecuencia_evaluacion
          && cambios.frecuencia_evaluacion !== actual.frecuencia_evaluacion) {
        const anioActual = Number(zona.hoy().slice(0, 4));
        const { rows } = await client.query(
          `SELECT 1 FROM config_periodo WHERE anio = $1 LIMIT 1`, [anioActual]);
        if (rows.length) {
          throw new AppError(409,
            `Ya existen períodos creados para ${anioActual}: no se puede cambiar la frecuencia ` +
            `de evaluación de este año (podrás cambiarla a partir de ${anioActual + 1}).`);
        }
      }
      const actualizado = await repo.actualizar(cambios, usuario, client);
      if (cambios.frecuencia_evaluacion) {
        await client.query(
          `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'editar_frecuencia_evaluacion',$2)`,
          [usuario, JSON.stringify({ frecuencia_evaluacion: cambios.frecuencia_evaluacion })]);
      }
      if (cambios.dias_activacion_periodo !== undefined) {
        await client.query(
          `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'editar_dias_activacion_periodo',$2)`,
          [usuario, JSON.stringify({ anterior: actual.dias_activacion_periodo,
                                     nuevo: cambios.dias_activacion_periodo })]);
      }
      if (cambios.dias_plazo_reapertura !== undefined) {
        await client.query(
          `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'editar_dias_plazo_reapertura',$2)`,
          [usuario, JSON.stringify({ anterior: actual.dias_plazo_reapertura,
                                     nuevo: cambios.dias_plazo_reapertura })]);
      }
      if (cambios.pct_minimo_meta !== undefined || cambios.pct_supera_meta !== undefined) {
        await client.query(
          `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'editar_porcentajes_umbrales',$2)`,
          [usuario, JSON.stringify({
            anterior: { pct_minimo_meta: Number(actual.pct_minimo_meta), pct_supera_meta: Number(actual.pct_supera_meta) },
            nuevo: { pct_minimo_meta: Number(actualizado.pct_minimo_meta), pct_supera_meta: Number(actualizado.pct_supera_meta) } })]);
      }
      return publica(actualizado);
    });
  },
};
