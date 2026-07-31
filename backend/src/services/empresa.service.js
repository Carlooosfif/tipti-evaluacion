// ============================================================================
// services/empresa.service.js — Configuración de empresa (marca del cliente)
// ----------------------------------------------------------------------------
// Fase 1 de generalización del producto: Tipti es el primer cliente, no algo
// fijo en el código. Esta configuración (una sola fila, sembrada con los
// valores de Tipti) reemplaza lo que antes vivía como texto/color fijo.
//
// Fase 3: RESPONSABILIDADES SEPARADAS POR ENDPOINT (ver routes/index.js):
//   * `actualizar()` (PUT /config-empresa, exclusivo SUPERADMINISTRADOR):
//     SOLO identidad visual — nombre_empresa/nombre_sistema -> header, login,
//     PDF; color_primario -> variable CSS --naranja y acento del PDF/XLSX;
//     dominio_correo -> reemplaza GOOGLE_ALLOWED_DOMAIN fijo; logo_imagen
//     (PNG/JPG en base64) con logo_texto como FALLBACK si no hay imagen.
//   * `actualizarFrecuencia()` (PUT /config-empresa/frecuencia, exclusivo
//     ADMINISTRADOR — junto con creación de períodos y matriz de secciones,
//     que ya eran suyas): periodos_por_anio del ciclo (RF-05). Se BLOQUEA el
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

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;
const DOMINIO_VALIDO = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i;
const LOGO_IMAGEN_VALIDO = /^data:image\/(png|jpe?g);base64,/i;
const LOGO_IMAGEN_MAX_BYTES = 2_000_000; // ~1.5 MB de imagen real (base64 pesa ~33% más)
const CAMPOS_EDITABLES = ['nombre_empresa', 'nombre_sistema', 'color_primario', 'dominio_correo',
  'logo_texto', 'logo_imagen'];

function validar(datos) {
  if (datos.nombre_empresa !== undefined && !datos.nombre_empresa.trim()) {
    throw new AppError(400, 'El nombre de la empresa es obligatorio');
  }
  if (datos.nombre_sistema !== undefined && !datos.nombre_sistema.trim()) {
    throw new AppError(400, 'El nombre del sistema es obligatorio');
  }
  if (datos.color_primario !== undefined && !HEX_COLOR.test(datos.color_primario.trim())) {
    throw new AppError(400, 'El color primario debe ser un hexadecimal válido, ej. #F26A21');
  }
  if (datos.dominio_correo !== undefined && !DOMINIO_VALIDO.test(datos.dominio_correo.trim())) {
    throw new AppError(400, 'El dominio de correo no es válido, ej. tipti.market');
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
      color_primario: '#F26A21', dominio_correo: 'tipti.market', logo_texto: 'tipti',
      logo_imagen: null, frecuencia_evaluacion: 'trimestral',
    });
  },

  // Identidad visual — EXCLUSIVA del superadministrador. Nunca toca
  // frecuencia_evaluacion (fuera de CAMPOS_EDITABLES): si el body la trae por
  // error, simplemente se ignora, no se rechaza (evita acoplar validaciones).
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

  // Frecuencia del ciclo — EXCLUSIVA del administrador (junto con períodos y
  // matriz de secciones). Bloqueada si el año en curso ya tiene períodos.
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
