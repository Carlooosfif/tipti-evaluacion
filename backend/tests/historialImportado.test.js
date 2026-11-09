// ============================================================================
// Historial importado (2026-11-09) alrededor de lo que ya existía:
//   * activar() no genera evaluación a quien ya tiene ese trimestre importado
//     (D2): lo excluye del INSERT con la misma regla que el trigger de la base y
//     lo informa aparte, no como una carencia de no_evaluables;
//   * schema.sql y la migración declaran las MISMAS tablas, restricciones,
//     funciones y triggers (la base nueva y la migrada deben ser iguales), con
//     nombres calificados y search_path fijo (S1);
//   * permisos: solo RRHH importa y borra historial.
// Lo que exige PostgreSQL real (triggers, CHECK, privilegios, concurrencia) está
// en tests/e2e/historial.pg.mjs.
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/repositories/config.repo', () => ({
  ...jest.requireActual('../src/repositories/config.repo'),
  seccionesVigentes: jest.fn(async () => [{ seccion: 'objetivos', aplica: true, peso: '100' }]),
}));

const fs = require('fs');
const path = require('path');
const db = require('../src/config/db');
const periodos = require('../src/services/periodos.service');
const { rolesCon, PERMISOS } = require('../src/config/permisos');

describe('activar: quien ya tiene el trimestre importado no recibe evaluación (D2)', () => {
  const EMPRESA = { dias_activacion_periodo: 366, pct_minimo_meta: '80.00', pct_supera_meta: '120.00' };
  const P = { id: 7, anio: 2026, numero_periodo: 4, frecuencia: 'trimestral', periodos_por_anio: 4,
    estado: 'configuracion', fase: null };
  const CON_HISTORIAL = [{ cedula: '0900000001', nombre_completo: 'Ana', area: 'Operaciones' }];
  function conPeriodo() {
    const ejecutado = [];
    db.tx = jest.fn(async (fn) => fn({ query: jest.fn(async (s, params) => {
      ejecutado.push({ sql: s, params });
      if (/FROM config_periodo WHERE id/.test(s)) return { rows: [P] };
      if (/FROM config_empresa/.test(s)) return { rows: [EMPRESA] };
      if (/SELECT codigo FROM formatos WHERE activo/.test(s)) return { rows: [{ codigo: 'ED-1A2' }] };
      if (/SELECT c\.cedula, c\.nombre_completo, c\.area\s+FROM colaboradores c\s+WHERE/.test(s)) return { rows: CON_HISTORIAL };
      return { rows: [], rowCount: 0 };
    }) }));
    return ejecutado;
  }

  test('el INSERT excluye por (anio, numero_periodo, periodos_por_anio) del período', async () => {
    const ej = conPeriodo();
    await periodos.activar(7, 'admin@x');
    const ins = ej.find((e) => /INSERT INTO evaluaciones/.test(e.sql));
    expect(ins.sql).toMatch(/AND NOT EXISTS \(SELECT 1 FROM historial_importado h WHERE h\.cedula = c\.cedula\s+AND h\.anio = \$2 AND h\.numero_periodo = \$3 AND h\.periodos_por_anio = \$10\)/);
    expect(ins.params.slice(1, 3)).toEqual([2026, 4]);
    expect(ins.params[9]).toBe(4);
  });

  test('lo informa aparte, y no lo cuenta como una carencia de no_evaluables', async () => {
    const ej = conPeriodo();
    const r = await periodos.activar(7, 'admin@x');
    expect(r.con_historial_importado).toEqual({ total: 1, colaboradores: CON_HISTORIAL });
    const noEval = ej.find((e) => /AS motivo/.test(e.sql));
    expect(noEval.sql).toMatch(/AND NOT EXISTS \(SELECT 1 FROM historial_importado h/);
    expect(noEval.params.slice(1)).toEqual([2026, 4, 4]);
    const bit = JSON.parse(ej.find((e) => /'activar_periodo'/.test(e.sql)).params[1]);
    expect(bit.con_historial_importado).toBe(1);
  });
});

// ----------------------------------------------------------------------------
describe('schema.sql y la migración son la misma definición', () => {
  const leer = (r) => fs.readFileSync(path.join(__dirname, '..', '..', r), 'utf8');
  const schema = leer('db/schema.sql');
  const migracion = leer('db/migraciones/2026-11-09-historial-importado.sql');
  const funcion = (sql, nombre) => {
    const m = sql.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${nombre}\\(\\)[\\s\\S]*?END \\$\\$;`));
    return m && m[0].replace(/\s+/g, ' ');
  };
  const sinEspacios = (s) => s.replace(/--[^\n]*/g, '').replace(/public\./g, '').replace(/\s+/g, ' ');
  const tabla = (sql, nombre) => {
    const m = sql.match(new RegExp(`CREATE TABLE (IF NOT EXISTS )?(public\\.)?${nombre} \\(([\\s\\S]*?)\\n\\);`));
    return m && sinEspacios(m[3]);
  };

  test.each(['historial_lotes', 'historial_importado'])('tabla %s idéntica', (t) => {
    expect(tabla(schema, t)).toBeTruthy();
    expect(tabla(migracion, t)).toBe(tabla(schema, t));
  });

  test.each(['fn_historial_importado_valido', 'fn_evaluacion_sin_historial', 'fn_historial_lote_borrado_auditado',
    'fn_historial_fila_borrada_con_lote'])('función %s idéntica y con S1', (f) => {
    const enSchema = funcion(schema, f);
    expect(enSchema).toBeTruthy();
    expect(funcion(migracion, f)).toBe(enSchema);
    expect(enSchema).toContain('SET search_path = pg_catalog, public, pg_temp');
    // Todo objeto nombrado con esquema dentro del cuerpo.
    for (const objeto of ['colaboradores', 'evaluaciones', 'config_periodo', 'historial_importado', 'historial_lotes', 'bitacora']) {
      expect(enSchema).not.toMatch(new RegExp(`(FROM|JOIN) ${objeto}\\b`));
    }
  });

  test('triggers, índice y privilegios en los dos', () => {
    for (const s of ['trg_historial_importado_valido BEFORE INSERT OR UPDATE ON public.historial_importado',
      'BEFORE INSERT OR UPDATE OF cedula, periodo_id, anio, numero_periodo ON public.evaluaciones',
      'ix_historial_importado_lote',
      'CREATE TRIGGER trg_historial_lote_borrado_auditado BEFORE DELETE ON public.historial_lotes',
      'CREATE CONSTRAINT TRIGGER trg_historial_fila_borrada_con_lote AFTER DELETE ON public.historial_importado\n    DEFERRABLE INITIALLY DEFERRED']) {
      expect(schema).toContain(s);
      expect(migracion).toContain(s);
    }
    // Secuencias de analytics_ro: schema.sql las da con GRANT ON ALL SEQUENCES;
    // la migración, explícitas (verificación manual 2026-11-09).
    expect(schema).toMatch(/GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO analytics_ro;/);
    expect(migracion).toMatch(/GRANT USAGE, SELECT ON SEQUENCE public\.historial_lotes_id_seq, public\.historial_importado_id_seq TO analytics_ro;/);
    expect(schema).toMatch(/REVOKE UPDATE ON historial_lotes, historial_importado FROM app_rw;/);
    expect(migracion).toMatch(/REVOKE UPDATE ON public\.historial_lotes, public\.historial_importado FROM app_rw;/);
    expect(migracion).toMatch(/GRANT SELECT ON public\.historial_lotes, public\.historial_importado TO analytics_ro;/);
  });

  test('la migración es transaccional y no toca datos', () => {
    expect(migracion.trim().startsWith('--')).toBe(true);
    expect(migracion).toMatch(/^BEGIN;$/m);
    expect(migracion.trim().endsWith('COMMIT;')).toBe(true);
    expect(migracion).not.toMatch(/^\s*(UPDATE|DELETE FROM|INSERT INTO|TRUNCATE)\b/im);
  });

  test('el seed vacía las tablas nuevas antes que colaboradores', () => {
    const seed = leer('db/seed/seed.py');
    const lista = seed.match(/TABLAS = \[([\s\S]*?)\]/)[1];
    const i = (t) => lista.indexOf(`"${t}"`);
    expect(i('historial_importado')).toBeGreaterThan(-1);
    expect(i('historial_importado')).toBeLessThan(i('historial_lotes'));
    expect(i('historial_lotes')).toBeLessThan(i('colaboradores'));
    // Y desactiva (y reactiva) los triggers del borrado auditado para vaciarlas.
    for (const t of ['trg_historial_fila_borrada_con_lote', 'trg_historial_lote_borrado_auditado']) {
      expect(seed).toContain(`DISABLE TRIGGER ${t};`);
      expect(seed).toContain(`ENABLE TRIGGER ${t};`);
    }
  });
});

// ----------------------------------------------------------------------------
test('permisos: importar y borrar historial es solo de RRHH (sin superadmin)', () => {
  expect(rolesCon('historial.cargar')).toEqual(['administrador']);
  expect(rolesCon('historial.eliminar')).toEqual(['administrador']);
  expect(Object.isFrozen(PERMISOS['historial.cargar'])).toBe(true);
});
