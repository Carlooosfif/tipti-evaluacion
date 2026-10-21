// ============================================================================
// services/outbox.consumidor.js — Despacha notificaciones_outbox (M-15)
// ----------------------------------------------------------------------------
// Ciclo por fila, en tres pasos SEPARADOS (ver outbox.repo.js):
//   1. reclamar     — transacción corta: la fila pasa a 'enviando' con plazo.
//   2. enviar       — FUERA de toda transacción: el SMTP puede tardar o caerse
//                     sin retener una conexión ni bloqueos de la base.
//   3. registrar    — transacción corta: enviado / simulado / pendiente con
//                     espera / fallido, más su evento de bitácora.
// Garantía: al menos una vez. Si el proceso muere entre 2 y 3, la fila vuelve
// a reclamarse al vencer el plazo y el correo sale otra vez, con el mismo
// Message-ID (derivado de la clave de idempotencia).
//
// Se arranca desde index.js solo cuando el proceso es el servidor real, nunca
// al importarlo (las pruebas lo invocan a mano con procesarLote()).
// ============================================================================
const outboxRepo = require('../repositories/outbox.repo');
const correo = require('./correo.service');
const { codigoErrorSmtp, codigoErrorInterno } = require('../utils/errorSmtp.util');
const { OUTBOX_INTERVALO_SEGUNDOS, OUTBOX_LOTE,
        OUTBOX_PLAZO_RECLAMO_SEGUNDOS } = require('../config/env');

// Espera exponencial tras el intento N (1-based): 30 s, 60 s, 120 s… con techo
// de una hora. Un SMTP caído no se martillea, y uno que vuelve se usa pronto.
const ESPERA_BASE_SEGUNDOS = 30;
const ESPERA_MAXIMA_SEGUNDOS = 3600;
const esperaTrasIntento = (intentos) =>
  Math.min(ESPERA_BASE_SEGUNDOS * 2 ** Math.max(0, intentos - 1), ESPERA_MAXIMA_SEGUNDOS);

async function procesarFila(fila) {
  let modo;
  try {
    ({ modo } = await correo.enviar({ para: fila.para, asunto: fila.asunto,
                                      cuerpo: fila.cuerpo, clave: fila.clave_idempotencia }));
  } catch (e) {
    // H5: se persiste un código normalizado (utils/errorSmtp.util.js), nunca el
    // mensaje: los del SMTP suelen citar al destinatario.
    const estado = await outboxRepo.registrarError(fila, codigoErrorSmtp(e),
                                                   esperaTrasIntento(fila.intentos));
    return estado || 'perdido_reclamo';
  }
  // El correo YA salió. Si registrar el éxito falla (base caída), NO se trata
  // como error de envío: eso lo devolvería a pendiente. La fila se queda en
  // 'enviando' y, al vencer el plazo, se reintenta (al menos una vez).
  try {
    const ok = await outboxRepo.registrarExito(fila, modo);
    return ok ? (modo === 'smtp' ? 'enviado' : 'simulado') : 'perdido_reclamo';
  } catch (e) {
    console.error('[outbox]', JSON.stringify({ evento: 'enviado_sin_registrar', id: fila.id,
                                               codigo: codigoErrorInterno(e) }));
    return 'sin_registrar';
  }
}

// Procesa hasta `limite` filas. Devuelve el conteo por resultado.
async function procesarLote({ limite = OUTBOX_LOTE,
                              plazoSegundos = OUTBOX_PLAZO_RECLAMO_SEGUNDOS } = {}) {
  const resultado = { procesadas: 0, agotadas: await outboxRepo.recuperarAgotados() };
  for (let i = 0; i < limite; i += 1) {
    const fila = await outboxRepo.reclamar(plazoSegundos);
    if (!fila) break;
    const r = await procesarFila(fila);
    resultado.procesadas += 1;
    resultado[r] = (resultado[r] || 0) + 1;
  }
  return resultado;
}

// Bucle en segundo plano. Nunca solapa dos lotes en el mismo proceso, y un
// error (p. ej. la base reiniciándose) se registra sin tumbar el servidor.
function iniciar({ intervaloSegundos = OUTBOX_INTERVALO_SEGUNDOS } = {}) {
  // El plazo de reclamo es configurable: si alguien lo baja por debajo del peor
  // envío SMTP, un envío lento podría reclamarse dos veces. Se avisa al arrancar.
  if (OUTBOX_PLAZO_RECLAMO_SEGUNDOS * 1000 < 2 * correo.PEOR_CASO_SMTP_MS) {
    console.warn(`[outbox] OUTBOX_PLAZO_RECLAMO_SEGUNDOS=${OUTBOX_PLAZO_RECLAMO_SEGUNDOS} no dobla ` +
      `el peor envío SMTP (${correo.PEOR_CASO_SMTP_MS / 1000} s): riesgo de envíos duplicados.`);
  }
  let ocupado = false;
  const tick = async () => {
    if (ocupado) return;
    ocupado = true;
    try {
      const r = await procesarLote();
      if (r.procesadas || r.agotadas) console.log('[outbox]', JSON.stringify(r));
    } catch (e) {
      console.error('[outbox]', JSON.stringify({ evento: 'error_cola', codigo: codigoErrorInterno(e) }));
    } finally {
      ocupado = false;
    }
  };
  const timer = setInterval(tick, intervaloSegundos * 1000);
  timer.unref();
  console.log(`[outbox] consumidor activo cada ${intervaloSegundos}s (correo: ${correo.modo()})`);
  return () => clearInterval(timer);
}

module.exports = { procesarLote, procesarFila, iniciar, esperaTrasIntento };
