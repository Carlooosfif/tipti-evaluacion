// ============================================================================
// Importación de historial (2026-11-09): vista previa sin escrituras,
// confirmación con huella y todo o nada, bitácora, borrado de un lote con motivo
// y orden de bloqueos. Base simulada en memoria con semántica de transacción:
// lo de una transacción que falla no se confirma. Las sentencias reales contra
// PostgreSQL (triggers, CHECK, privilegios) las cubre la e2e (historial.pg.mjs).
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/config/zona', () => ({ ZONA_HORARIA: 'America/Guayaquil', hoy: jest.fn(() => '2026-11-09') }));

const fs = require('fs');
const db = require('../src/config/db');
const historial = require('../src/services/cargaHistorial.service');
const { CLAVES_HISTORIAL } = require('../src/utils/cargaHistorial.util');
const { leerCsv } = require('../src/utils/csv.util');

const persona = (cedula, extra = {}) => ({ cedula, nombre_completo: `Persona ${cedula}`, rol: null,
  no_sujeto_evaluacion: false, activo_app: true, ...extra });

let estado;
let eventos;
let fallar;
function base() {
  return {
    personas: [persona('0900000001'), persona('0900000002'), persona('MADMIN0001', { rol: 'administrador' })],
    evaluaciones: [{ cedula: '0900000001', anio: 2025, numero_periodo: 3 }],
    lotes: [], importados: [], bitacora: [], siguienteLote: 11,
  };
}

function responder(s, sql, p = []) {
  if (fallar && fallar.patron.test(sql)) throw fallar.error;
  if (/^\s*(SET |LOCK TABLE)/.test(sql) || /pg_advisory_xact_lock/.test(sql) || /FROM public\.config_periodo ORDER BY id FOR SHARE/.test(sql)) {
    return { rows: [] };
  }
  if (/FROM colaboradores ORDER BY cedula/.test(sql)) return { rows: s.personas };
  if (/FROM evaluaciones e JOIN config_periodo p/.test(sql)) {
    expect(p).toEqual([4]);   // solo períodos trimestrales
    return { rows: s.evaluaciones };
  }
  if (/SELECT cedula, anio, numero_periodo, lote_id FROM historial_importado/.test(sql)) return { rows: s.importados };
  if (/INSERT INTO historial_lotes/.test(sql)) {
    const lote = { id: s.siguienteLote, archivo: p[0], sha256: p[1], filas: p[2], cargado_por: p[3], cargado_en: '2026-11-09T10:00:00Z' };
    s.siguienteLote += 1;
    s.lotes.push(lote);
    return { rows: [lote] };
  }
  if (/INSERT INTO historial_importado/.test(sql)) {
    expect(p.slice(1, 3)).toEqual(['trimestral', 4]);
    p[3].forEach((cedula, i) => s.importados.push({ lote_id: p[0], cedula, anio: p[4][i], numero_periodo: p[5][i],
      frecuencia: 'trimestral', puntaje_objetivos: p[6][i], puntaje_competencias: p[7][i], puntaje_final: p[8][i] }));
    return { rows: [], rowCount: p[3].length };
  }
  if (/INSERT INTO bitacora/.test(sql)) {
    s.bitacora.push({ usuario: p[0], accion: sql.match(/'([a-z_]+)'/)[1], detalle: JSON.parse(p[1]) });
    return { rows: [] };
  }
  if (/^SELECT id, archivo, .* FROM historial_lotes WHERE id = \$1$/.test(sql)) return { rows: s.lotes.filter((l) => l.id === p[0]) };
  if (/FROM historial_importado WHERE lote_id = \$1 ORDER BY/.test(sql)) {
    return { rows: s.importados.filter((h) => h.lote_id === p[0]) };
  }
  if (/DELETE FROM historial_importado WHERE lote_id/.test(sql)) {
    s.importados = s.importados.filter((h) => h.lote_id !== p[0]);
    return { rows: [] };
  }
  if (/DELETE FROM historial_lotes WHERE id/.test(sql)) {
    s.lotes = s.lotes.filter((l) => l.id !== p[0]);
    return { rows: [] };
  }
  throw new Error(`SQL no simulado: ${sql}`);
}

