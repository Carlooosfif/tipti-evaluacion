// ============================================================================
// Transporte SMTP real (nodemailer) contra servidores SMTP LOCALES de prueba.
//
//   H6 (revisión 2026-10-21) — en producción el correo no viaja en claro:
//     * un servidor que anuncia AUTH sin STARTTLS no recibe AUTH (era la
//       reproducción de la revisión: se autenticaba en claro);
//     * TLS implícito verifica el certificado (uno autofirmado se rechaza).
//   H7 — el plazo total CIERRA el transporte:
//     * SMTP que gotea "250-…" sin la línea final (el caso de la revisión);
//     * DNS que no responde, servidor que acepta TCP y no saluda, host que no
//       responde al conectar;
//     en todos, enviar() rechaza dentro del plazo y el socket queda cerrado.
//   Y el consumidor no se queda ocupado: la fila vuelve a pendiente y el
//   siguiente correo de la cola sí sale.
//
// Certificado de prueba: tests/fixtures/smtp-tls (autofirmado, CN=localhost,
// solo para estos servidores locales).
// ============================================================================
const fs = require('fs');
const net = require('net');
const path = require('path');
const tls = require('tls');
const correo = require('../src/services/correo.service');

const CERT = fs.readFileSync(path.join(__dirname, 'fixtures', 'smtp-tls', 'certificado.pem'));
const CLAVE = fs.readFileSync(path.join(__dirname, 'fixtures', 'smtp-tls', 'clave.pem'));

const MENSAJE = { from: 'evaluaciones@x.test', to: 'ana@x.test', subject: 'Prueba', text: 'Hola' };

// --- Servidor SMTP mínimo -----------------------------------------------------
// `alDatos`: 'ok' (acepta) o 'goteo' (emite "250-espera" cada 200 ms y nunca
// la línea final). `saludar`: false = acepta TCP y no dice nada.
function servidorSmtp({ anunciarStarttls = false, alDatos = 'ok', saludar = true, tlsImplicito = false } = {}) {
  const registro = { comandos: [], sesiones: 0, cerrados: [], goteos: 0 };
  const atender = (socket) => {
    registro.sesiones += 1;
    let enDatos = false;
    let bufer = '';
    let goteo = null;
    socket.on('error', () => {});
    socket.on('close', () => { clearInterval(goteo); registro.cerrados.push(Date.now()); });
    if (saludar) socket.write('220 prueba ESMTP\r\n');
    socket.on('data', (trozo) => {
      bufer += trozo.toString('latin1');
      if (enDatos) {
        if (!bufer.includes('\r\n.\r\n')) return;
        enDatos = false;
        bufer = '';
        if (alDatos === 'goteo') {
          goteo = setInterval(() => { registro.goteos += 1; socket.write('250-espera\r\n'); }, 200);
        } else {
          socket.write('250 encolado\r\n');
        }
        return;
      }
      let fin;
      while ((fin = bufer.indexOf('\r\n')) >= 0) {
        const linea = bufer.slice(0, fin);
        bufer = bufer.slice(fin + 2);
        const cmd = linea.split(' ')[0].toUpperCase();
        registro.comandos.push(cmd);
        if (cmd === 'EHLO') {
          socket.write(`250-prueba\r\n${anunciarStarttls ? '250-STARTTLS\r\n' : ''}250-AUTH PLAIN LOGIN\r\n250 OK\r\n`);
        } else if (cmd === 'AUTH') socket.write('235 autenticado\r\n');
        else if (cmd === 'MAIL' || cmd === 'RCPT') socket.write('250 OK\r\n');
        else if (cmd === 'DATA') { enDatos = true; socket.write('354 adelante\r\n'); }
        else if (cmd === 'QUIT') { socket.end('221 adiós\r\n'); }
        else socket.write('502 no implementado\r\n');
      }
    });
  };
  const servidor = tlsImplicito ? tls.createServer({ key: CLAVE, cert: CERT }, atender) : net.createServer(atender);
  return new Promise((resolve) => servidor.listen(0, '127.0.0.1', () => resolve({
    puerto: servidor.address().port, registro,
    cerrar: () => new Promise((r) => { servidor.close(() => r()); setTimeout(r, 300).unref(); }),
  })));
}

