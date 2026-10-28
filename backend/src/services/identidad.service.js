// ============================================================================
// services/identidad.service.js — Vínculo con la cuenta de Google (H1)
// ----------------------------------------------------------------------------
// El primer login con Google fija colaboradores.google_sub; desde entonces solo
// esa cuenta de Google entra como esa cuenta del sistema (auth.service.js).
// Cuando un empleado cambia legítimamente de cuenta de Google, el vínculo viejo
// tiene que poder quitarse: eso hace desvincular(). El siguiente login con el
// correo de la cuenta vuelve a fijarlo, con la cuenta de Google nueva.
//
// Reglas:
//   * solo superadministrador (permiso 'identidad.desvincular', por ruta);
//   * por CÉDULA, la identidad estable de la cuenta;
//   * motivo obligatorio (mínimo MOTIVO_MINIMO caracteres, sin contar espacios
//     alrededor): desvincular habilita que OTRA cuenta de Google se apropie de
//     esta, así que tiene que quedar por qué;
//   * 404 si la cédula no existe; 409 si no tiene vínculo (no hay nada que
//     quitar, y responder 200 ocultaría un error de quien lo pide);
//   * bitácora con el motivo y la HUELLA del sub anterior, nunca el sub.
// No existe ninguna operación para ESCRIBIR un sub arbitrario: solo el login,
// con un token de Google verificado, puede fijarlo.
// ============================================================================
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const { huellaSub } = require('../utils/identidadGoogle.util');
const sesion = require('./sesion.service');

const MOTIVO_MINIMO = 10;

module.exports = {
  MOTIVO_MINIMO,

  desvincular: async (cedula, motivo, actor) => {
    const limpio = typeof motivo === 'string' ? motivo.trim() : '';
    if (limpio.length < MOTIVO_MINIMO) {
      throw new AppError(400,
        `El motivo es obligatorio y debe tener al menos ${MOTIVO_MINIMO} caracteres.`);
    }
    const resultado = await db.tx(async (client) => {
      const { rows } = await client.query(
        'SELECT cedula, correo, google_sub FROM colaboradores WHERE cedula = $1 FOR UPDATE', [cedula]);
      if (!rows.length) throw new AppError(404, 'Cuenta no encontrada');
      const cuenta = rows[0];
      if (!cuenta.google_sub) {
        throw new AppError(409, 'Esta cuenta no está vinculada a ninguna cuenta de Google.');
      }
      await client.query('UPDATE colaboradores SET google_sub = NULL WHERE cedula = $1', [cedula]);
      await client.query(
        `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'desvincular_google',$2)`,
        [actor.correo, JSON.stringify({ cedula, correo: cuenta.correo, motivo: limpio,
                                        sub_anterior: huellaSub(cuenta.google_sub) })]);
      return { cedula, correo: cuenta.correo, vinculada: false };
    });
    // El UPDATE de arriba REVOCA todas las sesiones de la cuenta: el trigger
    // de colaboradores incrementa su generación de sesión al vaciar un
    // google_sub (H1, revisión 2026-10-21). Antes, el JWT del titular anterior
    // seguía operando, incluso después de vincular otra cuenta de Google.
    // Invalidar la caché, DESPUÉS del COMMIT, hace que eso aplique en la
    // siguiente petición y no al vencer el TTL.
    sesion.invalidar(cedula);
    return resultado;
  },
};
