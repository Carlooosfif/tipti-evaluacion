// ============================================================================
// M-15 — notificaciones por correo con outbox transaccional.
//
// Lo que estos tests fijan:
//   1. PRODUCTOR: activar un período, marcar una evaluación lista y pedir un
//      recordatorio ENCOLAN dentro de su propia transacción — si se revierte,
//      no queda notificación; si falla encolar, se revierte la operación.
//      H3: encolan la CÉDULA del destinatario y el contexto del aviso, con la
//      plantilla minimizada (sin puntajes ni correos de terceros).
//   2. CONSUMIDOR: pendiente -> enviando (reclamo con plazo) -> enviado |
//      simulado | pendiente con espera | fallido | cancelado. El envío SMTP
//      ocurre FUERA de toda transacción, al correo VIGENTE del destinatario, y
//      solo si la cuenta sigue activa, autorizada y el aviso sigue aplicando.
//   3. El modo consola nunca se registra como 'correo_enviado'.
//   4. Cada transacción del consumidor lleva su statement_timeout.
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/config/dbOutbox');
jest.mock('../src/repositories/config.repo');
jest.mock('../src/repositories/empresa.repo');
jest.mock('../src/repositories/colaboradores.repo', () => ({ SUJETO_EVALUACION: 'TRUE', condicionEvaluadorValido: () => 'TRUE',
  bloquearSujetos: (c) => c.query('SELECT pg_advisory_xact_lock(173026, 1)') }));
jest.mock('../src/services/correo.service');
// «Hoy» dentro de la ventana de activación de 2026-Q3 (hasta el 31/07/2026).
jest.mock('../src/config/zona', () => ({ ZONA_HORARIA: 'America/Guayaquil', hoy: () => '2026-07-15' }));

const db = require('../src/config/db');
const dbOutbox = require('../src/config/dbOutbox');
const correo = require('../src/services/correo.service');
const outboxRepo = require('../src/repositories/outbox.repo');
const consumidor = require('../src/services/outbox.consumidor');
const periodos = require('../src/services/periodos.service');
const evaluaciones = require('../src/services/evaluaciones.service');
const notificaciones = require('../src/controllers/notificaciones.controller');
const { ROLES, rolesCon } = require('../src/config/permisos');
const { PERMISO_POR_TIPO, motivoCancelacion } = require('../src/utils/notificaciones.util');

// ----------------------------------------------------------------------------
// Transacción falsa con semántica real de commit/rollback: lo ejecutado dentro
// de fn(client) solo pasa a `confirmado` si fn termina sin lanzar. Un fallo
// descarta TODO lo de esa transacción, como hace PostgreSQL.
// `responder(sql, params)` simula la respuesta de cada consulta.
function baseTransaccional(responder) {
  const confirmado = [];
  db.query = jest.fn(async () => { throw new Error('fuera de transacción: no permitido aquí'); });
  db.tx = jest.fn(async (fn) => {
    const pendiente = [];
    const client = {
      query: jest.fn(async (sql, params) => {
        pendiente.push({ sql, params });
        return responder(sql, params);
      }),
    };
    const r = await fn(client);   // si lanza: `pendiente` se descarta (ROLLBACK)
    confirmado.push(...pendiente); // COMMIT
    return r;
  });
  return confirmado;
}
// Orden del INSERT de outbox.repo::encolar: clave, tipo, cédula, contexto,
// para, asunto, cuerpo, max_intentos.
const insertsOutbox = (sentencias) => sentencias.filter((s) => /INSERT INTO notificaciones_outbox/.test(s.sql));
const encoladas = (sentencias) => insertsOutbox(sentencias).map((s) => ({
  clave: s.params[0], tipo: s.params[1], cedula: s.params[2], contexto: JSON.parse(s.params[3]),
  para: s.params[4], asunto: s.params[5] }));
const cuerpos = (sentencias) => insertsOutbox(sentencias).map((s) => s.params[6]);
const URL_SISTEMA = 'http://localhost:8080';
const PIE = `\n\nEntra al sistema para ver el detalle: ${URL_SISTEMA}`;

// --- respuestas por patrón -------------------------------------------------
const PERIODO = { id: 7, anio: 2026, numero_periodo: 3, frecuencia: 'trimestral', periodos_por_anio: 4,
                  estado: 'pendiente', mensaje_lanzamiento: 'Arranca el ciclo Q3.',
                  mensaje_recordatorio: null };

