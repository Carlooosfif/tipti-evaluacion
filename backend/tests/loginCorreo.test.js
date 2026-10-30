// ============================================================================
// Login por código de correo (services/loginCorreo.service.js), con una base
// SIMULADA que reproduce la tabla codigos_acceso, la cuenta y el reloj. La
// e2e (tests/e2e/correo.pg.mjs) repite lo esencial contra PostgreSQL real.
// Plan: docs/revisiones/2026-10-29-login-correo-plan.md.
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/services/correo.service', () => ({ enviar: jest.fn() }));

const jwt = require('jsonwebtoken');
const db = require('../src/config/db');
const correoSvc = require('../src/services/correo.service');
const svc = require('../src/services/loginCorreo.service');
const cod = require('../src/utils/codigoAcceso.util');
const { JWT_SECRET } = require('../src/config/env');

let estado;
let ahora;
const MIN = 60 * 1000;

function base() {
  return {
    cuentas: [
      { cedula: 'MADMIN0001', nombre_completo: 'Admin', correo: 'admin@tipti-evaluacion.com', rol: 'administrador', activo_app: true, sesion_generacion: 7 },
      { cedula: '0912345600', nombre_completo: 'Eva', correo: 'evaluador@tipti-evaluacion.com', rol: 'evaluador', activo_app: true, sesion_generacion: 3 },
      { cedula: '0912355732', nombre_completo: 'Emp', correo: 'empleado1@tipti-evaluacion.com', rol: null, activo_app: true, sesion_generacion: 1 },
      { cedula: 'M00000INAC', nombre_completo: 'Inac', correo: 'inactiva@tipti-evaluacion.com', rol: 'evaluador', activo_app: false, sesion_generacion: 1 },
      { cedula: 'M00000FUER', nombre_completo: 'Fuera', correo: 'alguien@otra.com', rol: 'evaluador', activo_app: true, sesion_generacion: 1 },
    ],
    empresa: { dominios_correo: ['tipti-evaluacion.com'], nombre_sistema: 'Evaluación de Desempeño' },
    codigos: [],
    bitacora: [],
  };
}

const vigentes = (cedula) => estado.codigos.filter((c) => c.cedula === cedula && !c.usado_en && !c.invalidado_en);

function responder(sql, p = []) {
  if (/pg_advisory_xact_lock/.test(sql)) return { rows: [{}] };
  if (/FROM colaboradores WHERE lower\(correo\) = lower\(\$1\)/.test(sql)) {
    return { rows: estado.cuentas.filter((c) => c.correo.toLowerCase() === p[0].toLowerCase()).map((c) => ({ ...c })) };
  }
  if (/SELECT dominios_correo FROM config_empresa/.test(sql)) return { rows: [{ dominios_correo: estado.empresa.dominios_correo }] };
  if (/SELECT nombre_sistema FROM config_empresa/.test(sql)) return { rows: [{ nombre_sistema: estado.empresa.nombre_sistema }] };
  if (/creado_en > now\(\) - make_interval/.test(sql)) {
    return { rows: vigentes(p[0]).filter((c) => c.creado_en > ahora - p[1] * 1000).map(() => ({ '?column?': 1 })) };
  }
  if (/^DELETE FROM codigos_acceso/.test(sql)) {
    estado.codigos = estado.codigos.filter((c) => !(c.cedula === p[0] && c.creado_en < ahora - 24 * 60 * MIN));
    return { rowCount: 0, rows: [] };
  }
  if (/UPDATE codigos_acceso SET invalidado_en = now\(\)\s+WHERE cedula/.test(sql)) {
    for (const c of vigentes(p[0])) c.invalidado_en = ahora;
    return { rows: [] };
  }
  if (/INSERT INTO codigos_acceso/.test(sql)) {
    if (vigentes(p[0]).length) throw Object.assign(new Error('duplicada'), { code: '23505' });   // índice parcial
    estado.codigos.push({ id: estado.codigos.length + 1, cedula: p[0], hash: Buffer.from(p[1]), creado_en: ahora,
      expira_en: ahora + p[2] * MIN, intentos: 0, usado_en: null, invalidado_en: null });
    return { rows: [] };
  }
  if (/INSERT INTO bitacora/.test(sql)) { estado.bitacora.push({ usuario: p[0], accion: p[1], detalle: JSON.parse(p[2]) }); return { rows: [] }; }
  if (/^SET LOCAL lock_timeout/.test(sql)) return { rows: [] };
  if (/ORDER BY creado_en DESC, id DESC LIMIT 1 FOR UPDATE/.test(sql)) {
    const ult = estado.codigos.filter((c) => c.cedula === p[0]).at(-1);
    return { rows: ult ? [{ id: ult.id, hash: ult.hash, intentos: ult.intentos, usado: !!ult.usado_en,
      invalidado: !!ult.invalidado_en, en_plazo: ult.expira_en > ahora }] : [] };
  }
  // El UPDATE único de verificar: $1 id, $2 intentos, $3 invalidar, $4 consumir.
  if (/UPDATE codigos_acceso\s+SET intentos = \$2::smallint/.test(sql)) {
    const c = estado.codigos.find((x) => x.id === p[0]);
    if (!c || c.usado_en || c.invalidado_en || (p[3] && !(c.expira_en > ahora))) return { rowCount: 0, rows: [] };
    c.intentos = p[1];
    if (p[2]) c.invalidado_en = ahora;
    if (p[3]) c.usado_en = ahora;
    return { rowCount: 1, rows: [] };
  }
  throw new Error(`SQL no simulado: ${sql}`);
}

