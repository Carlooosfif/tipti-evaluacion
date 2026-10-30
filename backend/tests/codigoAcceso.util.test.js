// ============================================================================
// utils/codigoAcceso.util.js — el código de acceso por correo, sin base.
// ============================================================================
const cod = require('../src/utils/codigoAcceso.util');

const CLAVE = cod.claveHmac('secreto-de-prueba-suficientemente-largo-123');

describe('generarCodigo', () => {
  test('siempre 6 dígitos, con ceros a la izquierda', () => {
    for (let i = 0; i < 2000; i += 1) expect(cod.generarCodigo()).toMatch(/^\d{6}$/);
  });
  test('no se repite en una muestra razonable (azar criptográfico)', () => {
    const vistos = new Set(Array.from({ length: 500 }, () => cod.generarCodigo()));
    expect(vistos.size).toBeGreaterThan(490);
  });
});

describe('huella (HMAC ligado a cédula y correo)', () => {
  const base = { cedula: '0912345600', correo: 'Admin@Tipti-Evaluacion.com', codigo: '123456' };

  test('32 bytes, determinista, sin el código en claro', () => {
    const h = cod.huella(CLAVE, base);
    expect(h).toHaveLength(32);
    expect(cod.huella(CLAVE, base).equals(h)).toBe(true);
    expect(h.toString('hex')).not.toContain('123456');
  });

  test('el correo se compara sin mayúsculas; cambiarlo, o la cédula, o el código, cambia la huella', () => {
    const h = cod.huella(CLAVE, base);
    expect(cod.huella(CLAVE, { ...base, correo: 'admin@tipti-evaluacion.com' }).equals(h)).toBe(true);
    expect(cod.huella(CLAVE, { ...base, correo: 'otro@tipti-evaluacion.com' }).equals(h)).toBe(false);
    expect(cod.huella(CLAVE, { ...base, cedula: '0912355732' }).equals(h)).toBe(false);
    expect(cod.huella(CLAVE, { ...base, codigo: '123457' }).equals(h)).toBe(false);
  });

  test('sin la clave no se reproduce: otra clave da otra huella', () => {
    const otra = cod.claveHmac('otro-secreto-distinto-tambien-largo-456');
    expect(cod.huella(otra, base).equals(cod.huella(CLAVE, base))).toBe(false);
  });

  test('la clave se deriva (HKDF): no es el secreto, y sin secreto no hay clave', () => {
    expect(CLAVE).toHaveLength(32);
    expect(CLAVE.toString()).not.toContain('secreto-de-prueba');
    expect(() => cod.claveHmac('')).toThrow(/secreto/);
  });
});

describe('coincide (tiempo constante)', () => {
  const h = cod.huella(CLAVE, { cedula: 'c', correo: 'a@b.com', codigo: '000001' });
  test('igual / distinta / de otro largo', () => {
    expect(cod.coincide(Buffer.from(h), h)).toBe(true);
    expect(cod.coincide(Buffer.alloc(32), h)).toBe(false);
    expect(cod.coincide(Buffer.alloc(16), h)).toBe(false);
    expect(cod.coincide(null, h)).toBe(false);
  });
  test('usa crypto.timingSafeEqual', () => {
    const crypto = require('crypto');
    const espia = jest.spyOn(crypto, 'timingSafeEqual');
    cod.coincide(Buffer.from(h), h);
    expect(espia).toHaveBeenCalled();
    espia.mockRestore();
  });
});

describe('plantilla del correo', () => {
  test('solo el código y su vigencia: ni nombre, ni rol, ni enlace', () => {
    const { asunto, cuerpo } = cod.plantilla({ codigo: '048213', nombreSistema: 'Evaluación de Desempeño' });
    expect(asunto).toBe('Tu código de acceso');
    expect(cuerpo).toContain('048213');
    expect(cuerpo).toMatch(/Vence en 10 minutos y solo sirve una vez/);
    expect(cuerpo).not.toMatch(/https?:|@|administrador|evaluador/i);
  });
});