const cfg = (puerto, extra = {}) => ({ host: '127.0.0.1', port: puerto, secure: false, user: '', pass: '',
                                        from: 'evaluaciones@x.test', plazoTotalMs: 5000, produccion: false, ...extra });
async function medir(promesa) {
  const t0 = Date.now();
  try { await promesa; return { ok: true, ms: Date.now() - t0 }; } catch (e) { return { error: e, ms: Date.now() - t0 }; }
}

// ============================================================================
describe('H6 — opciones del transporte', () => {
  test('producción con STARTTLS: requireTLS y certificado verificado contra el host, TLS ≥ 1.2', () => {
    const o = correo.opcionesTransporte(cfg(587, { host: 'smtp.zoho.com', produccion: true }));
    expect(o).toMatchObject({ secure: false, requireTLS: true, ignoreTLS: false,
      tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2', servername: 'smtp.zoho.com' } });
  });

  test('producción con TLS implícito: secure, y el mismo control del certificado', () => {
    const o = correo.opcionesTransporte(cfg(465, { host: 'smtp.zoho.com', secure: true, produccion: true }));
    expect(o).toMatchObject({ secure: true, requireTLS: false,
      tls: { rejectUnauthorized: true, servername: 'smtp.zoho.com' } });
  });

  test('desarrollo sin SMTP_SECURE (Mailpit): sin TLS impuesto', () => {
    const o = correo.opcionesTransporte(cfg(1025, { host: 'mailpit' }));
    expect(o).toMatchObject({ secure: false, requireTLS: false });
    expect(o.tls).toBeUndefined();
  });

  test('la configuración real del proceso nunca lleva una CA de pruebas', () => {
    expect(correo.CONFIG.ca).toBeUndefined();
  });

  test('los cuatro plazos por fase siguen explícitos', () => {
    const o = correo.opcionesTransporte(cfg(25));
    for (const p of ['dnsTimeout', 'connectionTimeout', 'greetingTimeout', 'socketTimeout']) {
      expect(o[p]).toBe(correo.TIEMPOS_SMTP[p]);
    }
  });
});

describe('H6 — contra servidores reales', () => {
  test('servidor que anuncia AUTH sin STARTTLS: en producción NO recibe AUTH y el envío falla', async () => {
    const s = await servidorSmtp({ anunciarStarttls: false });
    try {
      const r = await medir(correo.enviarConPlazo(
        cfg(s.puerto, { produccion: true, user: 'u@x.test', pass: 'secreta' }), MENSAJE));
      expect(r.error).toBeDefined();
      expect(s.registro.comandos).not.toContain('AUTH');
      expect(s.registro.comandos).not.toContain('MAIL');
    } finally { await s.cerrar(); }
  });

  test('control: el MISMO servidor en desarrollo sí recibe AUTH en claro (lo que H6 impide en producción)', async () => {
    const s = await servidorSmtp({ anunciarStarttls: false });
    try {
      const r = await medir(correo.enviarConPlazo(cfg(s.puerto, { user: 'u@x.test', pass: 'secreta' }), MENSAJE));
      expect(r.ok).toBe(true);
      expect(s.registro.comandos).toContain('AUTH');
    } finally { await s.cerrar(); }
  });

  test('TLS implícito con un certificado en el que no se confía: rechazado, sin llegar a hablar SMTP', async () => {
    const s = await servidorSmtp({ tlsImplicito: true });
    try {
      const r = await medir(correo.enviarConPlazo(
        cfg(s.puerto, { host: 'localhost', secure: true, produccion: true }), MENSAJE));
      expect(r.error).toBeDefined();
      expect(s.registro.comandos).toEqual([]);
    } finally { await s.cerrar(); }
  });

  test('control: con su CA, el mismo servidor TLS acepta el correo (la prueba no falla por otra causa)', async () => {
    const s = await servidorSmtp({ tlsImplicito: true });
    try {
      const r = await medir(correo.enviarConPlazo(
        cfg(s.puerto, { host: 'localhost', secure: true, produccion: true, ca: CERT }), MENSAJE));
      expect(r.ok).toBe(true);
      expect(s.registro.comandos).toEqual(expect.arrayContaining(['EHLO', 'MAIL', 'RCPT', 'DATA']));
    } finally { await s.cerrar(); }
  });
});

// ============================================================================
describe('H7 — el plazo total cierra el transporte', () => {
  const PLAZO = 1200;
  const MARGEN = 1000;   // holgura de planificación del test; muy por debajo de socketTimeout (20 s)

  test('SMTP que gotea "250-…" sin línea final: se corta dentro del plazo y el servidor ve el cierre', async () => {
    const s = await servidorSmtp({ alDatos: 'goteo' });
    try {
      const r = await medir(correo.enviarConPlazo(cfg(s.puerto, { plazoTotalMs: PLAZO }), MENSAJE));
      expect(r.error?.code).toBe('EPLAZO_TOTAL');
      expect(r.ms).toBeGreaterThanOrEqual(PLAZO - 50);
      expect(r.ms).toBeLessThan(PLAZO + MARGEN);
      expect(s.registro.goteos).toBeGreaterThan(0);          // de verdad goteaba
      await new Promise((ok) => setTimeout(ok, 100));
      expect(s.registro.cerrados).toHaveLength(1);          // y la conexión se CERRÓ
    } finally { await s.cerrar(); }
  });

  test('lo mismo sobre TLS implícito: destruir el socket de abajo cierra también el TLS', async () => {
    const s = await servidorSmtp({ alDatos: 'goteo', tlsImplicito: true });
    try {
      const r = await medir(correo.enviarConPlazo(
        cfg(s.puerto, { host: 'localhost', secure: true, produccion: true, ca: CERT, plazoTotalMs: PLAZO }), MENSAJE));
      expect(r.error?.code).toBe('EPLAZO_TOTAL');
      expect(r.ms).toBeLessThan(PLAZO + MARGEN);
      await new Promise((ok) => setTimeout(ok, 100));
      expect(s.registro.cerrados).toHaveLength(1);
    } finally { await s.cerrar(); }
  });

  test('DNS que no responde: la resolución queda dentro del plazo total', async () => {
    let consultas = 0;
    const lookupColgado = () => { consultas += 1; };   // nunca llama a su callback
    const r = await medir(correo.enviarConPlazo(
      cfg(25, { host: 'smtp.colgado.test', plazoTotalMs: PLAZO }), MENSAJE, { lookup: lookupColgado }));
    expect(consultas).toBe(1);
    expect(r.error?.code).toBe('EPLAZO_TOTAL');
    expect(r.ms).toBeLessThan(PLAZO + MARGEN);
  });

  test('servidor que acepta TCP y no saluda: cortado por el plazo, no por greetingTimeout (10 s)', async () => {
    const s = await servidorSmtp({ saludar: false });
    try {
      const r = await medir(correo.enviarConPlazo(cfg(s.puerto, { plazoTotalMs: PLAZO }), MENSAJE));
      expect(r.error?.code).toBe('EPLAZO_TOTAL');
      expect(r.ms).toBeLessThan(PLAZO + MARGEN);
      await new Promise((ok) => setTimeout(ok, 100));
      expect(s.registro.cerrados).toHaveLength(1);
    } finally { await s.cerrar(); }
  });

  test('host que no responde al conectar (IP no enrutable): termina dentro del plazo', async () => {
    // Según la red, el SYN queda sin respuesta (lo corta el plazo) o el sistema
    // devuelve un error de inmediato; en ningún caso se espera más que el plazo.
    const r = await medir(correo.enviarConPlazo(cfg(25, { host: '10.255.255.1', plazoTotalMs: PLAZO }), MENSAJE));
    expect(r.error).toBeDefined();
    expect(r.ms).toBeLessThan(PLAZO + MARGEN);
  });

  test('control: un servidor normal entrega muy por debajo del plazo', async () => {
    const s = await servidorSmtp();
    try {
      const r = await medir(correo.enviarConPlazo(cfg(s.puerto, { plazoTotalMs: PLAZO }), MENSAJE));
      expect(r.ok).toBe(true);
      expect(r.ms).toBeLessThan(PLAZO);
    } finally { await s.cerrar(); }
  });
});

// ============================================================================
// El consumidor con el transporte REAL: el envío que gotea devuelve su fila a
// pendiente y el lote sigue con la siguiente, que sí sale. El repositorio se
// simula (su SQL se prueba en outbox.test.js y contra PostgreSQL en test:rbac).
describe('H7 — el consumidor no se queda ocupado', () => {
  test('fila que gotea -> pendiente con smtp:EPLAZO_TOTAL; la siguiente de la cola se envía', async () => {
    // El primer envío gotea; el segundo, al mismo servidor, se acepta.
    let sesion = 0;
    const s = await servidorSmtp({ alDatos: 'goteo' });
    const servidorBueno = await servidorSmtp();
    const proxy = net.createServer((cliente) => {
      sesion += 1;
      const destino = net.connect(sesion === 1 ? s.puerto : servidorBueno.puerto, '127.0.0.1');
      cliente.pipe(destino).pipe(cliente);
      cliente.on('error', () => destino.destroy());
      destino.on('error', () => cliente.destroy());
      cliente.on('close', () => destino.destroy());
    });
    await new Promise((ok) => proxy.listen(0, '127.0.0.1', ok));

    const filas = [1, 2].map((id) => ({ id, reclamo: `t${id}`, intentos: 1, max_intentos: 5, tipo: 'recordatorio',
      cedula_destinatario: `C${id}`, contexto: { periodo_id: 1 }, clave_idempotencia: `k${id}`,
      para: `viejo${id}@x.test`, asunto: 'A', cuerpo: 'B' }));
    const registro = [];
    let resultado;
    const t0 = Date.now();
    try {
      jest.isolateModules(() => {
        Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(proxy.address().port),
                                     SMTP_PLAZO_TOTAL_SEGUNDOS: '1' });
        jest.doMock('../src/repositories/outbox.repo', () => ({
          recuperarAgotados: async () => 0,
          reclamar: async () => filas.shift() || null,
          destinatario: async (f) => ({ avisoVigente: true,
            cuenta: { cedula: f.cedula_destinatario, correo: `vigente-${f.id}@x.test`, rol: 'evaluador', activo_app: true } }),
          registrarError: async (f, codigo) => { registro.push([f.id, 'error', codigo]); return 'pendiente'; },
          registrarExito: async (f, modo, para) => { registro.push([f.id, modo, para]); return true; },
          cancelar: async () => { throw new Error('no debía cancelar'); },
        }));
        const consumidor = require('../src/services/outbox.consumidor');
        resultado = consumidor.procesarLote();
      });
      resultado = await resultado;
    } finally {
      for (const v of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_PLAZO_TOTAL_SEGUNDOS']) delete process.env[v];
      jest.dontMock('../src/repositories/outbox.repo');
      await new Promise((ok) => proxy.close(ok));
      await s.cerrar();
      await servidorBueno.cerrar();
    }
    expect(registro).toEqual([[1, 'error', 'smtp:EPLAZO_TOTAL'], [2, 'smtp', 'vigente-2@x.test']]);
    expect(resultado).toMatchObject({ procesadas: 2, pendiente: 1, enviado: 1 });
    expect(Date.now() - t0).toBeLessThan(1000 + 2000);
  });
});
