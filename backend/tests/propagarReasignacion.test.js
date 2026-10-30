// ============================================================================
// evaluaciones.repo::propagarReasignacion (2026-10-29): el evaluador ANTERIOR
// de cada evaluación es el que la evaluación tiene, no uno deducido del correo
// del colaborador. Antes, cuando ese correo ya no era de nadie (el evaluador
// había cambiado de correo), la cédula anterior salía NULL, el INSERT en
// historial_reasignacion violaba su NOT NULL y la operación entera —una
// asignación, la sincronización o una carga CSV— terminaba en 500.
// ============================================================================
const repo = require('../src/repositories/evaluaciones.repo');

function cliente(previas) {
  const ejecutado = [];
  return {
    ejecutado,
    query: jest.fn(async (sql, params) => {
      ejecutado.push({ sql, params });
      if (/WITH previas/.test(sql)) return { rows: previas };
      return { rows: [] };
    }),
  };
}

test('el historial registra, por evaluación, el evaluador que ESA evaluación tenía', async () => {
  const c = cliente([
    { id: 7, correo_anterior: 'viejo@tipti.market', cedula_anterior: '1000000001' },
    { id: 8, correo_anterior: 'otro@tipti.market', cedula_anterior: '1000000003' },
  ]);
  const r = await repo.propagarReasignacion(c, { cedula: '1000000010', cedulaNueva: '1000000002',
    correoNuevo: 'nuevo@tipti.market', jefeNuevo: 'Jefe Nuevo', usuario: 'admin', motivo: 'm' });
  expect(r).toEqual([{ id: 7 }, { id: 8 }]);
  const hist = c.ejecutado.filter((e) => /INSERT INTO historial_reasignacion/.test(e.sql)).map((e) => e.params);
  expect(hist).toEqual([
    [7, 'viejo@tipti.market', 'nuevo@tipti.market', '1000000001', '1000000002', 'm', 'admin'],
    [8, 'otro@tipti.market', 'nuevo@tipti.market', '1000000003', '1000000002', 'm', 'admin'],
  ]);
});

test('solo toca las del período ACTIVO que no tienen ya al nuevo evaluador, y las bloquea', async () => {
  const c = cliente([]);
  await repo.propagarReasignacion(c, { cedula: '1000000010', cedulaNueva: '1000000002',
    correoNuevo: 'n@tipti.market', jefeNuevo: 'J', usuario: 'a', motivo: 'm' });
  expect(c.ejecutado[0].sql).toMatch(/config_periodo.*FOR SHARE/);
  const sql = c.ejecutado.find(e => /WITH previas/.test(e.sql)).sql;
  expect(sql).toMatch(/p\.estado = 'activo'/);
  expect(sql).toMatch(/cedula_evaluador_actual IS DISTINCT FROM \$4/);
  expect(sql).toMatch(/FOR UPDATE OF e/);
  expect(c.ejecutado.filter((e) => /historial/.test(e.sql))).toEqual([]);
});

test('sin evaluador nuevo no hace nada (quitar evaluador no toca evaluaciones instanciadas)', async () => {
  const c = cliente([]);
  expect(await repo.propagarReasignacion(c, { cedula: 'x', cedulaNueva: null })).toEqual([]);
  expect(c.query).not.toHaveBeenCalled();
});
