// ============================================================================
// Carga CSV (vista previa + confirmación) y sincronización sobre el núcleo
// compartido (2026-10-29). Base simulada en memoria con semántica de
// transacción: lo de una tx que falla no se confirma. Los núcleos de
// asignaciones.service (aplicarFormato / aplicarEvaluador) son los REALES.
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/services/sesion.service');

const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../src/config/db');
const sesion = require('../src/services/sesion.service');
const carga = require('../src/services/cargaColaboradores.service');
const sincronizacion = require('../src/services/sincronizacion.service');
const { leerCsv } = require('../src/utils/csv.util');
const { mapearCabecera, CLAVES } = require('../src/utils/cargaColaboradores.util');

const persona = (cedula, extra = {}) => ({
  cedula, nombre_completo: `Persona ${cedula}`, correo: `p${cedula}@tipti.market`, cargo: 'Analista',
  area: 'Operaciones', nivel: 'Analista', region: 'Sierra', ciudad: 'Quito', fecha_ingreso: '2020-01-15',
  correo_evaluador: null, jefe_reporte: null, formato_codigo: null, rol: null, activo_app: true,
  origen: 'sincronizado', ...extra });

// --- Base simulada --------------------------------------------------------
let estado;      // { colaboradores, formatos, evaluaciones }
let eventos;     // BEGIN / sentencias / COMMIT / ROLLBACK / invalidar:x
let fallar;      // { patron: RegExp, error } para forzar un fallo
function base() {
  return {
    colaboradores: [
      persona('1000000001', { rol: 'evaluador', correo: 'jefe@tipti.market', nombre_completo: 'Jefa Uno' }),
      persona('1000000002', { rol: 'evaluador', correo: 'jefe2@tipti.market', nombre_completo: 'Jefe Dos' }),
      persona('1000000010', { correo: 'ana@tipti.market', correo_evaluador: 'jefe@tipti.market', formato_codigo: 'ED-1A2' }),
      persona('MADMIN0001', { correo: 'admin.do@tipti.market', rol: 'administrador', origen: 'manual' }),
    ],
    formatos: [{ codigo: 'ED-1A2', nombre: 'F12', activo: true }, { codigo: 'ED-3A4', nombre: 'F34', activo: true }],
    // Ana tiene una evaluación en el período activo, evaluada por Jefa Uno.
    evaluaciones: [{ id: 77, cedula: '1000000010', cedula_evaluador_actual: '1000000001',
      correo_evaluador_actual: 'jefe@tipti.market', estado: 'en_progreso', formato_codigo: 'ED-1A2' }],
  };
}
const porCedula = (s, c) => s.colaboradores.find((x) => x.cedula === c);
const porCorreo = (s, c) => s.colaboradores.find((x) => x.correo.toLowerCase() === String(c).toLowerCase());

