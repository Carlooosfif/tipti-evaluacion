const { AppError } = require('../middleware/error');
// Redondeo decimal de mitades alejándose de cero; sin multiplicar flotantes antes de redondear.
function decimal(valor, decimales = 2) {
  if (typeof valor !== 'number' || !Number.isFinite(valor)) throw new AppError(400, 'Debe enviar un número finito');
  const signo = valor < 0 ? -1 : 1;
  const [coeficiente, exponente = '0'] = Math.abs(valor).toString().split('e');
  const [entero, fraccion = ''] = coeficiente.split('.');
  const digitos = BigInt(entero + fraccion);
  const desplazamiento = Number(exponente) - fraccion.length + decimales;
  const unidades = desplazamiento >= 0 ? digitos * 10n ** BigInt(desplazamiento) :
    (digitos + 10n ** BigInt(-desplazamiento) / 2n) / 10n ** BigInt(-desplazamiento);
  return signo * Number(unidades) / 10 ** decimales;
}
function numero(v, { almacenado = false, decimales = 2, min = -9999999999.99, max = 9999999999.99 } = {}) {
  if (v === null || v === undefined) return null;
  if (almacenado && typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new AppError(400, 'Número fuera de rango o no finito');
  const n = decimal(v, decimales);
  if (n < min || n > max) throw new AppError(400, 'Número normalizado fuera de rango');
  return n;
}
function texto(v, max, obligatorio = false) {
  if (v == null && !obligatorio) return null;
  if (typeof v !== 'string' || v.includes('\0')) throw new AppError(400, 'Texto inválido');
  const t = v.trim();
  if ((obligatorio && !t) || [...t].length > max) throw new AppError(400, `Texto obligatorio o demasiado largo (máximo ${max})`);
  return t || null;
}
function booleano(v) {
  if (typeof v !== 'boolean') throw new AppError(400, 'Debe enviar un booleano JSON');
  return v;
}
function objetivo(o, almacenado = false, indice = 1) {
  const campo = (nombre, validar) => {
    try { return validar(); }
    catch (error) { throw new AppError(400, 'Objetivo ' + indice + ', campo ' + nombre + ': ' + error.message, { objetivo: indice, campo: nombre }); }
  };
  if (!o || typeof o !== 'object' || Array.isArray(o)) return campo('objetivo', () => { throw new Error('Debe ser un objeto'); });
  const n = { ...o };
  for (const [nombre, maximo, obligatorio] of [['objetivo',200,true],['palanca',200,false],['unidad',40,false],['comentario',2000,false]]) n[nombre] = campo(nombre, () => texto(o[nombre], maximo, obligatorio));
  n.sentido = o.sentido ?? 'directa';
  campo('sentido', () => { if (!['directa','indirecta'].includes(n.sentido)) throw new Error('Sentido inválido'); });
  // Umbrales automáticos (desde la meta) o manuales (2026-10-30). Sin modo, manual:
  // un cliente que no lo conoce conserva los umbrales que envía.
  n.umbrales_modo = o.umbrales_modo ?? 'manual';
  campo('umbrales_modo', () => { if (!['auto','manual'].includes(n.umbrales_modo)) throw new Error('Modo de umbrales inválido'); });
  // ENTRADA en automático (no las filas ya guardadas): el mínimo y el supera los
  // calcula el servidor desde la meta con los porcentajes de la evaluación, así
  // que lo que mande el cliente ni se valida ni cuenta (OS-02). Las filas
  // guardadas (almacenado) conservan sus umbrales calculados: sin ellos no
  // habría puntaje ni se podría marcar lista (OS-01, revisión 2026-10-31).
  const ignorarUmbrales = n.umbrales_modo === 'auto' && !almacenado;
  for (const nombre of ['cumplimiento_minimo','cumplimiento_meta','cumplimiento_supera','resultado_alcanzado']) {
    n[nombre] = ignorarUmbrales && (nombre === 'cumplimiento_minimo' || nombre === 'cumplimiento_supera')
      ? null : campo(nombre, () => numero(o[nombre], { almacenado }));
  }
  n.peso_objetivo = campo('peso_objetivo', () => {
    const peso = numero(o.peso_objetivo, { almacenado, min: 0, max: 100 });
    if (!(peso > 0)) throw new Error('El peso debe ser mayor que cero');
    return peso;
  });
  const presentes = ['cumplimiento_minimo','cumplimiento_meta','cumplimiento_supera'].filter(nombre => n[nombre] !== null);
  presentes.forEach((nombre, i) => campo(nombre, () => {
    if (i > 0 && (n.sentido === 'directa' ? n[presentes[i-1]] >= n[nombre] : n[presentes[i-1]] <= n[nombre])) throw new Error('Metas sin orden estricto');
  }));
  return n;
}
function pesos(filas, completo = false) {
  const suma = filas.reduce((a, o) => a + Math.round(o.peso_objetivo * 100), 0);
  if (suma > 10000) throw new AppError(400, 'Los pesos superan 100%');
  return !completo || suma === 10000;
}
function validarParcial(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new AppError(400, 'Datos de entrada inválidos');
  const n = { ...p };
  if ('objetivos' in p) n.objetivos = validarResultados(p.objetivos);
  if ('competencias' in p) {
    if (!Array.isArray(p.competencias)) throw new AppError(400, 'Competencias debe ser una lista');
    n.competencias = p.competencias.map(c => {
      if (!c || typeof c !== 'object') throw new AppError(400, 'Competencia inválida');
      return { ...c, puntaje: numero(c.puntaje, { decimales: 1, min: 1, max: 5 }), comentario: texto(c.comentario, 2000) };
    });
  }
  if ('observaciones' in p) n.observaciones = texto(p.observaciones, 5000);
  return n;
}
// Definición de objetivos (PUT /evaluaciones/:id/objetivos): reemplazo completo.
// El resultado y el comentario de cada fila NO entran por aquí: los conserva el
// servidor, emparejando por `id`, y lo que mande el cliente no cuenta.
function validarDefinicion(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p) || !Array.isArray(p.objetivos)) {
    throw new AppError(400, 'Objetivos debe ser una lista');
  }
  const objetivos = p.objetivos.map((o, i) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new AppError(400, `Objetivo ${i + 1}: debe ser un objeto`);
    if (o.id !== undefined && o.id !== null && !Number.isInteger(o.id)) {
      throw new AppError(400, `Objetivo ${i + 1}, campo id: identificador inválido`, { objetivo: i + 1, campo: 'id' });
    }
    const { resultado_alcanzado: _r, comentario: _c, puntaje: _p, puntaje_ponderado: _pp, ...definicion } = o;
    return objetivo(definicion, false, i + 1);
  });
  pesos(objetivos);
  return { objetivos };
}
// Resultados en el formulario (PATCH /evaluaciones/:id): solo estos tres campos.
// Lista blanca: cualquier otro es intentar cambiar la definición, y es 400.
const CAMPOS_RESULTADO = ['orden', 'resultado_alcanzado', 'comentario'];
function validarResultados(lista) {
  if (!Array.isArray(lista)) throw new AppError(400, 'Objetivos debe ser una lista');
  return lista.map((o, i) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new AppError(400, `Objetivo ${i + 1}: debe ser un objeto`);
    const ajeno = Object.keys(o).find((k) => !CAMPOS_RESULTADO.includes(k));
    if (ajeno) {
      throw new AppError(400, `Objetivo ${i + 1}, campo ${ajeno}: aquí solo se ingresan el resultado y el comentario`,
        { objetivo: i + 1, campo: ajeno });
    }
    if (!Number.isInteger(o.orden) || o.orden < 1) {
      throw new AppError(400, `Objetivo ${i + 1}, campo orden: debe ser un entero positivo`, { objetivo: i + 1, campo: 'orden' });
    }
    const n = { orden: o.orden };
    try {
      if ('resultado_alcanzado' in o) n.resultado_alcanzado = numero(o.resultado_alcanzado);
      if ('comentario' in o) n.comentario = texto(o.comentario, 2000);
    } catch (error) {
      throw new AppError(400, `Objetivo ${i + 1}: ${error.message}`, { objetivo: i + 1 });
    }
    return n;
  });
}
module.exports = { decimal, numero, texto, booleano, objetivo, pesos, validarParcial, validarDefinicion, validarResultados };
