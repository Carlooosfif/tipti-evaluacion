// ============================================================================
// services/datosMuestra.service.js — "Generar datos de muestra" (Fase 3)
// ----------------------------------------------------------------------------
// El seed base (db/seed/seed.py) deja la BD con lo MÍNIMO para entrar:
// config de empresa, superadministrador y administrador — SIN formatos, SIN
// colaboradores evaluados, SIN períodos, SIN evaluaciones (Fase 3: los
// formatos ya no vienen precargados, los crea el admin).
//
// Este botón (admin/superadmin) hace DOS cosas, en orden, ambas idempotentes:
//   1) cargarConfiguracionTipti(): si los formatos de Tipti (ED-1A2...) NO
//      existen todavía, los crea con su matriz de secciones×período, su
//      catálogo de competencias, el catálogo de intervenciones y los 292
//      colaboradores de ejemplo (evaluadores, lectura y evaluados) — TODO
//      marcado es_muestra=TRUE. Si ya existen (segunda corrida), se omite
//      por completo: no duplica nada.
//   2) generarEvaluaciones(): genera períodos históricos CERRADOS y
//      evaluaciones de ejemplo para los colaboradores elegibles que haya en
//      ese momento (los recién cargados en (1), o cualquier otro colaborador
//      real que el admin ya tuviera con formato + evaluador asignados).
//      Reutiliza el motor REAL de cálculo (motor.service.js) — no lo copia.
//
// Idempotencia de (2): para cada (año, número de período) candidato, si YA
// existe un config_periodo en esa posición (de una corrida anterior o un
// período real del admin), se OMITE POR COMPLETO — nunca pisa datos reales
// ni duplica al reintentar.
// ============================================================================
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const configRepo = require('../repositories/config.repo');
const empresaRepo = require('../repositories/empresa.repo');
const motor = require('./motor.service');
const validacion = require('../utils/evaluacionValidacion.util');
const { periodosPorAnio, configDesdeSecciones } = require('../utils/periodo.util');

// ----------------------------------------------------------------------------
// Configuración COMPLETA de Tipti (antes vivía en db/seed/seed.py; se movió
// aquí porque ahora es un CASO DE USO de demo, no la configuración de base).
// ----------------------------------------------------------------------------
const FORMATOS_TIPTI = [
  // codigo, nombre, niveles, secciones: (seccion, aplica_q13, aplica_q24, peso_q13, peso_q24)
  // -- q13/q24 son solo una forma compacta de escribir el patrón de Tipti;
  //    se EXPANDEN a la matriz real (numero_periodo 1-4): q13 -> períodos 1
  //    y 3, q24 -> períodos 2 y 4.
  ['ED-1A2', 'Evaluación de Desempeño Niveles 1-2', 'Operativo, Administrativo', [
    ['objetivos', true, true, 100, 80],
    ['competencias', false, true, 0, 20],
  ]],
  ['ED-3A4', 'Evaluación de Desempeño Niveles 3-4', 'Asistente, Analista, Supervisor', [
    ['objetivos', true, true, 100, 50],
    ['competencias', false, true, 0, 50],
  ]],
  ['ED-5A6', 'Evaluación de Desempeño Niveles 5-6', 'Leader, Head, Manager', [
    ['objetivos', true, true, 100, 40],
    ['competencias', false, true, 0, 60],
  ]],
  ['ED-7A8', 'Evaluación de Desempeño Niveles 7-8', 'Senior Manager, Director', [
    ['objetivos', true, true, 100, 40],
    ['competencias', false, true, 0, 60],
  ]],
];

const COMPETENCIAS = ['Determinación', 'Innovación', 'Optimismo', 'Planificación', 'Agilidad', 'Integridad'];
const ITEMS_COMPETENCIA = {
  'Determinación': [
    'Persiste en el logro de sus objetivos pese a los obstáculos.',
    'Asume compromisos y los cumple en los plazos establecidos.',
    'Mantiene el enfoque en resultados bajo presión.',
    'Demuestra iniciativa para resolver problemas sin esperar instrucciones.'],
  'Innovación': [
    'Propone mejoras a los procesos de su área.',
    'Adopta nuevas herramientas y métodos de trabajo.',
    'Cuestiona constructivamente la forma habitual de hacer las cosas.',
    'Convierte ideas en acciones concretas.'],
  'Optimismo': [
    'Mantiene una actitud constructiva frente a los cambios.',
    'Contagia energía positiva a su equipo de trabajo.',
    'Enfoca los errores como oportunidades de aprendizaje.',
    'Persevera con buena disposición en contextos adversos.'],
  'Planificación': [
    'Organiza sus actividades priorizando lo importante.',
    'Anticipa riesgos y prepara alternativas.',
    'Administra eficientemente su tiempo y recursos.',
    'Da seguimiento ordenado a sus pendientes.'],
  'Agilidad': [
    'Responde con rapidez a los requerimientos del negocio.',
    'Se adapta con facilidad a prioridades cambiantes.',
    'Simplifica tareas para entregar valor más rápido.',
    'Toma decisiones oportunas con la información disponible.'],
  'Integridad': [
    'Es honesto en los vínculos con los demás.',
    'Promueve acciones íntegras entre sus compañeros.',
    'Actúa conforme a su criterio ético aun bajo presión.',
    'Induce a otros a actuar de acuerdo con los valores.'],
};