beforeEach(() => {
  jest.clearAllMocks();
  estado = base();
  ahora = Date.parse('2026-10-29T12:00:00Z');
  db.query = jest.fn(async (sql, p) => responder(sql, p));
  db.tx = jest.fn(async (fn) => fn({ query: jest.fn(async (sql, p) => responder(sql, p)) }));
  correoSvc.enviar.mockResolvedValue({ modo: 'smtp' });
  svc._usarProgramador(() => {});   // las pruebas llaman a procesarSolicitud a mano
  svc._usarPiso(0);                   // el tiempo mínimo se prueba aparte
});

// El código que se envió (lo único que sale de aquí es el correo).
const ultimoCodigo = () => correoSvc.enviar.mock.calls.at(-1)[0].cuerpo.match(/\b(\d{6})\b/)[1];
const pedir = async (correo) => { svc.solicitar(correo); return svc.procesarSolicitud(correo.trim().toLowerCase()); };
const falla = async (p) => { try { await p; } catch (e) { return e; } return null; };

describe('solicitar: misma respuesta para todos; solo se envía a quien tiene acceso', () => {
  test.each([
    ['admin@tipti-evaluacion.com', true],
    ['Evaluador@Tipti-Evaluacion.com ', true],
    ['empleado1@tipti-evaluacion.com', false],   // sin rol
    ['inactiva@tipti-evaluacion.com', false],
    ['alguien@otra.com', false],                 // dominio no permitido
    ['nadie@tipti-evaluacion.com', false],       // no existe
  ])('%s -> envía: %s', async (correo, envia) => {
    expect(svc.solicitar(correo)).toEqual({ mensaje: svc.RESPUESTA_SOLICITUD });
    await svc.procesarSolicitud(correo.trim().toLowerCase());
    expect(correoSvc.enviar).toHaveBeenCalledTimes(envia ? 1 : 0);
    expect(estado.codigos).toHaveLength(envia ? 1 : 0);
    // Sin cuenta con acceso, ni rastro en la bitácora (L6).
    if (!envia) expect(estado.bitacora).toEqual([]);
  });

  test('responde ANTES de tocar la base: el trabajo se programa para después', () => {
    const programados = [];
    svc._usarProgramador((fn) => programados.push(fn));
    expect(svc.solicitar('admin@tipti-evaluacion.com')).toEqual({ mensaje: svc.RESPUESTA_SOLICITUD });
    expect(db.tx).not.toHaveBeenCalled();
    expect(programados).toHaveLength(1);
  });

  test('un correo mal escrito es 400 (no dice nada de ninguna cuenta)', () => {
    for (const c of ['', 'sin-arroba', 'a@b', null, 42, `${'a'.repeat(160)}@x.com`]) {
      expect(() => svc.solicitar(c)).toThrow(/correo válido/);
    }
  });

  test('un correo exacto permitido (D1) también recibe código', async () => {
    estado.empresa.dominios_correo = ['tipti-evaluacion.com', 'alguien@otra.com'];
    await pedir('alguien@otra.com');
    expect(correoSvc.enviar).toHaveBeenCalledTimes(1);
  });

  test('el correo lleva solo el código y su vigencia, va a la dirección de la cuenta, y la base guarda solo el hash', async () => {
    await pedir('ADMIN@tipti-evaluacion.com');
    const m = correoSvc.enviar.mock.calls[0][0];
    expect(m.para).toBe('admin@tipti-evaluacion.com');
    expect(m.cuerpo).not.toMatch(/Admin|administrador|MADMIN/);
    const codigo = ultimoCodigo();
    expect(estado.codigos[0].hash).toHaveLength(32);
    expect(estado.codigos[0].hash.toString('hex')).not.toContain(codigo);
    expect(JSON.stringify(estado.bitacora)).not.toContain(codigo);
    expect(estado.bitacora.map((b) => b.accion)).toEqual(['codigo_acceso_solicitado', 'codigo_acceso_enviado']);
  });

  test('antes de 60 s no se genera otro; después sí, y el anterior queda invalidado', async () => {
    await pedir('admin@tipti-evaluacion.com');
    const primero = ultimoCodigo();
    ahora += 30 * 1000;
    expect(await pedir('admin@tipti-evaluacion.com')).toEqual({ generado: false, motivo: 'reenvio_temprano' });
    expect(correoSvc.enviar).toHaveBeenCalledTimes(1);
    ahora += 31 * 1000;
    await pedir('admin@tipti-evaluacion.com');
    expect(correoSvc.enviar).toHaveBeenCalledTimes(2);
    expect(vigentes('MADMIN0001')).toHaveLength(1);
    // El primero ya no sirve.
    const e = await falla(svc.verificar('admin@tipti-evaluacion.com', primero));
    expect(e.status).toBe(401);
  });

  test('un destinatario no permitido en este entorno no sale y queda auditado (sin el destinatario en el log)', async () => {
    correoSvc.enviar.mockRejectedValue(Object.assign(new Error('x'), { code: 'EDESTINO_NO_PERMITIDO' }));
    const espia = jest.spyOn(console, 'error').mockImplementation(() => {});
    const r = await pedir('admin@tipti-evaluacion.com');
    expect(r).toEqual({ generado: true, enviado: false, motivo: 'destinatario_no_permitido' });
    expect(estado.bitacora.at(-1)).toEqual({ usuario: 'admin@tipti-evaluacion.com',
      accion: 'codigo_acceso_no_enviado', detalle: { motivo: 'destinatario_no_permitido' } });
    expect(espia.mock.calls.flat().join(' ')).not.toMatch(/admin@/);
    espia.mockRestore();
  });
});

