// ============================================================================
// SMTP_DESTINATARIOS_PERMITIDOS (2026-10-29): fuera de producción, a quién se
// permite escribir. La lista (utils/destinatariosPermitidos.util.js), el
// arranque (config/validar.js), la barrera de correo.service y la cancelación
// en el consumidor de la outbox.
// ============================================================================
const { interpretarLista, destinatarioPermitido, esHostDeCaptura, DOMINIOS_GENERICOS } =
  require('../src/utils/destinatariosPermitidos.util');
const { validarConfiguracion } = require('../src/config/validar');
const { motivoCancelacion, MOTIVOS_CANCELACION } = require('../src/utils/notificaciones.util');

const EJEMPLO = 'tipti-evaluacion.com,carlosochoa06.01.12@gmail.com';

describe('la lista', () => {
  test('el ejemplo válido: un dominio y un correo exacto de un dominio genérico', () => {
    const l = interpretarLista(EJEMPLO);
    expect(l.errores).toEqual([]);
    expect([...l.dominios]).toEqual(['tipti-evaluacion.com']);
    expect([...l.correos]).toEqual(['carlosochoa06.01.12@gmail.com']);
  });

  test('tolera espacios, mayúsculas y comas de sobra', () => {
    const l = interpretarLista(' Tipti-Evaluacion.com , ,PERSONA@Gmail.com, ');
    expect(l.errores).toEqual([]);
    expect([...l.dominios]).toEqual(['tipti-evaluacion.com']);
    expect([...l.correos]).toEqual(['persona@gmail.com']);
  });

  test.each(DOMINIOS_GENERICOS)('el dominio genérico completo %s se rechaza (solo correos exactos)', (d) => {
    expect(interpretarLista(`tipti-evaluacion.com,${d}`).errores[0]).toMatch(/genérico.*correos exactos/);
    expect(interpretarLista(`alguien@${d}`).errores).toEqual([]);
    expect(interpretarLista(d.toUpperCase()).errores[0]).toMatch(/genérico/);
  });

  test.each([
    ['@tipti-evaluacion.com', /sin @/],
    ['tipti', /no es un dominio/],
    ['a b@tipti-evaluacion.com', /no es un correo simple/],
    ['x@y', /no es un correo simple/],
    ['*.tipti-evaluacion.com', /no es un dominio/],
    // DP-01: sintaxis que nodemailer reinterpretaría como OTRO buzón.
    ['victim(comment)@gmail.com', /no es un correo simple/],
    ['a:b@gmail.com', /no es un correo simple/],
    ['x\u0000@gmail.com', /no es un correo simple/],
    ['"a@b"@gmail.com', /no es un correo simple/],
    ['a\\b@gmail.com', /no es un correo simple/],
    ['.a@gmail.com', /no es un correo simple/],
    ['a..b@gmail.com', /no es un correo simple/],
    ['a@b@gmail.com', /no es un correo simple/],
    // DPV-01: Unicode que toLowerCase() convertiría en ASCII.
    ['K@gmail.com', /no es un correo simple/],             // signo Kelvin -> k
    ['persona@gmaİl.com', /no es un correo simple/],
    ['Kipti-evaluacion.com', /no es un dominio/],
  ])('%j se rechaza', (entrada, motivo) => {
    expect(interpretarLista(entrada).errores[0]).toMatch(motivo);
  });

  test('direcciones simples habituales sí valen', () => {
    expect(interpretarLista('carlosochoa06.01.12@gmail.com,ana_m+pruebas@tipti-evaluacion.com,a-b%c@x.io').errores)
      .toEqual([]);
  });
});

