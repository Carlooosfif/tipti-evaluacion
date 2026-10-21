// ============================================================================
// M-15 — notificaciones por correo con outbox transaccional.
//
// Lo que estos tests fijan:
//   1. PRODUCTOR: activar un período, marcar una evaluación lista y pedir un
//      recordatorio ENCOLAN dentro de su propia transacción — si se revierte,
//      no queda notificación; si falla encolar, se revierte la operación.
//   2. CONSUMIDOR: pendiente -> enviando (reclamo con plazo) -> enviado |
//      simulado | pendiente con espera | fallido. Y lo que pidió la revisión:
//      el envío SMTP ocurre FUERA de toda transacción.
//   3. El modo consola nunca se registra como 'correo_enviado'.
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/repositories/config.repo');
jest.mock('../src/repositories/empresa.repo');
jest.mock('../src/repositories/colaboradores.repo', () => ({ SUJETO_EVALUACION: 'TRUE' }));
jest.mock('../src/services/correo.service');

const db = require('../src/config/db');
const correo = require('../src/services/correo.service');
const outboxRepo = require('../src/repositories/outbox.repo');
const consumidor = require('../src/services/outbox.consumidor');
const periodos = require('../src/services/periodos.service');
const evaluaciones = require('../src/services/evaluaciones.service');
const notificaciones = require('../src/controllers/notificaciones.controller');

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
const encoladas = (sentencias) => sentencias
  .filter((s) => /INSERT INTO notificaciones_outbox/.test(s.sql))
  .map((s) => ({ clave: s.params[0], tipo: s.params[1], para: s.params[2], asunto: s.params[3] }));

// --- respuestas por patrón -------------------------------------------------
const PERIODO = { id: 7, anio: 2026, numero_periodo: 3, frecuencia: 'trimestral',
                  estado: 'pendiente', mensaje_lanzamiento: 'Arranca el ciclo Q3.',
                  mensaje_recordatorio: null };

