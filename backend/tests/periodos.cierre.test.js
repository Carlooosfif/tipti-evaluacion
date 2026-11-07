// ============================================================================
// H5 — cerrar un período exige confirmación explícita, y un período cerrado se
// puede reabrir de forma auditada.
//
// Cerrar es la acción de mayor impacto del ciclo y era la menos protegida: se
// cerró un período con 292 evaluaciones sin terminar, respondió 200 sin decir
// nada, y no hubo forma de deshacerlo.
// ============================================================================
jest.mock('../src/config/db');
jest.mock('../src/repositories/config.repo');
jest.mock('../src/repositories/empresa.repo');
jest.mock('../src/repositories/colaboradores.repo', () => ({ SUJETO_EVALUACION: 'TRUE' }));

const db = require('../src/config/db');
const periodos = require('../src/services/periodos.service');

const ACTIVO = { id: 7, anio: 2026, numero_periodo: 3, frecuencia: 'trimestral',
                 estado: 'activo', fase: 'evaluacion', cerrado_en: null };
const CERRADO = { ...ACTIVO, estado: 'cerrado', cerrado_en: '2026-09-30T00:00:00Z' };

// client falso que responde por patrón de SQL
function conEstado({ periodo, conteo = [], otroActivo = [] }) {
  const ejecutado = [];
  const client = {
    ejecutado,
    query: jest.fn(async (sql, params) => {
      ejecutado.push({ sql, params });
      if (/FROM config_periodo WHERE id/.test(sql)) return { rows: periodo ? [periodo] : [] };
      if (/GROUP BY estado/.test(sql)) return { rows: conteo };
      if (/WHERE estado='activo'/.test(sql)) return { rows: otroActivo };
      // `rowCount` siempre presente, como en pg: el cierre lo usa para contar
      // cuántas evaluaciones selló.
      return { rows: [], rowCount: 0 };
    }),
  };
  db.tx = jest.fn(async (fn) => fn(client));
  return client;
}
const sqlDe = (c) => c.ejecutado.map((e) => e.sql).join('\n');
const bitacoraDe = (c) => {
  const e = c.ejecutado.find((x) => /INSERT INTO bitacora/.test(x.sql));
  return e ? JSON.parse(e.params[1]) : null;
};

describe('cerrar — confirmación explícita', () => {
  test('con evaluaciones sin terminar y SIN confirmar: 409 con el desglose', async () => {
    const client = conEstado({ periodo: ACTIVO,
      conteo: [{ estado: 'en_progreso', total: 290 }, { estado: 'reabierta', total: 2 },
               { estado: 'lista', total: 0 }] });
    let err;
    try { await periodos.cerrar(7, 'admin@x'); } catch (e) { err = e; }

    expect(err.status).toBe(409);
    expect(err.detalle).toMatchObject({
      requiere_confirmacion: true, sin_terminar: 292, en_progreso: 290, reabiertas: 2, listas: 0 });
    expect(err.detalle.etiqueta).toBe('2026-Q3');
    // Y sobre todo: NO cerró nada.
    expect(sqlDe(client)).not.toMatch(/SET estado='cerrado'/);
  });

  test('con confirmar: true, cierra y deja constancia de cuántas quedaron', async () => {
    const client = conEstado({ periodo: ACTIVO,
      conteo: [{ estado: 'en_progreso', total: 5 }, { estado: 'lista', total: 287 }] });
    const r = await periodos.cerrar(7, 'admin@x', { confirmar: true });

    expect(sqlDe(client)).toMatch(/SET estado='cerrado'/);
    expect(r).toMatchObject({ etiqueta: '2026-Q3', listas: 287, sin_terminar: 5 });
    expect(bitacoraDe(client)).toMatchObject({ sin_terminar: 5, listas: 287, confirmado: true });
  });

  test('sin pendientes cierra directamente, sin pedir confirmación', async () => {
    const client = conEstado({ periodo: ACTIVO, conteo: [{ estado: 'lista', total: 292 }] });
    const r = await periodos.cerrar(7, 'admin@x');
    expect(r.sin_terminar).toBe(0);
    expect(sqlDe(client)).toMatch(/SET estado='cerrado'/);
  });

  // --------------------------------------------------------------------------
  // H8 — el sello de cierre. Es lo que convierte cualquier edición posterior en
  // una corrección marcada; sin él, la evaluación no sabe que ya fue oficial.
  // --------------------------------------------------------------------------
  describe('sello de cierre sobre las evaluaciones', () => {
    const selloDe = (c) => c.ejecutado.find((e) => /SET cerrada_en = now\(\)/.test(e.sql));

    test('sella cada evaluación con su puntaje al cierre', async () => {
      const client = conEstado({ periodo: ACTIVO, conteo: [{ estado: 'lista', total: 292 }] });
      await periodos.cerrar(7, 'admin@x');

      const sello = selloDe(client);
      expect(sello).toBeDefined();
      expect(sello.sql).toMatch(/puntaje_al_cierre = puntaje_final/);
      expect(sello.params).toEqual([7]);
    });

    test('solo sella las que estaban LISTA: una sin terminar nunca fue un resultado', async () => {
      const client = conEstado({ periodo: ACTIVO,
        conteo: [{ estado: 'en_progreso', total: 5 }, { estado: 'lista', total: 287 }] });
      await periodos.cerrar(7, 'admin@x', { confirmar: true });
      expect(selloDe(client).sql).toMatch(/estado = 'lista'/);
    });

    test('NO re-sella lo ya sellado: reabrir y volver a cerrar no borra la marca', async () => {
      // Sin el `cerrada_en IS NULL`, reabrir el período y volver a cerrarlo
      // reescribiría puntaje_al_cierre con el valor YA corregido — es decir,
      // sería la forma de hacer desaparecer la prueba de la corrección.
      const client = conEstado({ periodo: ACTIVO, conteo: [{ estado: 'lista', total: 292 }] });
      await periodos.cerrar(7, 'admin@x');
      expect(selloDe(client).sql).toMatch(/cerrada_en IS NULL/);
    });

    test('el sello se cuenta en la bitácora del cierre', async () => {
      const client = conEstado({ periodo: ACTIVO, conteo: [{ estado: 'lista', total: 292 }] });
      await periodos.cerrar(7, 'admin@x');
      expect(bitacoraDe(client)).toHaveProperty('selladas');
    });
  });

  test('un período que no está activo no se cierra', async () => {
    conEstado({ periodo: CERRADO });
    await expect(periodos.cerrar(7, 'admin@x')).rejects.toThrow(/activo/);
  });

  test('período inexistente -> 404', async () => {
    conEstado({ periodo: null });
    await expect(periodos.cerrar(7, 'admin@x')).rejects.toMatchObject({ status: 404 });
  });
});

