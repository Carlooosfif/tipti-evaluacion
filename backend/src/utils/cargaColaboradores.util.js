// ============================================================================
// utils/cargaColaboradores.util.js — QUÉ va a pasar al cargar colaboradores
// ----------------------------------------------------------------------------
// Núcleo de DECISIÓN compartido por la carga CSV y por la sincronización con
// la base maestra (RF-03). Funciones puras: reciben las filas y una foto del
// estado (contexto) y devuelven un PLAN, fila por fila, con los motivos de
// cada rechazo. Quien ESCRIBE el plan es services/replica.service.js.
//
// Antes la sincronización decidía y escribía en el mismo bucle, con sus propios
// INSERT/UPDATE de formato y evaluador: no validaba ninguno de los dos, la
// fuente podía conceder cualquier rol (también superadministrador) y un correo
// que ya era de otra cédula abortaba la transacción entera con un 500.
//
// Reglas (las mismas para los dos caminos):
//   * Identidad por CÉDULA. Un campo vacío no borra el valor local
//     (sincronizacion.util.js::combinarFuenteConLocal). Una columna ausente,
//     tampoco: no se toca.
//   * Una fila inválida se RECHAZA ENTERA, con fila, columna, valor y motivo;
//     las demás siguen. Nunca un 500 por un dato.
//   * Se valida contra el estado PROYECTADO (lo que habrá tras aplicar las
//     filas válidas): un evaluador dado de alta en el mismo archivo es válido.
//     Se itera hasta que nada cambia, porque rechazar a una persona puede
//     invalidar a quien la tenía de evaluadora.
//   * Rol: solo los que el administrador puede dar (evaluador, lectura) o
//     vacío. Las cuentas de administración y las creadas a mano no se tocan.
//   * La ausencia de una fila NO es una baja (salvo `bajasImplicitas`, que solo
//     usa la sincronización); una baja es `activo = no` explícito.
//   * Origen (colaboradores.origen): cada operación declara el suyo. Un alta
//     lo lleva ('csv' o 'sincronizado'). Las bajas implícitas solo alcanzan a
//     'sincronizado' que no sean datos de muestra (es_muestra): quien vino por
//     CSV, se creó a mano o lo generó «Generar datos de muestra» nunca estuvo
//     en la fuente, y su ausencia en ella no dice nada. Una fila 'csv' que la fuente
//     trae (y que se acepta) pasa a 'sincronizado': desde ese momento la fuente
//     es su verdad, también para darla de baja. Al revés no: un CSV que
//     modifica a alguien sincronizado no lo saca de la fuente. Igual con un
//     dato de muestra que la fuente trae y se acepta: pasa a es_muestra=false
//     (BM-01).
// ============================================================================
const crypto = require('crypto');
const { combinarFuenteConLocal, estaVacio } = require('./sincronizacion.util');
const { correoPermitido, textoPermitidos } = require('./dominios.util');
const { mensajeEvaluadosHuerfanos } = require('./evaluabilidad.util');

const VERSION_PLAN = 'carga-colaboradores-v1';

// Columnas de la plantilla, con sus alias y el largo de su columna en la base
// (un valor más largo sería un 500 por 22001). El orden es el de la plantilla.
const COLUMNAS = [
  // Sin `max`: su regla propia (5 a 15 letras o dígitos) da un mensaje mejor.
  { clave: 'cedula', alias: ['cedula', 'identificacion', 'documento'], ejemplo: '1710034065' },
  { clave: 'nombre_completo', alias: ['nombre', 'nombres', 'nombre_y_apellido', 'nombres_y_apellidos'], max: 160, ejemplo: 'María José Peñafiel Ortiz' },
  { clave: 'correo', alias: ['correo_electronico', 'email', 'e_mail', 'mail'], max: 160, ejemplo: 'maria.penafiel@tipti.market' },
  { clave: 'cargo', alias: [], max: 120, ejemplo: 'Analista de Operaciones' },
  { clave: 'area', alias: ['departamento'], max: 80, ejemplo: 'Operaciones' },
  { clave: 'nivel', alias: [], max: 60, ejemplo: 'Analista' },
  { clave: 'region', alias: [], max: 40, ejemplo: 'Sierra' },
  { clave: 'ciudad', alias: [], max: 60, ejemplo: 'Quito' },
  { clave: 'fecha_ingreso', alias: ['fecha_de_ingreso', 'ingreso'], ejemplo: '15/03/2024' },
  { clave: 'formato', alias: ['formato_codigo', 'codigo_formato', 'formato_de_evaluacion'], max: 10, ejemplo: 'ED-3A4' },
  { clave: 'correo_evaluador', alias: ['evaluador', 'correo_del_evaluador'], max: 160, ejemplo: 'jefe.operaciones@tipti.market' },
  { clave: 'rol', alias: ['rol_en_el_sistema'], ejemplo: '' },
  { clave: 'activo', alias: ['activo_app', 'estado', 'activa'], ejemplo: 'si' },
];
const CLAVES = COLUMNAS.map((c) => c.clave);
const TITULOS = { cedula: 'cédula', nombre_completo: 'nombre', correo: 'correo', cargo: 'cargo',
  area: 'área', nivel: 'nivel', region: 'región', ciudad: 'ciudad', fecha_ingreso: 'fecha de ingreso',
  formato: 'formato', correo_evaluador: 'evaluador', rol: 'rol', activo: 'activo' };