describe('verificar', () => {
  test('el código correcto emite la sesión con emitirSesion y la generación vigente; sirve UNA vez', async () => {
    await pedir('admin@tipti-evaluacion.com');
    const codigo = ultimoCodigo();
    const s = await svc.verificar('Admin@tipti-evaluacion.com', codigo);
    expect(s.usuario).toEqual({ correo: 'admin@tipti-evaluacion.com', nombre: 'Admin', rol: 'administrador', cedula: 'MADMIN0001' });
    expect(jwt.verify(s.token, JWT_SECRET)).toMatchObject({ cedula: 'MADMIN0001', gen: 7 });
    expect(estado.bitacora.at(-1)).toEqual({ usuario: 'admin@tipti-evaluacion.com', accion: 'login_correo', detalle: {} });
    const e = await falla(svc.verificar('admin@tipti-evaluacion.com', codigo));
    expect(e.status).toBe(401);
    expect(estado.bitacora.at(-1).detalle).toEqual({ motivo: 'usado' });
  });

  test('todos los fallos son el MISMO 401; el motivo solo en la bitácora y nunca el código', async () => {
    await pedir('admin@tipti-evaluacion.com');
    const bueno = ultimoCodigo();
    const malo = bueno === '000000' ? '000001' : '000000';
    const mensajes = [];
    for (const [correo, codigo] of [['nadie@tipti-evaluacion.com', '123456'], ['evaluador@tipti-evaluacion.com', '123456'],
      ['admin@tipti-evaluacion.com', malo]]) {
      const e = await falla(svc.verificar(correo, codigo));
      expect(e.status).toBe(401);
      mensajes.push(e.message);
    }
    expect(new Set(mensajes).size).toBe(1);
    expect(estado.bitacora.slice(-3).map((b) => [b.usuario, b.detalle.motivo])).toEqual([
      ['desconocido', 'sin_cuenta'], ['evaluador@tipti-evaluacion.com', 'sin_codigo'],
      ['admin@tipti-evaluacion.com', 'incorrecto']]);
    expect(JSON.stringify(estado.bitacora)).not.toContain(bueno);
  });

  test('LC-01: las MISMAS sentencias, en el mismo orden, en todos los caminos (exista o no la cuenta)', async () => {
    await pedir('admin@tipti-evaluacion.com');
    const bueno = ultimoCodigo();
    const forma = async (correo, codigo) => {
      const sentencias = [];
      db.tx = jest.fn(async (fn) => fn({ query: jest.fn(async (sql, p) => {
        sentencias.push(sql.replace(/\s+/g, ' ').trim().slice(0, 40));
        return responder(sql, p);
      }) }));
      await falla(svc.verificar(correo, codigo));
      return sentencias;
    };
    const caminos = [
      await forma('nadie@tipti-evaluacion.com', '123456'),       // sin cuenta
      await forma('empleado1@tipti-evaluacion.com', '123456'),   // sin rol, sin código
      await forma('inactiva@tipti-evaluacion.com', '123456'),    // inactiva
      await forma('evaluador@tipti-evaluacion.com', '123456'),   // con acceso, sin código
      await forma('admin@tipti-evaluacion.com', bueno === '000000' ? '000001' : '000000'),   // código incorrecto
      await forma('admin@tipti-evaluacion.com', bueno),          // correcto
    ];
    for (const c of caminos) expect(c).toEqual(caminos[0]);
    // lock_timeout, bloqueo consultivo POR EL CORREO ENVIADO, cuenta, código, dominios, UPDATE, bitácora
    expect(caminos[0]).toHaveLength(7);
    // LC2-01: nada se bloquea por la fila de la cuenta (solo esperaría si existe).
    expect(caminos[0].some((s) => /FOR UPDATE/.test(s) && /colaboradores/.test(s))).toBe(false);
  });

  test('LC-01: verificar tarda al menos el piso, con éxito o sin él', async () => {
    svc._usarPiso(200);
    try {
      let t = Date.now();
      await falla(svc.verificar('nadie@tipti-evaluacion.com', '123456'));
      expect(Date.now() - t).toBeGreaterThanOrEqual(190);
      await pedir('admin@tipti-evaluacion.com');
      const codigo = ultimoCodigo();
      t = Date.now();
      await svc.verificar('admin@tipti-evaluacion.com', codigo);
      expect(Date.now() - t).toBeGreaterThanOrEqual(190);
    } finally { svc._usarPiso(0); }
  });

  test('LC-02: si vence entre la lectura y el consumo, no entra', async () => {
    await pedir('admin@tipti-evaluacion.com');
    const codigo = ultimoCodigo();
    // La lectura lo ve en plazo; justo después, el reloj cruza el vencimiento.
    const original = responder;
    db.tx = jest.fn(async (fn) => fn({ query: jest.fn(async (sql, p) => {
      const r = original(sql, p);
      if (/ORDER BY creado_en DESC, id DESC LIMIT 1 FOR UPDATE/.test(sql)) ahora += 11 * MIN;
      return r;
    }) }));
    expect((await falla(svc.verificar('admin@tipti-evaluacion.com', codigo))).status).toBe(401);
    expect(estado.codigos[0].usado_en).toBeNull();
    expect(estado.bitacora.at(-1).detalle).toEqual({ motivo: 'vencido' });
  });

  test('un bloqueo que no llega a tiempo (55P03) es el mismo 401', async () => {
    db.tx = jest.fn(async () => { throw Object.assign(new Error('lock'), { code: '55P03' }); });
    const e = await falla(svc.verificar('admin@tipti-evaluacion.com', '123456'));
    expect([e.status, e.message]).toEqual([401, svc.RECHAZO]);
  });

  test('sin cuenta o sin código también se calcula y compara una huella (tiempo constante)', async () => {
    const crypto = require('crypto');
    const espia = jest.spyOn(crypto, 'timingSafeEqual');
    await falla(svc.verificar('nadie@tipti-evaluacion.com', '123456'));
    expect(espia).toHaveBeenCalledTimes(1);
    espia.mockRestore();
  });

  test('5 intentos fallidos agotan el código: después ni el correcto sirve', async () => {
    await pedir('admin@tipti-evaluacion.com');
    const bueno = ultimoCodigo();
    const malo = bueno === '999999' ? '999998' : '999999';
    for (let i = 0; i < 5; i += 1) await falla(svc.verificar('admin@tipti-evaluacion.com', malo));
    expect(estado.codigos[0]).toMatchObject({ intentos: 5 });
    expect(estado.codigos[0].invalidado_en).not.toBeNull();
    expect(estado.bitacora.at(-1).detalle).toEqual({ motivo: 'agotado' });
    expect((await falla(svc.verificar('admin@tipti-evaluacion.com', bueno))).status).toBe(401);
  });

  test('vence a los 10 minutos', async () => {
    await pedir('admin@tipti-evaluacion.com');
    const codigo = ultimoCodigo();
    ahora += 10 * MIN + 1;
    expect((await falla(svc.verificar('admin@tipti-evaluacion.com', codigo))).status).toBe(401);
    expect(estado.bitacora.at(-1).detalle).toEqual({ motivo: 'vencido' });
  });

  test('si la cuenta se desactiva entre pedir y verificar, no entra', async () => {
    await pedir('evaluador@tipti-evaluacion.com');
    const codigo = ultimoCodigo();
    estado.cuentas[1].activo_app = false;
    expect((await falla(svc.verificar('evaluador@tipti-evaluacion.com', codigo))).status).toBe(401);
    expect(estado.bitacora.at(-1).detalle).toEqual({ motivo: 'sin_acceso' });
  });

  test('si el correo de la cuenta cambia, el código enviado al anterior deja de servir', async () => {
    await pedir('evaluador@tipti-evaluacion.com');
    const codigo = ultimoCodigo();
    estado.cuentas[1].correo = 'eva.nueva@tipti-evaluacion.com';
    expect((await falla(svc.verificar('eva.nueva@tipti-evaluacion.com', codigo))).status).toBe(401);
  });

  test('un código mal formado es 400', async () => {
    for (const c of ['12345', '1234567', 'abcdef', 123456, null]) {
      expect((await falla(svc.verificar('admin@tipti-evaluacion.com', c))).status).toBe(400);
    }
  });

  test('constantes del plan: 10 min, 5 intentos, 60 s', () => {
    expect([cod.VIGENCIA_MINUTOS, cod.MAX_INTENTOS, cod.REENVIO_SEGUNDOS]).toEqual([10, 5, 60]);
  });
});