function responder(s, sql, p = []) {
  if (fallar && fallar.patron.test(sql)) throw fallar.error;
  if (/^\s*(SET |LOCK TABLE)/.test(sql)) return { rows: [] };
  if (/FROM colaboradores ORDER BY cedula/.test(sql)) return { rows: s.colaboradores.map((c) => ({ ...c })) };
  if (/SELECT codigo, activo FROM formatos ORDER BY/.test(sql)) return { rows: s.formatos };
  if (/dominios_correo FROM config_empresa/.test(sql)) return { rows: [{ dominios_correo: ['tipti.market'] }] };
  if (/e\.cedula_evaluador_actual, e\.estado::text/.test(sql)) return { rows: s.evaluaciones };
  if (/INSERT INTO colaboradores/.test(sql)) {
    const cols = sql.match(/\(cedula, ([^)]+)\)/)[1].split(', ');
    const fila = persona(p[0], { jefe_reporte: null, correo_evaluador: null, formato_codigo: null });
    cols.forEach((c, i) => { if (i + 1 < p.length) fila[c] = p[i + 1]; });
    s.colaboradores.push(fila);
    return { rows: [], rowCount: 1 };
  }
  // seguirCambioDeCorreo (2026-10-29): la cuenta y quienes la tienen de evaluadora.
  if (/SELECT cedula, correo, nombre_completo, rol, activo_app FROM colaboradores WHERE cedula = \$1/.test(sql)) {
    return { rows: [porCedula(s, p[0])].filter(Boolean).map((c) => ({ ...c })) };
  }
  if (/WHERE lower\(correo_evaluador\) = lower\(\$1\) AND cedula <> \$2/.test(sql)) {
    return { rows: s.colaboradores.filter((c) => c.cedula !== p[1] && c.correo_evaluador
      && c.correo_evaluador.toLowerCase() === p[0].toLowerCase()).map((c) => ({ cedula: c.cedula })) };
  }
  // Copias, como pg: una fila leída no cambia si después se actualiza.
  if (/SELECT \* FROM colaboradores WHERE cedula = \$1 FOR UPDATE/.test(sql)) {
    return { rows: [porCedula(s, p[0])].filter(Boolean).map((c) => ({ ...c })) };
  }
  if (/FROM colaboradores WHERE lower\(correo\) = lower\(\$1\) AND activo_app/.test(sql)) {
    const c = porCorreo(s, p[0]);
    return { rows: c && c.activo_app ? [c] : [] };
  }
  if (/SELECT cedula FROM colaboradores WHERE lower\(correo\)=lower/.test(sql)) return { rows: [porCorreo(s, p[0])].filter(Boolean) };
  if (/UPDATE colaboradores SET correo_evaluador=\$2, jefe_reporte=\$3/.test(sql)) {
    Object.assign(porCedula(s, p[0]), { correo_evaluador: p[1], jefe_reporte: p[2] });
    return { rows: [] };
  }
  if (/UPDATE colaboradores SET formato_codigo = \$2/.test(sql)) {
    Object.assign(porCedula(s, p[0]), { formato_codigo: p[1] });
    return { rows: [porCedula(s, p[0])] };
  }
  if (/UPDATE colaboradores SET (?!formato|correo_evaluador)/.test(sql)) {
    const c = porCedula(s, p[0]);
    // La baja implícita solo alcanza a filas de la fuente (como el WHERE real).
    if (/AND origen = 'sincronizado'/.test(sql) && c?.origen !== 'sincronizado') return { rows: [], rowCount: 0 };
    if (/AND NOT es_muestra/.test(sql) && c?.es_muestra) return { rows: [], rowCount: 0 };
    for (const [, col, valor] of sql.match(/SET (.+?)\s+WHERE/s)[1].matchAll(/(\w+) = ([^,]+)/g)) {
      if (col === 'sincronizado_en') continue;
      const param = /^\$(\d+)/.exec(valor.trim());
      c[col] = param ? p[Number(param[1]) - 1] : valor.trim() !== 'FALSE';
    }
    return { rows: [], rowCount: 1 };
  }
  if (/SELECT codigo, nombre, activo FROM formatos WHERE codigo/.test(sql)) return { rows: s.formatos.filter((f) => f.codigo === p[0]) };
  if (/UPDATE evaluaciones e\s+SET correo_evaluador_actual/.test(sql)) {
    const af = s.evaluaciones.filter((e) => e.cedula === p[0] && e.cedula_evaluador_actual !== p[3]);
    const filas = af.map((e) => ({ id: e.id, correo_anterior: e.correo_evaluador_actual, cedula_anterior: e.cedula_evaluador_actual }));
    af.forEach((e) => { Object.assign(e, { cedula_evaluador_actual: p[3], correo_evaluador_actual: p[1] }); });
    return { rows: filas };
  }
  if (/SELECT e\.id, e\.formato_codigo, p\.anio/.test(sql)) return { rows: s.evaluaciones.filter((e) => e.cedula === p[0]) };
  return { rows: [], rowCount: 1 };   // INSERT bitacora / historial_reasignacion
}

const sentencias = () => eventos.filter((e) => typeof e === 'object');
const sqlCon = (re) => sentencias().filter((e) => re.test(e.sql));
const invalidadasTrasFin = () => {
  const fin = eventos.findIndex((e) => e === 'COMMIT' || e === 'ROLLBACK');
  return { dentro: eventos.slice(0, fin).filter((e) => String(e).startsWith('invalidar:')),
           despues: eventos.slice(fin + 1).filter((e) => String(e).startsWith('invalidar:')) };
};

beforeEach(() => {
  jest.clearAllMocks();
  estado = base();
  eventos = [];
  fallar = null;
  sesion.invalidar.mockImplementation((c) => eventos.push(`invalidar:${c}`));
  db.tx = jest.fn(async (fn) => {
    // Copia de trabajo: solo se confirma si la tx termina bien (ROLLBACK real).
    const trabajo = JSON.parse(JSON.stringify(estado));
    eventos.push('BEGIN');
    try {
      const r = await fn({ query: jest.fn(async (sql, p) => { eventos.push({ sql, p }); return responder(trabajo, sql, p); }) });
      estado = trabajo;
      eventos.push('COMMIT');
      return r;
    } catch (e) {
      eventos.push('ROLLBACK');
      throw e;
    }
  });
});