describe('destinatarioPermitido', () => {
  const lista = interpretarLista(EJEMPLO);
  const dev = { produccion: false, lista };

  test.each([
    ['evaluador@tipti-evaluacion.com', true],
    ['ADMIN@Tipti-Evaluacion.com', true],
    ['carlosochoa06.01.12@gmail.com', true],
    ['otro@gmail.com', false],
    ['ana@tipti.market', false],
    ['x@sub.tipti-evaluacion.com', false],          // dominio EXACTO, no subdominios
    ['x@tipti-evaluacion.com.evil.com', false],
    ['otro@gmail.com,x@tipti-evaluacion.com', false], // nunca dos destinatarios
    ['Nombre <x@tipti-evaluacion.com>', false],
    ['x(c)@tipti-evaluacion.com', false],           // DP-01: comentario
    ['g:x@tipti-evaluacion.com', false],            // DP-01: grupo
    ['x\u0000@tipti-evaluacion.com', false],        // DP-01: control
    ['Karlosochoa06.01.12@gmail.com', false],    // DPV-01: Kelvin, NO es «c»/«k» ASCII
    ['x@Kipti-evaluacion.com', false],
    [' x@tipti-evaluacion.com', false],             // se valida tal como se entrega
    ['', false], [null, false],
  ])('%j -> %s', (correo, esperado) => {
    expect(destinatarioPermitido(correo, dev)).toBe(esperado);
  });

  test('sin lista, o en producción, no filtra', () => {
    expect(destinatarioPermitido('ana@tipti.market', { produccion: false, lista: interpretarLista('') })).toBe(true);
    expect(destinatarioPermitido('ana@tipti.market', { produccion: true, lista })).toBe(true);
  });

  test('hosts de captura', () => {
    expect(['mailpit', 'MAILPIT', 'localhost', '127.0.0.1', '::1'].every(esHostDeCaptura)).toBe(true);
    expect(esHostDeCaptura('smtppro.zoho.com')).toBe(false);
  });
});

describe('arranque', () => {
  const variables = (env) => validarConfiguracion(env).map((e) => e.variable);
  const DEV_ZOHO = { NODE_ENV: 'development', SMTP_HOST: 'smtppro.zoho.com', SMTP_PORT: '465', SMTP_SECURE: 'true' };

  test('desarrollo con SMTP real y SIN lista: no arranca, y dice por qué', () => {
    const e = validarConfiguracion(DEV_ZOHO);
    expect(e.map((x) => x.variable)).toEqual(['SMTP_DESTINATARIOS_PERMITIDOS']);
    expect(e[0].mensaje).toMatch(/smtppro\.zoho\.com.*obligatoria/);
  });

  test('desarrollo con SMTP real y lista válida: arranca', () => {
    expect(validarConfiguracion({ ...DEV_ZOHO, SMTP_DESTINATARIOS_PERMITIDOS: EJEMPLO })).toEqual([]);
  });

  test('una lista con un dominio genérico completo no arranca, aunque el host sea Mailpit', () => {
    const e = validarConfiguracion({ NODE_ENV: 'development', SMTP_HOST: 'mailpit',
      SMTP_DESTINATARIOS_PERMITIDOS: 'tipti-evaluacion.com,gmail.com' });
    expect(e.map((x) => x.variable)).toEqual(['SMTP_DESTINATARIOS_PERMITIDOS']);
    expect(e[0].mensaje).toMatch(/gmail\.com.*genérico/);
  });

  test.each([['mailpit'], ['localhost'], [''], [undefined]])('con host de captura o sin SMTP (%p) la lista no hace falta', (SMTP_HOST) => {
    expect(variables({ NODE_ENV: 'development', SMTP_HOST })).toEqual([]);
  });

  test('una lista de solo comas cuenta como vacía', () => {
    expect(variables({ ...DEV_ZOHO, SMTP_DESTINATARIOS_PERMITIDOS: ' , ,' })).toEqual(['SMTP_DESTINATARIOS_PERMITIDOS']);
  });

  test('en producción la variable no puede existir', () => {
    const PROD = {
      NODE_ENV: 'production', AUTH_MODE: 'google', GOOGLE_CLIENT_ID: '123456789-abcdef.apps.googleusercontent.com',
      JWT_SECRET: 'K7mQp2vR9xL4nT8wY3zB6cF1hJ5sD0gA7eU2iO9kM4pV', SERVICE_TOKEN: 'Z3xN8bV5cM2qW7eR4tY1uI6oP9aS0dF3gH8jK5lQ2wE7',
      DATABASE_URL: 'postgresql://app_rw:S3cr3t0Real@db:5432/tipti_eval', CORS_ORIGINS: 'https://evaluacion.miempresa.com',
      SMTP_HOST: 'smtp.zoho.com', SMTP_PORT: '587', SMTP_SECURE: 'false', SMTP_USER: 'e@miempresa.com', SMTP_PASS: 'x',
      SMTP_FROM: 'e@miempresa.com', APP_URL_PUBLICA: 'https://evaluacion.miempresa.com',
    };
    expect(variables(PROD)).toEqual([]);
    const e = validarConfiguracion({ ...PROD, SMTP_DESTINATARIOS_PERMITIDOS: 'miempresa.com' });
    expect(e.map((x) => x.variable)).toEqual(['SMTP_DESTINATARIOS_PERMITIDOS']);
    expect(e[0].mensaje).toMatch(/Solo se usa fuera de producción/);
    // DP-02: el contrato es «vacía», no «ausente»: docker-compose.yml la pasa
    // siempre, vacía si el .env no la define. Vacía o con espacios, arranca.
    expect(variables({ ...PROD, SMTP_DESTINATARIOS_PERMITIDOS: '' })).toEqual([]);
    expect(variables({ ...PROD, SMTP_DESTINATARIOS_PERMITIDOS: '   ' })).toEqual([]);
    // Cualquier valor no vacío, aunque sea inválido o solo comas con algo, aborta.
    expect(variables({ ...PROD, SMTP_DESTINATARIOS_PERMITIDOS: ',x' })).toEqual(['SMTP_DESTINATARIOS_PERMITIDOS']);
  });
});