function respuestasActivar({ fallarEn } = {}) {
  return (sql) => {
    if (fallarEn && fallarEn.test(sql)) throw new Error('fallo simulado de la base');
    if (/FROM config_periodo WHERE id/.test(sql)) return { rows: [PERIODO] };
    if (/FROM formatos WHERE activo/.test(sql)) return { rows: [] };
    if (/GROUP BY c\.cedula, c\.correo ORDER BY c\.cedula/.test(sql)) {
      return { rows: [{ cedula: 'E1', correo: 'eva1@x', asignadas: 3 },
                      { cedula: 'E2', correo: 'eva2@x', asignadas: 1 }] };
    }
    if (/INSERT INTO notificaciones_outbox/.test(sql)) return { rows: [], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  };
}

// ============================================================================
describe('productor — activar período', () => {
  test('encola un lanzamiento por evaluador, en la MISMA transacción', async () => {
    const confirmado = baseTransaccional(respuestasActivar());
    const r = await periodos.activar(7, 'admin@x');

    expect(encoladas(confirmado)).toEqual([
      { clave: 'lanzamiento:7:E1', tipo: 'lanzamiento', para: 'eva1@x',
        asunto: 'Inicio del período de evaluación 2026-Q3' },
      { clave: 'lanzamiento:7:E2', tipo: 'lanzamiento', para: 'eva2@x',
        asunto: 'Inicio del período de evaluación 2026-Q3' },
    ]);
    expect(r.notificaciones_encoladas).toBe(2);
    // Nada por fuera de la transacción (db.query lanzaría).
    expect(db.query).not.toHaveBeenCalled();
    // Ya no existe el evento "notificar_lanzamiento" que no notificaba nada.
    expect(confirmado.map((s) => s.sql).join('\n')).not.toMatch(/notificar_lanzamiento/);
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
               peso_objetivos: 100, peso_competencias: 0, cerrada_en: null };
  const EVALUADOR = { rol: 'evaluador', correo: 'eva1@x', cedula: 'E1' };

  const respuestas = ({ fallarEn } = {}) => (sql) => {
    if (fallarEn && fallarEn.test(sql)) throw new Error('fallo simulado de la base');
    if (/SELECT \* FROM evaluaciones WHERE id/.test(sql)) return { rows: [EV] };
    if (/FROM detalle_objetivos/.test(sql)) {
      return { rows: [{ orden: 1, peso_objetivo: '100', puntaje: '5.0', puntaje_ponderado: '5.00' }] };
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
      { clave: 'lista:10:A1:2026-10-12T15:00:00.000Z', tipo: 'evaluacion_lista', para: 'rrhh1@x',
        asunto: 'Evaluación lista: Ana Pérez (2026-Q3)' },
      { clave: 'lista:10:A2:2026-10-12T15:00:00.000Z', tipo: 'evaluacion_lista', para: 'rrhh2@x',
        asunto: 'Evaluación lista: Ana Pérez (2026-Q3)' },
    ]);
    // Destinatarios por RBAC (rolesCon), no por un nombre de rol cableado,
    // y sin avisar a quien la marcó.
    const dest = confirmado.find((s) => /FROM colaboradores\s+WHERE activo_app AND rol/.test(s.sql));
    expect(dest.params).toEqual([['administrador'], 'eva1@x']);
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
    if (/FROM config_periodo WHERE id/.test(sql)) return { rows: [{ ...PERIODO, estado: 'activo' }] };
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
    const [lote1] = e.map((x) => x.clave.split(':')[3]);
    expect(e[0].clave).toBe(`recordatorio:7:E1:${lote1}`);
    expect(e[1].clave).toBe(`recordatorio:7:E2:${lote1}`); // mismo lote en la petición
    expect(res.json).toHaveBeenCalledWith({ evaluadores_notificados: 2, total_pendientes: 5 });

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
});

// ============================================================================
// CONSUMIDOR. La base se emula en memoria con la misma semántica de las
// sentencias de outbox.repo.js (se reconocen por patrón), con un reloj
// controlable para probar esperas y plazos de reclamo.
// ============================================================================
function almacen(filasIniciales) {
  const s = { reloj: Date.parse('2026-10-12T10:00:00Z'), enTx: false, token: 0,
              bitacora: [], filas: filasIniciales.map((f, i) => ({
                id: i + 1, estado: 'pendiente', intentos: 0, max_intentos: 5,
                proximo_intento: Date.parse('2026-10-12T10:00:00Z'), reclamado_hasta: null,
                reclamo: null, ultimo_error: null, enviado_en: null,
                tipo: 'recordatorio', para: `p${i + 1}@x`, asunto: 'A', cuerpo: 'C',
                clave_idempotencia: `clave-${i + 1}`, ...f })) };
  const buscar = (id) => s.filas.find((f) => f.id === id);
  const query = async (sql, params = []) => {
    if (/INSERT INTO bitacora/.test(sql)) {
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
    if (/SET estado = 'fallido', reclamado_hasta = NULL/.test(sql)) { // recuperarAgotados
      const rows = s.filas.filter((x) => x.estado === 'enviando' && x.reclamado_hasta < s.reloj
                                       && x.intentos >= x.max_intentos);
      for (const f of rows) {
        Object.assign(f, { estado: 'fallido', reclamado_hasta: null, reclamo: null,
                           ultimo_error: 'plazo de reclamo vencido sin resultado' });
      }
      return { rows: rows.map((f) => ({ ...f })) };
    }
    if (/SET estado = \$3, enviado_en/.test(sql)) {          // registrarExito
      const [id, tok, estado] = params;
      const f = buscar(id);
      if (!f || f.reclamo !== tok || f.estado !== 'enviando') return { rows: [] };
      Object.assign(f, { estado, enviado_en: s.reloj, reclamado_hasta: null, reclamo: null, ultimo_error: null });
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
  db.query = jest.fn(query);
  db.tx = jest.fn(async (fn) => {
    s.enTx = true;
    try { return await fn({ query }); } finally { s.enTx = false; }
  });
  return s;
}
const accionesDe = (s) => s.bitacora.map((b) => b.accion);

describe('consumidor — ciclo de estados', () => {
  beforeEach(() => correo.enviar.mockReset());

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
    // El reclamo es una sola sentencia (autocommit), no una tx abierta.
    expect(db.query).toHaveBeenCalledWith(expect.stringMatching(/SET estado = 'enviando'/), expect.anything());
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
    expect(s.bitacora[0].detalle).toMatchObject({ clave: 'clave-1', intentos: 3, error: 'smtp:EENVELOPE:550' });

    // Un fallido no se vuelve a reclamar.
    await consumidor.procesarLote();
    expect(correo.enviar).toHaveBeenCalledTimes(3);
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
    const txOriginal = db.tx;
    db.tx = jest.fn()
      .mockImplementationOnce(async () => 0)                                   // recuperarAgotados
      .mockImplementation(async () => { throw Object.assign(
        new Error('duplicate key: Key (para)=(ana.perez@tipti.market) already exists'), { code: '23505' }); });
    await consumidor.procesarLote();
    db.tx = txOriginal;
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
    expect(s.filas[0].estado).toBe('enviando'); // sigue siendo del nuevo
    expect(await outboxRepo.registrarExito(nuevo, 'smtp')).toBe(true);
    expect(s.filas[0].estado).toBe('enviado');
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
    const txOriginal = db.tx;
    db.tx = jest.fn(async () => { throw new Error('base caída'); });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    db.tx.mockImplementationOnce(async () => 0); // recuperarAgotados
    const r = await consumidor.procesarLote();
    console.error.mockRestore();
    db.tx = txOriginal;

    expect(r.sin_registrar).toBe(1);
    // Se queda 'enviando' hasta que venza el plazo: al menos una vez, nunca
    // tratado como error de envío.
    expect(s.filas[0]).toMatchObject({ estado: 'enviando', intentos: 1 });
  });
});
