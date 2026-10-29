// ============================================================================
// services/outbox.consumidor.js — Despacha notificaciones_outbox (M-15)
// ----------------------------------------------------------------------------
// Ciclo por fila, en pasos SEPARADOS (ver outbox.repo.js):
//   1. reclamar     — transacción corta: la fila pasa a 'enviando' con plazo.
//   2. revalidar    — H3: el destinatario se resuelve AHORA, por cédula. Si la
//                     cuenta ya no existe, está inactiva, no tiene el permiso
//                     de ese aviso, o el aviso dejó de aplicar, la fila se
//                     CANCELA con su motivo y nunca se envía. Fuera de
//                     producción, también si el correo vigente no está en
//                     SMTP_DESTINATARIOS_PERMITIDOS (destinatario_no_permitido).
//   3. enviar       — FUERA de toda transacción, al correo VIGENTE, con plazo
//                     total que cierra el transporte (H7, correo.service.js).
//   4. registrar    — transacción corta: enviado / simulado / pendiente con
//                     espera / fallido, más su evento de bitácora.
// Garantía: al menos una vez. Si el proceso muere entre 3 y 4, la fila vuelve
// a reclamarse al vencer el plazo y el correo sale otra vez, con el mismo
// Message-ID (derivado de la clave de idempotencia).
//
// POLÍTICA DE CONCURRENCIA (límite asumido, revisión 2026-10-28): la
// autorización corresponde al INSTANTE DE LA REVALIDACIÓN. Un cambio de la
// cuenta (baja, cambio de rol o de correo) confirmado después de leerla —
// durante la consulta de vigencia, su COMMIT o la conversación SMTP, que puede
// durar hasta el plazo total del envío— no detiene ese envío: sale con el
// estado leído. No se coordinan despacho y cambios de cuenta con bloqueos
// durante SMTP, y un mensaje que el servidor ya aceptó no se puede retirar.
// Los envíos POSTERIORES sí ven el cambio.
//
// Plazos: cada operación con la base tiene un plazo absoluto
// (config/dbOutbox.js) y cada envío el suyo (correo.service.js), así que una
// vuelta del bucle termina siempre; si la base no responde, el lote falla, el
// tick libera `ocupado` y el siguiente tick lo vuelve a intentar.
//
// Se arranca desde index.js solo cuando el proceso es el servidor real, nunca
// al importarlo (las pruebas lo invocan a mano con procesarLote()).
// ============================================================================
const outboxRepo = require('../repositories/outbox.repo');
const correo = require('./correo.service');
const { motivoCancelacion } = require('../utils/notificaciones.util');
const { codigoErrorSmtp, codigoErrorInterno } = require('../utils/errorSmtp.util');
const { OUTBOX_INTERVALO_SEGUNDOS, OUTBOX_LOTE, OUTBOX_PLAZO_RECLAMO_SEGUNDOS,
        SMTP_PLAZO_TOTAL_SEGUNDOS } = require('../config/env');

// Espera exponencial tras el intento N (1-based): 30 s, 60 s, 120 s… con techo
// de una hora. Un SMTP caído no se martillea, y uno que vuelve se usa pronto.
const ESPERA_BASE_SEGUNDOS = 30;
const ESPERA_MAXIMA_SEGUNDOS = 3600;
const esperaTrasIntento = (intentos) =>
  Math.min(ESPERA_BASE_SEGUNDOS * 2 ** Math.max(0, intentos - 1), ESPERA_MAXIMA_SEGUNDOS);

// H7 — un lote deja de RECLAMAR filas nuevas pasado este tiempo. Cada envío ya
// tiene su plazo total; esto acota además el lote completo, para que el bucle
// vuelva a estar libre en un tiempo conocido aunque todas las filas agoten su
// plazo.
const LOTE_MAXIMO_MS = 4 * SMTP_PLAZO_TOTAL_SEGUNDOS * 1000;

async function procesarFila(fila) {
  const { cuenta, avisoVigente } = await outboxRepo.destinatario(fila);
  const motivo = motivoCancelacion({ tipo: fila.tipo, cuenta, avisoVigente, permitido: correo.permitido });
  if (motivo) {
    const ok = await outboxRepo.cancelar(fila, motivo);
    return ok ? 'cancelado' : 'perdido_reclamo';
  }

  let modo;
  try {
    ({ modo } = await correo.enviar({ para: cuenta.correo, asunto: fila.asunto,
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
    const ok = await outboxRepo.registrarExito(fila, modo, cuenta.correo);
    return ok ? (modo === 'smtp' ? 'enviado' : 'simulado') : 'perdido_reclamo';
  } catch (e) {
    console.error('[outbox]', JSON.stringify({ evento: 'enviado_sin_registrar', id: fila.id,
                                               codigo: codigoErrorInterno(e) }));
    return 'sin_registrar';
  }
}

// Procesa hasta `limite` filas, sin reclamar ninguna nueva pasado
// `loteMaximoMs`. Devuelve el conteo por resultado.
async function procesarLote({ limite = OUTBOX_LOTE,
                              plazoSegundos = OUTBOX_PLAZO_RECLAMO_SEGUNDOS,
                              loteMaximoMs = LOTE_MAXIMO_MS } = {}) {
  const inicio = Date.now();
  const resultado = { procesadas: 0, agotadas: await outboxRepo.recuperarAgotados() };
  for (let i = 0; i < limite; i += 1) {
    if (Date.now() - inicio >= loteMaximoMs) {
      resultado.lote_cortado = true;
      break;
    }
    const fila = await outboxRepo.reclamar(plazoSegundos);
    if (!fila) break;
    let r;
    try {
      r = await procesarFila(fila);
    } catch (e) {
      // Un fallo de BASE al revalidar o cancelar (incluido el statement_timeout)
      // no tumba el lote: la fila sigue 'enviando' y se recupera al vencer su
      // plazo de reclamo.
      console.error('[outbox]', JSON.stringify({ evento: 'error_fila', id: fila.id,
                                                 codigo: codigoErrorInterno(e) }));
      r = 'error_base';
    }
    resultado.procesadas += 1;
    resultado[r] = (resultado[r] || 0) + 1;
  }
  return resultado;
}

// Bucle en segundo plano. Nunca solapa dos lotes en el mismo proceso, y un
// error (p. ej. la base reiniciándose) se registra sin tumbar el servidor.
// La coherencia entre plazo de reclamo, plazo total del envío y
// statement_timeout la exige el arranque (config/validar.js::revisarPlazos).
function iniciar({ intervaloSegundos = OUTBOX_INTERVALO_SEGUNDOS } = {}) {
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

module.exports = { procesarLote, procesarFila, iniciar, esperaTrasIntento, LOTE_MAXIMO_MS };