const csv = (lineas) => Buffer.from(`﻿${lineas.join('\r\n')}\r\n`, 'utf8');
const ARCHIVO = csv([
  'cedula;nombre_completo;correo;area;correo_evaluador;formato;rol',
  '1000000010;;;Logística;jefe2@tipti.market;ED-3A4;',
  '2000000001;Nuevo Colab;nuevo@tipti.market;Compras;nuevo.jefe@tipti.market;ED-1A2;',
  '2000000002;Nuevo Jefe;nuevo.jefe@tipti.market;Compras;;;evaluador',
  '2000000003;Choca;admin.do@tipti.market;Compras;;;',
]);
const errorDe = async (p) => { try { await p; } catch (e) { return e; } return null; };

// ----------------------------------------------------------------------------
describe('vista previa', () => {
  test('no escribe nada: transacción de solo lectura en REPEATABLE READ, y devuelve el plan con su huella', async () => {
    const r = await carga.vistaPrevia(ARCHIVO, 'base.csv');
    expect(sentencias()[0].sql).toBe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    expect(sqlCon(/^\s*(INSERT|UPDATE|DELETE|LOCK)/)).toEqual([]);
    expect(r.resumen).toMatchObject({ total: 4, nuevos: 2, modificados: 1, rechazados: 1, reasignaciones: 2 });
    expect(r.archivo).toMatchObject({ nombre: 'base.csv', codificacion: 'UTF-8 con BOM', separador: ';', filas: 4 });
    expect(r.columnas_ausentes).toEqual(['cargo', 'nivel', 'region', 'ciudad', 'fecha_ingreso', 'activo']);
    expect(r.huella).toMatch(/^[0-9a-f]{64}$/);
    expect(r.filas.find((f) => f.cedula === '2000000003').motivos[0])
      .toMatchObject({ columna: 'correo', valor: 'admin.do@tipti.market', motivo: 'ya pertenece a la cédula MADMIN0001' });
    expect(r.filas[0]).not.toHaveProperty('aplicar');
  });

  test('cabecera inválida: 400 con el detalle, sin tocar la base', async () => {
    const e = await errorDe(carga.vistaPrevia(csv(['cedula;corre', '1000000010;x']), null));
    expect(e).toMatchObject({ status: 400, detalle: { errores: ['columnas desconocidas: corre'] } });
    expect(db.tx).not.toHaveBeenCalled();
  });
});