function respuestasActivar({ fallarEn } = {}) {
  return (sql) => {
    if (fallarEn && fallarEn.test(sql)) throw new Error('fallo simulado de la base');
    if (/FROM config_periodo WHERE id/.test(sql)) return { rows: [PERIODO] };
    if (/FROM formatos WHERE activo/.test(sql)) return { rows: [{ codigo: 'F1' }] };
    if (/INSERT INTO evaluaciones/.test(sql)) return { rowCount: 4, rows: [{ id: 41 }, { id: 42 }, { id: 43 }, { id: 44 }] };
    if (/GROUP BY c\.cedula, c\.correo ORDER BY c\.cedula/.test(sql)) {
      return { rows: [{ cedula: 'E1', correo: 'eva1@x', asignadas: 3, con_objetivos: 2, primera: 41 },
                      { cedula: 'E2', correo: 'eva2@x', asignadas: 1, con_objetivos: 1, primera: 44 }] };
    }
    if (/INSERT INTO notificaciones_outbox/.test(sql)) return { rows: [], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  };
}

// ============================================================================
describe('productor — activar período', () => {
  beforeEach(() => { require('../src/repositories/config.repo').seccionesVigentes.mockResolvedValue([]); });

  test('encola un lanzamiento por evaluador, en la MISMA transacción, con cédula y período', async () => {
    const confirmado = baseTransaccional(respuestasActivar());
    const r = await periodos.activar(7, 'admin@x');

    expect(encoladas(confirmado)).toEqual([
      { clave: 'lanzamiento:7:E1', tipo: 'lanzamiento', cedula: 'E1', contexto: { periodo_id: 7 },
        para: 'eva1@x', asunto: 'Definición de objetivos del período 2026-Q3' },
      { clave: 'lanzamiento:7:E2', tipo: 'lanzamiento', cedula: 'E2', contexto: { periodo_id: 7 },
        para: 'eva2@x', asunto: 'Definición de objetivos del período 2026-Q3' },
    ]);
    expect(cuerpos(confirmado)[0])
      .toBe(`Arranca el ciclo Q3.\n\nTienes 3 evaluación(es) nueva(s) asignada(s) en este período, 2 con objetivos por definir y confirmar.${PIE}`);
    expect(r.notificaciones_encoladas).toBe(2);
    // H3: solo cuentas con el permiso que el consumidor revalidará al enviar.
    const q = confirmado.find((s) => /GROUP BY c\.cedula, c\.correo ORDER BY c\.cedula/.test(s.sql));
    // Solo quien recibió evaluaciones EN ESTA llamada.
    expect(q.params).toEqual([[41, 42, 43, 44], rolesCon(PERMISO_POR_TIPO.lanzamiento)]);
    // Nada por fuera de la transacción (db.query lanzaría).
    expect(db.query).not.toHaveBeenCalled();
    // Ya no existe el evento "notificar_lanzamiento" que no notificaba nada.
    expect(confirmado.map((s) => s.sql).join('\n')).not.toMatch(/notificar_lanzamiento/);
  });

  test('reactivar con incorporados tardíos avisa a su evaluador, con una clave nueva', async () => {
    const respuestas = respuestasActivar();
    const confirmado = baseTransaccional((sql) => {
      if (/FROM config_periodo WHERE id/.test(sql)) return { rows: [{ ...PERIODO, estado: 'activo', fase: 'evaluacion' }] };
      if (/INSERT INTO evaluaciones/.test(sql)) return { rowCount: 1, rows: [{ id: 44 }] };
      return respuestas(sql);
    });
    await periodos.activar(7, 'admin@x');
    expect(encoladas(confirmado).map((e) => e.clave)).toEqual(['lanzamiento:7:E1:41', 'lanzamiento:7:E2:44']);
    // Y no toca la fase: COALESCE conserva 'evaluacion'.
    expect(confirmado.find((s) => /SET estado='activo'/.test(s.sql)).sql).toMatch(/fase=COALESCE\(fase, 'definicion_objetivos'\)/);
  });

  test('reactivar sin evaluaciones nuevas no avisa a nadie', async () => {
    const respuestas = respuestasActivar();
    const confirmado = baseTransaccional((sql) => {
      if (/FROM config_periodo WHERE id/.test(sql)) return { rows: [{ ...PERIODO, estado: 'activo', fase: 'evaluacion' }] };
      if (/INSERT INTO evaluaciones/.test(sql)) return { rowCount: 0, rows: [] };
      return respuestas(sql);
    });
    const r = await periodos.activar(7, 'admin@x');
    expect(encoladas(confirmado)).toEqual([]);
    expect(r.notificaciones_encoladas).toBe(0);
  });

  test('la clave hace idempotente la reactivación (ON CONFLICT DO NOTHING)', async () => {
    const confirmado = baseTransaccional((sql) => {
      if (/INSERT INTO notificaciones_outbox/.test(sql)) return { rows: [], rowCount: 0 }; // ya existían
      return respuestasActivar()(sql);
    });
    const r = await periodos.activar(7, 'admin@x');
    const insert = confirmado.find((s) => /INSERT INTO notificaciones_outbox/.test(s.sql));
    expect(insert.sql).toMatch(/ON CONFLICT \(clave_idempotencia\) DO NOTHING/);
    expect(r.notificaciones_encoladas).toBe(0);
  });

  test('ROLLBACK: si la activación falla DESPUÉS de encolar, no queda ninguna notificación', async () => {
    const confirmado = baseTransaccional(respuestasActivar({ fallarEn: /'activar_periodo'/ }));
    await expect(periodos.activar(7, 'admin@x')).rejects.toThrow('fallo simulado');
    expect(encoladas(confirmado)).toEqual([]);
    expect(confirmado).toEqual([]);
  });

  test('ROLLBACK: si falla ENCOLAR, la activación tampoco se confirma', async () => {
    const confirmado = baseTransaccional(respuestasActivar({ fallarEn: /INSERT INTO notificaciones_outbox/ }));
    await expect(periodos.activar(7, 'admin@x')).rejects.toThrow('fallo simulado');
    expect(confirmado.some((s) => /SET estado='activo'/.test(s.sql))).toBe(false);
  });
});

// ============================================================================
describe('productor — marcar evaluación lista', () => {
  const EV = { id: 10, periodo_id: 7, anio: 2026, numero_periodo: 3, estado: 'en_progreso',
               cedula_evaluador_actual: 'E1', nombre_colaborador: 'Ana Pérez',
               usa_objetivos: true, usa_competencias: false,
               peso_objetivos: 100, peso_competencias: 0, cerrada_en: null,
               objetivos_confirmados_en: '2026-07-05T00:00:00Z' };
  const EVALUADOR = { rol: 'evaluador', correo: 'eva1@x', cedula: 'E1' };

  const respuestas = ({ fallarEn } = {}) => (sql) => {
    if (fallarEn && fallarEn.test(sql)) throw new Error('fallo simulado de la base');
    if (/SELECT periodo_id FROM evaluaciones/.test(sql)) return { rows: [{ periodo_id: 7 }] };
    if (/SELECT estado, fase FROM config_periodo/.test(sql)) return { rows: [{ estado: 'activo', fase: 'evaluacion' }] };
    if (/SELECT \* FROM evaluaciones WHERE id/.test(sql)) return { rows: [EV] };
    if (/FROM detalle_objetivos/.test(sql)) {
      return { rows: [{ orden: 1, objetivo: 'Objetivo válido', cumplimiento_minimo: '1', cumplimiento_meta: '2', cumplimiento_supera: '3', resultado_alcanzado: '3', sentido: 'directa', peso_objetivo: '100', puntaje: '5.0', puntaje_ponderado: '5.00' }] };
    }
    if (/FROM detalle_competencias/.test(sql)) return { rows: [] };
    if (/RETURNING fecha_lista/.test(sql)) return { rows: [{ fecha_lista: '2026-10-12T15:00:00.000Z' }] };
    if (/FROM colaboradores\s+WHERE activo_app AND rol/.test(sql)) {
      return { rows: [{ cedula: 'A1', correo: 'rrhh1@x' }, { cedula: 'A2', correo: 'rrhh2@x' }] };
    }
    if (/FROM config_periodo WHERE id/.test(sql)) {
      return { rows: [{ anio: 2026, numero_periodo: 3, frecuencia: 'trimestral' }] };
    }
    if (/INSERT INTO notificaciones_outbox/.test(sql)) return { rows: [], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  };

  test('encola un aviso por cada cuenta que puede reabrir, con clave por fecha_lista', async () => {
    const confirmado = baseTransaccional(respuestas());
    await evaluaciones.marcarLista(10, EVALUADOR);

    expect(encoladas(confirmado)).toEqual([
      { clave: 'lista:10:A1:2026-10-12T15:00:00.000Z', tipo: 'evaluacion_lista', cedula: 'A1',
        contexto: { evaluacion_id: 10 }, para: 'rrhh1@x', asunto: 'Evaluación lista: Ana Pérez (2026-Q3)' },
      { clave: 'lista:10:A2:2026-10-12T15:00:00.000Z', tipo: 'evaluacion_lista', cedula: 'A2',
        contexto: { evaluacion_id: 10 }, para: 'rrhh2@x', asunto: 'Evaluación lista: Ana Pérez (2026-Q3)' },
    ]);
    // Destinatarios por RBAC (rolesCon), no por un nombre de rol cableado,
    // y sin avisar a quien la marcó — por CÉDULA, que es la identidad.
    const dest = confirmado.find((s) => /FROM colaboradores\s+WHERE activo_app AND rol/.test(s.sql));
    expect(dest.params).toEqual([rolesCon(PERMISO_POR_TIPO.evaluacion_lista), 'E1']);
  });

  test('H3 — el aviso ya no lleva el puntaje ni el correo del autor: nombre y enlace', async () => {
    const confirmado = baseTransaccional(respuestas());
    await evaluaciones.marcarLista(10, EVALUADOR);
    const [cuerpo] = cuerpos(confirmado);
    expect(cuerpo).toBe(`La evaluación de Ana Pérez (2026-Q3) fue marcada como revisada y lista.${PIE}`);
    expect(cuerpo).not.toMatch(/[Pp]untaje|5\.0|eva1@x/);
  });

  test('ROLLBACK: si falla la bitácora de marcar_lista, no queda aviso ni estado lista', async () => {
    const confirmado = baseTransaccional(respuestas({ fallarEn: /'marcar_lista'/ }));
    await expect(evaluaciones.marcarLista(10, EVALUADOR)).rejects.toThrow('fallo simulado');
    expect(encoladas(confirmado)).toEqual([]);
    expect(confirmado.some((s) => /SET estado='lista'/.test(s.sql))).toBe(false);
  });
});

// ============================================================================
describe('productor — recordatorios pasan por la outbox', () => {
  const respuestas = ({ fallarEn } = {}) => (sql) => {
    if (fallarEn && fallarEn.test(sql)) throw new Error('fallo simulado de la base');
    if (/FROM config_periodo WHERE id/.test(sql)) return { rows: [{ ...PERIODO, estado: 'activo', fase: 'evaluacion' }] };
    if (/e\.estado IN \('en_progreso','reabierta'\)/.test(sql)) {
      return { rows: [{ cedula: 'E1', correo: 'eva1@x', pendientes: '4' },
                      { cedula: 'E2', correo: 'eva2@x', pendientes: '1' }] };
    }
    return { rows: [], rowCount: 1 };
  };
  const llamar = async () => {
    const res = { json: jest.fn() };
    const next = jest.fn();
    await notificaciones.recordatorio({ params: { id: '7' } }, res, next);
    return { res, next };
  };

  test('encola (no envía) un recordatorio por evaluador, con un lote por petición', async () => {
    const confirmado = baseTransaccional(respuestas());
    const { res } = await llamar();

    expect(correo.enviar).not.toHaveBeenCalled();
    const e = encoladas(confirmado);
    expect(e.map((x) => x.tipo)).toEqual(['recordatorio', 'recordatorio']);
    expect(e[0].asunto).toBe('Recordatorio: 4 evaluaciones pendientes (2026-Q3)');
    expect(e.map((x) => [x.cedula, x.contexto])).toEqual([['E1', { periodo_id: 7 }], ['E2', { periodo_id: 7 }]]);
    expect(cuerpos(confirmado)[0]).toBe(`Tienes evaluaciones pendientes por completar.${PIE}`);
    const [lote1] = e.map((x) => x.clave.split(':')[3]);
    expect(e[0].clave).toBe(`recordatorio:7:E1:${lote1}`);
    expect(e[1].clave).toBe(`recordatorio:7:E2:${lote1}`); // mismo lote en la petición
    expect(res.json).toHaveBeenCalledWith({ evaluadores_notificados: 2, total_pendientes: 5 });
    const q = confirmado.find((s) => /e\.estado IN \('en_progreso','reabierta'\)/.test(s.sql));
    expect(q.params.slice(0, 3)).toEqual([7, rolesCon(PERMISO_POR_TIPO.recordatorio), false]);

    // Una segunda petición es un recordatorio NUEVO: otro lote, otras claves.
    const confirmado2 = baseTransaccional(respuestas());
    await llamar();
    expect(encoladas(confirmado2)[0].clave).not.toBe(e[0].clave);
  });

  test('todos o ninguno: si falla el segundo, no queda ni el primero', async () => {
    let n = 0;
    const confirmado = baseTransaccional((sql, params) => {
      if (/INSERT INTO notificaciones_outbox/.test(sql) && ++n === 2) throw new Error('fallo simulado');
      return respuestas()(sql, params);
    });
    const { next } = await llamar();
    expect(next).toHaveBeenCalledWith(expect.any(Error));
    expect(encoladas(confirmado)).toEqual([]);
  });
});

describe('outbox.encolar exige la transacción del llamador', () => {
  test('sin client lanza: no se puede encolar fuera de una operación de negocio', async () => {
    await expect(outboxRepo.encolar(undefined, { clave: 'x', tipo: 'recordatorio' }))
      .rejects.toThrow(/client de la transacción/);
  });
  test('rechaza un tipo desconocido', async () => {
    await expect(outboxRepo.encolar({ query: jest.fn() }, { clave: 'x', tipo: 'spam' }))
      .rejects.toThrow(/Tipo de notificación desconocido/);
  });
  test('H3 — sin la cédula del destinatario no se encola (el correo solo es contacto)', async () => {
    const client = { query: jest.fn() };
    await expect(outboxRepo.encolar(client, { clave: 'x', tipo: 'recordatorio', para: 'a@x' }))
      .rejects.toThrow(/cédula del destinatario/);
    expect(client.query).not.toHaveBeenCalled();
  });
});

// ============================================================================
// H3 — la decisión de enviar o cancelar, PURA, derivada de config/permisos.js.
// ============================================================================
describe('H3 — motivoCancelacion', () => {
  const activa = (rol) => ({ cedula: 'C1', correo: 'c@x', rol, activo_app: true });

  test.each(Object.keys(PERMISO_POR_TIPO))('%s: puede recibirlo exactamente quien tiene su permiso', (tipo) => {
    const permitidos = rolesCon(PERMISO_POR_TIPO[tipo]);
    for (const rol of [...ROLES, null]) {
      const motivo = motivoCancelacion({ tipo, cuenta: activa(rol), avisoVigente: true });
      expect([rol, motivo]).toEqual([rol, permitidos.includes(rol) ? null : 'sin_permiso']);
    }
  });

  test.each([
    [{ cuenta: null }, 'cuenta_inexistente'],
    [{ cuenta: { ...activa('administrador'), activo_app: false } }, 'cuenta_inactiva'],
  ])('%j -> %s', (caso, motivo) => {
    expect(motivoCancelacion({ tipo: 'evaluacion_lista', avisoVigente: true, ...caso })).toBe(motivo);
  });

  test.each([
    ['evaluacion_lista', 'administrador', 'ya_no_lista'],
    ['lanzamiento', 'evaluador', 'sin_asignaciones'],
    ['recordatorio', 'evaluador', 'sin_pendientes'],
    ['inicio_evaluacion', 'evaluador', 'sin_asignaciones'],
    ['objetivos_desbloqueados', 'evaluador', 'sin_pendientes'],
    ['reapertura_evaluacion', 'evaluador', 'plazo_cambiado'],
    ['plazo_por_vencer', 'evaluador', 'plazo_cambiado'],
  ])('%s que ya no aplica -> %s', (tipo, rol, motivo) => {
    expect(motivoCancelacion({ tipo, cuenta: activa(rol), avisoVigente: false })).toBe(motivo);
  });
});

// ============================================================================
// CONSUMIDOR. La base se emula en memoria con la misma semántica de las
// sentencias de outbox.repo.js (se reconocen por patrón), con un reloj
// controlable para probar esperas y plazos de reclamo.
// ============================================================================
function almacen(filasIniciales, { cuentas, avisoVigente = true } = {}) {
  const s = { reloj: Date.parse('2026-10-12T10:00:00Z'), enTx: false, token: 0, avisoVigente,
              bitacora: [], transacciones: [],
              cuentas: cuentas || {},
              filas: filasIniciales.map((f, i) => ({
                id: i + 1, estado: 'pendiente', intentos: 0, max_intentos: 5,
                proximo_intento: Date.parse('2026-10-12T10:00:00Z'), reclamado_hasta: null,
                reclamo: null, ultimo_error: null, enviado_en: null, motivo_cancelacion: null,
                tipo: 'recordatorio', cedula_destinatario: `C${i + 1}`, contexto: { periodo_id: 7 },
                para: `p${i + 1}@x`, asunto: 'A', cuerpo: 'C',
                clave_idempotencia: `clave-${i + 1}`, ...f })) };
  // Por defecto, cada destinatario es un evaluador activo cuyo correo vigente
  // es el mismo que se encoló.
  for (const f of s.filas) {
    if (!(f.cedula_destinatario in s.cuentas)) {
      s.cuentas[f.cedula_destinatario] = { cedula: f.cedula_destinatario, correo: f.para,
                                           rol: 'evaluador', activo_app: true };
    }
  }
  const buscar = (id) => s.filas.find((f) => f.id === id);
  const query = async (sql, params = []) => {
    s.transacciones[s.transacciones.length - 1]?.push(sql.trim().split(/\s+/)[0]);
    if (/INSERT INTO bitacora/.test(sql) && !/WITH agotadas/.test(sql)) {
      s.bitacora.push({ accion: params[0], detalle: JSON.parse(params[1]) });
      return { rows: [], rowCount: 1 };
    }
    if (/SET estado = 'enviando'/.test(sql)) {               // reclamar
      const f = s.filas
        .filter((x) => x.intentos < x.max_intentos
          && ((x.estado === 'pendiente' && x.proximo_intento <= s.reloj)
            || (x.estado === 'enviando' && x.reclamado_hasta < s.reloj)))
        .sort((a, b) => a.id - b.id)[0];
      if (!f) return { rows: [] };
      Object.assign(f, { estado: 'enviando', intentos: f.intentos + 1,
                         reclamado_hasta: s.reloj + params[0] * 1000, reclamo: `tok-${++s.token}` });
      return { rows: [{ ...f }] };
    }
    if (/FROM colaboradores WHERE cedula = \$1/.test(sql)) {  // destinatario: la cuenta HOY
      const c = s.cuentas[params[0]];
      return { rows: c ? [{ ...c }] : [] };
    }
    if (/AS vigente/.test(sql)) return { rows: [{ vigente: s.avisoVigente }] };
    if (/SET estado = 'fallido', reclamado_hasta = NULL/.test(sql)) { // recuperarAgotados
      const rows = s.filas.filter((x) => x.estado === 'enviando' && x.reclamado_hasta < s.reloj
                                       && x.intentos >= x.max_intentos);
      // Una sola sentencia: cierra y audita a la vez (CTE), devuelve el conteo.
      for (const f of rows) {
        Object.assign(f, { estado: 'fallido', reclamado_hasta: null, reclamo: null,
                           ultimo_error: 'plazo de reclamo vencido sin resultado' });
        s.bitacora.push({ accion: 'correo_fallido', detalle: { clave: f.clave_idempotencia, tipo: f.tipo,
          cedula: f.cedula_destinatario, intentos: f.intentos, error: f.ultimo_error } });
      }
      return { rows: [{ n: rows.length }] };
    }
    if (/SET estado = 'cancelado'/.test(sql)) {               // cancelar
      const [id, tok, motivo] = params;
      const f = buscar(id);
      if (!f || f.reclamo !== tok || f.estado !== 'enviando') return { rows: [] };
      Object.assign(f, { estado: 'cancelado', motivo_cancelacion: motivo, reclamado_hasta: null, reclamo: null });
      return { rows: [{ ...f }] };
    }
    if (/SET estado = \$3, enviado_en/.test(sql)) {          // registrarExito
      const [id, tok, estado, para] = params;
      const f = buscar(id);
      if (!f || f.reclamo !== tok || f.estado !== 'enviando') return { rows: [] };
      Object.assign(f, { estado, para, enviado_en: s.reloj, reclamado_hasta: null, reclamo: null, ultimo_error: null });
      return { rows: [{ ...f }] };
    }
    if (/SET estado = \$3::varchar, ultimo_error/.test(sql)) { // registrarError
      const [id, tok, estado, error, espera] = params;
      const f = buscar(id);
      if (!f || f.reclamo !== tok || f.estado !== 'enviando') return { rows: [] };
      Object.assign(f, { estado, ultimo_error: error, reclamado_hasta: null, reclamo: null,
                         proximo_intento: estado === 'pendiente' ? s.reloj + espera * 1000 : f.proximo_intento });
      return { rows: [{ ...f }] };
    }
    throw new Error(`SQL no esperado en el consumidor: ${sql}`);
  };
  // El consumidor solo usa el pool de la outbox (config/dbOutbox.js), nunca
  // el de las peticiones: si tocara config/db.js, estas dos lanzarían.
  db.query = jest.fn(async () => { throw new Error('el consumidor no usa el pool de las peticiones'); });
  db.tx = jest.fn(async () => { throw new Error('el consumidor no usa el pool de las peticiones'); });
  dbOutbox.tx = jest.fn(async (fn) => {
    s.enTx = true;
    s.transacciones.push([]);
    try { return await fn({ query }); } finally { s.enTx = false; }
  });
  return s;
}
const accionesDe = (s) => s.bitacora.map((b) => b.accion);

describe('consumidor — ciclo de estados', () => {
  beforeEach(() => {
    correo.enviar.mockReset();
    // Sin SMTP_DESTINATARIOS_PERMITIDOS (producción o Mailpit): todo permitido.
    correo.permitido.mockReset().mockReturnValue(true);
  });

  test('destinatario fuera de SMTP_DESTINATARIOS_PERMITIDOS -> cancelado, sin enviar ni reintentar', async () => {
    const s = almacen([{}]);
    correo.permitido.mockImplementation((c) => c.endsWith('@tipti-evaluacion.com'));
    const r = await consumidor.procesarLote();
    expect(correo.permitido).toHaveBeenCalledWith('p1@x');       // el correo VIGENTE de la cuenta
    expect(correo.enviar).not.toHaveBeenCalled();
    expect(s.filas[0]).toMatchObject({ estado: 'cancelado', motivo_cancelacion: 'destinatario_no_permitido', reclamo: null });
    expect(s.bitacora).toEqual([expect.objectContaining({ accion: 'correo_cancelado',
      detalle: expect.objectContaining({ motivo: 'destinatario_no_permitido' }) })]);
    expect(JSON.stringify(s.bitacora)).not.toContain('p1@x');
    expect(r).toMatchObject({ procesadas: 1, cancelado: 1 });
    s.reloj += 3_600_000;                                          // nunca se reintenta
    await consumidor.procesarLote();
    expect(correo.enviar).not.toHaveBeenCalled();
  });

  test('pendiente -> enviado (smtp), con bitácora correo_enviado y Message-ID por clave', async () => {
    const s = almacen([{}]);
    correo.enviar.mockResolvedValue({ modo: 'smtp' });
    const r = await consumidor.procesarLote();

    expect(s.filas[0]).toMatchObject({ estado: 'enviado', intentos: 1, reclamo: null });
    expect(correo.enviar).toHaveBeenCalledWith(expect.objectContaining({ clave: 'clave-1', para: 'p1@x' }));
    expect(accionesDe(s)).toEqual(['correo_enviado']);
    expect(r).toMatchObject({ procesadas: 1, enviado: 1 });
  });

  test('el envío SMTP ocurre FUERA de toda transacción', async () => {
    const s = almacen([{}, {}]);
    const enTxDuranteEnvio = [];
    correo.enviar.mockImplementation(async () => {
      enTxDuranteEnvio.push(s.enTx);
      return { modo: 'smtp' };
    });
    await consumidor.procesarLote();
    expect(enTxDuranteEnvio).toEqual([false, false]);
  });

  test('modo consola -> simulado, y NUNCA correo_enviado', async () => {
    const s = almacen([{}]);
    correo.enviar.mockResolvedValue({ modo: 'consola' });
    await consumidor.procesarLote();
    expect(s.filas[0].estado).toBe('simulado');
    expect(accionesDe(s)).toEqual(['correo_simulado']);
    expect(accionesDe(s)).not.toContain('correo_enviado');
  });

  test('error de envío -> vuelve a pendiente con espera, y se reintenta al vencer', async () => {
    const s = almacen([{}]);
    correo.enviar.mockRejectedValueOnce(Object.assign(
      new Error('connect ECONNREFUSED 10.0.0.5:587'), { code: 'ECONNECTION' }));
    await consumidor.procesarLote();

    expect(s.filas[0]).toMatchObject({ estado: 'pendiente', intentos: 1, ultimo_error: 'smtp:ECONNECTION' });
    expect(s.filas[0].proximo_intento).toBe(s.reloj + 30_000);
    expect(accionesDe(s)).toEqual([]); // un error transitorio no es un fallo definitivo

    // Antes de la espera: no se toca.
    correo.enviar.mockResolvedValue({ modo: 'smtp' });
    await consumidor.procesarLote();
    expect(correo.enviar).toHaveBeenCalledTimes(1);

    // Vencida la espera: se reintenta y sale.
    s.reloj += 30_000;
    await consumidor.procesarLote();
    expect(s.filas[0]).toMatchObject({ estado: 'enviado', intentos: 2 });
  });

  test('H7 — un envío cortado por el plazo total vuelve a pendiente con smtp:EPLAZO_TOTAL', async () => {
    const s = almacen([{}]);
    correo.enviar.mockRejectedValueOnce(Object.assign(new Error('Plazo total'), { code: 'EPLAZO_TOTAL' }));
    await consumidor.procesarLote();
    expect(s.filas[0]).toMatchObject({ estado: 'pendiente', ultimo_error: 'smtp:EPLAZO_TOTAL' });
  });

  test('la espera crece exponencialmente con techo de una hora', () => {
    expect([1, 2, 3, 4].map(consumidor.esperaTrasIntento)).toEqual([30, 60, 120, 240]);
    expect(consumidor.esperaTrasIntento(20)).toBe(3600);
  });

  test('agotar max_intentos -> fallido, con bitácora correo_fallido y el código del error', async () => {
    const s = almacen([{ max_intentos: 3 }]);
    correo.enviar.mockRejectedValue(Object.assign(
      new Error('Can\'t send mail - all recipients were rejected: 550 5.1.1 <p1@x>: buzón inexistente'),
      { code: 'EENVELOPE', responseCode: 550 }));
    for (let i = 0; i < 3; i += 1) {
      await consumidor.procesarLote();
      s.reloj += 3600_000;
    }
    expect(s.filas[0]).toMatchObject({ estado: 'fallido', intentos: 3, ultimo_error: 'smtp:EENVELOPE:550' });
    expect(accionesDe(s)).toEqual(['correo_fallido']);
    expect(s.bitacora[0].detalle).toEqual({ clave: 'clave-1', tipo: 'recordatorio', cedula: 'C1',
                                            intentos: 3, error: 'smtp:EENVELOPE:550' });

    // Un fallido no se vuelve a reclamar.
    await consumidor.procesarLote();
    expect(correo.enviar).toHaveBeenCalledTimes(3);
  });
});

// ============================================================================
// H3 (revisión 2026-10-21) — destinatario vigente y autorizado AL ENVIAR.
// ============================================================================
describe('H3 — el consumidor revalida al destinatario antes de enviar', () => {
  beforeEach(() => correo.enviar.mockReset().mockResolvedValue({ modo: 'smtp' }));

  test('envía al correo VIGENTE de la cuenta, no al encolado, y deja constancia en `para`', async () => {
    const s = almacen([{ para: 'buzon-viejo@x' }],
      { cuentas: { C1: { cedula: 'C1', correo: 'buzon-nuevo@x', rol: 'evaluador', activo_app: true } } });
    await consumidor.procesarLote();
    expect(correo.enviar).toHaveBeenCalledWith(expect.objectContaining({ para: 'buzon-nuevo@x' }));
    expect(s.filas[0]).toMatchObject({ estado: 'enviado', para: 'buzon-nuevo@x' });
  });

  test.each([
    ['cuenta dada de baja', { C1: { cedula: 'C1', correo: 'p1@x', rol: 'evaluador', activo_app: false } }, true, 'cuenta_inactiva'],
    ['cuenta degradada a lectura', { C1: { cedula: 'C1', correo: 'p1@x', rol: 'lectura', activo_app: true } }, true, 'sin_permiso'],
    ['cuenta sin rol', { C1: { cedula: 'C1', correo: 'p1@x', rol: null, activo_app: true } }, true, 'sin_permiso'],
    ['cuenta inexistente', { C1: undefined }, true, 'cuenta_inexistente'],
    ['aviso que ya no aplica', undefined, false, 'sin_pendientes'],
  ])('%s -> cancelado (%s), NUNCA se envía, y queda en bitácora', async (_n, cuentas, avisoVigente, motivo) => {
    const s = almacen([{}], { cuentas: cuentas && { ...cuentas }, avisoVigente });
    if (cuentas && cuentas.C1 === undefined) delete s.cuentas.C1;
    const r = await consumidor.procesarLote();
    expect(correo.enviar).not.toHaveBeenCalled();
    expect(s.filas[0]).toMatchObject({ estado: 'cancelado', motivo_cancelacion: motivo, reclamo: null });
    expect(r).toMatchObject({ procesadas: 1, cancelado: 1 });
    expect(accionesDe(s)).toEqual(['correo_cancelado']);
    expect(s.bitacora[0].detalle).toEqual({ clave: 'clave-1', tipo: 'recordatorio', cedula: 'C1',
                                            intentos: 1, motivo });
  });

  test('un cancelado no se vuelve a reclamar', async () => {
    const s = almacen([{}], { avisoVigente: false });
    await consumidor.procesarLote();
    s.reloj += 3600_000;
    const r = await consumidor.procesarLote();
    expect(r.procesadas).toBe(0);
  });

  test('decisión 6 — ningún evento de correo lleva el correo ni el asunto', async () => {
    const s = almacen([{ asunto: 'Evaluación lista: Ana Pérez (2026-Q3)' }, { asunto: 'X' }], { avisoVigente: true });
    correo.enviar.mockResolvedValueOnce({ modo: 'smtp' }).mockResolvedValueOnce({ modo: 'consola' });
    await consumidor.procesarLote();
    const texto = JSON.stringify(s.bitacora);
    expect(texto).not.toMatch(/@x|Ana Pérez|"para"|"asunto"/);
  });
});

// H5 (revisión 2026-10-21) — el error SMTP se guarda como código, nunca su texto.
describe('consumidor — ultimo_error sin datos personales', () => {
  beforeEach(() => correo.enviar.mockReset());

  test.each([
    [{ code: 'EENVELOPE', responseCode: 550,
       message: '550 5.1.1 <ana.perez@tipti.market>: Recipient address rejected' }, 'smtp:EENVELOPE:550'],
    [{ code: 'EAUTH', responseCode: 535, message: '535 Authentication failed for usuario@smtp' }, 'smtp:EAUTH:535'],
    [{ code: 'ETIMEDOUT', message: 'Connection timeout to smtp.interno:587' }, 'smtp:ETIMEDOUT'],
    [{ message: 'Error sin código que menciona a ana.perez@tipti.market' }, 'smtp:DESCONOCIDO'],
    [{ code: 'no es un código <ana@x>', responseCode: 'x', message: 'raro' }, 'smtp:DESCONOCIDO'],
  ])('%j -> %s', async (props, esperado) => {
    const s = almacen([{ para: 'ana.perez@tipti.market' }]);
    correo.enviar.mockRejectedValueOnce(Object.assign(new Error(props.message), props));
    await consumidor.procesarLote();
    expect(s.filas[0].ultimo_error).toBe(esperado);
    expect(s.filas[0].ultimo_error).not.toMatch(/@|ana|smtp\.interno|usuario/);
  });

  test('el log de un fallo al registrar el éxito lleva el código SQL, no el mensaje', async () => {
    almacen([{}]);
    correo.enviar.mockResolvedValue({ modo: 'smtp' });
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const exito = jest.spyOn(outboxRepo, 'registrarExito').mockRejectedValue(Object.assign(
      new Error('duplicate key: Key (para)=(ana.perez@tipti.market) already exists'), { code: '23505' }));
    await consumidor.procesarLote();
    exito.mockRestore();
    const texto = log.mock.calls.map((a) => a.join(' ')).join('\n');
    log.mockRestore();
    expect(texto).toContain('"codigo":"23505"');
    expect(texto).not.toMatch(/ana\.perez|duplicate key/);
  });
});

describe('consumidor — reclamo con plazo y recuperación de atascadas', () => {
  beforeEach(() => correo.enviar.mockReset());

  test('una fila "enviando" con plazo vigente NO se toca; vencido, se recupera y se envía', async () => {
    const ahora = Date.parse('2026-10-12T10:00:00Z');
    const s = almacen([{ estado: 'enviando', intentos: 1, reclamo: 'tok-muerto',
                         reclamado_hasta: ahora + 60_000 }]);
    correo.enviar.mockResolvedValue({ modo: 'smtp' });

    await consumidor.procesarLote();
    expect(correo.enviar).not.toHaveBeenCalled();

    s.reloj = ahora + 61_000;
    await consumidor.procesarLote();
    expect(s.filas[0]).toMatchObject({ estado: 'enviado', intentos: 2 });
  });

  test('un consumidor tardío (token viejo) no pisa el resultado de quien la reclamó de nuevo', async () => {
    const s = almacen([{}]);
    const viejo = await outboxRepo.reclamar(120);
    s.reloj += 121_000; // al viejo se le venció el plazo
    const nuevo = await outboxRepo.reclamar(120);
    expect(nuevo.reclamo).not.toBe(viejo.reclamo);

    expect(await outboxRepo.registrarError(viejo, 'timeout', 30)).toBeNull();
    expect(await outboxRepo.cancelar(viejo, 'cuenta_inactiva')).toBe(false);
    expect(s.filas[0].estado).toBe('enviando'); // sigue siendo del nuevo
    expect(await outboxRepo.registrarExito(nuevo, 'smtp')).toBe(true);
    expect(s.filas[0].estado).toBe('enviado');
  });

  test('cancelar exige un motivo de la lista cerrada', async () => {
    await expect(outboxRepo.cancelar({ id: 1, reclamo: 't' }, 'porque si')).rejects.toThrow(/Motivo/);
  });

  test('atascada que ya agotó sus intentos -> fallido (no se reenvía para siempre)', async () => {
    const ahora = Date.parse('2026-10-12T10:00:00Z');
    const s = almacen([{ estado: 'enviando', intentos: 5, max_intentos: 5, reclamo: 'tok-muerto',
                         reclamado_hasta: ahora - 1 }]);
    const r = await consumidor.procesarLote();
    expect(r.agotadas).toBe(1);
    expect(s.filas[0].estado).toBe('fallido');
    expect(accionesDe(s)).toEqual(['correo_fallido']);
    expect(correo.enviar).not.toHaveBeenCalled();
  });

  test('si el correo salió pero registrar el éxito falla, NO vuelve a pendiente', async () => {
    const s = almacen([{}]);
    correo.enviar.mockResolvedValue({ modo: 'smtp' });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const exito = jest.spyOn(outboxRepo, 'registrarExito').mockRejectedValue(new Error('base caída'));
    const r = await consumidor.procesarLote();
    exito.mockRestore();
    console.error.mockRestore();

    expect(r.sin_registrar).toBe(1);
    // Se queda 'enviando' hasta que venza el plazo: al menos una vez, nunca
    // tratado como error de envío.
    expect(s.filas[0]).toMatchObject({ estado: 'enviando', intentos: 1 });
  });
});

// ============================================================================
// Residual de H7 — el consumidor no puede quedar retenido por la BASE.
// ============================================================================
describe('consumidor — pool propio y lote acotado', () => {
  beforeEach(() => correo.enviar.mockReset().mockResolvedValue({ modo: 'smtp' }));

  // O1 (revisión 2026-10-28): los plazos absolutos viven en config/dbOutbox.js
  // y se prueban en outbox.db.test.js y contra PostgreSQL en outbox.pg.mjs.
  test('TODA operación del consumidor va por el pool de la outbox, nunca por el de las peticiones', async () => {
    const s = almacen([{}, {}]);
    await consumidor.procesarLote();
    // agotados + 2 × (reclamar, destinatario, éxito) + el reclamo que encuentra la cola vacía
    expect(s.transacciones.length).toBe(8);
    expect(dbOutbox.tx).toHaveBeenCalledTimes(8);
    expect(db.query).not.toHaveBeenCalled();
    expect(db.tx).not.toHaveBeenCalled();
  });

  test('recuperarAgotados cierra y audita en UNA sentencia, sean cuantas sean las atascadas', async () => {
    const ahora = Date.parse('2026-10-12T10:00:00Z');
    const atascada = { estado: 'enviando', intentos: 5, max_intentos: 5, reclamo: 't', reclamado_hasta: ahora - 1 };
    const s = almacen([atascada, atascada, atascada]);
    expect(await outboxRepo.recuperarAgotados()).toBe(3);
    expect(s.transacciones).toEqual([['WITH']]);
    expect(accionesDe(s)).toEqual(['correo_fallido', 'correo_fallido', 'correo_fallido']);
  });

  test('un error de base al revalidar (p. ej. statement_timeout) no tumba el lote: la fila espera su plazo', async () => {
    const s = almacen([{}, {}]);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const dest = jest.spyOn(outboxRepo, 'destinatario')
      .mockRejectedValueOnce(Object.assign(new Error('canceling statement due to statement timeout'),
                                           { code: '57014' }));
    const r = await consumidor.procesarLote();
    const log = console.error.mock.calls.map((a) => a.join(' ')).join('\n');
    dest.mockRestore();
    console.error.mockRestore();
    expect(r).toMatchObject({ procesadas: 2, error_base: 1, enviado: 1 });
    expect(s.filas[0]).toMatchObject({ estado: 'enviando' });   // se recupera al vencer el reclamo
    expect(log).toContain('"codigo":"57014"');
    expect(log).not.toMatch(/canceling statement/);
  });

  test('pasado el plazo del lote no se reclaman filas nuevas', async () => {
    const s = almacen([{}, {}]);
    const r = await consumidor.procesarLote({ loteMaximoMs: 0 });
    expect(r).toMatchObject({ procesadas: 0, lote_cortado: true });
    expect(s.filas.every((f) => f.estado === 'pendiente')).toBe(true);
  });

  test('el plazo del lote por defecto es 4 × el plazo total de un envío', () => {
    expect(consumidor.LOTE_MAXIMO_MS).toBe(4 * 60_000);
  });
});
