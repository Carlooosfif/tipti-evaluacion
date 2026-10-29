// ============================================================================
// utils/notificaciones.util.js — Quién recibe cada aviso y qué dice (H3)
// ----------------------------------------------------------------------------
// UN SOLO SITIO decide qué permiso hace falta para recibir cada tipo de aviso.
// Lo usan los dos lados de la outbox:
//   * los PRODUCTORES, para elegir destinatarios al encolar (rolesCon);
//   * el CONSUMIDOR, para revalidar al despachar (puede), que es lo que pedía
//     H3 de la revisión 2026-10-21: antes se comprobaba al encolar y el
//     consumidor enviaba a `para` aunque la cuenta se hubiera dado de baja, se
//     hubiera degradado o hubiera cambiado de correo mientras el SMTP estaba
//     caído.
// Ningún nombre de rol escrito aquí: los roles salen de config/permisos.js.
//
// Las PLANTILLAS van minimizadas: nombre del evaluado (en el aviso de lista) y
// un enlace al sistema. Ni puntajes ni correos de terceros: un correo se
// reenvía, se archiva y se lee en el móvil; el detalle se ve entrando, con
// sesión y permisos.
// ============================================================================
const { puede } = require('../config/permisos');

const PERMISO_POR_TIPO = Object.freeze({
  evaluacion_lista: 'evaluaciones.reabrir',   // quien puede reabrirla
  lanzamiento: 'evaluaciones.editar',          // quien tiene que completarlas
  recordatorio: 'evaluaciones.editar',
});

// Si la cuenta sigue en regla pero el aviso ya no aplica, el motivo depende
// del tipo.
const MOTIVO_SI_YA_NO_APLICA = Object.freeze({
  evaluacion_lista: 'ya_no_lista',          // se reabrió antes de enviar el aviso
  lanzamiento: 'sin_asignaciones',          // ya no evalúa a nadie en ese período (o se cerró)
  recordatorio: 'sin_pendientes',           // ya terminó (o el período se cerró)
});

// La misma lista cerrada que el CHECK notificaciones_outbox_cancelacion_check.
const MOTIVOS_CANCELACION = Object.freeze([
  'cuenta_inexistente', 'cuenta_inactiva', 'sin_permiso', 'sin_pendientes',
  'sin_asignaciones', 'ya_no_lista', 'plantilla_retirada', 'sin_destinatario',
  'destinatario_no_permitido',
]);

// Decide si un aviso puede salir. Pura: recibe la cuenta tal como está AHORA
// en la base y si el aviso sigue teniendo sentido. Devuelve null (se envía) o
// el motivo de cancelación. `permitido` (opcional) dice si el correo vigente
// está en SMTP_DESTINATARIOS_PERMITIDOS: fuera de producción, un aviso a
// cualquier otro se cancela y NO se reintenta (no es un fallo de envío).
function motivoCancelacion({ tipo, cuenta, avisoVigente, permitido = () => true }) {
  if (!PERMISO_POR_TIPO[tipo]) throw new Error(`Tipo de notificación desconocido: ${tipo}`);
  if (!cuenta) return 'cuenta_inexistente';
  if (!cuenta.activo_app) return 'cuenta_inactiva';
  if (!puede({ rol: cuenta.rol }, PERMISO_POR_TIPO[tipo])) return 'sin_permiso';
  if (!avisoVigente) return MOTIVO_SI_YA_NO_APLICA[tipo];
  if (!permitido(cuenta.correo)) return 'destinatario_no_permitido';
  return null;
}

const pie = (url) => `\n\nEntra al sistema para ver el detalle: ${url}`;

const plantillas = {
  // Antes: "… fue marcada como revisada y lista por <correo del autor>.
  // Puntaje final: X". Ni el puntaje ni el correo del autor salen ya.
  evaluacionLista: ({ nombre, etiqueta, url }) => ({
    asunto: `Evaluación lista: ${nombre} (${etiqueta})`,
    cuerpo: `La evaluación de ${nombre} (${etiqueta}) fue marcada como revisada y lista.${pie(url)}`,
  }),
  lanzamiento: ({ etiqueta, mensaje, asignadas, url }) => ({
    asunto: `Inicio del período de evaluación ${etiqueta}`,
    cuerpo: `${mensaje || `Se abrió el período de evaluación ${etiqueta}.`}\n\n` +
            `Tienes ${asignadas} evaluación(es) asignada(s) en este período.${pie(url)}`,
  }),
  recordatorio: ({ etiqueta, mensaje, pendientes, url }) => ({
    asunto: `Recordatorio: ${pendientes} evaluaciones pendientes (${etiqueta})`,
    cuerpo: `${mensaje || 'Tienes evaluaciones pendientes por completar.'}${pie(url)}`,
  }),
};

module.exports = { PERMISO_POR_TIPO, MOTIVOS_CANCELACION, motivoCancelacion, plantillas };
