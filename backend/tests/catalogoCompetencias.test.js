// ============================================================================
// Bug «al agregar una competencia a un formato, no se guarda» (bitácora
// 2026-10-29).
//
// Diagnóstico: el guardado válido funcionaba; lo que fallaba era todo lo
// demás. Una fila en blanco (el botón «Agregar competencia» la crea) hacía
// rechazar el catálogo ENTERO con un mensaje genérico que el usuario no veía;
// un nombre repetido se guardaba y el editor lo mostraba fundido con el otro;
// uno de más de 80 caracteres daba un 500; ítems vacíos y nombres de solo
// espacios se guardaban. Y al activar un período, el ON CONFLICT DO NOTHING
// de detalle_competencias podía descartar ítems en silencio.
//
// Lo que se fija aquí:
//   1. validarCatalogo: recorta, y para vacío, duplicado (sin distinguir
//      mayúsculas ni espacios) y nombre largo devuelve índice, campo e ítem.
//   2. El controlador: 400 con ese detalle, nunca 500 (también si la base
//      rechaza), y al repositorio llega el catálogo recortado.
//   3. Activar un período solo genera detalle para las evaluaciones creadas
//      en esa activación, sin ON CONFLICT: un conflicto falla, no se pierde.
// La parte de base (índice único y CHECK) se prueba contra PostgreSQL real en
// tests/e2e/competencias.pg.mjs.
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/repositories/config.repo');
jest.mock('../src/repositories/empresa.repo');
jest.mock('../src/repositories/colaboradores.repo', () => ({ SUJETO_EVALUACION: 'TRUE', condicionEvaluadorValido: () => 'TRUE',
  bloquearSujetos: (c) => c.query('SELECT pg_advisory_xact_lock(173026, 1)') }));
// «Hoy» dentro de la ventana de activación de 2026-Q2 (hasta el 01/05/2026).
jest.mock('../src/config/zona', () => ({ ZONA_HORARIA: 'America/Guayaquil', hoy: () => '2026-04-15' }));

const db = require('../src/config/db');
const configRepo = require('../src/repositories/config.repo');
const formatos = require('../src/controllers/formatos.controller');
const periodos = require('../src/services/periodos.service');
const { validarCatalogo, LARGO_MAXIMO_NOMBRE } = require('../src/utils/catalogoCompetencias.util');

const BASE = [
  { competencia: 'Determinación', items: ['Persiste', 'Cumple'] },
  { competencia: 'Integridad', items: ['Es honesto'] },
];
const con = (...extra) => [...BASE, ...extra];

// ----------------------------------------------------------------------------
describe('validarCatalogo', () => {
  test('un catálogo válido pasa, con nombres e ítems recortados', () => {
    const r = validarCatalogo(con({ competencia: '  Agilidad  ', items: ['  Responde rápido '] }));
    expect(r.error).toBeUndefined();
    expect(r.catalogo[2]).toEqual({ competencia: 'Agilidad', items: ['Responde rápido'] });
  });

  test.each([
    ['catálogo vacío', [], { motivo: 'vacio_lista', campo: 'competencias' }],
    ['sin arreglo', undefined, { motivo: 'vacio_lista', campo: 'competencias' }],
    ['competencia recién agregada y dejada en blanco', con({ competencia: '', items: [''] }),
      { motivo: 'nombre_vacio', indice: 2, campo: 'competencia' }],
    ['nombre de solo espacios', con({ competencia: '   ', items: ['x'] }),
      { motivo: 'nombre_vacio', indice: 2, campo: 'competencia' }],
    ['nombre de 81 caracteres', con({ competencia: 'N'.repeat(81), items: ['x'] }),
      { motivo: 'nombre_largo', indice: 2, campo: 'competencia', maximo: LARGO_MAXIMO_NOMBRE }],
    ['nombre repetido con otras mayúsculas y espacios', con({ competencia: '  DETERMINACIÓN ', items: ['x'] }),
      { motivo: 'nombre_duplicado', indice: 2, campo: 'competencia', duplicado_de: 0 }],
    ['competencia sin ítems', con({ competencia: 'Agilidad', items: [] }),
      { motivo: 'sin_items', indice: 2, campo: 'items' }],
    ['ítem vacío (segundo)', con({ competencia: 'Agilidad', items: ['ok', '  '] }),
      { motivo: 'item_vacio', indice: 2, campo: 'items', item: 1 }],
    ['entrada que no es un objeto', con(null), { motivo: 'formato', indice: 2, campo: 'competencia' }],
  ])('%s -> %j', (_n, entrada, detalle) => {
    const r = validarCatalogo(entrada);
    expect(r.catalogo).toBeUndefined();
    expect(r.error.detalle).toEqual(detalle);
    expect(typeof r.error.mensaje).toBe('string');
  });

  test('exactamente 80 caracteres se acepta', () => {
    expect(validarCatalogo(con({ competencia: 'N'.repeat(80), items: ['x'] })).error).toBeUndefined();
  });
});