beforeEach(() => {
  estado = base();
  eventos = [];
  fallar = null;
  db.tx = jest.fn(async (fn) => {
    const copia = structuredClone(estado);
    eventos.push('BEGIN');
    const client = { query: jest.fn(async (sql, p) => { eventos.push(sql.replace(/\s+/g, ' ').trim()); return responder(copia, sql, p); }) };
    try {
      const r = await fn(client);
      estado = copia;
      eventos.push('COMMIT');
      return r;
    } catch (e) {
      eventos.push('ROLLBACK');
      throw e;
    }
  });
  db.query = jest.fn(async () => { throw new Error('fuera de la transacción no se consulta'); });
});

const csv = (...lineas) => Buffer.from(`${['cedula;anio;trimestre;puntaje_objetivos;puntaje_competencias;puntaje_final', ...lineas].join('\r\n')}\r\n`, 'utf8');
const BUENO = csv('0900000001;2024;3;3,50;3,25;3,40', '0900000001;2024;4;;;3,10', '0900000002;2025;2;4;4;4');
const errorDe = async (promesa) => { try { await promesa; } catch (e) { return e; } return null; };

describe('plantilla y demo', () => {
  test('la plantilla son SOLO los encabezados, con BOM y «;», de la misma definición que valida', () => {
    expect(historial.plantilla()).toBe(`﻿${CLAVES_HISTORIAL.join(';')}\r\n`);
  });

  test('el CSV demo es el archivo versionado y se lee con la cabecera válida', () => {
    const demo = historial.demo();
    const archivo = leerCsv(demo);
    expect(archivo.cabecera).toEqual(CLAVES_HISTORIAL);
    expect(archivo.filas).toHaveLength(28);
    expect(demo.equals(fs.readFileSync(require.resolve('../src/recursos/demo-historial.csv')))).toBe(true);
  });
});

