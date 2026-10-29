// ============================================================================
// Lectura de CSV tal como los exporta Excel en Windows (carga de
// colaboradores, 2026-10-29). Incluye tres archivos reales en
// tests/fixtures/csv/:
//   * excel-csv-windows1252.csv — Excel 16, «CSV (delimitado por comas)»:
//     Windows-1252 sin BOM, ',' (separador de lista de este equipo), CRLF.
//   * excel-csv-utf8.csv        — Excel 16, «CSV UTF-8»: con BOM.
//   * manual-puntoycoma-windows1252.csv — escrito a mano como lo exporta
//     Excel en español: ';', Windows-1252, CRLF, un campo con salto de línea
//     y una fila «;;;;» al final. (No se cambió la configuración regional
//     del equipo para generarlo con Excel.)
// ============================================================================
const fs = require('fs');
const path = require('path');
const { decodificar, detectarSeparador, parsear, leerCsv, campoCsv, LIMITE_FILAS } =
  require('../src/utils/csv.util');

const fixture = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'csv', n));
const errorDe = (fn) => { try { fn(); } catch (e) { return e; } return null; };

describe('archivos reales de Excel', () => {
  test('«CSV» de Excel: Windows-1252, coma, tildes y ñ correctas, campo con separadores entre comillas', () => {
    const r = leerCsv(fixture('excel-csv-windows1252.csv'));
    expect(r.codificacion).toBe('Windows-1252');
    expect(r.separador).toBe(',');
    expect(r.cabecera[0]).toBe('cedula');
    expect(r.filas).toHaveLength(3);
    expect(r.filas[0].campos[1]).toBe('Íñigo Muñoz Peña');
    expect(r.filas[0].campos[0]).toBe('0912345675');           // el 0 inicial se conserva (celda de texto)
    expect(r.filas[1].campos[1]).toBe('María José Ñáñez');
    expect(r.filas[1].campos[3]).toBe('Analista; Compras, Senior');
    expect(r.filas[1].campos[12]).toBe('sí');
    expect(r.filas[2].campos[1]).toBe('Zoë Brontë');
    expect(r.filas.map((f) => f.numero)).toEqual([2, 3, 4]);
  });

  test('«CSV UTF-8» de Excel: con BOM, mismo contenido', () => {
    const r = leerCsv(fixture('excel-csv-utf8.csv'));
    expect(r.codificacion).toBe('UTF-8 con BOM');
    expect(r.cabecera[0]).toBe('cedula');                       // el BOM no se queda pegado a la cabecera
    expect(r.filas.map((f) => f.campos)).toEqual(leerCsv(fixture('excel-csv-windows1252.csv')).filas.map((f) => f.campos));
  });

  test('punto y coma (Excel en español), Windows-1252, salto de línea dentro de un campo y filas vacías al final', () => {
    const r = leerCsv(fixture('manual-puntoycoma-windows1252.csv'));
    expect(r.codificacion).toBe('Windows-1252');
    expect(r.separador).toBe(';');
    expect(r.cabecera.slice(0, 3)).toEqual(['Cédula', 'Nombre', 'Correo Electrónico']);
    expect(r.filas).toHaveLength(3);                            // la fila «;;;;» y la vacía se ignoran
    expect(r.filas[1].campos[3]).toBe('Analista; Compras, "Senior"');
    expect(r.filas[2].campos[3]).toBe('Línea 1\r\nLínea 2');
    expect(r.filas[2].numero).toBe(4);                          // una fila de Excel, aunque ocupe dos líneas
  });
});