const INTERVENCIONES = [
  ['INT-001', 'Curso: Gestión del tiempo y prioridades', 'curso', ['Planificación', 'Agilidad']],
  ['INT-002', 'Curso: Metodologías ágiles para operaciones', 'curso', ['Agilidad', 'Innovación']],
  ['INT-003', 'Curso: Resolución creativa de problemas', 'curso', ['Innovación', 'Determinación']],
  ['INT-004', 'Curso: Ética profesional y cumplimiento', 'curso', ['Integridad']],
  ['INT-005', 'Curso: Planificación operativa con OKRs', 'curso', ['Planificación']],
  ['INT-006', 'Curso: Resiliencia y manejo del estrés', 'curso', ['Optimismo', 'Determinación']],
  ['INT-007', 'Curso: Herramientas digitales de productividad', 'curso', ['Agilidad', 'Planificación']],
  ['INT-008', 'Curso: Innovación en servicio al cliente', 'curso', ['Innovación', 'Optimismo']],
  ['INT-101', 'Mentoría con líder de área senior', 'mentoria', ['Determinación', 'Planificación']],
  ['INT-102', 'Mentoría en gestión de proyectos', 'mentoria', ['Planificación', 'Agilidad']],
  ['INT-103', 'Mentoría en cultura y valores Tipti', 'mentoria', ['Integridad', 'Optimismo']],
  ['INT-104', 'Mentoría inversa en herramientas digitales', 'mentoria', ['Innovación', 'Agilidad']],
  ['INT-105', 'Coaching de desempeño individual', 'mentoria', ['Determinación', 'Optimismo']],
  ['INT-106', 'Mentoría en toma de decisiones operativas', 'mentoria', ['Agilidad', 'Determinación']],
  ['INT-201', 'Lectura guiada: Los 7 hábitos de la gente altamente efectiva', 'lectura', ['Planificación', 'Determinación']],
  ['INT-202', 'Lectura guiada: Mindset — La actitud del éxito', 'lectura', ['Optimismo', 'Determinación']],
  ['INT-203', 'Lectura guiada: Sprint — Resolver problemas en 5 días', 'lectura', ['Innovación', 'Agilidad']],
  ['INT-204', 'Lectura guiada: Ética para la vida profesional', 'lectura', ['Integridad']],
  ['INT-301', 'Asignación: liderar una mejora de proceso en su área', 'asignacion', ['Innovación', 'Planificación', 'Determinación']],
  ['INT-302', 'Asignación: rotación temporal en otra área operativa', 'asignacion', ['Agilidad', 'Optimismo']],
  ['INT-303', 'Asignación: documentar y estandarizar un procedimiento', 'asignacion', ['Planificación', 'Integridad']],
  ['INT-304', 'Asignación: co-facilitar inducción de nuevos ingresos', 'asignacion', ['Optimismo', 'Integridad']],
  ['INT-305', 'Asignación: piloto de nueva herramienta en su equipo', 'asignacion', ['Innovación', 'Agilidad']],
  ['INT-306', 'Asignación: plan de metas trimestrales con seguimiento', 'asignacion', ['Planificación', 'Determinación']],
];

const NOMBRES = ['María', 'José', 'Carlos', 'Andrea', 'Luis', 'Gabriela', 'Diego', 'Valeria',
  'Fernando', 'Daniela', 'Andrés', 'Carolina', 'Javier', 'Paola', 'Ricardo',
  'Verónica', 'Santiago', 'Cristina', 'Esteban', 'Lorena', 'Pablo', 'Mónica',
  'Sebastián', 'Karla', 'Marco', 'Alejandra', 'Xavier', 'Tatiana', 'Iván',
  'Sofía', 'Patricio', 'Nathaly', 'Édgar', 'Michelle', 'Wilson', 'Erika'];
const APELLIDOS = ['Pérez', 'Rodríguez', 'Gómez', 'Sánchez', 'Torres', 'Vega', 'Castro',
  'Morales', 'Herrera', 'Jiménez', 'Ríos', 'Paredes', 'Cevallos', 'Espinoza',
  'Guerrero', 'Salazar', 'Cárdenas', 'Vallejo', 'Andrade', 'Molina', 'Suárez',
  'Zambrano', 'Ortiz', 'Bravo', 'Mendoza', 'Carrera', 'Villacís', 'Naranjo'];
// Distribución por formato (Anexo 1 del anteproyecto: 191 / 82 / 13 / 6)
const DIST_FORMATO = [
  ['ED-1A2', 191, ['Operativo', 'Administrativo']],
  ['ED-3A4', 82, ['Asistente', 'Analista', 'Supervisor']],
  ['ED-5A6', 13, ['Leader', 'Head', 'Manager']],
  ['ED-7A8', 6, ['Senior Manager', 'Director']],
];
const AREAS = [['Operaciones', 161], ['Desarrollo', 28], ['Mercancías Generales', 17],
  ['Care Team', 15], ['Finance', 12], ['Data', 10], ['Marketing', 9],
  ['B2B', 8], ['Human Resources', 7], ['Producción', 6],
  ['Customer Experience', 5], ['Legal', 4], ['Ciberseguridad', 4],
  ['Relaciones Públicas', 3], ['Tecnología', 3]]; // suma 292
