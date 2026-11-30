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
// ============================================================================
function crearAutoguardado({ enviar, alAplicar, alEstado, alError, espera = 1200, temporizador = globalThis }) {
  let pendiente = {};
  let revision = 0;
  let timer = null;
  let enVuelo = null;
  let cerrado = false;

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
        if (!cerrado && alAplicar) alAplicar(r, { vigente: revisionEnviada === revision && !hayPendiente() });
      } catch (e) {
        // Lo que falló vuelve a la cola, sin pisar lo que se editó después.
        pendiente = { ...lote, ...pendiente };
        if (!cerrado && alError) alError(e);
        estado('error');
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
    cerrar() {
      if (timer) { temporizador.clearTimeout(timer); timer = null; }
      cerrado = true;
    },
  };
}

export { crearAutoguardado };