describe('outbox: cancelación', () => {
  const cuenta = { correo: 'ana@tipti.market', activo_app: true, rol: 'evaluador' };
  test('un destinatario no permitido se cancela con su motivo, que está en la lista cerrada', () => {
    const permitido = (c) => c.endsWith('@tipti-evaluacion.com');
    expect(motivoCancelacion({ tipo: 'recordatorio', cuenta, avisoVigente: true, permitido })).toBe('destinatario_no_permitido');
    expect(MOTIVOS_CANCELACION).toContain('destinatario_no_permitido');
    expect(motivoCancelacion({ tipo: 'recordatorio', cuenta: { ...cuenta, correo: 'e@tipti-evaluacion.com' },
      avisoVigente: true, permitido })).toBeNull();
  });
  test('los motivos anteriores mandan: una cuenta inactiva sigue siendo cuenta_inactiva', () => {
    expect(motivoCancelacion({ tipo: 'recordatorio', cuenta: { ...cuenta, activo_app: false }, avisoVigente: true,
      permitido: () => false })).toBe('cuenta_inactiva');
  });
  test('sin `permitido` (producción) nada se cancela por destinatario', () => {
    expect(motivoCancelacion({ tipo: 'recordatorio', cuenta, avisoVigente: true })).toBeNull();
  });
  test('el CHECK de schema.sql y la migración admiten el motivo nuevo (misma lista que el código)', () => {
    const fs = require('fs');
    const path = require('path');
    const lista = (sql) => {
      const m = /notificaciones_outbox_cancelacion_check[\s\S]*?motivo_cancelacion IN\s*\(([^)]*)\)/.exec(sql);
      return m[1].match(/'([a-z_]+)'/g).map((s) => s.slice(1, -1)).sort();
    };
    const raiz = path.join(__dirname, '..', '..', 'db');
    const esperado = [...MOTIVOS_CANCELACION].sort();
    expect(lista(fs.readFileSync(path.join(raiz, 'schema.sql'), 'utf8'))).toEqual(esperado);
    // La lista de la migración más reciente que la reemplaza; la anterior, contenida.
    expect(lista(fs.readFileSync(path.join(raiz, 'migraciones', '2026-11-07-fases-periodo.sql'), 'utf8')))
      .toEqual(esperado);
    expect(esperado).toEqual(expect.arrayContaining(
      lista(fs.readFileSync(path.join(raiz, 'migraciones', '2026-10-29-outbox-destinatario-no-permitido.sql'), 'utf8'))));
  });
});