// ----------------------------------------------------------------------------
// Revisión 2026-10-28-competencias, C1: «blanco» con UNA definición. La base
// usaba btrim() a secas (solo el espacio ordinario) y JavaScript trim().
describe('C1 — una sola definición de blanco', () => {
  const { BLANCOS, recortar } = require('../src/utils/catalogoCompetencias.util');
  const fs = require('fs');
  const path = require('path');
  const nombre = (c) => `U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;

  test.each(BLANCOS.map((c) => [nombre(c), c]))('un nombre hecho solo de %s es vacío', (_n, c) => {
    expect(validarCatalogo(con({ competencia: c.repeat(3), items: ['x'] })).error.detalle.motivo).toBe('nombre_vacio');
    expect(validarCatalogo(con({ competencia: 'Ok', items: [c] })).error.detalle.motivo).toBe('item_vacio');
  });

  test.each([['tabulador', '\tIntegridad\t'], ['NBSP', ' integridad '], ['salto de línea', '\nINTEGRIDAD\n']])(
    'un duplicado que solo difiere en %s se detecta', (_n, valor) => {
      expect(validarCatalogo(con({ competencia: valor, items: ['x'] })).error.detalle)
        .toEqual({ motivo: 'nombre_duplicado', indice: 2, campo: 'competencia', duplicado_de: 1 });
    });

  test('recortar() equivale a String.trim() en toda la lista (y no toca el interior)', () => {
    const todo = BLANCOS.join('');
    expect(recortar(`${todo}a${todo}b${todo}`)).toBe(`a${todo}b`);
    expect(`${todo}a${todo}b${todo}`.trim()).toBe(`a${todo}b`);
  });

  test('la lista es IDÉNTICA en la base (schema.sql y migración), el backend y el frontend', () => {
    const raiz = path.join(__dirname, '..', '..');
    const leer = (r) => fs.readFileSync(path.join(raiz, r), 'utf8');
    // La lista de btrim(texto, E'…') de public.recortar_blancos().
    const deSql = (sql) => {
      const m = sql.match(/btrim\(texto, E'([^']*)'\)/);
      expect(m).toBeTruthy();
      return m[1].replace(/\\u([0-9A-Fa-f]{4})/g, (_x, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/\\t/g, '\t').replace(/\\n/g, '\n').replace(/\\f/g, '\f').replace(/\\r/g, '\r');
    };
    // BLANCOS del frontend, tal cual está escrito (es un módulo ES).
    const deFront = (js) => {
      const m = js.match(/export const BLANCOS = (\[[\s\S]*?\]);/);
      expect(m).toBeTruthy();
      return new Function(`return ${m[1]};`)().join('');
    };
    const ordenar = (s) => [...s].map((c) => c.charCodeAt(0)).sort((a, b) => a - b);
    const esperado = ordenar(BLANCOS.join(''));
    expect(esperado).toHaveLength(25);
    expect(ordenar(deSql(leer('db/schema.sql')))).toEqual(esperado);
    expect(ordenar(deSql(leer('db/migraciones/2026-10-29-catalogo-competencias.sql')))).toEqual(esperado);
    expect(ordenar(deFront(leer('frontend/src/competencias.js')))).toEqual(esperado);
  });

  test('ni el esquema ni la migración usan btrim() a secas sobre el catálogo', () => {
    const raiz = path.join(__dirname, '..', '..');
    for (const r of ['db/schema.sql', 'db/migraciones/2026-10-29-catalogo-competencias.sql']) {
      const sql = fs.readFileSync(path.join(raiz, r), 'utf8');
      expect(sql).not.toMatch(/btrim\((cc\.)?competencia\)|btrim\((ci\.)?descripcion\)/);
    }
  });
});

// Revisión 2026-10-28-competencias, C3: PostgreSQL no admite NUL en un texto.
describe('C3 — el carácter NUL se rechaza con su campo', () => {
  test.each([
    ['en el nombre', con({ competencia: 'A\u0000B', items: ['x'] }), { motivo: 'caracter_invalido', indice: 2, campo: 'competencia' }],
    ['en un ítem', con({ competencia: 'Ok', items: ['bien', 'A\u0000B'] }), { motivo: 'caracter_invalido', indice: 2, campo: 'items', item: 1 }],
  ])('%s -> 400 con el campo', (_n, entrada, detalle) => {
    expect(validarCatalogo(entrada).error.detalle).toEqual(detalle);
  });
});

// ----------------------------------------------------------------------------
describe('PUT /formatos/:codigo/competencias (controlador)', () => {
  const llamar = async (competencias) => {
    const res = { json: jest.fn() };
    const next = jest.fn();
    await formatos.editarCompetencias(
      { params: { codigo: 'ED-3A4' }, body: { competencias }, user: { correo: 'admin@x' } }, res, next);
    return { res, err: next.mock.calls[0]?.[0] };
  };
  beforeEach(() => configRepo.reemplazarCompetencias.mockReset().mockResolvedValue(true));

  test('válido: al repositorio llega el catálogo RECORTADO y se devuelve ese', async () => {
    const { res, err } = await llamar(con({ competencia: ' Agilidad ', items: [' Rápido '] }));
    expect(err).toBeUndefined();
    const enviado = configRepo.reemplazarCompetencias.mock.calls[0][1];
    expect(enviado[2]).toEqual({ competencia: 'Agilidad', items: ['Rápido'] });
    expect(res.json).toHaveBeenCalledWith({ formato: 'ED-3A4', competencias: enviado });
  });

  test('una fila en blanco -> 400 con índice y campo, y NO se toca la base', async () => {
    const { err } = await llamar(con({ competencia: '', items: [''] }));
    expect(err.status).toBe(400);
    expect(err.detalle).toEqual({ motivo: 'nombre_vacio', indice: 2, campo: 'competencia' });
    expect(configRepo.reemplazarCompetencias).not.toHaveBeenCalled();
  });

  test('nombre de 81 caracteres -> 400 (antes llegaba a la base y daba 500)', async () => {
    const { err } = await llamar(con({ competencia: 'N'.repeat(81), items: ['x'] }));
    expect(err.status).toBe(400);
    expect(err.detalle.motivo).toBe('nombre_largo');
  });

  test.each(['23505', '23514', '22001', '22021'])('si la base aun así rechaza (%s) -> 400, nunca 500', async (code) => {
    configRepo.reemplazarCompetencias.mockRejectedValue(Object.assign(new Error('x'), { code }));
    const { err } = await llamar(BASE);
    expect(err.status).toBe(400);
    expect(err.detalle).toEqual({ motivo: 'rechazo_base', codigo: code });
  });

  test('otro error de base no se disfraza de 400', async () => {
    configRepo.reemplazarCompetencias.mockRejectedValue(Object.assign(new Error('caída'), { code: '57P01' }));
    const { err } = await llamar(BASE);
    expect(err.status).toBeUndefined();
  });

  test('formato inexistente -> 404', async () => {
    configRepo.reemplazarCompetencias.mockResolvedValue(null);
    expect((await llamar(BASE)).err.status).toBe(404);
  });
});

// ----------------------------------------------------------------------------
describe('activar un período: el detalle de competencias nunca se pierde en silencio', () => {
  const PERIODO = { id: 7, anio: 2026, numero_periodo: 2, frecuencia: 'trimestral', periodos_por_anio: 4,
                    estado: 'pendiente' };
  function base({ creadas }) {
    const sentencias = [];
    configRepo.seccionesVigentes.mockResolvedValue([]);
    db.tx = jest.fn(async (fn) => fn({ query: jest.fn(async (sql, params) => {
      sentencias.push({ sql, params });
      if (/FROM config_periodo WHERE id/.test(sql)) return { rows: [PERIODO] };
      if (/SELECT codigo FROM formatos WHERE activo/.test(sql)) return { rows: [{ codigo: 'ED-3A4' }] };
      if (/INSERT INTO evaluaciones/.test(sql)) return { rowCount: creadas.length, rows: creadas.map((id) => ({ id })) };
      return { rows: [], rowCount: 0 };
    }) }));
    return sentencias;
  }
  const detalle = (s) => s.filter((x) => /INSERT INTO detalle_competencias/.test(x.sql));

  test('solo para las evaluaciones creadas en ESTA activación, y sin ON CONFLICT', async () => {
    const s = base({ creadas: [101, 102] });
    await periodos.activar(7, 'admin@x');
    const insert = s.find((x) => /INSERT INTO evaluaciones/.test(x.sql));
    expect(insert.sql).toMatch(/RETURNING id/);
    const [d] = detalle(s);
    expect(d.params).toEqual([[101, 102]]);
    expect(d.sql).toMatch(/e\.id = ANY\(\$1::bigint\[\]\)/);
    // Sin ON CONFLICT: un choque (imposible con el índice único del catálogo)
    // haría fallar la activación entera en vez de descartar ítems.
    expect(d.sql).not.toMatch(/ON CONFLICT/);
  });

  test('reactivar un período ya activo no copia el catálogo vigente a evaluaciones en curso', async () => {
    const s = base({ creadas: [] });   // todas existían: ON CONFLICT de evaluaciones, ninguna nueva
    await periodos.activar(7, 'admin@x');
    expect(detalle(s)).toEqual([]);
  });
});