// Lo que la persona ES (se fusiona con combinarFuenteConLocal). Formato y
// evaluador van aparte: los escriben los núcleos de asignaciones.service.
const CAMPOS_PERSONA = ['nombre_completo', 'correo', 'cargo', 'area', 'nivel', 'region',
  'ciudad', 'fecha_ingreso', 'rol'];
const ROLES_CARGABLES = ['evaluador', 'lectura'];
const ROLES_SISTEMA = ['administrador', 'superadministrador'];
// Orígenes que puede declarar una operación de carga ('manual' es solo de
// la gestión de usuarios).
const ORIGENES_CARGA = ['csv', 'sincronizado'];

// --- Cabecera ----------------------------------------------------------------
const normalizarClave = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .trim().toLowerCase().replace(/[\s_\-.]+/g, '_').replace(/^_|_$/g, '');

// Cabecera del archivo -> { indices: { clave: posición } }. Una cabecera
// desconocida rechaza el ARCHIVO: una errata («corre») se leería como columna
// ausente y conservaría el valor sin avisar. `obligatorias`: [clave, motivo].
// La usan también la carga de historial (cargaHistorial.util.js), con sus
// propias columnas: una sola forma de leer una cabecera.
function mapeadorDeCabecera(columnas, obligatorias) {
  const porNombre = new Map();
  for (const c of columnas) for (const n of [c.clave, ...c.alias]) porNombre.set(normalizarClave(n), c.clave);
  return (cabecera) => {
    const indices = {};
    const desconocidas = [];
    const repetidas = [];
    cabecera.forEach((titulo, i) => {
      if (normalizarClave(titulo) === '') return;   // columna sin título (Excel deja alguna al final)
      const clave = porNombre.get(normalizarClave(titulo));
      if (!clave) desconocidas.push(String(titulo).trim());
      else if (clave in indices) repetidas.push(String(titulo).trim());
      else indices[clave] = i;
    });
    const errores = [];
    if (desconocidas.length) errores.push(`columnas desconocidas: ${desconocidas.join(', ')}`);
    if (repetidas.length) errores.push(`columnas repetidas: ${repetidas.join(', ')}`);
    for (const [clave, motivo] of obligatorias) if (!(clave in indices)) errores.push(motivo);
    return { indices, errores };
  };
}

const mapearCabecera = mapeadorDeCabecera(COLUMNAS,
  [['cedula', 'falta la columna «cedula», que identifica a cada colaborador']]);

function crudoDesdeCampos(campos, indices) {
  const crudo = {};
  for (const [clave, i] of Object.entries(indices)) crudo[clave] = campos[i] ?? '';
  return crudo;
}

// Celdas con datos que no caen bajo ninguna columna reconocida: más allá del
// ancho de la cabecera, o bajo una columna sin título (CSV-05, revisión
// 2026-10-28-carga-csv). Antes se descartaban en silencio: un `no` desplazado
// una columna era una baja que no ocurría. Las vacías se toleran (Excel deja
// separadores de sobra al final de las filas).
function celdasSobrantes(campos, indices) {
  const usadas = new Set(Object.values(indices));
  return campos.map((valor, i) => ({ columna: i + 1, valor }))
    .filter((c) => !usadas.has(c.columna - 1) && String(c.valor).trim() !== '');
}

// --- Cédula ecuatoriana: solo para AVISAR (decisión 2026-10-29) --------------
function verificadorEcuatorianoValido(c) {
  if (!/^\d{10}$/.test(c)) return false;
  const provincia = Number(c.slice(0, 2));
  if (!((provincia >= 1 && provincia <= 24) || provincia === 30) || Number(c[2]) > 5) return false;
  let suma = 0;
  for (let i = 0; i < 9; i += 1) {
    let d = Number(c[i]) * (i % 2 === 0 ? 2 : 1);
    if (d > 9) d -= 9;
    suma += d;
  }
  return (10 - (suma % 10)) % 10 === Number(c[9]);
}

