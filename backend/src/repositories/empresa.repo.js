// ============================================================================
// repositories/empresa.repo.js — Configuración de empresa (fila única)
// ----------------------------------------------------------------------------
// Fase 1 de generalización: nombre, marca y dominios de correo del cliente ya
// no están fijos en el código, viven en config_empresa (sembrada con los
// valores de Tipti). Nunca hay más de una fila (ux_config_empresa_singleton).
// ============================================================================
const db = require('../config/db');

// Columnas que necesitan cast explícito: un enum y un array.
const CASTS = { frecuencia_evaluacion: '::frecuencia_evaluacion', dominios_correo: '::text[]' };

module.exports = {
  // `ejecutor`: el client de una transacción en curso, si la hay. Quien ya
  // retiene una conexión NO debe pedir otra al pool (VA-01, revisión
  // 2026-10-28-ventana-activacion): con el pool lleno de transacciones que
  // esperan su segunda conexión, ninguna termina. `bloqueo`: 'FOR SHARE' o
  // 'FOR UPDATE', solo dentro de una transacción.
  obtener: async (ejecutor = db, { bloqueo = '' } = {}) => {
    if (bloqueo && !['FOR SHARE', 'FOR UPDATE'].includes(bloqueo)) throw new Error(`bloqueo inválido: ${bloqueo}`);
    const { rows } = await ejecutor.query(`SELECT * FROM config_empresa LIMIT 1 ${bloqueo}`);
    return rows[0] || null;
  },

  // Actualización dinámica de la única fila. `cambios` es un objeto
  // { columna: valor } ya validado por el service.
  actualizar: async (cambios, usuario, ejecutor = db) => {
    const campos = Object.keys(cambios);
    const set = campos
      .map((c, i) => `${c} = $${i + 1}${CASTS[c] || ''}`)
      .join(', ');
    const { rows } = await ejecutor.query(
      `UPDATE config_empresa
          SET ${set}, actualizado_en = now(), actualizado_por = $${campos.length + 1}
        RETURNING *`,
      [...campos.map((c) => cambios[c]), usuario]);
    return rows[0];
  },
};
