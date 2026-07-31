// ============================================================================
// repositories/empresa.repo.js — Configuración de empresa (fila única)
// ----------------------------------------------------------------------------
// Fase 1 de generalización: nombre, marca y dominio de correo del cliente ya
// no están fijos en el código, viven en config_empresa (sembrada con los
// valores de Tipti). Nunca hay más de una fila (ux_config_empresa_singleton).
// ============================================================================
const db = require('../config/db');

module.exports = {
  obtener: async () => {
    const { rows } = await db.query('SELECT * FROM config_empresa LIMIT 1');
    return rows[0] || null;
  },

  // Actualización dinámica de la única fila. `cambios` es un objeto
  // { columna: valor } ya validado por el service.
  actualizar: async (cambios, usuario) => {
    const campos = Object.keys(cambios);
    const set = campos
      .map((c, i) => `${c} = $${i + 1}${c === 'frecuencia_evaluacion' ? '::frecuencia_evaluacion' : ''}`)
      .join(', ');
    const { rows } = await db.query(
      `UPDATE config_empresa
          SET ${set}, actualizado_en = now(), actualizado_por = $${campos.length + 1}
        RETURNING *`,
      [...campos.map((c) => cambios[c]), usuario]);
    return rows[0];
  },
};