describe('reabrir — auditada como la reapertura de una evaluación', () => {
  test('sin motivo -> 400 (mismo criterio que reabrir una evaluación)', async () => {
    await expect(periodos.reabrir(7, '', 'admin@x')).rejects.toMatchObject({ status: 400 });
    await expect(periodos.reabrir(7, '   ', 'admin@x')).rejects.toThrow(/motivo/i);
  });

  test('reabre y registra QUIÉN, CUÁNDO y POR QUÉ', async () => {
    const client = conEstado({ periodo: CERRADO });
    const r = await periodos.reabrir(7, 'Se cerró por error', 'admin@x');

    expect(r).toMatchObject({ estado: 'activo', etiqueta: '2026-Q3' });
    expect(sqlDe(client)).toMatch(/SET estado='activo', cerrado_en=NULL/);
    const entrada = client.ejecutado.find((e) => /INSERT INTO bitacora/.test(e.sql));
    expect(entrada.params[0]).toBe('admin@x');                 // quién
    expect(entrada.sql).toContain("'reabrir_periodo'");
    expect(JSON.parse(entrada.params[1])).toMatchObject({      // por qué
      periodo: '2026-Q3', motivo: 'Se cerró por error' });
    // El cuándo lo pone la propia bitácora (creado_en DEFAULT now()).
  });

  test('no se reabre si ya hay otro período activo (solo puede haber uno)', async () => {
    const client = conEstado({ periodo: CERRADO,
      otroActivo: [{ anio: 2026, numero_periodo: 4, frecuencia: 'trimestral' }] });
    await expect(periodos.reabrir(7, 'motivo', 'admin@x')).rejects.toThrow(/2026-Q4.*activo/s);
    expect(sqlDe(client)).not.toMatch(/SET estado='activo'/);
  });

  test('solo se reabren períodos CERRADOS', async () => {
    conEstado({ periodo: ACTIVO });
    await expect(periodos.reabrir(7, 'motivo', 'admin@x')).rejects.toThrow(/cerrados/);
  });
});
// Regresiones de la tercera entrega: mensajes únicos y conflictos reintentables.
test.each(['40P01','55P03'])('activar traduce %s a 409', async code=>{
 db.tx=jest.fn().mockRejectedValue(Object.assign(new Error('bloqueo'),{code}));
 await expect(periodos.activar(7,'admin@x')).rejects.toMatchObject({status:409,message:expect.stringContaining('intenta de nuevo')});
});
test.each(['','   ',null,undefined,4])('motivo vacío o inválido %p: mismo mensaje al reabrir período',async motivo=>{
 await expect(periodos.reabrir(7,motivo,'admin@x')).rejects.toMatchObject({status:400,message:'El motivo de reapertura del período es obligatorio'});
});