// --- Interpretación de una fila ----------------------------------------------
const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VERDADERO = ['si', 'sí', 's', '1', 'true', 'verdadero', 'activo', 'activa', 'x'];
const FALSO = ['no', 'n', '0', 'false', 'falso', 'inactivo', 'inactiva'];

const texto = (v) => (v === null || v === undefined ? v : (typeof v === 'string' ? v.trim() : String(v).trim()));

function fechaIso(valor) {
  let a, m, d;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(valor);
  if (r) [, a, m, d] = r;
  else if ((r = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(valor))) [, d, m, a] = r;
  else return null;
  const f = new Date(Date.UTC(Number(a), Number(m) - 1, Number(d)));
  if (f.getUTCFullYear() !== Number(a) || f.getUTCMonth() !== Number(m) - 1 || f.getUTCDate() !== Number(d)) return null;
  if (Number(a) < 1900 || Number(a) > 2100) return null;
  return f.toISOString().slice(0, 10);
}

// `crudo`: { clave: valor } con las columnas PRESENTES (una clave ausente =
// columna ausente). Los valores son cadenas (CSV) o tipos JSON (fuente).
// Devuelve { datos, errores: [{ columna, valor, motivo }], avisos: [texto] }.
function interpretarFila(crudo, { dominios = [], avisosCedula = false } = {}) {
  const datos = {};
  const errores = [];
  const avisos = [];
  const error = (columna, valor, motivo) => errores.push({ columna, valor: valor ?? '', motivo });
  if (Object.hasOwn(crudo, 'no_sujeto_evaluacion')) {
    error('no_sujeto_evaluacion', crudo.no_sujeto_evaluacion, 'La marca solo puede cambiarla el administrador desde Asignaciones, con motivo');
  }

  for (const c of COLUMNAS) {
    if (!(c.clave in crudo)) continue;
    const bruto = crudo[c.clave];
    if (c.clave === 'activo') {
      if (typeof bruto === 'boolean') { datos.activo = bruto; continue; }
      const v = texto(bruto);
      if (estaVacio(v)) continue;
      const n = normalizarClave(v);
      if (VERDADERO.includes(n) || VERDADERO.includes(v.toLowerCase())) datos.activo = true;
      else if (FALSO.includes(n)) datos.activo = false;
      else error('activo', v, 'debe ser «si» o «no» (vacío = sin cambios)');
      continue;
    }
    const v = texto(bruto);
    if (estaVacio(v)) continue;   // vacío = sin información: se conserva lo local
    if (c.max && v.length > c.max) { error(c.clave, v, `supera los ${c.max} caracteres`); continue; }
    datos[c.clave] = v;
  }

  // Cédula: identidad. Obligatoria, 5 a 15 letras o dígitos (pasaportes).
  const ced = datos.cedula;
  if (!ced) {
    error('cedula', '', 'la cédula es obligatoria');
  } else if (/^\d+([.,]\d+)?e\+?\d+$/i.test(ced)) {
    error('cedula', ced, 'Excel la convirtió a notación científica: formatea la columna como texto y vuelve a exportar');
  } else if (!/^[A-Za-z0-9]{5,15}$/.test(ced)) {
    error('cedula', ced, 'debe tener de 5 a 15 letras o dígitos, sin espacios ni guiones');
  } else {
    datos.cedula = ced.toUpperCase();
    if (avisosCedula && /^\d{9}$/.test(ced) && verificadorEcuatorianoValido(`0${ced}`)) {
      avisos.push(`La cédula ${ced} parece una cédula a la que Excel quitó el 0 inicial (0${ced}): ` +
        'formatea la columna como texto. Si es correcta, ignora este aviso.');
    } else if (avisosCedula && /^\d{10}$/.test(ced) && !verificadorEcuatorianoValido(ced)) {
      avisos.push(`La cédula ${ced} no pasa el dígito verificador ecuatoriano. ` +
        'Si es un pasaporte o un documento extranjero, ignora este aviso.');
    }
  }

  if (datos.correo) {
    datos.correo = datos.correo.toLowerCase();
    if (!CORREO.test(datos.correo)) {
      error('correo', datos.correo, 'no es un correo válido');
      delete datos.correo;
    } else if (!correoPermitido(datos.correo, dominios)) {
      error('correo', datos.correo,
        `no pertenece a un dominio permitido (${textoPermitidos(dominios)})`);
      delete datos.correo;
    }
  }
  if (datos.correo_evaluador) {
    datos.correo_evaluador = datos.correo_evaluador.toLowerCase();
    if (!CORREO.test(datos.correo_evaluador)) {
      error('correo_evaluador', datos.correo_evaluador, 'no es un correo válido');
      delete datos.correo_evaluador;
    }
  }
  if (datos.fecha_ingreso) {
    const iso = fechaIso(datos.fecha_ingreso);
    if (!iso) {
      error('fecha_ingreso', datos.fecha_ingreso, /^\d+$/.test(datos.fecha_ingreso)
        ? 'Excel la exportó como número: formatea la columna como fecha (DD/MM/AAAA)'
        : 'debe ser una fecha DD/MM/AAAA o AAAA-MM-DD');
      delete datos.fecha_ingreso;
    } else datos.fecha_ingreso = iso;
  }
  if (datos.rol) {
    const r = datos.rol.toLowerCase();
    if (ROLES_CARGABLES.includes(r)) datos.rol = r;
    else {
      error('rol', datos.rol, ROLES_SISTEMA.includes(r)
        ? 'las cuentas de administración no se asignan por carga: las crea Sistemas'
        : `debe ser ${ROLES_CARGABLES.join(' o ')}, o vacío`);
      delete datos.rol;
    }
  }
  return { datos, errores, avisos };
}