describe('confirmar', () => {
  test('con la huella de la vista previa: bloquea con lock_timeout ANTES del LOCK, aplica, audita e invalida tras el COMMIT', async () => {
    const { huella } = await carga.vistaPrevia(ARCHIVO, 'base.csv');
    eventos = [];
    const r = await carga.confirmar(ARCHIVO, 'base.csv', huella, 'admin.do@tipti.market');

    const sql = sentencias().map((s) => s.sql);
    // Orden de bloqueo: lock_timeout, PERÍODOS (como activar) y después la tabla.
    expect(sql[0]).toBe("SET LOCAL lock_timeout = '5s'");
    expect(sql[1]).toBe('SELECT id FROM public.config_periodo ORDER BY id FOR SHARE');
    expect(sql[2]).toBe('LOCK TABLE public.colaboradores IN EXCLUSIVE MODE');
    expect(r).toMatchObject({ resumen: { nuevos: 2, modificados: 1, rechazados: 1 }, evaluaciones_actualizadas: 1 });
    // Pasada 1 antes que la 2: el evaluador nuevo existe cuando se asigna.
    const alta = sql.findIndex((s) => /INSERT INTO colaboradores/.test(s));
    const asignacion = sql.findIndex((s) => /SET correo_evaluador=\$2/.test(s));
    expect(alta).toBeLessThan(asignacion);
    expect(porCedula(estado, '2000000001')).toMatchObject({ correo_evaluador: 'nuevo.jefe@tipti.market',
      jefe_reporte: 'Nuevo Jefe', formato_codigo: 'ED-1A2', origen: 'csv' });
    expect(porCedula(estado, '1000000010')).toMatchObject({ area: 'Logística', formato_codigo: 'ED-3A4',
      correo_evaluador: 'jefe2@tipti.market' });
    expect(porCedula(estado, '2000000003')).toBeUndefined();     // la rechazada no entra

    const bit = sqlCon(/'cargar_colaboradores_csv'/)[0];
    const detalle = JSON.parse(bit.p[1]);
    expect(detalle).toMatchObject({ archivo: 'base.csv', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(detalle.filas.find((f) => f.cedula === '2000000003').motivos).toEqual(['correo: ya pertenece a la cédula MADMIN0001']);
    // Los núcleos dejan su propia bitácora (la acción va como parámetro).
    const acciones = sqlCon(/INSERT INTO bitacora/).map((s) => (/VALUES \(\$1,\$2/.test(s.sql) ? s.p[1] : 'literal'));
    expect(acciones.filter((a) => a === 'asignar_evaluador')).toHaveLength(2);
    expect(acciones.filter((a) => a === 'asignar_formato')).toHaveLength(2);

    const { dentro, despues } = invalidadasTrasFin();
    expect(dentro).toEqual([]);
    expect(despues.sort()).toEqual(['invalidar:1000000010', 'invalidar:2000000001', 'invalidar:2000000002']);
  });

  test('si los datos cambiaron desde la vista previa: 409, nada escrito', async () => {
    const { huella } = await carga.vistaPrevia(ARCHIVO, 'base.csv');
    porCedula(estado, '1000000010').area = 'Logística';           // otro cambió a Ana entretanto
    eventos = [];
    const e = await errorDe(carga.confirmar(ARCHIVO, 'base.csv', huella, 'admin.do@tipti.market'));
    expect(e).toMatchObject({ status: 409, detalle: { requiere_vista_previa: true } });
    expect(eventos).toContain('ROLLBACK');
    expect(sqlCon(/^\s*(INSERT|UPDATE)/)).toEqual([]);
  });

  test('otro archivo con la huella de una vista previa anterior: 409', async () => {
    const { huella } = await carga.vistaPrevia(ARCHIVO, 'base.csv');
    const otro = csv(['cedula;area', '1000000010;Logística']);
    expect((await errorDe(carga.confirmar(otro, 'x.csv', huella, 'admin'))).status).toBe(409);
  });

  test('si otra operación retiene la tabla (lock_timeout, 55P03): 409 «otra operación en curso», nada escrito', async () => {
    const { huella } = await carga.vistaPrevia(ARCHIVO, 'base.csv');
    fallar = { patron: /LOCK TABLE/, error: Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' }) };
    eventos = [];
    const e = await errorDe(carga.confirmar(ARCHIVO, 'base.csv', huella, 'admin'));
    expect(e).toMatchObject({ status: 409, message: 'Hay otra operación en curso sobre los colaboradores; intenta de nuevo' });
    expect(sqlCon(/^\s*(INSERT|UPDATE)/)).toEqual([]);
  });

  test('un interbloqueo (40P01) a mitad de la aplicación también es 409, y se revierte todo', async () => {
    const { huella } = await carga.vistaPrevia(ARCHIVO, 'base.csv');
    fallar = { patron: /UPDATE evaluaciones/, error: Object.assign(new Error('deadlock'), { code: '40P01' }) };
    const e = await errorDe(carga.confirmar(ARCHIVO, 'base.csv', huella, 'admin'));
    expect(e.status).toBe(409);
    expect(porCedula(estado, '2000000001')).toBeUndefined();
  });

  test('si falla la bitácora: se revierte todo, el error sube e igual se invalida lo tocado (tras el ROLLBACK)', async () => {
    const { huella } = await carga.vistaPrevia(ARCHIVO, 'base.csv');
    fallar = { patron: /'cargar_colaboradores_csv'/, error: Object.assign(new Error('x'), { code: '23514' }) };
    eventos = [];
    expect((await errorDe(carga.confirmar(ARCHIVO, 'base.csv', huella, 'admin'))).code).toBe('23514');
    expect(porCedula(estado, '2000000001')).toBeUndefined();
    expect(porCedula(estado, '1000000010').area).toBe('Operaciones');
    const { dentro, despues } = invalidadasTrasFin();
    expect(dentro).toEqual([]);
    expect(despues).toHaveLength(3);
  });

  test('cambiar por CSV el correo de un evaluador: sus evaluados lo siguen, se avisa en la vista previa y queda en bitácora', async () => {
    const archivo = csv(['cedula;correo', '1000000001;jefa.nueva@tipti.market']);
    const vp = await carga.vistaPrevia(archivo, 'correo.csv');
    const fila = vp.filas.find((f) => f.cedula === '1000000001');
    expect(fila.avisos.join(' ')).toMatch(/1 colaborador\(es\) que lo tienen como evaluador pasarán a su correo nuevo/);
    expect(vp.resumen.evaluados_siguen_correo).toBe(1);
    eventos = [];
    await carga.confirmar(archivo, 'correo.csv', vp.huella, 'admin.do@tipti.market');
    expect(porCedula(estado, '1000000010')).toMatchObject({ correo_evaluador: 'jefa.nueva@tipti.market', jefe_reporte: 'Jefa Uno' });
    const acciones = sqlCon(/INSERT INTO bitacora/).map((s) => (/VALUES \(\$1,\$2/.test(s.sql) ? s.p[1] : 'literal'));
    expect(acciones).toEqual(expect.arrayContaining(['asignar_evaluador', 'seguir_cambio_correo_evaluador']));
    // La evaluación del período activo ya era de esa persona (por cédula): no se mueve.
    expect(estado.evaluaciones[0].cedula_evaluador_actual).toBe('1000000001');
  });

  test('CE-02: si el seguimiento mueve una evaluación activa, estaba en la vista previa y se cuenta', async () => {
    estado.evaluaciones[0].cedula_evaluador_actual = '1000000002';     // Ana: su evaluación la tiene Jefe Dos
    const archivo = csv(['cedula;correo', '1000000001;jefa.nueva@tipti.market']);
    const vp = await carga.vistaPrevia(archivo, 'x.csv');
    expect(vp.filas.find((f) => f.cedula === '1000000001').avisos.join(' ')).toMatch(/pasarán a esta persona/);
    const r = await carga.confirmar(archivo, 'x.csv', vp.huella, 'admin');
    expect(r.evaluaciones_actualizadas).toBe(1);
    expect(estado.evaluaciones[0].cedula_evaluador_actual).toBe('1000000001');
  });

  test('quien recibe un evaluador explícito en el mismo archivo no se arrastra (manda su fila)', async () => {
    const archivo = csv(['cedula;correo;correo_evaluador', '1000000001;jefa.nueva@tipti.market;', '1000000010;;jefe2@tipti.market']);
    const vp = await carga.vistaPrevia(archivo, 'x.csv');
    expect(vp.resumen.evaluados_siguen_correo).toBe(0);
    await carga.confirmar(archivo, 'x.csv', vp.huella, 'admin');
    expect(porCedula(estado, '1000000010').correo_evaluador).toBe('jefe2@tipti.market');
  });

  test('si al aplicar se arrastrara a otros que los del plan, se revierte TODO', async () => {
    const asignaciones = require('../src/services/asignaciones.service');
    const archivo = csv(['cedula;correo;area', '1000000001;jefa.nueva@tipti.market;Otra']);
    const vp = await carga.vistaPrevia(archivo, 'x.csv');
    const espia = jest.spyOn(asignaciones, 'seguirCambioDeCorreo').mockResolvedValue({ seguidos: ['1000000010', 'INTRUSO'] });
    try {
      const e = await errorDe(carga.confirmar(archivo, 'x.csv', vp.huella, 'admin'));
      expect(e.message).toMatch(/no arrastra a los evaluados del plan/);
      expect(porCedula(estado, '1000000001')).toMatchObject({ correo: 'jefe@tipti.market', area: 'Operaciones' });
    } finally {
      espia.mockRestore();
    }
  });

  test.each([undefined, '', 'abc', 'G'.repeat(64)])('huella ausente o mal formada (%j): 400 sin abrir transacción', async (h) => {
    expect((await errorDe(carga.confirmar(ARCHIVO, 'x', h, 'admin'))).status).toBe(400);
    expect(db.tx).not.toHaveBeenCalled();
  });
});

test('la plantilla: UTF-8 con BOM, «;» y SOLO los encabezados, de la misma definición que valida la carga (2026-11-09)', () => {
  const texto = carga.plantilla();
  expect(Buffer.from(texto, 'utf8').subarray(0, 3).toString('hex')).toBe('efbbbf');
  expect(texto).toBe(`﻿${CLAVES.join(';')}\r\n`);
  expect(mapearCabecera(texto.replace(/^﻿/, '').trim().split(';')).errores).toEqual([]);
  // Cargarla tal cual no aplica nada: el lector la rechaza por no traer filas.
  expect(() => leerCsv(Buffer.from(texto, 'utf8'))).toThrow(/solo tiene la cabecera/);
});

// ----------------------------------------------------------------------------
describe('sincronización sobre el núcleo compartido', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-carga-'));
  const ruta = path.join(dir, 'fuente.json');
  const anterior = process.env.FUENTE_CORPORATIVA_PATH;
  beforeAll(() => { process.env.FUENTE_CORPORATIVA_PATH = ruta; });
  afterAll(() => {
    if (anterior === undefined) delete process.env.FUENTE_CORPORATIVA_PATH;
    else process.env.FUENTE_CORPORATIVA_PATH = anterior;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const fuente = (filas) => fs.writeFileSync(ruta, JSON.stringify(filas));
  const desdeBase = (c, extra = {}) => ({ cedula: c.cedula, nombre_completo: c.nombre_completo, correo: c.correo,
    cargo: c.cargo, area: c.area, nivel: c.nivel, region: c.region, ciudad: c.ciudad,
    jefe_reporte: c.jefe_reporte, correo_evaluador: c.correo_evaluador, formato_codigo: c.formato_codigo,
    rol: c.rol, fecha_ingreso: c.fecha_ingreso, activo_app: c.activo_app, ...extra });

  test('D1: una reasignación de la fuente LLEGA al período activo, por cédula, con historial', async () => {
    const [jefe, jefe2, ana] = base().colaboradores;
    fuente([desdeBase(jefe), desdeBase(jefe2), desdeBase(ana, { correo_evaluador: 'jefe2@tipti.market' })]);
    const r = await sincronizacion.ejecutar('admin.do@tipti.market');
    expect(r.resumen).toMatchObject({ reasignaciones: 1, evaluaciones_actualizadas: 1, rechazados: 0 });
    const hist = sqlCon(/INSERT INTO historial_reasignacion/)[0];
    expect(hist.p).toEqual([77, 'jefe@tipti.market', 'jefe2@tipti.market', '1000000001', '1000000002',
      'Sincronización con base maestra corporativa', 'admin.do@tipti.market']);
    expect(estado.evaluaciones[0].cedula_evaluador_actual).toBe('1000000002');
  });

  test('D2: un correo que ya es de otra cédula no aborta: esa fila se rechaza con motivo y el resto se aplica', async () => {
    const [jefe, jefe2, ana] = base().colaboradores;
    fuente([desdeBase(jefe), desdeBase(jefe2), desdeBase(ana, { area: 'Logística' }),
      { cedula: '1710001123', nombre_completo: 'Admin DO', correo: 'admin.do@tipti.market', rol: 'administrador', activo_app: true }]);
    const r = await sincronizacion.ejecutar('admin.do@tipti.market');
    expect(r.resumen).toMatchObject({ modificados: 1, rechazados: 1, altas: 0 });
    expect(r.rechazadas[0].cedula).toBe('1710001123');
    expect(r.rechazadas[0].motivos.map((m) => m.columna).sort()).toEqual(['rol']);   // el rol se rechaza antes de mirar el correo
    expect(porCedula(estado, '1000000010').area).toBe('Logística');
    const bit = JSON.parse(sqlCon(/'sincronizar'/)[0].p[1]);
    expect(bit.rechazadas).toHaveLength(1);
  });

  test('D2 sin rol de por medio: la colisión de correo sola también se rechaza con su motivo', async () => {
    const [jefe, jefe2, ana] = base().colaboradores;
    fuente([desdeBase(jefe), desdeBase(jefe2), desdeBase(ana),
      { cedula: '1710009999', nombre_completo: 'Choca', correo: 'admin.do@tipti.market', activo_app: true }]);
    const r = await sincronizacion.ejecutar('admin.do@tipti.market');
    expect(r.rechazadas).toEqual([{ cedula: '1710009999', motivos: [
      { columna: 'correo', valor: 'admin.do@tipti.market', motivo: 'ya pertenece a la cédula MADMIN0001' }] }]);
    expect(eventos).toContain('COMMIT');
  });

  test('D3: la fuente no concede administrador ni superadministrador', async () => {
    const [jefe, jefe2, ana] = base().colaboradores;
    fuente([desdeBase(jefe), desdeBase(jefe2), desdeBase(ana, { rol: 'superadministrador' })]);
    const r = await sincronizacion.ejecutar('admin.do@tipti.market');
    expect(r.rechazadas[0].motivos[0]).toMatchObject({ columna: 'rol', motivo: expect.stringMatching(/Sistemas/) });
    expect(porCedula(estado, '1000000010').rol).toBeNull();
  });

  test('bajas implícitas y sin reactivar; la cuenta manual nunca se toca', async () => {
    const [jefe, , ana] = base().colaboradores;
    porCedula(estado, '1000000010').activo_app = false;
    fuente([desdeBase(jefe), desdeBase(ana, { activo_app: true })]);   // jefe2 ausente
    const r = await sincronizacion.ejecutar('admin.do@tipti.market');
    expect(r.resumen).toMatchObject({ bajas: 1 });
    expect(porCedula(estado, '1000000002').activo_app).toBe(false);
    expect(porCedula(estado, '1000000010').activo_app).toBe(false);
    expect(porCedula(estado, 'MADMIN0001').activo_app).toBe(true);
  });

  test('cargar por CSV y después sincronizar: los del CSV siguen activos; el que la fuente trae pasa a sincronizado', async () => {
    // Carga: dos altas (2000000001 y 2000000002) con origen csv.
    const { huella } = await carga.vistaPrevia(ARCHIVO, 'base.csv');
    await carga.confirmar(ARCHIVO, 'base.csv', huella, 'admin.do@tipti.market');
    expect([porCedula(estado, '2000000001').origen, porCedula(estado, '2000000002').origen]).toEqual(['csv', 'csv']);

    // La fuente trae a todos los de antes y a 2000000002, NO a 2000000001.
    const [jefe, jefe2, ana] = base().colaboradores;
    const nuevoJefe = porCedula(estado, '2000000002');
    fuente([desdeBase(jefe), desdeBase(jefe2), desdeBase(porCedula(estado, ana.cedula)), desdeBase(nuevoJefe)]);
    eventos = [];
    const r = await sincronizacion.ejecutar('admin.do@tipti.market');

    expect(r.resumen).toMatchObject({ bajas: 0, rechazados: 0 });
    expect(porCedula(estado, '2000000001')).toMatchObject({ activo_app: true, origen: 'csv' });
    expect(porCedula(estado, '2000000002')).toMatchObject({ activo_app: true, origen: 'sincronizado' });
    expect(r.eventos).toEqual(expect.arrayContaining([{ tipo: 'modificacion', cedula: '2000000002', campos: ['origen'] }]));
    expect(sqlCon(/AND origen = 'sincronizado'/)).toEqual([]);   // ninguna baja implícita que escribir

    // Y a partir de ahí la fuente manda: si deja de traerlo, es baja implícita.
    fuente([desdeBase(jefe), desdeBase(jefe2), desdeBase(porCedula(estado, ana.cedula))]);
    const r2 = await sincronizacion.ejecutar('admin.do@tipti.market');
    expect(r2.eventos).toEqual(expect.arrayContaining([{ tipo: 'baja_implicita', cedula: '2000000002' }]));
    expect(porCedula(estado, '2000000002').activo_app).toBe(false);
    expect(porCedula(estado, '2000000001')).toMatchObject({ activo_app: true, origen: 'csv' });
  });

  test('datos de muestra y sincronizar: los de muestra que la fuente no trae siguen activos; los de la fuente, baja', async () => {
    estado.colaboradores.push(persona('4000000001', { correo: 'muestra1@tipti.market', es_muestra: true }),
      persona('4000000002', { correo: 'muestra2@tipti.market', es_muestra: true, rol: 'evaluador' }));
    const [jefe, , ana] = base().colaboradores;
    fuente([desdeBase(jefe), desdeBase(ana)]);                    // jefe2 (de la fuente) y los de muestra, ausentes
    const r = await sincronizacion.ejecutar('admin.do@tipti.market');
    expect(r.eventos.filter((e) => e.tipo === 'baja_implicita')).toEqual([{ tipo: 'baja_implicita', cedula: '1000000002' }]);
    expect(porCedula(estado, '4000000001').activo_app).toBe(true);
    expect(porCedula(estado, '4000000002').activo_app).toBe(true);
    expect(porCedula(estado, '1000000002').activo_app).toBe(false);
    // La escritura repite la regla en su WHERE.
    expect(sqlCon(/AND NOT es_muestra/)).toHaveLength(1);
  });

  test('BM-01: un dato de muestra que la fuente trae deja de ser muestra (bitácora) y vuelve a estar sujeto a bajas implícitas', async () => {
    estado.colaboradores.push(persona('4000000001', { correo: 'muestra1@tipti.market', es_muestra: true }));
    const [jefe, jefe2, ana] = base().colaboradores;
    fuente([desdeBase(jefe), desdeBase(jefe2), desdeBase(ana), desdeBase(porCedula(estado, '4000000001'))]);
    const r = await sincronizacion.ejecutar('admin.do@tipti.market');
    expect(porCedula(estado, '4000000001')).toMatchObject({ es_muestra: false, activo_app: true });
    expect(r.resumen.dejan_de_ser_muestra).toBe(1);
    expect(r.eventos).toEqual(expect.arrayContaining([{ tipo: 'modificacion', cedula: '4000000001', campos: ['es_muestra'] }]));
    const bitacora = JSON.parse(sqlCon(/INSERT INTO bitacora .*'sincronizar'/)[0].p[1]);
    expect(bitacora.resumen.dejan_de_ser_muestra).toBe(1);
    expect(bitacora.eventos).toEqual(expect.arrayContaining([{ tipo: 'modificacion', cedula: '4000000001', campos: ['es_muestra'] }]));
    expect(bitacora.dejan_de_ser_muestra).toEqual(['4000000001']);
    expect(r.dejan_de_ser_muestra).toEqual(['4000000001']);

    // Desde ahora es de la fuente: si deja de traerla, baja implícita.
    fuente([desdeBase(jefe), desdeBase(jefe2), desdeBase(ana)]);
    const r2 = await sincronizacion.ejecutar('admin.do@tipti.market');
    expect(r2.eventos).toEqual(expect.arrayContaining([{ tipo: 'baja_implicita', cedula: '4000000001' }]));
    expect(porCedula(estado, '4000000001').activo_app).toBe(false);
  });

  test('BM-R01: la adopción queda en la bitácora con su cédula aunque los eventos pasen de 50', async () => {
    const extra = Array.from({ length: 51 }, (_, i) => persona(String(5000000000 + i), { correo: `p${i}@tipti.market` }));
    const MUESTRA = persona('4000000001', { correo: 'muestra1@tipti.market', es_muestra: true });
    estado.colaboradores.push(...extra, MUESTRA);
    const [jefe, jefe2, ana] = base().colaboradores;
    fuente([desdeBase(jefe), desdeBase(jefe2), desdeBase(ana),
      ...extra.map((p) => desdeBase(p, { area: 'Logística' })), desdeBase(MUESTRA)]);
    const r = await sincronizacion.ejecutar('admin.do@tipti.market');
    expect(r.eventos.length).toBeGreaterThan(50);
    const bitacora = JSON.parse(sqlCon(/INSERT INTO bitacora .*'sincronizar'/)[0].p[1]);
    expect(bitacora.eventos).toHaveLength(50);
    expect(bitacora.eventos.map((e) => e.cedula)).not.toContain('4000000001');
    expect(bitacora.dejan_de_ser_muestra).toEqual(['4000000001']);
  });

  test('la escritura no da de baja a un dato de muestra aunque el plan lo pidiera: rowCount 0 y se revierte todo', async () => {
    const replica = require('../src/services/replica.service');
    estado.colaboradores.push(persona('4000000001', { correo: 'muestra1@tipti.market', es_muestra: true }));
    const plan = { filas: [], bajasImplicitas: [{ cedula: '4000000001' }] };
    const e = await errorDe(db.tx((client) => replica.aplicarPlan(client, plan, { usuario: 'x', motivo: 'x' })));
    expect(e.message).toMatch(/no coincide con el plan/);
    expect(porCedula(estado, '4000000001').activo_app).toBe(true);
  });

  test('si la baja implícita no encuentra una fila de la fuente (origen cambiado por debajo), se revierte todo', async () => {
    const [jefe, , ana] = base().colaboradores;
    fuente([desdeBase(jefe), desdeBase(ana, { area: 'Logística' })]);   // jefe2 ausente -> baja implícita
    fallar = null;
    const original = db.tx;
    db.tx = jest.fn((fn) => original(async (client) => {
      const q = client.query;
      client.query = jest.fn(async (sql, p) => {
        // Entre el plan y la escritura, alguien cambia el origen de jefe2.
        if (/AND origen = 'sincronizado'/.test(sql)) return { rows: [], rowCount: 0 };
        return q(sql, p);
      });
      return fn(client);
    }));
    const e = await errorDe(sincronizacion.ejecutar('admin.do@tipti.market'));
    expect(e.message).toMatch(/no coincide con el plan/);
    expect(porCedula(estado, '1000000010').area).toBe('Operaciones');
    expect(porCedula(estado, '1000000002').activo_app).toBe(true);
  });

  test('CE-03: CSV y sincronización no ocupan un correo con evaluados huérfanos (fila rechazada, nada escrito)', async () => {
    porCedula(estado, '1000000010').correo_evaluador = 'libre@tipti.market';      // Ana: huérfana
    const archivo = csv(['cedula;nombre_completo;correo;rol', '2000000009;Nueva Cuenta;libre@tipti.market;evaluador']);
    const vp = await carga.vistaPrevia(archivo, 'x.csv');
    expect(vp.filas[0]).toMatchObject({ accion: 'rechazada', motivos: [expect.objectContaining({ columna: 'correo',
      motivo: expect.stringMatching(/\(1000000010\).*reasígnalos primero desde Asignaciones/) })] });
    await carga.confirmar(archivo, 'x.csv', vp.huella, 'admin');
    expect(porCedula(estado, '2000000009')).toBeUndefined();

    const [jefe, jefe2, ana] = base().colaboradores;
    fuente([desdeBase(jefe), desdeBase(jefe2), desdeBase(ana, { correo_evaluador: 'libre@tipti.market' }),
      { cedula: '2000000009', nombre_completo: 'Nueva Cuenta', correo: 'libre@tipti.market', rol: 'evaluador', activo_app: true }]);
    const r = await sincronizacion.ejecutar('admin');
    expect(r.rechazadas.find((x) => x.cedula === '2000000009').motivos[0].motivo).toMatch(/no es de ninguna cuenta/);
    expect(porCedula(estado, '2000000009')).toBeUndefined();
  });

  test('la sincronización también toma el bloqueo con lock_timeout y traduce el 55P03', async () => {
    fuente([]);
    fallar = { patron: /LOCK TABLE/, error: Object.assign(new Error('lock'), { code: '55P03' }) };
    expect((await errorDe(sincronizacion.ejecutar('admin'))).status).toBe(409);
  });
});
