// Pruebas de integración PostgreSQL en el puerto aislado del LOTE 1.
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const assert = require('assert/strict');
process.env.DATABASE_URL='postgresql://postgres:lote1_desechable@127.0.0.1:55439/lote1_test';
process.env.SMTP_HOST='mailpit';
process.env.NODE_ENV='development';
const svc=require('../../src/services/evaluaciones.service');
const periodos=require('../../src/services/periodos.service');
const db=require('../../src/config/db');
const evaluacionesRepo=require('../../src/repositories/evaluaciones.repo');
const asignaciones=require('../../src/services/asignaciones.service');
const usuarios=require('../../src/services/usuarios.service');

const raiz = path.resolve(__dirname, '../../..');
const config = { host:'127.0.0.1', port:55439, user:'postgres', password:'lote1_desechable', database:'lote1_test' };
const migracion = fs.readFileSync(path.join(raiz,'db/migraciones/2026-10-29-lote1-integridad.sql'),'utf8');
const anterior = execFileSync('git',['show','6ebf4e99463a8747a3f547ee2e388a9f8e2278d4:db/schema.sql'],{cwd:raiz,encoding:'utf8'});
let comprobaciones=0;
const ok=()=>{ comprobaciones++; };
async function rechazarSQL(c,sql,codigo) { try { await c.query(sql); throw Error('Se aceptó SQL inválido: '+sql); } catch(e) { assert.equal(e.code,codigo); ok(); } }
async function prepararDatos(c,conFases=false) {
 await c.query(`INSERT INTO formatos(codigo,nombre) VALUES ('LT','Prueba');
 INSERT INTO colaboradores(cedula,nombre_completo,correo) VALUES ('E1','Evaluador','eva@lote.test'),('C1','Persona','persona@lote.test');
 INSERT INTO config_periodo(id,anio,numero_periodo,frecuencia,periodos_por_anio,fecha_inicio,fecha_fin,estado${conFases?',fase':''}) VALUES(1,2026,1,'trimestral',4,'2026-01-01','2026-03-31','activo'${conFases?",'evaluacion'":''});
 INSERT INTO evaluaciones(id,periodo_id,anio,numero_periodo,cedula,nombre_colaborador,formato_codigo,correo_evaluador_original,cedula_evaluador_original,correo_evaluador_actual,cedula_evaluador_actual,usa_objetivos,usa_competencias,peso_objetivos,peso_competencias)
 VALUES(1,1,2026,1,'C1','Persona','LT','eva@lote.test','E1','eva@lote.test','E1',true,false,100,0);
 INSERT INTO detalle_objetivos(evaluacion_id,orden,objetivo,cumplimiento_minimo,cumplimiento_meta,cumplimiento_supera,resultado_alcanzado,peso_objetivo,puntaje,puntaje_ponderado) VALUES(1,1,'Ventas',-30,-20,-10,-10,100,5,5);`);
}
(async()=>{
 const admin=new Client(config);await admin.connect();
 // Esquema nuevo inicializado; aplicar la migración dos veces.
 await admin.query(migracion); await admin.query(migracion);ok();
 await prepararDatos(admin,true);
 // Estas pruebas de LOTE 1 preparan estados con SQL directo de superusuario; las
 // transiciones nuevas (2026-11-07) se prueban aparte, en fases.pg.mjs.
 await admin.query('ALTER TABLE evaluaciones DISABLE TRIGGER trg_evaluacion_transicion');
 await admin.query('ALTER TABLE config_periodo DISABLE TRIGGER trg_periodo_transicion');
 for(const sql of ["UPDATE detalle_objetivos SET peso_objetivo=0", "UPDATE detalle_objetivos SET peso_objetivo=101", "UPDATE detalle_objetivos SET resultado_alcanzado='NaN'", "UPDATE detalle_objetivos SET cumplimiento_meta=cumplimiento_minimo", "UPDATE detalle_objetivos SET objetivo='   '", "UPDATE detalle_objetivos SET comentario=repeat('a',2001)", "UPDATE evaluaciones SET peso_objetivos=-20,peso_competencias=120", "UPDATE evaluaciones SET puntaje_final=5.01", "UPDATE evaluaciones SET puntaje_al_cierre='NaN'", "UPDATE evaluaciones SET estado='lista'", "UPDATE config_periodo SET periodos_por_anio=12"]) await rechazarSQL(admin,sql,'23514');
 await rechazarSQL(admin,"UPDATE evaluaciones SET anio=2027",'23503');
 await admin.query("UPDATE detalle_objetivos SET resultado_alcanzado=-20");ok();
 await admin.query('CREATE DATABASE lote1_legacy');
 const legada=new Client({...config,database:'lote1_legacy'});await legada.connect();await legada.query(anterior);await prepararDatos(legada);
 await legada.query(migracion);await legada.query(migracion);ok();
 const consultaRestricciones = "SELECT conrelid::regclass::text AS tabla,conname,pg_get_constraintdef(oid) AS definicion FROM pg_constraint WHERE conname LIKE 'lote1_%' ORDER BY tabla,conname";
 assert.deepEqual((await admin.query(consultaRestricciones)).rows,(await legada.query(consultaRestricciones)).rows);ok();
 assert.equal((await legada.query("SELECT numeric_scale FROM information_schema.columns WHERE table_name='detalle_objetivos' AND column_name='puntaje_ponderado'")).rows[0].numeric_scale,4);ok();
 await admin.query('CREATE DATABASE lote1_invalid');
 const invalida=new Client({...config,database:'lote1_invalid'});await invalida.connect();await invalida.query(anterior);await prepararDatos(invalida);
 await invalida.query("UPDATE detalle_objetivos SET objetivo=' ', resultado_alcanzado='NaN', peso_objetivo=-1; UPDATE evaluaciones SET puntaje_final=6; UPDATE config_periodo SET periodos_por_anio=12;");
 try {await invalida.query(migracion);throw Error('Migración aceptó datos inválidos');}catch(e){assert.equal(e.code,'P0001');for(const regla of ['lote1_textos','lote1_resultado_alcanzado','lote1_peso','lote1_puntaje_final','lote1_cadencia'])assert.ok(e.message.includes(regla),regla);ok();}
 await invalida.query('ROLLBACK');assert.equal((await invalida.query("SELECT count(*)::int n FROM pg_constraint WHERE conname LIKE 'lote1_%'")).rows[0].n,0);ok();
 assert.equal((await invalida.query("SELECT numeric_scale FROM information_schema.columns WHERE table_name='detalle_objetivos' AND column_name='puntaje_ponderado'")).rows[0].numeric_scale,2);ok();
 // Servicios reales con conexión aislada y sin envíos SMTP.
 const usuario={cedula:'E1',correo:'eva@lote.test',rol:'evaluador'};
 const retenedor=new Client(config);await retenedor.connect();await retenedor.query("SET statement_timeout='5s'");
 await admin.query("UPDATE config_periodo SET estado='cerrado' WHERE id=1");
 await admin.query("UPDATE evaluaciones SET objetivos_confirmados_en=now(),objetivos_confirmados_por='prueba' WHERE id=1");
 for(const op of [()=>svc.guardarParcial(1,{observaciones:'bloqueado'},usuario),()=>svc.marcarLista(1,usuario)]){await assert.rejects(op(),e=>e.status===409);ok();}
 await periodos.reabrir(1,'Reabrir para completar','admin@lote.test');
 await svc.guardarParcial(1,{observaciones:'permitido'},usuario);
 // La definición va por su propio camino (2026-11-07): sin confirmar, y confirmada para los resultados.
 const desbloquear=()=>admin.query("UPDATE evaluaciones SET objetivos_confirmados_en=NULL,objetivos_confirmados_por=NULL WHERE id=1");
 const confirmar=()=>admin.query("UPDATE evaluaciones SET objetivos_confirmados_en=now(),objetivos_confirmados_por='prueba' WHERE id=1");
 const objetivo={objetivo:'Ventas',cumplimiento_minimo:10,cumplimiento_meta:20,cumplimiento_supera:30,sentido:'directa'};
 const definir=async(pesos)=>{await desbloquear();await svc.guardarObjetivos(1,{objetivos:pesos.map(peso_objetivo=>({...objetivo,peso_objetivo}))},usuario);await confirmar();};
 await definir([99.5]);await svc.guardarParcial(1,{objetivos:[{orden:1,resultado_alcanzado:30}]},usuario);
 await assert.rejects(svc.marcarLista(1,usuario),e=>e.status===422);ok();
 await definir([100]);await svc.guardarParcial(1,{objetivos:[{orden:1,resultado_alcanzado:19.999}]},usuario);
 let almacenado=(await admin.query('SELECT resultado_alcanzado,puntaje FROM detalle_objetivos WHERE evaluacion_id=1')).rows[0];assert.equal(almacenado.resultado_alcanzado,'20.00');assert.equal(almacenado.puntaje,'3.0');ok();
 await svc.guardarParcial(1,{observaciones:'reenvío estable'},usuario);assert.equal((await admin.query('SELECT puntaje FROM detalle_objetivos WHERE evaluacion_id=1')).rows[0].puntaje,'3.0');ok();
 await definir([33.33,33.33,33.34]);await svc.guardarParcial(1,{objetivos:[1,2,3].map(orden=>({orden,resultado_alcanzado:30}))},usuario);
 assert.deepEqual((await admin.query('SELECT puntaje_ponderado FROM detalle_objetivos WHERE evaluacion_id=1 ORDER BY orden')).rows.map(r=>r.puntaje_ponderado),['1.6665','1.6665','1.6670']);
 assert.equal((await svc.marcarLista(1,usuario)).puntaje_final,5);ok();
 await periodos.cerrar(1,'admin@lote.test',{confirmar:true});
 const sello=(await admin.query('SELECT cerrada_en,puntaje_al_cierre FROM evaluaciones WHERE id=1')).rows[0];
 const administrador={...usuario,rol:'administrador'};await svc.reabrir(1,'Corrección formal',administrador);await svc.guardarParcial(1,{observaciones:'corregida'},administrador);
 const corregida=(await admin.query('SELECT * FROM evaluaciones WHERE id=1')).rows[0];assert.equal(corregida.corregida_tras_cierre,true);assert.equal(+corregida.cerrada_en,+sello.cerrada_en);assert.equal(corregida.puntaje_al_cierre,sello.puntaje_al_cierre);ok();
 // Gana el cierre: el guardado espera y debe rechazar al confirmar el cierre.
 await admin.query("UPDATE evaluaciones SET cerrada_en=NULL,corregida_tras_cierre=false,correcciones=0,estado='en_progreso',plazo_edicion_hasta=NULL WHERE id=1; UPDATE config_periodo SET estado='activo' WHERE id=1");
 await retenedor.query('BEGIN');await retenedor.query('SELECT id FROM config_periodo WHERE id=1 FOR UPDATE');
 let terminada=false;const pendiente=svc.guardarParcial(1,{observaciones:'tarde'},usuario).then(()=>{throw Error('Escritura tardía aceptada');},e=>{assert.equal(e.status,409);}).finally(()=>{terminada=true;});
 await new Promise(r=>setTimeout(r,150));assert.equal(terminada,false);await retenedor.query("UPDATE config_periodo SET estado='cerrado' WHERE id=1");await retenedor.query('COMMIT');await pendiente;ok();
 await admin.query("UPDATE config_periodo SET estado='activo' WHERE id=1");await retenedor.query('BEGIN');await retenedor.query('SELECT id FROM config_periodo WHERE id=1 FOR UPDATE');
 const listaPendiente=svc.marcarLista(1,usuario).then(()=>{throw Error('Lista tardía aceptada');},e=>assert.equal(e.status,409));
 await new Promise(r=>setTimeout(r,150));await retenedor.query("UPDATE config_periodo SET estado='cerrado' WHERE id=1");await retenedor.query('COMMIT');await listaPendiente;ok();
 // Gana la escritura: SHARE impide cerrar antes de confirmar sus cambios.
 await admin.query("UPDATE config_periodo SET estado='activo' WHERE id=1");await retenedor.query('BEGIN');await retenedor.query('SELECT id FROM config_periodo WHERE id=1 FOR SHARE');await retenedor.query('SELECT id FROM evaluaciones WHERE id=1 FOR UPDATE');
 terminada=false;const cierre=periodos.cerrar(1,'admin@lote.test',{confirmar:true}).finally(()=>{terminada=true;});await new Promise(r=>setTimeout(r,150));assert.equal(terminada,false);await retenedor.query("UPDATE evaluaciones SET observaciones='antes del cierre' WHERE id=1");await retenedor.query('COMMIT');await cierre;ok();

 // R1: misma sonda de réplica EXCLUSIVE frente a marcar lista, con destinatario real.
 await admin.query("UPDATE config_periodo SET estado='activo' WHERE id=1; UPDATE evaluaciones SET estado='en_progreso',plazo_edicion_hasta=NULL WHERE id=1; INSERT INTO colaboradores(cedula,nombre_completo,correo,rol) VALUES ('E2','Segundo evaluador','eva2@lote.test','evaluador'),('A1','Administración','admin@lote.test','administrador'),('C2','Segunda persona','persona2@lote.test',NULL)");
 const esperarBloqueo=async fragmento=>{
  const limite=Date.now()+4000;
  while(Date.now()<limite){
   const r=await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE $1",['%'+fragmento+'%']);
   if(r.rowCount)return;
   await new Promise(resolver=>setTimeout(resolver,20));
  }
  throw Error('La sonda no llegó al bloqueo: '+fragmento);
 };
 await retenedor.query('BEGIN');await retenedor.query('SELECT id FROM public.config_periodo FOR SHARE');await retenedor.query('LOCK TABLE public.colaboradores IN EXCLUSIVE MODE');
 const listaConcurrente=svc.marcarLista(1,administrador);
 await esperarBloqueo('LOCK TABLE public.colaboradores IN ROW SHARE MODE');
 const reasignadas=await evaluacionesRepo.propagarReasignacion(retenedor,{cedula:'C1',cedulaNueva:'E2',correoNuevo:'eva2@lote.test',jefeNuevo:'Segundo evaluador',usuario:'admin@lote.test',motivo:'Sonda R1'});
 assert.equal(reasignadas.length,1);await retenedor.query('COMMIT');assert.equal((await listaConcurrente).estado,'lista');ok();
 assert.ok((await admin.query("SELECT 1 FROM notificaciones_outbox WHERE cedula_destinatario='A1'")).rowCount);ok();
 // Red de seguridad: lock_timeout real también se convierte en 409 reintentable.
 const transaccionOriginal=db.tx;
 db.tx=trabajo=>transaccionOriginal(async conexion=>{await conexion.query("SET LOCAL lock_timeout='100ms'");return trabajo(conexion);});
 await retenedor.query('BEGIN');await retenedor.query('SELECT id FROM config_periodo WHERE id=1 FOR UPDATE');
 await assert.rejects(svc.marcarLista(1,administrador),error=>error.status===409 && error.message.includes('intenta de nuevo'));ok();
 await retenedor.query('ROLLBACK');db.tx=transaccionOriginal;
 // R2: cierre aún sin confirmar; la propagación espera el período y luego ve cerrado.
 await admin.query(`INSERT INTO evaluaciones(id,periodo_id,anio,numero_periodo,cedula,nombre_colaborador,formato_codigo,correo_evaluador_original,cedula_evaluador_original,correo_evaluador_actual,cedula_evaluador_actual,usa_objetivos,usa_competencias,peso_objetivos,peso_competencias,estado,fecha_lista,puntaje_objetivos,puntaje_final)
 VALUES(2,1,2026,1,'C2','Segunda persona','LT','eva@lote.test','E1','eva@lote.test','E1',true,false,100,0,'en_progreso',now(),5,5);
 UPDATE evaluaciones SET estado='lista',objetivos_confirmados_en=now(),objetivos_confirmados_por='prueba' WHERE id=2`);
 await retenedor.query('BEGIN');await retenedor.query('SELECT id FROM config_periodo WHERE id=1 FOR UPDATE');await retenedor.query("UPDATE config_periodo SET estado='cerrado' WHERE id=1; UPDATE evaluaciones SET cerrada_en=now(),puntaje_al_cierre=puntaje_final WHERE id=2");
 const reasignador=new Client(config);await reasignador.connect();await reasignador.query('BEGIN');await reasignador.query("SET LOCAL statement_timeout='8s'");
 const propagacion=evaluacionesRepo.propagarReasignacion(reasignador,{cedula:'C2',cedulaNueva:'E2',correoNuevo:'eva2@lote.test',jefeNuevo:'Segundo evaluador',usuario:'admin@lote.test',motivo:'Sonda R2'});
 await esperarBloqueo("SELECT id FROM public.config_periodo WHERE estado='activo' FOR SHARE");
 await retenedor.query('COMMIT');assert.deepEqual(await propagacion,[]);await reasignador.query('COMMIT');await reasignador.end();ok();
 const historica=(await admin.query('SELECT cedula_evaluador_actual,cerrada_en FROM evaluaciones WHERE id=2')).rows[0];assert.equal(historica.cedula_evaluador_actual,'E1');assert.ok(historica.cerrada_en);ok();

 // P3b: formato y evaluador en una transacción frente a reactivar un período YA activo.
 await admin.query(`INSERT INTO config_empresa(nombre_empresa,nombre_sistema,color_primario,dominios_correo,dias_activacion_periodo) VALUES('LOTE 1','Pruebas','#123456',ARRAY['lote.test'],366);
 INSERT INTO config_periodo(id,anio,numero_periodo,frecuencia,periodos_por_anio,fecha_inicio,fecha_fin,estado,fase) VALUES(9,2026,4,'trimestral',4,'2026-10-01','2026-12-31','activo','evaluacion');
 INSERT INTO colaboradores(cedula,nombre_completo,correo,rol) VALUES('C3','Persona nueva','nueva@lote.test','lectura');
 UPDATE colaboradores SET rol='evaluador' WHERE cedula='E1';
 INSERT INTO formato_periodo_secciones(formato_id,numero_periodo,seccion,aplica,peso,modificado_por) SELECT id,4,'objetivos',true,100,'prueba' FROM formatos WHERE codigo='LT';
 SELECT setval(pg_get_serial_sequence('public.evaluaciones','id'),(SELECT max(id) FROM evaluaciones));`);
 await retenedor.query('BEGIN');
 await asignaciones.aplicarFormato(retenedor,{cedula:'C3',formatoCodigo:'LT',usuario:'admin@lote.test'});
 const reactivacion=periodos.activar(9,'admin@lote.test');
 await esperarBloqueo('FROM config_periodo WHERE id = $1 FOR UPDATE');
 const asignada=await asignaciones.aplicarEvaluador(retenedor,{cedula:'C3',correoEvaluadorNuevo:'eva@lote.test',usuario:'admin@lote.test',motivo:'P3b'});
 await retenedor.query('COMMIT');const activada=await reactivacion;
 assert.equal(asignada.correo_evaluador,'eva@lote.test');assert.ok(activada.generadas>=1);ok();
 assert.equal((await admin.query("SELECT count(*)::int n FROM evaluaciones WHERE periodo_id=9 AND cedula='C3'")).rows[0].n,1);ok();

 // El mismo orden también a través de usuarios.actualizar, pausado tras aplicarFormato.
 await admin.query("INSERT INTO colaboradores(cedula,nombre_completo,correo,rol) VALUES('C4','Alta de Usuarios','usuarios@lote.test','lectura')");
 const formatoOriginal=asignaciones.aplicarFormato;
 let avisarFormato,continuarFormato;
 const formatoAplicado=new Promise(resolver=>{avisarFormato=resolver;});
 const continuarUsuarios=new Promise(resolver=>{continuarFormato=resolver;});
 asignaciones.aplicarFormato=async (conexion,datos)=>{const resultado=await formatoOriginal(conexion,datos);avisarFormato();await continuarUsuarios;return resultado;};
 const actualizacion=usuarios.actualizar(usuarios.POLITICAS.usuarios,'C4',{formato_codigo:'LT',correo_evaluador:'eva@lote.test'},{rol:'administrador',cedula:'A1',correo:'admin@lote.test'});
 await formatoAplicado;
 const activacionUsuarios=periodos.activar(9,'admin@lote.test');
 await esperarBloqueo('FROM config_periodo WHERE id = $1 FOR UPDATE');continuarFormato();
 const [cuentaActualizada,periodoActualizado]=await Promise.all([actualizacion,activacionUsuarios]);
 asignaciones.aplicarFormato=formatoOriginal;
 assert.equal(cuentaActualizada.correo_evaluador,'eva@lote.test');assert.ok(periodoActualizado.generadas>=1);ok();
 assert.equal((await admin.query("SELECT count(*)::int n FROM evaluaciones WHERE periodo_id=9 AND cedula='C4'")).rows[0].n,1);ok();
 await retenedor.end();await db.pool.end();await legada.end();await invalida.end();await admin.end();
 console.log(`PostgreSQL LOTE 1: ${comprobaciones} comprobaciones aprobadas (127.0.0.1:55439)`);
})().catch(e=>{console.error(e);process.exit(1);});
