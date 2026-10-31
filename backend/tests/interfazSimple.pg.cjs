// Ejecutar con node --test tests/interfazSimple.pg.cjs, tras cargar schema.sql.
// Exclusivamente el contenedor desechable de esta tarea, nunca una base compartida.
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const url = process.env.INTERFAZ_SIMPLE_PG_URL;
if (!url || new URL(url).hostname !== '127.0.0.1' || new URL(url).port !== '55447'
    || new URL(url).pathname !== '/tipti_ui_simple') throw Error('Solo se permite la base desechable tipti_ui_simple en 127.0.0.1:55447');
process.env.DATABASE_URL = url;
process.env.NODE_ENV = 'test';
const db = require('../src/config/db');
const svc = require('../src/services/asignaciones.service');
const periodos = require('../src/services/periodos.service');
const { interpretarFila, mapearCabecera } = require('../src/utils/cargaColaboradores.util');
const { motivoNoEvaluable } = require('../src/utils/evaluabilidad.util');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../src/config/env');
const { errorHandler } = require('../src/middleware/error');
const app = express();
app.use(express.json());
app.use('/api', require('../src/routes'));
app.use(errorHandler);
const admin = new Pool({ connectionString: url.replace('app_rw:app_rw_dev', 'postgres:interfaz_simple_desechable') });
const actor = 'admin@tipti-evaluacion.com';
const marca = (valor, motivo = 'Decisión de organización') => ({ no_sujeto_evaluacion: valor, motivo });
let pid;
let comprobaciones = 0;
async function verificar(nombre, fn) { await fn(); comprobaciones++; console.log('PG OK: ' + nombre); }
before(async () => {
  const { rows: [{ n }] } = await db.query('SELECT COUNT(*)::int AS n FROM colaboradores');
  assert.equal(n, 0, 'Requiere una base vacía de esta tarea');
  const migracion = fs.readFileSync(path.join(__dirname, '../../db/migraciones/2026-10-30-no-sujeto-evaluacion.sql'), 'utf8');
  await verificar('migración dos veces sobre esquema nuevo', async () => { await admin.query(migracion); await admin.query(migracion); });
  await db.query("INSERT INTO colaboradores (cedula,nombre_completo,correo) VALUES ('legado','Legado','legado@tipti-evaluacion.com')");
  await verificar('migración de tabla antigua conserva fila y añade false', async () => {
    await admin.query('ALTER TABLE colaboradores DROP COLUMN no_sujeto_evaluacion');
    await admin.query(migracion); await admin.query(migracion);
    assert.equal((await db.query("SELECT no_sujeto_evaluacion FROM colaboradores WHERE cedula='legado'")).rows[0].no_sujeto_evaluacion, false);
  });
  await db.query("INSERT INTO config_empresa (nombre_empresa,nombre_sistema,color_primario,dominios_correo,dias_activacion_periodo) VALUES ('Prueba desechable','Evaluaciones','#F26A21',ARRAY['tipti-evaluacion.com'],366)");
  await db.query("INSERT INTO formatos (codigo,nombre) VALUES ('TEST','Formato de prueba'),('OTRO','Otro formato')");
  await db.query("INSERT INTO formato_periodo_secciones (formato_id,numero_periodo,seccion,aplica,peso) SELECT f.id,n,'objetivos',true,100 FROM formatos f CROSS JOIN generate_series(1,4) n");
  const personas = [['admin', 'administrador'], ['gerente', 'evaluador'], ['evaluador', 'evaluador'], ['lectura', 'lectura'], ['sistemas', 'superadministrador'], ['empleado', null], ['carrera1', null], ['carrera2', null]];
  for (const [id, rol] of personas) await db.query(`INSERT INTO colaboradores (cedula,nombre_completo,correo,rol,cargo,area,nivel) VALUES ($1,$1,$2,$3,'Cargo','Área','Nivel')`, [id, id + '@tipti-evaluacion.com', rol]);
  await db.query("UPDATE colaboradores SET formato_codigo='TEST',correo_evaluador='gerente@tipti-evaluacion.com',jefe_reporte='Gerente General' WHERE cedula IN ('evaluador','empleado','carrera1','carrera2')");
  const hoy = require('../src/config/zona').hoy();
  const anio = Number(hoy.slice(0, 4)), numero = Math.ceil(Number(hoy.slice(5, 7)) / 3);
  const u = require('../src/utils/periodo.util');
  pid = (await db.query("INSERT INTO config_periodo (anio,numero_periodo,frecuencia,periodos_por_anio,fecha_inicio,fecha_fin) VALUES ($1,$2,'trimestral',4,$3,$4) RETURNING id", [anio, numero, u.fechaInicioPeriodo(anio, numero, 4), u.fechaFinPeriodo(anio, numero, 4)])).rows[0].id;
});
after(async () => { console.log('Comprobaciones PostgreSQL: ' + comprobaciones); await db.pool.end(); await admin.end(); });