const CARGOS = {
  Operativo: ['Shopper Coordinador', 'Auxiliar de Bodega', 'Operador Logístico'],
  Administrativo: ['Asistente Administrativo', 'Recepcionista', 'Auxiliar Contable'],
  Asistente: ['Asistente de Área', 'Asistente de Operaciones'],
  Analista: ['Analista de Datos', 'Analista de Procesos', 'Analista Financiero'],
  Supervisor: ['Supervisor de Turno', 'Supervisor de Zona'],
  Leader: ['Team Leader'], Head: ['Head de Área'], Manager: ['Manager de Área'],
  'Senior Manager': ['Senior Manager'], Director: ['Director de Área'],
};

// Mismo catálogo sintético de KPIs que usaba db/seed/seed.py.
const OBJETIVOS_DIRECTOS = [
  ['Incremento de ventas del área', 'Campaña de fidelización de clientes', '$', [80000, 100000, 120000]],
  ['Cumplimiento de pedidos entregados a tiempo', 'Optimización de rutas logísticas', '%', [85, 95, 100]],
  ['Nuevos clientes captados', 'Estrategia de adquisición digital', 'clientes', [150, 200, 260]],
  ['Índice de satisfacción del cliente (NPS)', 'Programa de mejora de experiencia', 'puntos', [60, 75, 85]],
  ['Productividad por colaborador', 'Rediseño de procesos operativos', '%', [85, 100, 115]],
];
const OBJETIVOS_INDIRECTOS = [
  ['Reducción de mermas de inventario', 'Control de calidad en bodega', '%', [6, 3, 1]],
  ['Quejas de clientes recibidas', 'Plan de mejora de atención al cliente', 'quejas', [40, 20, 8]],
  ['Tiempo promedio de entrega', 'Rediseño de rutas de despacho', 'minutos', [60, 40, 25]],
  ['Tasa de rotación de personal del área', 'Plan de retención de talento', '%', [12, 7, 3]],
  ['Incidentes de seguridad reportados', 'Reforzamiento del protocolo de seguridad', 'incidentes', [10, 4, 1]],
];
const TRAYECTORIAS = ['mejora_sostenida', 'estable', 'declive', 'volatil'];