describe('vista previa', () => {
  test('dice qué pasará con cada fila y no escribe nada', async () => {
    const r = await historial.vistaPrevia(BUENO, 'h.csv');
    expect(r.resumen).toEqual({ total: 3, validas: 3, rechazadas: 0, con_avisos: 1, personas: 2 });
    expect(r.aplicable).toBe(true);
    expect(r.huella).toMatch(/^[0-9a-f]{64}$/);
    expect(r.archivo).toMatchObject({ nombre: 'h.csv', filas: 3, separador: ';' });
    expect(eventos).toContain('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    expect(estado.importados).toEqual([]);
    expect(estado.bitacora).toEqual([]);
  });

  test('cabecera inválida: 400 con las columnas válidas', async () => {
    const err = await errorDe(historial.vistaPrevia(Buffer.from('cedula;frecuencia\r\n1;2\r\n'), 'x.csv'));
    expect(err.status).toBe(400);
    expect(err.detalle.columnas_validas).toEqual(CLAVES_HISTORIAL);
  });
});

describe('confirmar', () => {
  test('con la huella de la vista previa: lote, filas y bitácora en una transacción', async () => {
    const { huella } = await historial.vistaPrevia(BUENO, 'h.csv');
    const r = await historial.confirmar(BUENO, 'h.csv', huella, 'admin@x');
    expect(r).toEqual({ lote_id: 11, resumen: expect.objectContaining({ validas: 3, personas: 2 }) });
    expect(estado.lotes).toEqual([expect.objectContaining({ id: 11, archivo: 'h.csv', filas: 3, cargado_por: 'admin@x' })]);
    expect(estado.importados).toEqual([
      expect.objectContaining({ lote_id: 11, cedula: '0900000001', anio: 2024, numero_periodo: 3,
        puntaje_objetivos: '3.50', puntaje_competencias: '3.25', puntaje_final: '3.40' }),
      expect.objectContaining({ cedula: '0900000001', numero_periodo: 4, puntaje_objetivos: null, puntaje_final: '3.10' }),
      expect.objectContaining({ cedula: '0900000002', anio: 2025, numero_periodo: 2, puntaje_final: '4.00' }),
    ]);
    const [b] = estado.bitacora;
    expect(b).toMatchObject({ usuario: 'admin@x', accion: 'cargar_historial_csv' });
    expect(b.detalle).toMatchObject({ lote_id: 11, archivo: 'h.csv', resumen: { validas: 3 } });
    expect(b.detalle.filas).toHaveLength(3);
    expect(b.detalle.filas[0]).toEqual({ fila: 2, cedula: '0900000001', periodo: '2024-Q3',
      puntaje_objetivos: 3.5, puntaje_competencias: 3.25, puntaje_final: 3.4 });
  });

  test('bloqueos: lock_timeout, el consultivo de sujetos PRIMERO, después períodos y colaboradores', async () => {
    const { huella } = await historial.vistaPrevia(BUENO, 'h.csv');
    eventos = [];
    await historial.confirmar(BUENO, 'h.csv', huella, 'admin@x');
    const i = (re) => eventos.findIndex((e) => re.test(e));
    expect(i(/lock_timeout/)).toBeGreaterThan(-1);
    expect(i(/pg_advisory_xact_lock\(173026, 1\)/)).toBeLessThan(i(/config_periodo ORDER BY id FOR SHARE/));
    expect(i(/config_periodo ORDER BY id FOR SHARE/)).toBeLessThan(i(/LOCK TABLE public\.colaboradores IN EXCLUSIVE MODE/));
    expect(i(/LOCK TABLE/)).toBeLessThan(i(/FROM colaboradores ORDER BY cedula/));
  });

  test('si el estado cambió desde la vista previa: 409 y nada escrito', async () => {
    const { huella } = await historial.vistaPrevia(BUENO, 'h.csv');
    estado.evaluaciones.push({ cedula: '0900000002', anio: 2025, numero_periodo: 2 });
    const err = await errorDe(historial.confirmar(BUENO, 'h.csv', huella, 'admin@x'));
    expect(err.status).toBe(409);
    expect(err.detalle).toEqual({ requiere_vista_previa: true });
    expect(estado.lotes).toEqual([]);
    expect(eventos.at(-1)).toBe('ROLLBACK');
  });

  test('otro archivo con la huella de la vista previa: 409', async () => {
    const { huella } = await historial.vistaPrevia(BUENO, 'h.csv');
    const err = await errorDe(historial.confirmar(csv('0900000001;2024;3;;;3,41'), 'h.csv', huella, 'admin@x'));
    expect(err.status).toBe(409);
  });

  test('todo o nada (D5): con una fila rechazada, 422 y no se importa ninguna', async () => {
    const malo = csv('0900000001;2024;3;;;3,40', 'MADMIN0001;2024;3;;;3');
    const { huella, aplicable } = await historial.vistaPrevia(malo, 'h.csv');
    expect(aplicable).toBe(false);
    const err = await errorDe(historial.confirmar(malo, 'h.csv', huella, 'admin@x'));
    expect(err.status).toBe(422);
    expect(err.message).toMatch(/1 filas rechazadas/);
    expect(estado.importados).toEqual([]);
    expect(estado.lotes).toEqual([]);
  });

  test('si falla la bitácora, se revierte también el lote', async () => {
    const { huella } = await historial.vistaPrevia(BUENO, 'h.csv');
    fallar = { patron: /INSERT INTO bitacora/, error: new Error('bitácora caída') };
    await expect(historial.confirmar(BUENO, 'h.csv', huella, 'admin@x')).rejects.toThrow('bitácora caída');
    expect(estado.lotes).toEqual([]);
    expect(estado.importados).toEqual([]);
  });

  test('un trigger o una UNIQUE de la base (camino sin estos bloqueos): 409, repetir la vista previa', async () => {
    const { huella } = await historial.vistaPrevia(BUENO, 'h.csv');
    fallar = { patron: /INSERT INTO historial_importado/, error: Object.assign(new Error('x'), { code: '23514' }) };
    const err = await errorDe(historial.confirmar(BUENO, 'h.csv', huella, 'admin@x'));
    expect(err.status).toBe(409);
    expect(err.detalle).toEqual({ requiere_vista_previa: true });
  });

  test('lock_timeout: 409 «otra operación en curso»', async () => {
    const { huella } = await historial.vistaPrevia(BUENO, 'h.csv');
    fallar = { patron: /LOCK TABLE/, error: Object.assign(new Error('timeout'), { code: '55P03' }) };
    const err = await errorDe(historial.confirmar(BUENO, 'h.csv', huella, 'admin@x'));
    expect(err.status).toBe(409);
    expect(err.message).toMatch(/otra operación en curso/);
  });

  test.each([undefined, '', 'abc', 'G'.repeat(64)])('huella ausente o mal formada (%j): 400 sin abrir transacción', async (h) => {
    expect((await errorDe(historial.confirmar(BUENO, 'x', h, 'admin'))).status).toBe(400);
    expect(db.tx).not.toHaveBeenCalled();
  });
});

describe('borrar un lote', () => {
  async function conLote() {
    const { huella } = await historial.vistaPrevia(BUENO, 'h.csv');
    await historial.confirmar(BUENO, 'h.csv', huella, 'admin@x');
    estado.bitacora = [];
    db.tx.mockClear();
  }

  test('motivo de 9 caracteres: 400 sin abrir transacción; de 10, borra', async () => {
    await conLote();
    expect((await errorDe(historial.eliminarLote('11', '123456789', 'admin@x'))).status).toBe(400);
    expect((await errorDe(historial.eliminarLote('11', '   12345678 ', 'admin@x'))).status).toBe(400);
    expect(db.tx).not.toHaveBeenCalled();
    const r = await historial.eliminarLote('11', '1234567890', 'admin@x');
    expect(r).toEqual({ lote_id: 11, filas_eliminadas: 3 });
    expect(estado.lotes).toEqual([]);
    expect(estado.importados).toEqual([]);
  });

  test('la bitácora guarda el motivo y TODAS las filas, antes de borrarlas', async () => {
    await conLote();
    await historial.eliminarLote('11', 'Archivo equivocado de RRHH', 'admin@x');
    const [b] = estado.bitacora;
    expect(b).toMatchObject({ accion: 'eliminar_lote_historial', usuario: 'admin@x' });
    expect(b.detalle).toMatchObject({ lote_id: 11, archivo: 'h.csv', motivo: 'Archivo equivocado de RRHH',
      filas_eliminadas: 3, cargado_por: 'admin@x' });
    expect(b.detalle.filas.map((f) => `${f.cedula} ${f.periodo} ${f.puntaje_final}`))
      .toEqual(['0900000001 2024-Q3 3.40', '0900000001 2024-Q4 3.10', '0900000002 2025-Q2 4.00']);
    // Cada fila lleva su frecuencia explícita (verificación manual 2026-11-09).
    expect(b.detalle.filas.every((f) => f.frecuencia === 'trimestral')).toBe(true);
    const i = (re) => eventos.findIndex((e) => re.test(e));
    expect(i(/INSERT INTO bitacora/)).toBeLessThan(i(/DELETE FROM historial_importado/));
    expect(i(/pg_advisory_xact_lock/)).toBeLessThan(i(/FROM historial_lotes WHERE id/));
    // Sin FOR UPDATE: app_rw no tiene UPDATE sobre el historial y PostgreSQL lo exige.
    expect(eventos.some((e) => /historial_lotes.*FOR (UPDATE|SHARE)/.test(e))).toBe(false);
  });

  test('lote inexistente: 404; id no numérico o motivo de más de 1000: 400', async () => {
    expect((await errorDe(historial.eliminarLote('999', 'un motivo válido', 'admin@x'))).status).toBe(404);
    expect((await errorDe(historial.eliminarLote('1x', 'un motivo válido', 'admin@x'))).status).toBe(400);
    expect((await errorDe(historial.eliminarLote('0', 'un motivo válido', 'admin@x'))).status).toBe(400);
    // CH-03: fuera de INTEGER o no canónico, 400 sin abrir transacción (antes, 22003 y un 500).
    db.tx.mockClear();
    for (const id of ['2147483648', '9007199254740992', '01', '+1', '1.0', ' 1']) {
      expect((await errorDe(historial.eliminarLote(id, 'un motivo válido', 'admin@x'))).status).toBe(400);
    }
    expect(db.tx).not.toHaveBeenCalled();
    expect((await errorDe(historial.eliminarLote('2147483647', 'un motivo válido', 'admin@x'))).status).toBe(404);
    expect((await errorDe(historial.eliminarLote('1', 'x'.repeat(1001), 'admin@x'))).status).toBe(400);
    expect((await errorDe(historial.eliminarLote('1', undefined, 'admin@x'))).status).toBe(400);
  });

  test('si falla la bitácora no se borra nada', async () => {
    await conLote();
    fallar = { patron: /INSERT INTO bitacora/, error: new Error('bitácora caída') };
    await expect(historial.eliminarLote('11', 'Archivo equivocado', 'admin@x')).rejects.toThrow('bitácora caída');
    expect(estado.importados).toHaveLength(3);
  });
});

describe('lotes', () => {
  test('etiqueta el rango de cada lote', async () => {
    db.query = jest.fn(async () => ({ rows: [{ id: 3, archivo: 'a.csv', filas: 2, cargado_por: 'a', cargado_en: 'x',
      personas: 1, desde: 20243, hasta: 20252 }, { id: 2, archivo: 'b.csv', filas: 1, personas: 0, desde: null, hasta: null }] }));
    const r = await historial.listarLotes();
    expect(r[0]).toMatchObject({ id: 3, desde: '2024-Q3', hasta: '2025-Q2' });
    expect(r[1]).toMatchObject({ desde: null, hasta: null });
  });
});