describe('correo.service: última barrera', () => {
  const ENTORNO = ['NODE_ENV', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_DESTINATARIOS_PERMITIDOS'];
  let guardado;
  beforeEach(() => { guardado = Object.fromEntries(ENTORNO.map((k) => [k, process.env[k]])); jest.resetModules(); });
  afterEach(() => {
    for (const [k, v] of Object.entries(guardado)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    jest.resetModules();
  });
  const cargar = (env) => {
    for (const k of ENTORNO) delete process.env[k];
    Object.assign(process.env, env);
    jest.doMock('nodemailer', () => ({ createTransport: jest.fn(() => ({ sendMail: jest.fn() })) }));
    return { correo: require('../src/services/correo.service'), nodemailer: require('nodemailer') };
  };

  test('rechaza un destinatario no permitido SIN abrir conexión, y el error no lo cita', async () => {
    const { correo, nodemailer } = cargar({ NODE_ENV: 'development', SMTP_HOST: 'smtppro.zoho.com',
      SMTP_PORT: '465', SMTP_SECURE: 'true', SMTP_DESTINATARIOS_PERMITIDOS: EJEMPLO });
    const e = await correo.enviar({ para: 'ana@tipti.market', asunto: 'a', cuerpo: 'b' }).catch((x) => x);
    expect(e.code).toBe('EDESTINO_NO_PERMITIDO');
    expect(e.message).not.toMatch(/ana@/);
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
    expect(correo.permitido('evaluador@tipti-evaluacion.com')).toBe(true);
  });

  test('en modo consola también se aplica la lista (si existe)', async () => {
    const { correo } = cargar({ NODE_ENV: 'development', SMTP_DESTINATARIOS_PERMITIDOS: 'tipti-evaluacion.com' });
    await expect(correo.enviar({ para: 'ana@tipti.market', asunto: 'a', cuerpo: 'b' })).rejects.toMatchObject({ code: 'EDESTINO_NO_PERMITIDO' });
    await expect(correo.enviar({ para: 'x@tipti-evaluacion.com', asunto: 'a', cuerpo: 'b' })).resolves.toEqual({ modo: 'consola' });
  });

  test('sin lista y con Mailpit, todo pasa (comportamiento de siempre)', () => {
    const { correo } = cargar({ NODE_ENV: 'development', SMTP_HOST: 'mailpit', SMTP_PORT: '1025' });
    expect(correo.permitido('ana@tipti.market')).toBe(true);
  });

  // DP-01: lo comprobado es EXACTAMENTE lo que va al sobre SMTP. Servidor SMTP
  // local (sin TLS, fuera de producción) que registra los RCPT TO; nodemailer
  // real, sin simular.
  test('el RCPT TO del envío real es la dirección permitida, y una reinterpretable no sale', async () => {
    const net = require('net');
    const rcpt = [];
    const servidor = net.createServer((s) => {
      s.write('220 prueba ESMTP\r\n');
      let buf = '';
      let datos = false;
      s.on('data', (b) => {
        buf += b;
        while (buf.includes('\r\n')) {
          const i = buf.indexOf('\r\n');
          const linea = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (datos) { if (linea === '.') { datos = false; s.write('250 ok\r\n'); } continue; }
          if (/^RCPT/i.test(linea)) rcpt.push(linea);
          if (/^EHLO/i.test(linea)) s.write('250 prueba\r\n');
          else if (/^DATA/i.test(linea)) { datos = true; s.write('354 sigue\r\n'); }
          else if (/^QUIT/i.test(linea)) s.end('221 adios\r\n');
          else s.write('250 ok\r\n');
        }
      });
    });
    await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
    try {
      for (const k of ENTORNO) delete process.env[k];
      Object.assign(process.env, { NODE_ENV: 'development', SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(servidor.address().port), SMTP_SECURE: 'false',
        SMTP_DESTINATARIOS_PERMITIDOS: 'persona@gmail.com,k@gmail.com,tipti-evaluacion.com' });
      jest.dontMock('nodemailer');
      const correo = require('../src/services/correo.service');   // nodemailer REAL
      await correo.enviar({ para: 'persona@gmail.com', asunto: 'a', cuerpo: 'b' });
      await correo.enviar({ para: 'Evaluador@Tipti-Evaluacion.com', asunto: 'a', cuerpo: 'b' });
      for (const para of ['persona(x)@gmail.com', 'g:persona@gmail.com', 'otra(persona@gmail.com)@tipti-evaluacion.com',
        'K@gmail.com']) {                                        // DPV-01: «K» Kelvin con k@gmail.com permitido
        await expect(correo.enviar({ para, asunto: 'a', cuerpo: 'b' })).rejects.toMatchObject({ code: 'EDESTINO_NO_PERMITIDO' });
      }
      // Comparación EXACTA de la parte local (nada de minúsculas que pudieran
      // ocultar un Unicode); nodemailer solo normaliza el dominio a minúsculas,
      // que no distingue mayúsculas.
      expect(rcpt).toEqual(['RCPT TO:<persona@gmail.com>', 'RCPT TO:<Evaluador@tipti-evaluacion.com>']);
    } finally {
      await new Promise((r) => servidor.close(r));
    }
  });

  test('importar con SMTP real y sin lista ABORTA (el arranque)', () => {
    expect(() => cargar({ NODE_ENV: 'development', SMTP_HOST: 'smtppro.zoho.com', SMTP_PORT: '465', SMTP_SECURE: 'true' }))
      .toThrow(/SMTP_DESTINATARIOS_PERMITIDOS/);
  });
});