// --- Plan ----------------------------------------------------------------------
const minus = (s) => (s == null ? null : String(s).toLowerCase());

// `entradas`: [{ fila, crudo }] (fila = número de fila de Excel, o el índice
// en la fuente). `contexto`: foto del estado (replica.service::leerContexto):
//   { colaboradores, formatos, dominios, rolesQuePuedenEvaluar, enCurso }
// `opciones`:
//   { origen: 'csv' | 'sincronizado' — OBLIGATORIO, sin valor por defecto: un
//     camino que lo olvide no puede marcar sus altas como de la fuente;
//     reactivar: bool — `activo = si` reactiva a un inactivo (CSV sí,
//     sincronización no); bajasImplicitas: bool — quien no aparece se da de
//     baja (solo sincronización); avisosCedula: bool }
function planificar(entradas, contexto, opciones = {}) {
  const { origen, reactivar = false, bajasImplicitas = false, avisosCedula = false } = opciones;
  if (!ORIGENES_CARGA.includes(origen)) {
    throw new Error(`planificar: origen inválido (${origen}); debe ser ${ORIGENES_CARGA.join(' o ')}`);
  }
  const locales = new Map(contexto.colaboradores.map((c) => [c.cedula, c]));
  const cedulaPorCorreoLocal = new Map(contexto.colaboradores.map((c) => [minus(c.correo), c.cedula]));
  const formatos = new Map(contexto.formatos.map((f) => [minus(f.codigo), f]));
  const roles = contexto.rolesQuePuedenEvaluar;

  // 1. Interpretación y reglas que no dependen de las demás filas.
  const filas = entradas.map(({ fila, crudo, sobrantes = [] }) => {
    const { datos, errores, avisos } = interpretarFila(crudo, { dominios: contexto.dominios, avisosCedula });
    for (const s of sobrantes) {
      errores.push({ columna: `columna ${s.columna}`, valor: s.valor,
        motivo: 'hay un dato en una columna sin título en la cabecera (¿una celda desplazada?)' });
    }
    return { fila, cedula: datos.cedula || texto(crudo.cedula) || '', datos, motivos: errores, avisos };
  });

  // Cédula repetida en el archivo: ambigua, se rechazan TODAS sus filas.
  const porCedula = new Map();
  for (const f of filas) if (f.datos.cedula) porCedula.set(f.datos.cedula, [...(porCedula.get(f.datos.cedula) || []), f]);
  for (const [cedula, grupo] of porCedula) {
    if (grupo.length < 2) continue;
    const donde = grupo.map((g) => g.fila).join(', ');
    for (const g of grupo) g.motivos.push({ columna: 'cedula', valor: cedula, motivo: `cédula repetida en el archivo (filas ${donde})` });
  }

  for (const f of filas) {
    if (f.motivos.length) continue;
    const local = locales.get(f.datos.cedula);
    f.local = local || null;
    if (local?.origen === 'manual') {
      f.motivos.push({ columna: 'cedula', valor: f.datos.cedula,
        motivo: 'es una cuenta creada a mano en el sistema: se gestiona desde Usuarios, no por carga' });
      continue;
    }
    if (local && ROLES_SISTEMA.includes(local.rol)) {
      f.motivos.push({ columna: 'cedula', valor: f.datos.cedula,
        motivo: 'es una cuenta de administración: no se modifica por carga' });
      continue;
    }
    if (!local) {
      for (const campo of ['nombre_completo', 'correo']) {
        if (!f.datos[campo]) f.motivos.push({ columna: campo, valor: '', motivo: `obligatorio para un colaborador nuevo` });
      }
      if (f.motivos.length) continue;
    }
    // Un cambio solo de mayúsculas del correo no es un cambio (ni revoca sesiones).
    if (local && f.datos.correo && minus(f.datos.correo) === minus(local.correo)) f.datos.correo = local.correo;

    const { valores, cambios, conservados } = combinarFuenteConLocal(f.datos, local || {}, CAMPOS_PERSONA);
    f.persona = valores;
    f.cambiosPersona = local ? cambios : CAMPOS_PERSONA.filter((c) => valores[c] != null);
    f.conservados = local ? conservados : [];

    const activoLocal = local ? local.activo_app : null;
    if (!local) f.activoFinal = f.datos.activo !== false;
    else if (f.datos.activo === false) f.activoFinal = false;
    else if (f.datos.activo === true && reactivar) f.activoFinal = true;
    else f.activoFinal = activoLocal;

    // Origen a escribir (null = no cambia). Aquí `local.origen` ya no puede
    // ser 'manual' (rechazado arriba).
    if (!local) f.origenNuevo = origen;
    else if (origen === 'sincronizado' && local.origen !== 'sincronizado') f.origenNuevo = 'sincronizado';
    // Lo mismo con un dato de muestra que la fuente trae (BM-01): deja de ser
    // muestra, y desde entonces la fuente manda sobre él, también para darlo
    // de baja. Un CSV no lo cambia, como tampoco cambia el origen.
    f.dejaDeSerMuestra = origen === 'sincronizado' && local?.es_muestra === true;

    if (f.datos.formato) {
      const formato = formatos.get(minus(f.datos.formato));
      if (!formato) {
        f.motivos.push({ columna: 'formato', valor: f.datos.formato, motivo: 'no existe ese formato' });
      } else if (!formato.activo) {
        f.motivos.push({ columna: 'formato', valor: f.datos.formato,
          motivo: 'el formato está desactivado: reactívalo en Formatos antes de asignarlo' });
      } else if (formato.codigo !== local?.formato_codigo) {
        f.formatoNuevo = formato.codigo;
      }
    }
    if (f.datos.correo_evaluador && f.datos.correo_evaluador !== minus(local?.correo_evaluador)) {
      f.evaluadorNuevo = f.datos.correo_evaluador;
    }
  }

  // Bajas implícitas (solo sincronización): quien está en la réplica y no en
  // la fuente. Se calculan ANTES de validar dependencias y entran en el estado
  // proyectado como inactivos (CSV-02): si no, se aceptaba como evaluador a
  // alguien que esta misma operación da de baja. Solo alcanzan a filas de
  // origen 'sincronizado' (lista blanca, no «todo menos manual»): ni las
  // manuales ni las de CSV vinieron de la fuente. Y nunca a las cuentas de
  // administración (CSV-01), aunque sean de la fuente: RRHH no las gestiona.
  // Tampoco a los datos de muestra (es_muestra): llevan el DEFAULT
  // 'sincronizado' de la columna, pero no vienen de la fuente, y su ausencia
  // en ella no es una baja.
  const presentes = new Set(filas.map((f) => f.datos.cedula || f.cedula));
  const bajas = bajasImplicitas
    ? contexto.colaboradores.filter((c) => !presentes.has(c.cedula) && c.activo_app
        && c.origen === 'sincronizado' && c.es_muestra !== true && !ROLES_SISTEMA.includes(c.rol))
      .map((c) => ({ cedula: c.cedula, nombre: c.nombre_completo }))
    : [];

  // 2. Reglas que dependen del estado PROYECTADO, hasta que nada cambia.
  const vivas = () => filas.filter((f) => !f.motivos.length);
  for (let vuelta = 0; vuelta <= filas.length; vuelta += 1) {
    const proyectado = new Map(locales);
    for (const b of bajas) proyectado.set(b.cedula, { ...locales.get(b.cedula), activo_app: false });
    for (const f of vivas()) {
      proyectado.set(f.datos.cedula, { ...(f.local || {}), ...f.persona,
        cedula: f.datos.cedula, activo_app: f.activoFinal });
    }
    const cedulaPorCorreo = new Map();
    for (const c of proyectado.values()) cedulaPorCorreo.set(minus(c.correo), c.cedula);
    const correosNuevos = new Map();
    for (const f of vivas()) {
      if (f.local && minus(f.persona.correo) === minus(f.local.correo)) continue;
      const k = minus(f.persona.correo);
      correosNuevos.set(k, [...(correosNuevos.get(k) || []), f]);
    }

    let rechazos = 0;
    const rechazar = (f, columna, valor, motivo) => { f.motivos.push({ columna, valor, motivo }); rechazos += 1; };
    // Quienes reciben OTRO evaluador en una fila válida del archivo (CE-03,
    // abajo): dejarán de apuntar al correo huérfano. Repetir el mismo correo
    // huérfano no cuenta como decisión: la fuente corporativa lo repite en cada
    // sincronización, y entonces la regla no protegería nada.
    const evaluadorEnElArchivo = new Set(vivas().filter((v) => v.evaluadorNuevo).map((v) => v.datos.cedula));
    for (const f of vivas()) {
      const nuevoCorreo = !f.local || minus(f.persona.correo) !== minus(f.local.correo);
      if (nuevoCorreo) {
        const dueno = cedulaPorCorreoLocal.get(minus(f.persona.correo));
        if (dueno && dueno !== f.datos.cedula) {
          rechazar(f, 'correo', f.persona.correo, `ya pertenece a la cédula ${dueno}` +
            (porCedula.has(dueno) ? ' (aunque el archivo se lo cambie: hazlo en dos cargas)' : ''));
          continue;
        }
        const mismos = correosNuevos.get(minus(f.persona.correo)) || [];
        if (mismos.length > 1) {
          rechazar(f, 'correo', f.persona.correo,
            `otro colaborador del archivo usa el mismo correo (filas ${mismos.map((m) => m.fila).join(', ')})`);
          continue;
        }
        // CE-03: ocupar un correo al que apuntan evaluados HUÉRFANOS (sin dueño
        // en la base) los haría evaluados de esta cuenta sin que nadie lo
        // decidiera. No cuentan quienes reciben otro evaluador en una fila
        // válida del archivo. Dentro del bucle, porque rechazar esa otra fila
        // vuelve a dejarlos huérfanos.
        const huerfanos = dueno ? [] : contexto.colaboradores.filter((c) => c.correo_evaluador
          && minus(c.correo_evaluador) === minus(f.persona.correo) && !evaluadorEnElArchivo.has(c.cedula))
          .map((c) => c.cedula);
        if (huerfanos.length) {
          rechazar(f, 'correo', f.persona.correo, mensajeEvaluadosHuerfanos(huerfanos));
          continue;
        }
      }
      if (f.evaluadorNuevo) {
        const cedulaEv = cedulaPorCorreo.get(f.evaluadorNuevo);
        const ev = cedulaEv ? proyectado.get(cedulaEv) : null;
        if (!ev) rechazar(f, 'correo_evaluador', f.evaluadorNuevo, 'no existe en la base ni entre las filas válidas del archivo');
        else if (ev.cedula === f.datos.cedula) rechazar(f, 'correo_evaluador', f.evaluadorNuevo, 'nadie puede ser su propio evaluador');
        else if (!ev.activo_app) rechazar(f, 'correo_evaluador', f.evaluadorNuevo, 'el evaluador está inactivo');
        else if (!roles.includes(ev.rol)) {
          rechazar(f, 'correo_evaluador', f.evaluadorNuevo,
            `el evaluador no tiene un rol que pueda evaluar (${roles.join(' o ')}); tiene ${ev.rol || 'ninguno'}`);
        } else {
          // La IDENTIDAD del evaluador es su cédula (CSV-03): entra en el plan
          // y por tanto en la huella. Si entre la vista previa y la
          // confirmación ese correo pasa a ser de otra persona, el plan
          // recalculado ya no coincide y la confirmación se rechaza.
          f.evaluadorCedula = ev.cedula;
          f.evaluadorNombre = ev.nombre_completo;
        }
      }
    }
    if (!rechazos) break;
  }

  // 3. Resultado por fila, con los avisos que dependen de las evaluaciones.
  const enCursoDe = (cedula) => contexto.enCurso.filter((e) => e.cedula === cedula);
  const pendientesComoEvaluador = (cedula) => contexto.enCurso.filter((e) =>
    e.cedula_evaluador_actual === cedula && ['en_progreso', 'reabierta'].includes(e.estado)).length;
  const evaluadosPor = (correo) => contexto.colaboradores.filter((c) =>
    c.activo_app && minus(c.correo_evaluador) === minus(correo)).length;

  // Quienes reciben una asignación EXPLÍCITA de evaluador en esta carga: el
  // cambio de correo de su evaluador anterior no los arrastra (lo suyo ya lo
  // decide su fila). Ver `evaluados_siguen` abajo.
  const conEvaluadorExplicito = new Set(vivas().filter((f) => f.evaluadorNuevo).map((f) => f.datos.cedula));

  const resultado = filas.map((f) => {
    const base = { fila: f.fila, cedula: f.datos.cedula || f.cedula, nombre: f.persona?.nombre_completo
      || f.local?.nombre_completo || f.datos.nombre_completo || null };
    if (f.motivos.length) return { ...base, accion: 'rechazada', motivos: f.motivos, avisos: f.avisos, cambios: [] };

    const local = f.local;
    const cambios = f.cambiosPersona.map((campo) => ({ campo, antes: local ? (local[campo] ?? null) : null,
      despues: f.persona[campo] ?? null }));
    if (local && f.activoFinal !== local.activo_app) {
      cambios.push({ campo: 'activo', antes: local.activo_app, despues: f.activoFinal });
    }
    if (local && f.origenNuevo) cambios.push({ campo: 'origen', antes: local.origen, despues: f.origenNuevo });
    if (f.dejaDeSerMuestra) cambios.push({ campo: 'es_muestra', antes: true, despues: false });
    if (f.formatoNuevo) cambios.push({ campo: 'formato', antes: local?.formato_codigo ?? null, despues: f.formatoNuevo });
    // Las evaluaciones del período activo que la reasignación MOVERÁ, con su
    // evaluador anterior (CSV-V01): las que ya tienen al nuevo no cambian. Van
    // en el plan —y en la huella— para que confirmar no pueda tocar otras que
    // las vistas (p. ej. si entretanto se activó otro período).
    const reasignadas = f.evaluadorNuevo && local
      ? enCursoDe(local.cedula).filter((e) => e.cedula_evaluador_actual !== f.evaluadorCedula)
        .map((e) => ({ id: e.id, periodo_id: e.periodo_id, cedula_evaluador_anterior: e.cedula_evaluador_actual }))
      : [];
    if (f.evaluadorNuevo) {
      cambios.push({ campo: 'correo_evaluador', antes: local?.correo_evaluador ?? null, despues: f.evaluadorNuevo,
        cedula_evaluador: f.evaluadorCedula, nombre_evaluador: f.evaluadorNombre ?? null,
        evaluaciones_reasignadas: reasignadas });
    }

    let accion;
    if (!local) accion = 'alta';
    else if (local.activo_app && f.activoFinal === false) accion = 'baja';
    else if (!local.activo_app && f.activoFinal === true) accion = 'reactivacion';
    else accion = cambios.length ? 'modificacion' : 'sin_cambios';

    const avisos = [...f.avisos];
    if (local && f.datos.activo === true && !local.activo_app && !reactivar) {
      avisos.push('Está inactivo y esta carga no reactiva: sigue inactivo.');
    }
    if (accion === 'baja') {
      const p = pendientesComoEvaluador(local.cedula);
      if (p) avisos.push(`Tiene ${p} evaluación(es) sin terminar como evaluador en el período activo: ` +
        'al darlo de baja nadie podrá completarlas; reasígnalas desde Asignaciones.');
    }
    if (local && f.cambiosPersona.includes('rol') && roles.includes(local.rol) && !roles.includes(f.persona.rol)) {
      const n = evaluadosPor(local.correo);
      if (n) avisos.push(`Deja de poder evaluar y hoy evalúa a ${n} colaborador(es): reasígnalos.`);
    }
    if (local?.rol && f.cambiosPersona.includes('correo')) {
      avisos.push('Cambia el correo de una cuenta del sistema: se cerrarán sus sesiones abiertas.');
    }
    // Quienes la tienen como evaluadora la SIGUEN a su correo nuevo
    // (asignaciones.service::seguirCambioDeCorreo, 2026-10-29). Van en el plan
    // —y en la huella— para que confirmar no arrastre a otros que los vistos.
    const evaluadosSiguen = local && f.cambiosPersona.includes('correo')
      ? contexto.colaboradores.filter((c) => c.cedula !== local.cedula && !conEvaluadorExplicito.has(c.cedula)
          && c.correo_evaluador && minus(c.correo_evaluador) === minus(local.correo)).map((c) => c.cedula)
      : [];
    if (evaluadosSiguen.length) {
      avisos.push(`${evaluadosSiguen.length} colaborador(es) que lo tienen como evaluador pasarán a su correo nuevo.`);
    }
    // Si la cuenta podrá evaluar tras la carga, el seguimiento pasa por
    // aplicarEvaluador, que propaga al período activo: una evaluación activa de
    // esos evaluados con OTRO evaluador pasaría a esta persona. Va en el plan
    // —y en la huella— como las reasignaciones explícitas (CE-02 de la revisión
    // 2026-10-29-correo-evaluador). Si no podrá evaluar, solo se mueve el
    // puntero y no se toca ninguna evaluación.
    const podraEvaluar = f.activoFinal === true && roles.includes(f.persona?.rol);
    const movidasPorSeguimiento = podraEvaluar
      ? contexto.enCurso.filter((e) => evaluadosSiguen.includes(e.cedula) && e.cedula_evaluador_actual !== local.cedula)
        .map((e) => ({ id: e.id, periodo_id: e.periodo_id, cedula_evaluador_anterior: e.cedula_evaluador_actual }))
      : [];
    if (movidasPorSeguimiento.length) {
      avisos.push(`${movidasPorSeguimiento.length} evaluación(es) del período activo de esos colaboradores tenían ` +
        'otro evaluador y pasarán a esta persona.');
    }
    if (f.formatoNuevo && local) {
      const ev = enCursoDe(local.cedula);
      if (ev.length) avisos.push(`Tiene una evaluación en el período activo: conserva su formato; ` +
        `${f.formatoNuevo} aplica desde el próximo período.`);
    }
    if (reasignadas.length) {
      avisos.push(`${reasignadas.length} evaluación(es) del período activo pasarán al nuevo evaluador.`);
    }
    return { ...base, accion, cambios, motivos: [], avisos,
      conservados: f.conservados,
      aplicar: {
        persona: local ? Object.fromEntries(f.cambiosPersona.map((c) => [c, f.persona[c] ?? null])) : f.persona,
        activo: f.activoFinal,
        origen: f.origenNuevo || null,
        deja_de_ser_muestra: f.dejaDeSerMuestra,
        formato: f.formatoNuevo || null,
        evaluador: f.evaluadorNuevo || null,
        evaluador_cedula: f.evaluadorCedula || null,
        evaluaciones_reasignadas: reasignadas.map((e) => e.id),
        evaluados_siguen: evaluadosSiguen,
        evaluaciones_por_seguimiento: movidasPorSeguimiento,
      } };
  });

  const cuenta = (accion) => resultado.filter((r) => r.accion === accion).length;
  const resumen = {
    total: resultado.length,
    nuevos: cuenta('alta'),
    modificados: cuenta('modificacion'),
    reactivados: cuenta('reactivacion'),
    bajas: cuenta('baja'),
    sin_cambios: cuenta('sin_cambios'),
    rechazados: cuenta('rechazada'),
    bajas_implicitas: bajas.length,
    reasignaciones: resultado.filter((r) => r.aplicar?.evaluador).length,
    cambios_formato: resultado.filter((r) => r.aplicar?.formato).length,
    pasan_a_sincronizado: resultado.filter((r) => r.cambios.some((c) => c.campo === 'origen')).length,
    dejan_de_ser_muestra: resultado.filter((r) => r.aplicar?.deja_de_ser_muestra).length,
    evaluados_siguen_correo: resultado.reduce((a, r) => a + (r.aplicar?.evaluados_siguen?.length || 0), 0),
    campos_conservados: resultado.reduce((a, r) => a + (r.conservados?.length || 0), 0),
    con_avisos: resultado.filter((r) => r.avisos.length).length,
  };
  return { resumen, filas: resultado, bajasImplicitas: bajas };
}

// Huella del plan: si al confirmar el plan recalculado no da la misma, algo
// cambió desde la vista previa y hay que repetirla. Compara LO QUE VA A PASAR
// (no marcas de tiempo): un cambio ajeno al plan no obliga a repetirla, y uno
// que lo altera siempre lo hace. No hace falta firmarla: el servidor siempre
// recalcula el plan y solo aplica el suyo.
function huellaDelPlan(plan, shaArchivo) {
  return crypto.createHash('sha256')
    .update(JSON.stringify({ v: VERSION_PLAN, archivo: shaArchivo, plan }))
    .digest('hex');
}

module.exports = {
  COLUMNAS, CLAVES, TITULOS, CAMPOS_PERSONA, ROLES_CARGABLES, ORIGENES_CARGA, VERSION_PLAN,
  normalizarClave, mapeadorDeCabecera, mapearCabecera, crudoDesdeCampos, celdasSobrantes, interpretarFila,
  verificadorEcuatorianoValido, planificar, huellaDelPlan,
};
