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
  inicio_evaluacion: 'evaluaciones.editar',
  objetivos_desbloqueados: 'evaluaciones.editar',
  reapertura_evaluacion: 'evaluaciones.editar',
  plazo_por_vencer: 'evaluaciones.editar',
});

// Si la cuenta sigue en regla pero el aviso ya no aplica, el motivo depende
// del tipo.
const MOTIVO_SI_YA_NO_APLICA = Object.freeze({
  evaluacion_lista: 'ya_no_lista',          // se reabrió antes de enviar el aviso
  lanzamiento: 'sin_asignaciones',          // ya no evalúa a nadie en ese período (o se cerró)
  recordatorio: 'sin_pendientes',           // ya terminó (o el período se cerró)
  inicio_evaluacion: 'sin_asignaciones',    // ya no tiene evaluaciones por completar
  objetivos_desbloqueados: 'sin_pendientes', // ya los volvió a confirmar
  reapertura_evaluacion: 'plazo_cambiado',  // el plazo se extendió, se reasignó o ya está lista
  plazo_por_vencer: 'plazo_cambiado',       // lo anterior, o el plazo ya pasó
});

// La misma lista cerrada que el CHECK notificaciones_outbox_cancelacion_check.
const MOTIVOS_CANCELACION = Object.freeze([
  'cuenta_inexistente', 'cuenta_inactiva', 'sin_permiso', 'sin_pendientes',
  'sin_asignaciones', 'ya_no_lista', 'plantilla_retirada', 'sin_destinatario',
  'destinatario_no_permitido', 'plazo_cambiado',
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
  // Apertura de la definición de objetivos, y también el aviso de evaluaciones
  // nuevas de quien se incorporó después (reactivar).
  lanzamiento: ({ etiqueta, mensaje, asignadas, conObjetivos, url }) => ({
    asunto: `Definición de objetivos del período ${etiqueta}`,
    cuerpo: `${mensaje || `Se abrió la definición de objetivos del período ${etiqueta}.`}\n\n` +
            `Tienes ${asignadas} evaluación(es) nueva(s) asignada(s) en este período, ` +
            `${conObjetivos} con objetivos por definir y confirmar.${pie(url)}`,
  }),
  inicioEvaluacion: ({ etiqueta, asignadas, url }) => ({
    asunto: `Inicio de la evaluación del período ${etiqueta}`,
    cuerpo: `Comenzó la evaluación del período ${etiqueta}: ya puedes ingresar los resultados y las ` +
            `competencias.\n\nTienes ${asignadas} evaluación(es) por completar.${pie(url)}`,
  }),
  recordatorio: ({ etiqueta, mensaje, pendientes, definicion = false, url }) => (definicion ? {
    asunto: `Recordatorio: ${pendientes} evaluaciones con objetivos por confirmar (${etiqueta})`,
    cuerpo: `${mensaje || 'Tienes objetivos por definir y confirmar.'}${pie(url)}`,
  } : {
    asunto: `Recordatorio: ${pendientes} evaluaciones pendientes (${etiqueta})`,
    cuerpo: `${mensaje || 'Tienes evaluaciones pendientes por completar.'}${pie(url)}`,
  }),
  objetivosDesbloqueados: ({ nombre, etiqueta, url }) => ({
    asunto: `Objetivos desbloqueados: ${nombre} (${etiqueta})`,
    cuerpo: `El administrador desbloqueó los objetivos de ${nombre} (${etiqueta}). ` +
            `Revísalos y vuelve a confirmarlos para continuar.${pie(url)}`,
  }),
  reaperturaEvaluacion: ({ nombre, etiqueta, fecha, extension = false, url }) => ({
    asunto: `${extension ? 'Plazo extendido' : 'Evaluación reabierta'}: ${nombre} (${etiqueta})`,
    cuerpo: `${extension ? `Se extendió el plazo de la evaluación de ${nombre} (${etiqueta}).`
      : `La evaluación de ${nombre} (${etiqueta}) fue reabierta.`} ` +
            `Puedes editarla hasta el ${fecha}, inclusive.${pie(url)}`,
  }),
  plazoPorVencer: ({ nombre, etiqueta, fecha, url }) => ({
    asunto: `El plazo vence pronto: ${nombre} (${etiqueta})`,
    cuerpo: `La evaluación reabierta de ${nombre} (${etiqueta}) se puede editar hasta el ${fecha}, ` +
            `inclusive. Después quedará bloqueada.${pie(url)}`,
  }),
};

module.exports = { PERMISO_POR_TIPO, MOTIVOS_CANCELACION, motivoCancelacion, plantillas };