// ----------------------------------------------------------------------------
describe('HTTP: límites y respuesta idéntica', () => {
  const request = require('supertest');
  function appCon(entorno) {
    let app;
    const antes = { ...process.env };
    Object.assign(process.env, entorno);
    jest.isolateModules(() => { app = require('../src/index'); });
    process.env = antes;
    return app;
  }
  const cerrar = (app) => (app.limitadores || []).forEach((l) => l.store?.shutdown?.());

  test('existe o no la cuenta: mismo estado y mismo cuerpo', async () => {
    const app = appCon({ NODE_ENV: 'development', AUTH_MODE: 'correo' });
    try {
      const a = await request(app).post('/api/auth/correo/solicitar').send({ correo: 'admin@tipti-evaluacion.com' });
      const b = await request(app).post('/api/auth/correo/solicitar').send({ correo: 'nadie@tipti-evaluacion.com' });
      expect([a.status, b.status]).toEqual([202, 202]);
      expect(a.body).toEqual(b.body);
    } finally { cerrar(app); }
  }, 30000);

  test('por correo: 5 solicitudes por hora, exista o no; otro correo tiene su propio contador', async () => {
    const app = appCon({ NODE_ENV: 'development', AUTH_MODE: 'correo' });
    try {
      const estados = [];
      for (let i = 0; i < 6; i += 1) estados.push((await request(app).post('/api/auth/correo/solicitar').send({ correo: 'Nadie@tipti-evaluacion.com' })).status);
      expect(estados).toEqual([202, 202, 202, 202, 202, 429]);
      expect((await request(app).post('/api/auth/correo/solicitar').send({ correo: 'otro@tipti-evaluacion.com' })).status).toBe(202);
    } finally { cerrar(app); }
  });

  test('por correo al verificar: 10 cada 15 min', async () => {
    const app = appCon({ NODE_ENV: 'development', AUTH_MODE: 'correo' });
    try {
      const estados = [];
      for (let i = 0; i < 11; i += 1) estados.push((await request(app).post('/api/auth/correo/verificar').send({ correo: 'nadie@tipti-evaluacion.com', codigo: '123456' })).status);
      expect(estados.slice(0, 10)).toEqual(Array(10).fill(401));
      expect(estados[10]).toBe(429);
    } finally { cerrar(app); }
  });
});
