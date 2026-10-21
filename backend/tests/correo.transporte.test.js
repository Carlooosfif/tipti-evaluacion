// ============================================================================
// M-15 — plazos del transporte SMTP frente al plazo de reclamo de la outbox.
//
// Si un envío pudiera durar más que el reclamo de su fila, otro ciclo la
// daría por abandonada y la reclamaría mientras el primero sigue en curso:
// correo duplicado. Este test fija que los cuatro plazos de nodemailer están
// EXPLÍCITOS (sin depender de sus valores por defecto, que suman minutos) y
// que su suma queda claramente por debajo del plazo de reclamo.
// ============================================================================

// Se carga correo.service CON SMTP_HOST para que construya el transporte real,
// y se intercepta createTransport para ver las opciones que recibe de verdad.
function cargarConSmtp() {
  let opciones;
  let res;
  jest.isolateModules(() => {
    process.env.SMTP_HOST = 'mailpit';
    jest.doMock('nodemailer', () => ({
      createTransport: jest.fn((o) => { opciones = o; return { sendMail: jest.fn() }; }),
    }));
    const correo = require('../src/services/correo.service');
    const { OUTBOX_PLAZO_RECLAMO_SEGUNDOS } = require('../src/config/env');
    res = { correo, opciones, plazoMs: OUTBOX_PLAZO_RECLAMO_SEGUNDOS * 1000 };
  });
  delete process.env.SMTP_HOST;
  jest.dontMock('nodemailer');
  return res;
}

const PLAZOS = ['dnsTimeout', 'connectionTimeout', 'greetingTimeout', 'socketTimeout'];

describe('transporte SMTP — plazos explícitos', () => {
  const { correo, opciones, plazoMs } = cargarConSmtp();

  test('el transporte se construye con los cuatro plazos, todos numéricos y positivos', () => {
    expect(correo.modo()).toBe('smtp');
    for (const p of PLAZOS) {
      expect(typeof opciones[p]).toBe('number');
      expect(opciones[p]).toBeGreaterThan(0);
    }
  });

  test('el peor caso es la suma de los plazos que de verdad recibe el transporte', () => {
    const suma = PLAZOS.reduce((a, p) => a + opciones[p], 0);
    expect(correo.PEOR_CASO_SMTP_MS).toBe(suma);
    expect(suma).toBe(45_000);
  });

  test('el peor envío es CLARAMENTE menor al plazo de reclamo (menos de la mitad)', () => {
    expect(plazoMs).toBe(120_000);
    expect(correo.PEOR_CASO_SMTP_MS * 2).toBeLessThanOrEqual(plazoMs);
  });
});
