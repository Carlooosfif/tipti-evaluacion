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
//   * `actualizarFrecuencia()` (PUT /config-empresa/frecuencia, permiso
//     'ciclo.configurar'): periodos_por_anio del ciclo (RF-05). Se BLOQUEA el
//     cambio si el año EN CURSO ya tiene períodos creados — cada período
//     conserva su propio snapshot de frecuencia (config_periodo), así que
//     esto solo evita crear, DENTRO del mismo año, períodos bajo dos
//     cadencias distintas y ambiguas.
// Cada edición queda en bitácora (RF-07), con acciones distintas para poder
// auditar quién tocó qué.
// ============================================================================
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const repo = require('../repositories/empresa.repo');
const { FRECUENCIAS, periodosPorAnio } = require('../utils/periodo.util');
const { normalizarDominios, dominioDe, correoPermitido } = require('../utils/dominios.util');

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

function conPeriodosPorAnio(cfg) {
  return { ...cfg, periodos_por_anio: periodosPorAnio(cfg.frecuencia_evaluacion) };
}

module.exports = {
  // Lectura pública (sin autenticación): el login la necesita ANTES de que
  // exista una sesión. No expone nada sensible — es marca, no secretos.
  obtener: async () => {
    const cfg = await repo.obtener();
    if (cfg) return conPeriodosPorAnio(cfg);
    // Fallback defensivo si la tabla llegara vacía (no debería pasar tras el seed)
    return conPeriodosPorAnio({
      nombre_empresa: 'Tipti S.A.', nombre_sistema: 'Evaluación de Desempeño',
      color_primario: '#F26A21', dominios_correo: ['tipti.market'], logo_texto: 'tipti',
      logo_imagen: null, frecuencia_evaluacion: 'trimestral',
    });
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
    if (!Object.keys(cambios).length) return conPeriodosPorAnio(await repo.obtener());

    const actualizado = await repo.actualizar(cambios, usuario);
    if (!actualizado) throw new AppError(404, 'No existe configuración de empresa (revisa el seed)');
    await db.query(
      `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'editar_config_empresa',$2)`,
      [usuario, JSON.stringify({ cambios: Object.keys(cambios) })]);
    return conPeriodosPorAnio(actualizado);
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
          AND NOT (lower(substring(correo from '@([^@]*)$')) = ANY($1::text[]))
        GROUP BY rol ORDER BY rol`, [dominios]);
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
    return { ...conPeriodosPorAnio(actualizado), advertencia, cuentas_fuera: fuera };
  },

  // Frecuencia del ciclo (junto con períodos y matriz de secciones).
  // Bloqueada si el año en curso ya tiene períodos.
  actualizarFrecuencia: async (frecuencia_evaluacion, usuario) => {
    if (!FRECUENCIAS.includes(frecuencia_evaluacion)) {
      throw new AppError(400, `Frecuencia inválida: debe ser una de ${FRECUENCIAS.join(', ')}`);
    }
    const actual = await repo.obtener();
    if (actual && frecuencia_evaluacion !== actual.frecuencia_evaluacion) {
      const anioActual = new Date().getFullYear();
      const { rows } = await db.query(
        `SELECT 1 FROM config_periodo WHERE anio = $1 LIMIT 1`, [anioActual]);
      if (rows.length) {
        throw new AppError(409,
          `Ya existen períodos creados para ${anioActual}: no se puede cambiar la frecuencia ` +
          `de evaluación de este año (podrás cambiarla a partir de ${anioActual + 1}).`);
      }
    }
    const actualizado = await repo.actualizar({ frecuencia_evaluacion }, usuario);
    if (!actualizado) throw new AppError(404, 'No existe configuración de empresa (revisa el seed)');
    await db.query(
      `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'editar_frecuencia_evaluacion',$2)`,
      [usuario, JSON.stringify({ frecuencia_evaluacion })]);
    return conPeriodosPorAnio(actualizado);
  },
};
