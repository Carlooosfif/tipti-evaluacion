// ============================================================================
// utils/sincronizacion.util.js — Política de FUSIÓN con la fuente corporativa
// (RF-03). Funciones puras, sin acceso a base de datos, testeables sin mocks
// (ver tests/sincronizacion.util.test.js), igual que periodo.util.js y
// evaluabilidad.util.js.
// ----------------------------------------------------------------------------
// LA REGLA: un campo VACÍO en la fuente NO es una instrucción de borrar, es
// AUSENCIA DE INFORMACIÓN. Se conserva el valor local. Un valor PRESENTE sí
// manda: la fuente corporativa es la verdad hacia adelante (RF-03).
//
// Por qué hace falta: desde que el administrador puede asignar formato y
// evaluador a mano (pantalla de Asignaciones), un export parcial de la fuente
// —un CSV al que le falta una columna, una consulta que no trae ese campo—
// borraba esas asignaciones en la siguiente sincronización. Un export
// incompleto es un accidente frecuente; "vaciar el área de alguien" no lo es.
//
// La política no es nueva, estaba a medio aplicar: el UPDATE de modificaciones
// ya protegía `rol` con un `f.rol || r.rol` escrito a mano. Aquí se hace
// explícita, uniforme para los 11 campos, y con test.
//
// Contrapartida asumida: la fuente ya NO puede vaciar un campo. Para formato y
// evaluador —los dos donde esto importa— la vía correcta es mejor: el admin
// los quita desde Asignaciones, y queda en bitácora quién lo hizo.
// ============================================================================

// Los campos que la sincronización compara y actualiza. La lista vive junto a
// la regla que la gobierna, no en el service.
// NO incluye `activo_app` ni `fecha_ingreso`: el primero tiene su propia rama
// (la baja exige `f.activo_app === false` EXPLÍCITO, que es esta misma regla
// aplicada a mano), y el segundo solo se escribe en el alta.
const CAMPOS_SINCRONIZADOS = ['nombre_completo', 'correo', 'cargo', 'area',
  'nivel', 'region', 'ciudad', 'jefe_reporte', 'correo_evaluador',
  'formato_codigo', 'rol'];

// Vacío = sin información: null, undefined, campo ausente, o cadena en blanco.
//
// CUIDADO AL TOCAR ESTO: `false` y `0` son valores PRESENTES, no vacíos, y por
// eso la comprobación es explícita en vez de un `!valor`. La fuente manda
// booleanos (activo_app: false = "dar de baja"); si `false` contara como
// vacío, una baja se descartaría en silencio. Ver el test, que fija las tres
// garantías a la vez.
//
// La cadena en blanco SÍ cuenta como vacía porque los exports reales
// (CSV→JSON, Excel) traen "" mucho más a menudo que null: sin esto, la
// protección se evadiría sola.
function estaVacio(valor) {
  if (valor === null || valor === undefined) return true;
  if (typeof valor === 'string' && valor.trim() === '') return true;
  return false;
}

// Valor que debe quedar en la réplica para UN campo.
function valorEfectivo(deFuente, deLocal) {
  return estaVacio(deFuente) ? (deLocal ?? null) : deFuente;
}

// Fusiona una fila de la fuente con la fila local y devuelve, de una vez, todo
// lo que la sincronización necesita:
//   * valores      — lo que hay que escribir en la réplica.
//   * cambios      — campos que REALMENTE cambian (valor efectivo vs. local),
//                    no los que difieren del crudo de la fuente. Así un campo
//                    que solo venía vacío deja de contar como "modificación".
//   * conservados  — campos que venían vacíos y mantuvieron su valor local.
//                    Van a la bitácora: deja rastro de que la sincronización
//                    decidió NO pisar algo (RF-07).
function combinarFuenteConLocal(fuente = {}, local = {}, campos = CAMPOS_SINCRONIZADOS) {
  const valores = {};
  const cambios = [];
  const conservados = [];

  for (const campo of campos) {
    const efectivo = valorEfectivo(fuente[campo], local[campo]);
    valores[campo] = efectivo;

    if (estaVacio(fuente[campo]) && !estaVacio(local[campo])) conservados.push(campo);
    if ((efectivo ?? null) !== (local[campo] ?? null)) cambios.push(campo);
  }

  return { valores, cambios, conservados };
}

// Normaliza una fila de la fuente para un ALTA (no hay valor local que
// conservar): un "" de la fuente entra como NULL, para que la réplica no mezcle
// dos representaciones de "sin dato".
function normalizarParaAlta(fuente, campos = CAMPOS_SINCRONIZADOS) {
  return combinarFuenteConLocal(fuente, {}, campos).valores;
}

module.exports = { CAMPOS_SINCRONIZADOS, estaVacio, valorEfectivo,
                   combinarFuenteConLocal, normalizarParaAlta };