test('exclusión, transacciones, permisos y concurrencia reales', async () => {
  await verificar('marca prevalece sobre sin formato', async () => {
    assert.equal(motivoNoEvaluable({ no_sujeto_evaluacion: true }), 'no_sujeto_evaluacion');
    await svc.marcarNoSujeto('gerente', marca(true), actor);
    assert.equal((await svc.sinFormato()).some(c => c.cedula === 'gerente'), false);
    assert.equal((await svc.listar()).find(c => c.cedula === 'gerente').no_sujeto_evaluacion, true);
    assert.equal((await svc.evaluadoresValidos()).some(c => c.cedula === 'gerente'), true);
  });
  await verificar('bitácora con antes/después/motivo y no-op sin duplicados', async () => {
    await svc.marcarNoSujeto('gerente', marca(true), actor);
    const { rows } = await db.query("SELECT usuario,detalle FROM bitacora WHERE accion='cambiar_no_sujeto_evaluacion'");
    assert.equal(rows.length, 1); assert.equal(rows[0].usuario, actor);
    assert.deepEqual(rows[0].detalle, { cedula: 'gerente', anterior: false, nuevo: true, motivo: 'Decisión de organización' });
  });
  await verificar('validación estricta de marca/motivo y cuenta de sistema', async () => {
    for (const datos of [marca('true'), marca(true, 'corto'), { ...marca(true), rol: 'administrador' }]) await assert.rejects(svc.marcarNoSujeto('gerente', datos, actor), { status: 400 });
    await assert.rejects(svc.marcarNoSujeto('admin', marca(true), actor), { status: 400 });
    await assert.rejects(svc.marcarNoSujeto('no-existe', marca(true), actor), { status: 404 });
  });
  await verificar('CSV y fuente no pueden escribir la marca', async () => {
    assert.ok(mapearCabecera(['cedula', 'nombre_completo', 'correo', 'no_sujeto_evaluacion']).errores.length);
    const r = interpretarFila({ cedula: '0912345600', no_sujeto_evaluacion: false });
    assert.ok(r.errores.some(e => e.columna === 'no_sujeto_evaluacion'));
  });
  await verificar('CSV normal conserva una marca local al modificar otros datos', async () => {
    await db.query("INSERT INTO colaboradores (cedula,nombre_completo,correo,rol,origen) VALUES ('0912345618','Prueba CSV','csv@tipti-evaluacion.com','evaluador','csv')");
    await svc.marcarNoSujeto('0912345618', marca(true), actor);
    const carga = require('../src/services/cargaColaboradores.service');
    const archivo = Buffer.from('cedula;nombre_completo;correo;cargo\n0912345618;Prueba CSV;csv@tipti-evaluacion.com;Gerente General\n');
    const previa = await carga.vistaPrevia(archivo, 'prueba.csv');
    assert.equal(previa.resumen.modificados, 1);
    await carga.confirmar(archivo, 'prueba.csv', previa.huella, actor);
    const c = (await db.query("SELECT cargo,no_sujeto_evaluacion FROM colaboradores WHERE cedula='0912345618'")).rows[0];
    assert.equal(c.cargo, 'Gerente General'); assert.equal(c.no_sujeto_evaluacion, true);
  });
  await verificar('RBAC real: admin 200; evaluador, lectura, superadmin 403; anónimo 401', async () => {
    for (const [id, esperado] of [['admin', 200], ['gerente', 403], ['lectura', 403], ['sistemas', 403], [null, 401]]) {
      const peticion = request(app).patch('/api/asignaciones/gerente/no-sujeto-evaluacion');
      if (id) {
        const c = (await db.query('SELECT * FROM colaboradores WHERE cedula=$1', [id])).rows[0];
        peticion.set('Authorization', 'Bearer ' + jwt.sign({ cedula: id, gen: c.sesion_generacion }, JWT_SECRET));
      }
      const r = await peticion.send(marca(true)); assert.equal(r.status, esperado, JSON.stringify(r.body));
    }
  });
  await verificar('otros endpoints no aceptan la marca administrativa', async () => {
    const c = (await db.query("SELECT * FROM colaboradores WHERE cedula='admin'")).rows[0];
    const token = jwt.sign({ cedula: c.cedula, gen: c.sesion_generacion }, JWT_SECRET);
    for (const [metodo, ruta] of [['patch', '/api/asignaciones/gerente'], ['patch', '/api/asignaciones/gerente/formato'], ['put', '/api/usuarios/gerente']]) {
      const r = await request(app)[metodo](ruta).set('Authorization', 'Bearer ' + token).send(marca(false));
      assert.equal(r.status, 400, JSON.stringify(r.body));
    }
    assert.equal((await db.query("SELECT no_sujeto_evaluacion FROM colaboradores WHERE cedula='gerente'")).rows[0].no_sujeto_evaluacion, true);
  });
  await verificar('formato y evaluador se revierten juntos si evaluador inválido', async () => {
    await assert.rejects(svc.guardar('empleado', { formato_codigo: 'OTRO', correo_evaluador: 'nadie@tipti-evaluacion.com' }, actor));
    assert.equal((await db.query("SELECT formato_codigo FROM colaboradores WHERE cedula='empleado'")).rows[0].formato_codigo, 'TEST');
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM bitacora WHERE accion='asignar_formato'")).rows[0].n, 0);
  });
  await verificar('marca y auditoría hacen rollback juntas', async () => {
    await admin.query("CREATE FUNCTION public.test_fallar_bitacora() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.accion='cambiar_no_sujeto_evaluacion' THEN RAISE EXCEPTION 'fallo de prueba'; END IF; RETURN NEW; END $$");
    await admin.query('CREATE TRIGGER test_fallar_bitacora BEFORE INSERT ON bitacora FOR EACH ROW EXECUTE FUNCTION public.test_fallar_bitacora()');
    try { await assert.rejects(svc.marcarNoSujeto('empleado', marca(true), actor)); }
    finally { await admin.query('DROP TRIGGER test_fallar_bitacora ON bitacora'); await admin.query('DROP FUNCTION public.test_fallar_bitacora()'); }
    assert.equal((await db.query("SELECT no_sujeto_evaluacion FROM colaboradores WHERE cedula='empleado'")).rows[0].no_sujeto_evaluacion, false);
  });
  await verificar('marcar antes de activar excluye incluso con formato y evaluador válidos', async () => {
    await svc.marcarNoSujeto('empleado', marca(true), actor);
    const r = await periodos.activar(pid, actor);
    assert.equal(r.generadas, 3);
    assert.deepEqual(r.no_evaluables.sin_formato.colaboradores.map(c => c.cedula).sort(), ['lectura', 'legado']);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM evaluaciones WHERE cedula IN ('gerente','empleado')")).rows[0].n, 0);
  });
  await verificar('no se puede marcar con evaluación activa y no se borra', async () => {
    await assert.rejects(svc.marcarNoSujeto('evaluador', marca(true), actor), { status: 409 });
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM evaluaciones WHERE cedula='evaluador'")).rows[0].n, 1);
  });
  await verificar('desmarcar no genera por sí solo; reactivar genera una sola vez', async () => {
    await svc.marcarNoSujeto('empleado', marca(false), actor);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM evaluaciones WHERE cedula='empleado'")).rows[0].n, 0);
    assert.equal((await periodos.activar(pid, actor)).generadas, 1);
    assert.equal((await periodos.activar(pid, actor)).generadas, 0);
  });
  await verificar('guardado conjunto correcto no altera el formato de la evaluación', async () => {
    await svc.guardar('empleado', { formato_codigo: 'OTRO', correo_evaluador: 'evaluador@tipti-evaluacion.com' }, actor);
    const c = (await db.query("SELECT formato_codigo,correo_evaluador FROM colaboradores WHERE cedula='empleado'")).rows[0];
    assert.deepEqual(c, { formato_codigo: 'OTRO', correo_evaluador: 'evaluador@tipti-evaluacion.com' });
    assert.equal((await db.query("SELECT formato_codigo FROM evaluaciones WHERE cedula='empleado'")).rows[0].formato_codigo, 'TEST');
  });
  await verificar('marcar tras cierre conserva la evaluación histórica', async () => {
    await db.query("UPDATE config_periodo SET estado='cerrado' WHERE id=$1", [pid]);
    await svc.marcarNoSujeto('evaluador', marca(true), actor);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM evaluaciones WHERE cedula='evaluador'")).rows[0].n, 1);
  });
  await verificar('carrera: marcado confirmado antes de activación => cero evaluaciones', async () => {
    // Simula una incorporación nueva: no borrar evaluaciones históricas.
    await db.query("INSERT INTO colaboradores (cedula,nombre_completo,correo,formato_codigo,correo_evaluador) VALUES ('nueva','Nueva','nueva@tipti-evaluacion.com','TEST','gerente@tipti-evaluacion.com')");
    await db.query("UPDATE config_periodo SET estado='configuracion' WHERE id=$1", [pid]);
    const bloqueo = await db.pool.connect();
    await bloqueo.query('BEGIN'); await bloqueo.query('SELECT pg_advisory_xact_lock(173026,1)');
    const marcar = svc.marcarNoSujeto('nueva', marca(true), actor);
    // Esperar evidencia de bloqueo, no un sleep arbitrario.
    for (let n = 0; n < 100; n++) {
      const { rows } = await admin.query("SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted");
      if (rows.length) break;
      if (n === 99) throw Error('No se observó el bloqueo del marcado');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const activar = periodos.activar(pid, actor);
    await bloqueo.query('COMMIT'); bloqueo.release();
    await marcar; await activar;
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM evaluaciones WHERE cedula='nueva'")).rows[0].n, 0);
  });
  await verificar('carrera inversa: activación confirmada => marcado rechazado', async () => {
    await db.query("INSERT INTO colaboradores (cedula,nombre_completo,correo,formato_codigo,correo_evaluador) VALUES ('nueva2','Nueva 2','nueva2@tipti-evaluacion.com','TEST','gerente@tipti-evaluacion.com')");
    const bloqueo = await db.pool.connect();
    await bloqueo.query('BEGIN'); await bloqueo.query('SELECT pg_advisory_xact_lock(173026,1)');
    const activar = periodos.activar(pid, actor);
    for (let n = 0; n < 100; n++) {
      if ((await admin.query("SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted")).rows.length) break;
      if (n === 99) throw Error('No se observó el bloqueo de activación');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const marcar = svc.marcarNoSujeto('nueva2', marca(true), actor);
    const resultadoMarca = assert.rejects(marcar, { status: 409 });
    await bloqueo.query('COMMIT'); bloqueo.release();
    await activar; await resultadoMarca;
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM evaluaciones WHERE cedula='nueva2'")).rows[0].n, 1);
  });
});
