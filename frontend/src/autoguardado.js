// ============================================================================
// autoguardado.js — cola de guardado parcial del formulario (lote 2: F01–F04)
// ----------------------------------------------------------------------------
// Sin React a propósito: se prueba desde Jest (backend/tests/autoguardado
// .test.js) igual que evaluacionValidacion.js.
//
//  F01  Acumula los cambios por sección: editar objetivos y luego
//       observaciones antes del debounce guarda AMBOS. Lo pendiente solo se
//       vacía cuando el servidor confirma; si falla, vuelve a la cola para el
//       siguiente intento.
//  F02  `vaciar()` envía ya lo pendiente y espera a que no quede nada en
//       vuelo: «Marcar como lista» valida lo que efectivamente se guardó.
//  F03  Un solo PATCH en vuelo a la vez. Cada cambio sube la revisión local;
//       la respuesta trae `vigente`: true solo si nadie editó mientras volaba.
//       Si no, el formulario conserva sus secciones editadas y toma del
//       servidor solo los campos calculados.
//  F04  `cerrar()` cancela el temporizador y deja de aplicar respuestas: se
//       llama al cambiar de evaluación o desmontar, después de un vaciado.
//  R-05 (revisión 2026-11-30) Un fallo TRANSITORIO (sin respuesta, 408, 429
//       o 5xx) se reintenta solo, con espera creciente, sin esperar a otra
//       edición. Un 4xx no se reintenta: el dato no va a pasar. `lote()`
//       devuelve lo no enviado para rescatarlo si la cola se cierra con error.
// ============================================================================
const REINTENTOS = [2000, 5000, 15000, 30000];
const transitorio = (e) => !e || e.status === undefined || e.status === 408 || e.status === 429 || e.status >= 500;

function crearAutoguardado({ enviar, alAplicar, alEstado, alError, espera = 1200, temporizador = globalThis, reintentos = REINTENTOS }) {
  let pendiente = {};
  let revision = 0;
  let timer = null;
  let enVuelo = null;
  let cerrado = false;
  let fallos = 0;

  const hayPendiente = () => Object.keys(pendiente).length > 0;
  const estado = (e) => { if (!cerrado && alEstado) alEstado(e); };

  async function enviarAhora() {
    if (timer) { temporizador.clearTimeout(timer); timer = null; }
    // Un solo PATCH en vuelo: se espera al anterior antes de sacar el lote.
    while (enVuelo) { await enVuelo.catch(() => {}); }
    if (!hayPendiente()) return true;
    const lote = pendiente;
    pendiente = {};
    const revisionEnviada = revision;
    estado('guardando');
    const vuelo = (async () => {
      try {
        const r = await enviar(lote);
        fallos = 0;
        if (!cerrado && alAplicar) alAplicar(r, { vigente: revisionEnviada === revision && !hayPendiente() });
      } catch (e) {
        // Lo que falló vuelve a la cola, sin pisar lo que se editó después.
        pendiente = { ...lote, ...pendiente };
        if (!cerrado && alError) alError(e);
        estado('error');
        if (!cerrado && transitorio(e) && reintentos.length) {
          const pausa = reintentos[Math.min(fallos, reintentos.length - 1)];
          fallos += 1;
          if (timer) temporizador.clearTimeout(timer);
          timer = temporizador.setTimeout(() => { timer = null; enviarAhora().catch(() => {}); }, pausa);
        }
        throw e;
      }
    })();
    enVuelo = vuelo;
    try { await vuelo; } finally { if (enVuelo === vuelo) enVuelo = null; }
    if (hayPendiente()) return enviarAhora();
    estado('sincronizado');
    return true;
  }

  return {
    programar(cambios) {
      if (cerrado) return;
      pendiente = { ...pendiente, ...cambios };
      revision += 1;
      estado('editando');
      if (timer) temporizador.clearTimeout(timer);
      timer = temporizador.setTimeout(() => { timer = null; enviarAhora().catch(() => {}); }, espera);
    },
    // Envía ya lo pendiente y resuelve cuando no queda nada en vuelo;
    // rechaza si el último intento falló.
    async vaciar() {
      if (cerrado) return true;
      if (!hayPendiente() && !enVuelo) return true;
      return enviarAhora();
    },
    pendiente: () => hayPendiente() || !!enVuelo,
    lote: () => ({ ...pendiente }),
    cerrar() {
      if (timer) { temporizador.clearTimeout(timer); timer = null; }
      cerrado = true;
    },
  };
}

export { crearAutoguardado };