// Fuente de azar. Por defecto Math.random. Con DATOS_MUESTRA_SEMILLA (solo la
// pila de la e2e, docker-compose.e2e.yml) es un generador determinista: los
// mismos 292 colaboradores y las mismas evaluaciones en cada corrida. Con datos
// aleatorios, a veces un evaluador generado chocaba con uno de la fuente
// simulada y la sincronización de la e2e rechazaba en cascada a sus evaluados
// (fallo intermitente, bitácora 2026-10-30). Se reinicia en cada generar().
// mulberry32: pequeño y suficiente para datos de prueba, no criptográfico.
function generadorDeterminista(semilla) {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const SEMILLA = Number.parseInt(process.env.DATOS_MUESTRA_SEMILLA || '', 10);
let azar = Math.random;
const reiniciarAzar = () => { azar = Number.isInteger(SEMILLA) ? generadorDeterminista(SEMILLA) : Math.random; };

const clamp = (v, lo = 1, hi = 5) => Math.max(lo, Math.min(hi, v));
const uniform = (a, b) => a + azar() * (b - a);
const elegir = (arr) => arr[Math.floor(azar() * arr.length)];

// Box-Muller: mismo tipo de ruido gaussiano que random.gauss() en el viejo seed.
function gauss(mu = 0, sigma = 1) {
  let u = 0, v = 0;
  while (u === 0) u = azar();
  while (v === 0) v = azar();
  return mu + sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// Muestra sin reemplazo de n elementos (equivalente a random.sample).
function muestra(arr, n) {
  const copia = [...arr];
  const out = [];
  for (let i = 0; i < n && copia.length; i += 1) {
    out.push(copia.splice(Math.floor(azar() * copia.length), 1)[0]);
  }
  return out;
}

function barajar(arr) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(azar() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ----------------------------------------------------------------------------
// Población sintética de 292 colaboradores de Tipti (anonimizada): igual
// jerarquía que el viejo seed.py — 16 evaluadores, 2 lectura de ejemplo y el
// resto colaboradores evaluados (rol NULL). A diferencia del viejo seed, NO
// se "recorta" un administrador de este grupo: el administrador ya existe
// como cuenta aparte, sembrada por seed.py (no es un colaborador evaluado).
// ----------------------------------------------------------------------------
function generarColaboradoresTipti() {
  const colaboradores = [];
  const usados = new Set();
  const quitarTildes = (s) => s.replace(/é/g, 'e').replace(/í/g, 'i').replace(/ó/g, 'o');

  function nuevoNombre() {
    for (;;) {
      const n = elegir(NOMBRES), a1 = elegir(APELLIDOS), a2 = elegir(APELLIDOS);
      const full = `${n} ${a1} ${a2}`;
      if (!usados.has(full)) {
        usados.add(full);
        const correo = `${quitarTildes(n).toLowerCase()}.${quitarTildes(a1).toLowerCase()}${usados.size}@tipti.market`;
        return [full, correo];
      }
    }
  }

  const bolsaAreas = barajar(AREAS.flatMap(([area, cnt]) => Array(cnt).fill(area)));

  let ced = 1710000000;
  for (const [formato, cantidad, niveles] of DIST_FORMATO) {
    for (let i = 0; i < cantidad; i += 1) {
      const [nombre, correo] = nuevoNombre();
      const nivel = elegir(niveles);
      ced += 3 + Math.floor(azar() * 7); // randint(3,9)
      colaboradores.push({
        cedula: String(ced), nombre, correo,
        cargo: elegir(CARGOS[nivel]), area: bolsaAreas.pop(),
        nivel, formato,
        region: elegir(['Sierra', 'Sierra', 'Costa']),
        ciudad: elegir(['Quito', 'Quito', 'Guayaquil', 'Cuenca']),
        fechaIngreso: new Date(Date.UTC(2019, 0, 1) + Math.floor(azar() * 2300) * 86400000),
        rol: null, // colaborador evaluado por defecto: NO es un usuario
      });
    }
  }

  // 16 evaluadores: se eligen de niveles 5-8 primero y se completan con 3-4
  const jefes = colaboradores.filter((c) => c.formato === 'ED-5A6' || c.formato === 'ED-7A8');
  const extra = colaboradores.filter((c) => c.formato === 'ED-3A4' && c.nivel === 'Supervisor' && c.rol === null);
  const evaluadores = [...jefes, ...extra].slice(0, 16);
  for (const e of evaluadores) e.rol = 'evaluador';

  // 2 usuarios de lectura de ejemplo (observador de RRHH/dirección)
  const candidatosLectura = colaboradores.filter((c) => c.rol === null && (c.area === 'Human Resources' || c.area === 'Legal'));
  for (const c of candidatosLectura.slice(0, 2)) c.rol = 'lectura';

  // Asignación de evaluador: por área si existe uno ahí; si no, aleatorio.
  const top = evaluadores.filter((e) => e.formato === 'ED-7A8');
  const topElegible = top.length ? top : evaluadores.slice(0, 2);
  const porArea = {};
  for (const e of evaluadores) (porArea[e.area] = porArea[e.area] || []).push(e);

  for (const c of colaboradores) {
    let jefe;
    if (c.rol === 'evaluador') {
      jefe = c.formato !== 'ED-7A8' ? elegir(topElegible) : topElegible[0];
      if (jefe.correo === c.correo) jefe = evaluadores[0].correo !== c.correo ? evaluadores[0] : evaluadores[1];
    } else {
      const candidatos = porArea[c.area] || evaluadores;
      jefe = elegir(candidatos);
      if (jefe.correo === c.correo) jefe = elegir(evaluadores.filter((e) => e.correo !== c.correo));
    }
    c.jefe = jefe.nombre;
    c.correoEvaluador = jefe.correo;
  }

  return colaboradores;
}

function serieObjetivo(base, trayectoria, n) {
  const serie = [];
  for (let i = 0; i < n; i += 1) {
    let valor;
    if (trayectoria === 'mejora_sostenida') valor = base + i * uniform(0.20, 0.35) + gauss(0, 0.06);
    else if (trayectoria === 'declive') valor = base - i * uniform(0.22, 0.38) + gauss(0, 0.06);
    else if (trayectoria === 'volatil') {
      valor = base + (azar() < 0.5 ? -1 : 1) * uniform(0.45, 0.95) * (i % 2 === 0 ? 1 : -1) + gauss(0, 0.15);
    } else valor = base + gauss(0, 0.10); // estable
    serie.push(Math.round(clamp(valor) * 100) / 100);
  }
  return serie;
}

// Jitter (±6%) de las metas base preservando el orden requerido por el
// sentido; si el jitter invirtiera el orden, se usa la base tal cual.
function generarMetas(base, sentido) {
  const [minima, meta, supera] = base;
  const f = (v) => Math.round(v * uniform(0.94, 1.06) * 100) / 100;
  let m = f(minima), me = f(meta), s = f(supera);
  if (sentido === 'directa' && !(m < me && me < s)) { m = minima; me = meta; s = supera; }
  if (sentido === 'indirecta' && !(m > me && me > s)) { m = minima; me = meta; s = supera; }
  return [m, me, s];
}

// Inverso: dado un puntaje 0..5 deseado, produce un resultado_alcanzado
// verosímil dentro de la banda correspondiente, respetando el sentido.
function resultadoParaPuntaje(puntaje, minima, meta, supera, sentido) {
  const bandas = sentido === 'directa' ? {
    0: [minima * 0.60, minima * 0.97], 1: [minima, minima],
    2: [minima + (meta - minima) * 0.15, minima + (meta - minima) * 0.85],
    3: [meta, meta],
    4: [meta + (supera - meta) * 0.15, meta + (supera - meta) * 0.85],
    5: [supera, supera * 1.15],
  } : {
    0: [minima * 1.03, minima * 1.40], 1: [minima, minima],
    2: [meta + (minima - meta) * 0.15, meta + (minima - meta) * 0.85],
    3: [meta, meta],
    4: [supera + (meta - supera) * 0.15, supera + (meta - supera) * 0.85],
    5: [supera * 0.70, supera],
  };
  const [lo, hi] = bandas[puntaje];
  return Math.round(uniform(Math.min(lo, hi), Math.max(lo, hi)) * 100) / 100;
}

// Mezcla directas/indirectas para las n metas de una evaluación, garantizando
// al menos un objetivo 'directa' (el caso más común).
function elegirObjetivosKpi(n) {
  const nDir = n <= 2 ? 1 : elegir([1, 2]);
  const nInd = n - nDir;
  const elegidos = [
    ...muestra(OBJETIVOS_DIRECTOS, nDir).map((cat) => [cat, 'directa']),
    ...muestra(OBJETIVOS_INDIRECTOS, nInd).map((cat) => [cat, 'indirecta']),
  ];
  return barajar(elegidos);
}

// Las N últimas posiciones (anio, numero_periodo) ya CERRADAS bajo la
// frecuencia vigente, terminando en el período anterior al actual (el
// "actual" aún no habría cerrado en la realidad). Ancho de mes = 12 /
// periodosPorAnio (siempre exacto: 12, 6, 4, 3, 2 o 1 mes).
function periodosHistoricos(n, totalPeriodos, ahora = new Date()) {
  const anchoMes = 12 / totalPeriodos;
  let anio = ahora.getUTCFullYear();
  let numero = Math.floor(ahora.getUTCMonth() / anchoMes) + 1 - 1; // período anterior al actual
  if (numero < 1) { numero = totalPeriodos; anio -= 1; }
  const lista = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    let a = anio, num = numero - i;
    while (num < 1) { num += totalPeriodos; a -= 1; }
    lista.push({ anio: a, numero_periodo: num });
  }
  return lista;
}

// ----------------------------------------------------------------------------
// Paso 1: carga la configuración COMPLETA de Tipti (formatos, matriz,
// catálogo de competencias, intervenciones, 292 colaboradores) — SOLO si
// todavía no existe (idempotente: se detecta por el código 'ED-1A2').
// ----------------------------------------------------------------------------
async function cargarConfiguracionTipti(usuario) {
  const { rows: existe } = await db.query(`SELECT 1 FROM formatos WHERE codigo = 'ED-1A2'`);
  if (existe.length) return { formatos_creados: 0, colaboradores_creados: 0, ya_cargada: true };

  // CE-03 también aquí (HC-02, revisión 2026-10-29-huerfanos-ce03): ninguno
  // de los correos generados puede ocupar uno al que ya apunten evaluados sin
  // dueño, o un evaluador de muestra los heredaría. Se comprueba ANTES de
  // escribir nada: el generador no es transaccional y no debe quedar a medias.
  const colaboradores = generarColaboradoresTipti();
  const { rows: ocupados } = await db.query(
    `SELECT DISTINCT lower(c.correo_evaluador) AS correo FROM colaboradores c
      WHERE lower(c.correo_evaluador) = ANY($1::text[])
        AND NOT EXISTS (SELECT 1 FROM colaboradores ev WHERE lower(ev.correo) = lower(c.correo_evaluador))`,
    [colaboradores.map((c) => c.correo.toLowerCase())]);
  if (ocupados.length) {
    throw new AppError(409, `No se generan los datos de muestra: ${ocupados.length} de sus correos ya figuran ` +
      'como evaluador de colaboradores existentes, sin ser de ninguna cuenta. Reasígnalos primero desde Asignaciones.',
    { correos: ocupados.map((o) => o.correo) });
  }

  for (const [codigo, nombre, niveles, secciones] of FORMATOS_TIPTI) {
    await configRepo.crearFormato({ codigo, nombre, niveles, descripcion: null,
      etiqueta_objetivos: null, etiqueta_competencias: null }, usuario, { esMuestra: true });

    // Expande el patrón compacto q13/q24 a la matriz real (numero_periodo
    // 1-4): períodos 1 y 3 toman (aplica_q13, peso_q13); períodos 2 y 4
    // toman (aplica_q24, peso_q24).
    const matriz = [];
    for (const [seccion, q13, q24, p13, p24] of secciones) {
      for (const [numero_periodo, aplica, peso] of [[1, q13, p13], [3, q13, p13], [2, q24, p24], [4, q24, p24]]) {
        matriz.push({ numero_periodo, seccion, aplica, peso });
      }
    }
    await configRepo.reemplazarPonderaciones(codigo, matriz, usuario);

    const competenciasPayload = COMPETENCIAS.map((c) => ({ competencia: c, items: ITEMS_COMPETENCIA[c] }));
    await configRepo.reemplazarCompetencias(codigo, competenciasPayload, usuario);
  }

  for (const [codigo, nombre, tipo, comps] of INTERVENCIONES) {
    const { rows } = await db.query(
      `INSERT INTO catalogo_intervenciones (codigo, nombre, tipo) VALUES ($1,$2,$3) RETURNING id`,
      [codigo, nombre, tipo]);
    for (const comp of comps) {
      await db.query(`INSERT INTO intervencion_competencias VALUES ($1,$2)`, [rows[0].id, comp]);
    }
  }

  for (const c of colaboradores) {
    await db.query(
      `INSERT INTO colaboradores
         (cedula, nombre_completo, correo, cargo, area, nivel, region, ciudad,
          jefe_reporte, correo_evaluador, formato_codigo, rol, fecha_ingreso, activo_app, es_muestra)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::rol_acceso,$13,TRUE,TRUE)`,
      [c.cedula, c.nombre, c.correo, c.cargo, c.area, c.nivel, c.region, c.ciudad,
       c.jefe, c.correoEvaluador, c.formato, c.rol, c.fechaIngreso]);
  }

  await db.query(
    `INSERT INTO bitacora (usuario, accion, detalle) VALUES ($1,'cargar_configuracion_muestra',$2)`,
    [usuario, JSON.stringify({ tipo: 'datos_de_prueba', formatos: FORMATOS_TIPTI.length, colaboradores: colaboradores.length })]);

  return { formatos_creados: FORMATOS_TIPTI.length, colaboradores_creados: colaboradores.length, ya_cargada: false };
}

// ----------------------------------------------------------------------------
// Paso 2: períodos históricos + evaluaciones de ejemplo (sin cambios de
// fondo respecto a la versión anterior de este servicio).
// ----------------------------------------------------------------------------
async function generarEvaluaciones(usuario) {
  const empresa = await empresaRepo.obtener();
  const frecuencia = empresa?.frecuencia_evaluacion || 'trimestral';
  const totalPeriodos = periodosPorAnio(frecuencia);
  const candidatos = periodosHistoricos(totalPeriodos, totalPeriodos);

  // `cedula_evaluador` se resuelve aquí con un JOIN al propio colaborador que
  // hace de evaluador: evaluaciones identifica al evaluador por cédula, no por
  // correo (ver schema.sql). El INNER JOIN además descarta a quien tenga un
  // correo_evaluador que no corresponde a ningún colaborador real.
  const { rows: colaboradores } = await db.query(
    `SELECT c.cedula, c.nombre_completo, c.correo, c.cargo, c.area, c.nivel,
            c.formato_codigo, c.jefe_reporte, c.correo_evaluador,
            ev.cedula AS cedula_evaluador
       FROM colaboradores c
       JOIN colaboradores ev ON lower(ev.correo) = lower(c.correo_evaluador)
      WHERE c.activo_app AND c.formato_codigo IS NOT NULL AND c.correo_evaluador IS NOT NULL`);
  if (!colaboradores.length) {
    return { periodos_creados: 0, evaluaciones_generadas: 0,
      mensaje: 'No hay colaboradores elegibles (con formato y evaluador asignado): no se generó nada.' };
  }

  const { rows: formatos } = await db.query(`SELECT codigo FROM formatos WHERE activo`);
  const catalogoPorFormato = {};
  for (const f of formatos) catalogoPorFormato[f.codigo] = await configRepo.catalogoCompetencias(f.codigo);

  // Comprobar todos los formatos usados antes de escribir el primer período.
  const formatosUsados = [...new Set(colaboradores.map(c => c.formato_codigo))];
  const validarFormato = (codigo, numero, secciones) => {
    const configuracion = configDesdeSecciones(secciones);
    const pesos = [configuracion.objetivos, configuracion.competencias];
    if (!formatos.some(f => f.codigo === codigo) || pesos.some(peso => !Number.isFinite(peso) || peso < 0 || peso > 100) || pesos.reduce((a,b) => a+b,0) !== 100 ||
        (configuracion.competencias > 0 && !catalogoPorFormato[codigo]?.length)) {
      throw new AppError(422, 'Configuración inválida del formato ' + codigo + ' para el período ' + numero + ': revisa ponderaciones y catálogo de competencias');
    }
    return configuracion;
  };
  for (const numero of new Set(candidatos.map(p => p.numero_periodo))) {
    for (const codigo of formatosUsados) validarFormato(codigo, numero, await configRepo.seccionesVigentes(codigo, numero));
  }

  // Trayectoria y base persisten por colaborador durante toda la corrida,
  // para que la SERIE de N períodos muestre una tendencia real (RF-08:
  // el modelo Random Forest necesita señal, no ruido puro).
  const perfil = {};
  const series = {};
  for (const c of colaboradores) {
    perfil[c.cedula] = { trayectoria: elegir(TRAYECTORIAS), base: clamp(gauss(3.6, 0.45), 1.8, 4.6) };
    series[c.cedula] = serieObjetivo(perfil[c.cedula].base, perfil[c.cedula].trayectoria, candidatos.length);
  }

  let periodosCreados = 0;
  let evaluacionesGeneradas = 0;

  for (let idx = 0; idx < candidatos.length; idx += 1) {
    const { anio, numero_periodo } = candidatos[idx];

    // Idempotencia + no pisar datos reales: si YA existe un período en esa
    // posición (real o de una corrida previa), se omite por completo.
    const { rows: yaExiste } = await db.query(
      `SELECT 1 FROM config_periodo WHERE anio = $1 AND numero_periodo = $2`, [anio, numero_periodo]);
    if (yaExiste.length) continue;

    await db.tx(async (client) => {
      const configPorFormato = {};
      for (const f of formatos.filter(f => formatosUsados.includes(f.codigo))) {
        const secciones = await configRepo.seccionesVigentes(f.codigo, numero_periodo, client);
        configPorFormato[f.codigo] = validarFormato(f.codigo, numero_periodo, secciones);
      }


      const anchoMes = 12 / totalPeriodos;
      const fIni = new Date(Date.UTC(anio, (numero_periodo - 1) * anchoMes, 1));
      const fFin = new Date(fIni);
      fFin.setUTCDate(fFin.getUTCDate() + anchoMes * 30 - 5);

      const { rows: pRows } = await client.query(
        `INSERT INTO config_periodo
           (anio, numero_periodo, frecuencia, periodos_por_anio, fecha_inicio, fecha_fin,
            estado, fase, mensaje_lanzamiento, mensaje_recordatorio, cerrado_en, es_muestra)
         VALUES ($1,$2,$3,$4,$5,$6,'cerrado','evaluacion',
                 'Período de muestra generado para demostración.',
                 'Período de muestra generado para demostración.', now(), TRUE)
         RETURNING id`,
        [anio, numero_periodo, frecuencia, totalPeriodos, fIni, fFin]);
      const periodoId = pRows[0].id;
      periodosCreados += 1;

      for (const c of colaboradores) {
        const cfg = configPorFormato[c.formato_codigo];
        if (!cfg) continue; // formato sin matriz configurada para este período
        const pObj = cfg.objetivos, pComp = cfg.competencias;
        const target = series[c.cedula][idx];
        const objTarget = clamp(target + gauss(0, 0.18));

        const nObj = elegir([2, 2, 3]);
        const pesoBase = Math.floor(10000 / nObj);
        const objetivosKpi = [];
        for (const [cat, sentido] of elegirObjetivosKpi(nObj)) {
          const pond = (objetivosKpi.length === nObj - 1 ? 10000 - pesoBase * (nObj - 1) : pesoBase) / 100;
          const [nombre, palanca, unidad, base] = cat;
          const [minima, meta, supera] = generarMetas(base, sentido);
          const puntDeseado = Math.round(clamp(Math.round(objTarget + gauss(0, 0.6)), 0, 5));
          const resultado = resultadoParaPuntaje(puntDeseado, minima, meta, supera, sentido);
          // Motor REAL (motor.service.js), no una copia — mismos puntajes
          // que calcularía el backend para estos mismos datos.
          const puntaje = motor.puntajeDesdeResultado({
            resultado_alcanzado: resultado, cumplimiento_minimo: minima,
            cumplimiento_meta: meta, cumplimiento_supera: supera, sentido });
          const puntajePonderado = validacion.decimal((puntaje * pond) / 100, 4);
          objetivosKpi.push({
            objetivo: nombre, palanca, unidad, sentido,
            cumplimiento_minimo: minima, cumplimiento_meta: meta, cumplimiento_supera: supera,
            peso_objetivo: pond, resultado_alcanzado: resultado, puntaje, puntaje_ponderado: puntajePonderado,
          });
        }
        const sObj = motor.round2(objetivosKpi.reduce((a, o) => a + o.puntaje_ponderado, 0));

        let sComp = null;
        let itemsPorCompetencia = null;
        const catalogo = catalogoPorFormato[c.formato_codigo] || [];
        if (pComp > 0 && catalogo.length) {
          const sCompTarget = clamp(target + gauss(0, 0.22));
          const porCompetencia = Object.create(null);
          for (const item of catalogo) (porCompetencia[item.competencia] = porCompetencia[item.competencia] || []).push(item);
          itemsPorCompetencia = Object.create(null);
          const medias = [];
          for (const [competencia, items] of Object.entries(porCompetencia)) {
            const puntajes = items.map(() => clamp(Math.round((sCompTarget + gauss(0, 0.5)) * 2) / 2));
            itemsPorCompetencia[competencia] = items.map((it, i) => ({ ...it, puntaje: puntajes[i] }));
            medias.push(puntajes.reduce((a, b) => a + b, 0) / puntajes.length);
          }
          sComp = motor.round2(medias.reduce((a, b) => a + b, 0) / medias.length);
        }

        const calculados = motor.calcular({ usa_objetivos: pObj > 0, usa_competencias: pComp > 0, peso_objetivos: pObj, peso_competencias: pComp }, { objetivos: objetivosKpi, competencias: Object.values(itemsPorCompetencia || {}).flat() });
        const final = calculados.puntaje_final;
        const fCierre = new Date(fIni);
        fCierre.setUTCDate(fCierre.getUTCDate() + Math.floor(uniform(20, 75)));

        const { rows: evRows } = await client.query(
          `INSERT INTO evaluaciones
             (periodo_id, anio, numero_periodo, cedula, nombre_colaborador, correo_colaborador,
              cargo, area, nivel, formato_codigo,
              jefe_original, correo_evaluador_original, cedula_evaluador_original,
              jefe_actual, correo_evaluador_actual, cedula_evaluador_actual,
              usa_objetivos, usa_competencias, peso_objetivos, peso_competencias,
              estado, fecha_ultima_edicion, editada_por, fecha_lista, marcada_lista_por,
              puntaje_objetivos, puntaje_competencias, puntaje_final, es_muestra,
              -- H8: el período de muestra nace CERRADO sin pasar por
              -- periodos.service::cerrar, así que el sello de cierre hay que
              -- ponerlo aquí. Sin esto, las evaluaciones históricas de muestra
              -- se podrían reescribir sin quedar marcadas, y el generador ya no
              -- reconstruiría un estado equivalente al que produce el uso real.
              cerrada_en, puntaje_al_cierre)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$24,$13,$14,$24,$15,$16,$17,$18,
                   'en_progreso',$19,$20,$19,$20,$21,$22,$23,TRUE,$19,$23)
           ON CONFLICT (anio, numero_periodo, cedula) DO NOTHING
           RETURNING id`,
          [periodoId, anio, numero_periodo, c.cedula, c.nombre_completo, c.correo,
           c.cargo, c.area, c.nivel, c.formato_codigo,
           c.jefe_reporte, c.correo_evaluador, c.jefe_reporte, c.correo_evaluador,
           pObj > 0, pComp > 0, pObj, pComp,
           fCierre, c.correo_evaluador, sObj, sComp, final, c.cedula_evaluador]);
        if (!evRows.length) continue;
        const evId = evRows[0].id;
        evaluacionesGeneradas += 1;

        let orden = 0;
        for (const o of objetivosKpi) {
          orden += 1;
          await client.query(
            `INSERT INTO detalle_objetivos
               (evaluacion_id, orden, objetivo, palanca, cumplimiento_minimo, cumplimiento_meta,
                cumplimiento_supera, unidad, sentido, peso_objetivo, resultado_alcanzado,
                puntaje, puntaje_ponderado)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [evId, orden, o.objetivo, o.palanca, o.cumplimiento_minimo, o.cumplimiento_meta,
             o.cumplimiento_supera, o.unidad, o.sentido, o.peso_objetivo, o.resultado_alcanzado,
             o.puntaje, o.puntaje_ponderado]);
        }
        if (itemsPorCompetencia) {
          for (const [competencia, items] of Object.entries(itemsPorCompetencia)) {
            for (const it of items) {
              await client.query(
                `INSERT INTO detalle_competencias (evaluacion_id, competencia, orden_item, descripcion, puntaje)
                 VALUES ($1,$2,$3,$4,$5)`,
                [evId, competencia, it.orden_item, it.descripcion, it.puntaje]);
            }
          }
        }
        // Nace en_progreso y pasa a lista DESPUÉS de sus detalles: con los objetivos
        // confirmados, la base rechaza insertarlos (trg_detalle_objetivos_bloqueo),
        // y una evaluación lista con objetivos no puede estar sin confirmar.
        await client.query(
          `UPDATE evaluaciones
              SET estado = 'lista',
                  objetivos_confirmados_en = CASE WHEN usa_objetivos THEN $2::timestamptz END,
                  objetivos_confirmados_por = CASE WHEN usa_objetivos THEN $3::varchar END
            WHERE id = $1`, [evId, fCierre, c.correo_evaluador]);
      }

      await client.query(
        `INSERT INTO bitacora (usuario, accion, detalle)
         VALUES ($1,'generar_datos_muestra',$2)`,
        [usuario, JSON.stringify({ tipo: 'datos_de_prueba', anio, numero_periodo, frecuencia })]);
    });
  }

  return {
    periodos_creados: periodosCreados,
    evaluaciones_generadas: evaluacionesGeneradas,
  };
}

module.exports = {
  // Catálogos de Tipti, compartidos con el seed de demo
  // (scripts/seed-demo.js): una sola fuente para formatos, competencias,
  // intervenciones y KPIs de ejemplo.
  catalogos: { FORMATOS_TIPTI, COMPETENCIAS, ITEMS_COMPETENCIA, INTERVENCIONES,
               OBJETIVOS_DIRECTOS, OBJETIVOS_INDIRECTOS },

  generar: async (usuario) => {
    reiniciarAzar();
    const carga = await cargarConfiguracionTipti(usuario);
    const evals = await generarEvaluaciones(usuario);

    const partes = [];
    if (carga.formatos_creados) {
      partes.push(`configuración de Tipti cargada (${carga.formatos_creados} formatos, ` +
        `${carga.colaboradores_creados} colaboradores)`);
    }
    partes.push(evals.periodos_creados
      ? `${evals.periodos_creados} período(s) de muestra y ${evals.evaluaciones_generadas} evaluaciones de ejemplo`
      : 'sin períodos nuevos (ya existían para todas las fechas candidatas)');

    return {
      ...carga,
      ...evals,
      mensaje: `Datos de muestra: ${partes.join('; ')}.`,
    };
  },
};