describe('codificación', () => {
  test('UTF-8 sin BOM se lee como UTF-8', () => {
    expect(decodificar(Buffer.from('cédula\nÑ', 'utf8'))).toEqual({ texto: 'cédula\nÑ', codificacion: 'UTF-8' });
  });
  test('bytes que no son UTF-8 se leen como Windows-1252 (también el €, 0x80)', () => {
    expect(decodificar(Buffer.from([0x43, 0xe9, 0x64, 0x3b, 0xf1, 0x3b, 0x80])).texto).toBe('Céd;ñ;€');
  });
  test('UTF-16 («Texto Unicode») se rechaza diciendo qué guardar', () => {
    const e = errorDe(() => decodificar(Buffer.from('﻿cedula', 'utf16le')));
    expect(e.status).toBe(400);
    expect(e.message).toMatch(/UTF-16.*CSV UTF-8/);
  });
  test('un .xlsx se rechaza diciendo qué guardar', () => {
    expect(errorDe(() => decodificar(Buffer.from('PK\x03\x04resto', 'latin1'))).message).toMatch(/libro de Excel/);
  });
  test('vacío, y BOM con bytes que no son UTF-8', () => {
    expect(errorDe(() => decodificar(Buffer.alloc(0))).status).toBe(400);
    expect(errorDe(() => decodificar(Buffer.from([0xef, 0xbb, 0xbf, 0xe9]))).message).toMatch(/dice ser UTF-8/);
  });
  test('más de 1 MB: 413', () => {
    expect(errorDe(() => decodificar(Buffer.alloc(1024 * 1024 + 1, 0x41))).status).toBe(413);
  });
});

describe('separador', () => {
  test.each([
    ['cedula;nombre;correo', ';'],
    ['cedula,nombre,correo', ','],
    ['"a;b",c,d', ','],                   // el ; entre comillas no cuenta
    ['cedula', ';'],                      // una sola columna
    ['cedula;nombre\n1,2,3,4,5', ';'],    // solo cuenta la cabecera
  ])('%j -> %s', (texto, sep) => expect(detectarSeparador(texto)).toBe(sep));
  test('empate: error que lo explica', () => {
    expect(errorDe(() => detectarSeparador('a;b,c')).message).toMatch(/separador/);
  });
});

describe('parser', () => {
  test('comillas escapadas, campos vacíos, CRLF y LF mezclados, sin salto final', () => {
    expect(parsear('a;"b ""c"" d";\r\n;x\ny', ';').map((r) => r.campos))
      .toEqual([['a', 'b "c" d', ''], ['', 'x'], ['y']]);
  });
  test('CSV-04: texto tras una comilla de cierre se rechaza con fila y campo, no se «repara»', () => {
    const e = errorDe(() => parsear('cedula;nombre\nNEW01;"Ana"Maria;x', ';'));
    expect(e.status).toBe(400);
    expect(e.message).toMatch(/fila 2 \(campo 2\)/);
    // Lo válido sigue valiendo: comillas escapadas, y cierre seguido de separador o fin.
    expect(parsear('"a""b";"c"\r\n"d"', ';').map((r) => r.campos)).toEqual([['a"b', 'c'], ['d']]);
  });
  test('una comilla suelta dentro de un campo sin comillas es un carácter más (p. ej. 5\'10")', () => {
    expect(parsear('a;5\'10";c', ';')[0].campos).toEqual(['a', '5\'10"', 'c']);
  });
  test('comillas sin cerrar: error con la fila', () => {
    expect(errorDe(() => parsear('a;b\nc;"sin cerrar\nd', ';')).message).toMatch(/fila 2/);
  });
  test('solo cabecera, o todo vacío: error', () => {
    expect(errorDe(() => leerCsv(Buffer.from('cedula;nombre\r\n'))).message).toMatch(/solo tiene la cabecera/);
    expect(errorDe(() => leerCsv(Buffer.from(';;;\r\n;;;\r\n'))).message).toMatch(/vacío/);
  });
  test(`más de ${LIMITE_FILAS} filas: 413`, () => {
    const texto = `cedula\n${'1234567890\n'.repeat(LIMITE_FILAS + 1)}`;
    expect(errorDe(() => leerCsv(Buffer.from(texto))).status).toBe(413);
  });
});

test('campoCsv: comillas solo cuando hacen falta', () => {
  expect(campoCsv('simple', ';')).toBe('simple');
  expect(campoCsv('a;b', ';')).toBe('"a;b"');
  expect(campoCsv('dijo "hola"', ';')).toBe('"dijo ""hola"""');
  expect(campoCsv(null, ';')).toBe('');
});
