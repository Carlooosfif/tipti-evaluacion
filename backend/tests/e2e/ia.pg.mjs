// Ejecutar después de levantar docker-compose.ia-test.yml y cargar fixtures UNA vez.
// No acepta destinos externos ni escribe sobre otra base.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {Pool}=require('pg');
const base='http://127.0.0.1:55444/api';
const pg=new Pool({connectionString:'postgresql://postgres:ia_test_only@127.0.0.1:55443/tipti_ia_reco_test'});
let checks=0;
function ok(value,msg){assert.ok(value,msg);checks++;console.log('OK',msg);}
async function api(ruta,{token,body,csv}={}){
  const r=await fetch(base+ruta,{method:body || csv?'POST':'GET',
    headers:{'Content-Type':csv?'text/csv':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},
    body:csv || (body?JSON.stringify(body):undefined),signal:AbortSignal.timeout(110000)});
  const texto=await r.text();let data;try{data=JSON.parse(texto);}catch{data=texto;}
  return {status:r.status,data};
}
try{
  ok((await pg.query('SELECT current_database() AS db')).rows[0].db==='tipti_ia_reco_test','DSN exclusivo');
  const admin=(await api('/auth/dev-login',{body:{correo:'admin@tipti-evaluacion.com'}})).data.token;
  const sistemas=(await api('/auth/dev-login',{body:{correo:'carlos.ochoa@tipti-evaluacion.com'}})).data.token;
  const diag=await api('/health/detalle',{token:sistemas});
  ok(JSON.stringify(diag.data).includes('tipti_ia_reco_test'),'API en base exclusiva');
  const migration=fs.readFileSync(new URL('../../../db/migraciones/2026-11-09-ia-recomendaciones.sql',import.meta.url),'utf8');
  await pg.query(migration);await pg.query(migration);
  ok((await pg.query('SELECT count(*)::int AS n FROM ia_configuracion')).rows[0].n===1,'migración doble sobre schema nuevo idempotente');
  const csv=Buffer.concat([Buffer.from([239,187,191]),Buffer.from(fs.readFileSync(new URL('../../src/assets/demo-catalogo-cursos.csv',import.meta.url),'utf8').replace(/^\uFEFF/,''))]);
  const preview=await api('/analitica/catalogo/vista-previa',{token:admin,csv});
  ok(preview.status===200 && preview.data.resumen.alta===24,'vista previa 24 altas');
  ok((await pg.query('SELECT count(*)::int AS n FROM ia_catalogo_versiones')).rows[0].n===0,'vista previa no escribe');
  const imp=await api('/analitica/catalogo/confirmar?huella='+preview.data.huella,{token:admin,csv});
  ok(imp.status===200,'confirmación y embeddings locales: '+JSON.stringify(imp));
  const publicado=await pg.query('SELECT semantica FROM catalogo_intervenciones WHERE clave_csv IS NOT NULL');
  ok(publicado.rows.length===24 && publicado.rows.every(r=>r.semantica.vector.length===384),'24 vectores persistidos, 384 dimensiones');
  ok((await api('/analitica/catalogo/confirmar?huella='+preview.data.huella,{token:admin,csv})).status===409,'confirmación obsoleta rechazada');
  const sinCambios=await api('/analitica/catalogo/vista-previa',{token:admin,csv});
  ok(sinCambios.data.resumen.sin_cambios===24,'merge identifica filas sin cambios');
  const analisis=await api('/analitica/clasificar',{token:admin,body:{}});
  ok(analisis.status===200 && analisis.data.clasificados===7,'análisis siete empleados: '+JSON.stringify(analisis.data));
  const recos=(await pg.query('SELECT * FROM ia_recomendaciones ORDER BY id')).rows;
  ok(recos.length>0,'hay cursos semánticamente pertinentes');
  const r=recos[0];
  const plan=await api('/analitica/pdi/'+r.cedula,{token:admin});
  ok(plan.data.recomendaciones.every(x=>x.proveedor==='plantilla') && !plan.data.plan.length,'explicaciones persistidas sin plan automático');
  ok((await api('/analitica/pdi/'+r.cedula+'?k=-1',{token:admin})).status===400,'A07 API rechaza k negativo');
  const decision={decision:'aprobado',motivo:'Curso revisado y aprobado por su utilidad para las brechas observadas.',revision:0};
  ok((await api(`/analitica/recomendaciones/${r.id}/decision`,{token:admin,body:{...decision,motivo:'corto'}})).status===400,'motivo corto rechazado');
  const aprobado=await api(`/analitica/recomendaciones/${r.id}/decision`,{token:admin,body:decision});
  ok(aprobado.status===200,'aprobar curso');
  ok((await api('/analitica/pdi/'+r.cedula,{token:admin})).data.plan.length===1,'aprobado forma plan con fecha/motivo');
  const nuevo=await api('/analitica/clasificar',{token:admin,body:{}});
  ok(nuevo.status===200 && (await api('/analitica/pdi/'+r.cedula,{token:admin})).data.plan.length===1,'otro análisis conserva el plan aprobado');
  await api(`/analitica/recomendaciones/${r.id}/decision`,{token:admin,body:decision});
  ok((await pg.query('SELECT count(*)::int AS n FROM ia_decisiones')).rows[0].n===1,'doble clic no duplica decisión');
  const descartar=await api(`/analitica/recomendaciones/${r.id}/decision`,{token:admin,body:{...decision,decision:'descartado',revision:aprobado.data.revision}});
  ok(descartar.status===200 && (await api('/analitica/pdi/'+r.cedula,{token:admin})).data.plan.length===0,'rectificar conserva evento y actualiza plan');
  const detalle=(await api('/analitica/tendencias/'+r.cedula,{token:admin})).data;
  const correccion={id:detalle.id,generado_en:new Date(detalle.generado_en).toISOString(),etiqueta_anterior:detalle.etiqueta_corregida,
    etiqueta:detalle.etiqueta_modelo==='declive'?'estable':'declive',motivo:'Revisión humana motivada de los datos recientes de desempeño.'};
  const corregida=await api('/analitica/correccion',{token:admin,body:correccion});
  ok(corregida.status===200,'corrección HITL guardada: '+JSON.stringify(corregida));
  const despues=(await api('/analitica/tendencias/'+r.cedula,{token:admin})).data;
  ok(despues.etiqueta_corregida===correccion.etiqueta && despues.motivo_correccion===correccion.motivo,'corrección con motivo persistida');
  const {atencion}=require('../../src/utils/atencion.util');
  ok(despues.atencion===atencion(correccion.etiqueta,despues.features).atencion,'A05 atención desde etiqueta vigente');
  ok((await api('/analitica/correccion',{token:admin,body:{...correccion,etiqueta:detalle.etiqueta_modelo}})).status===409,'conflicto de corrección concurrente');
  for(const tabla of ['ia_decisiones','ia_correcciones','ia_recomendaciones','ia_analisis']){
    try{await pg.query(`UPDATE ${tabla} SET id=id`);assert.fail('Se permitió UPDATE');}catch(e){ok(e.message.includes('inmutable'),'append-only '+tabla);}
  }
  const ro=new Pool({connectionString:'postgresql://analytics_ro:analytics_ro_dev@127.0.0.1:55443/tipti_ia_reco_test'});
  try{
    for(const sql of ["INSERT INTO ia_decisiones(recomendacion_id,decision,motivo,usuario) VALUES (1,'aprobado','Motivo de más de veinte caracteres','intruso')",
      "UPDATE evaluaciones SET puntaje_final=1", "UPDATE clasificaciones_tendencia SET etiqueta_corregida='estable'",
      // Revisión 2026-11-09: el INSERT por tabla dejaba fabricar una corrección humana.
      `INSERT INTO clasificaciones_tendencia(cedula,hasta_periodo,etiqueta_modelo,features,atencion,etiqueta_corregida,corregido_por,motivo_correccion)
         SELECT cedula,'1999-Q1','estable','{}','sin_alerta','declive','intruso','Motivo fabricado por la analitica' FROM colaboradores LIMIT 1`,
      "UPDATE clasificaciones_tendencia SET motivo_correccion='Motivo fabricado por la analitica'",
      "INSERT INTO ia_plan(cedula,curso_id,decision_id) SELECT cedula,curso_id,1 FROM ia_recomendaciones LIMIT 1"]){
      await assert.rejects(()=>ro.query(sql),e=>e.code==='42501');checks++;
    }
  }finally{await ro.end();}
  // El plan solo admite aprobaciones vigentes, también escribiendo SQL directo.
  const descartada=(await pg.query("SELECT d.id,r.cedula,r.curso_id FROM ia_decisiones d JOIN ia_recomendaciones r ON r.id=d.recomendacion_id WHERE d.decision='descartado' ORDER BY d.id DESC LIMIT 1")).rows[0];
  await assert.rejects(()=>pg.query('INSERT INTO ia_plan(cedula,curso_id,decision_id) VALUES ($1,$2,$3)',[descartada.cedula,descartada.curso_id,descartada.id]),
    e=>e.code==='23514');checks++;console.log('OK plan rechaza una decisión descartada');
  const otraPersona=(await pg.query('SELECT cedula FROM colaboradores WHERE cedula<>$1 LIMIT 1',[r.cedula])).rows[0].cedula;
  const aprob=(await pg.query("SELECT d.id,r.curso_id FROM ia_decisiones d JOIN ia_recomendaciones r ON r.id=d.recomendacion_id WHERE d.decision='aprobado' LIMIT 1")).rows[0];
  await assert.rejects(()=>pg.query('INSERT INTO ia_plan(cedula,curso_id,decision_id) VALUES ($1,$2,$3)',[otraPersona,aprob.curso_id,aprob.id]),
    e=>e.code==='23514');checks++;console.log('OK plan rechaza la aprobación de otra persona');
  {
    const c=await pg.connect();
    try{
      await c.query('BEGIN');
      const reco=(await c.query('SELECT id,cedula,curso_id FROM ia_recomendaciones WHERE id<>$1 ORDER BY id LIMIT 1',[r.id])).rows[0];
      const d1=(await c.query(`INSERT INTO ia_decisiones(recomendacion_id,decision,motivo,usuario) VALUES ($1,'aprobado','Aprobación directa para la prueba de coherencia','prueba') RETURNING id`,[reco.id])).rows[0].id;
      await c.query('INSERT INTO ia_plan(cedula,curso_id,decision_id) VALUES ($1,$2,$3)',[reco.cedula,reco.curso_id,d1]);
      await c.query(`INSERT INTO ia_decisiones(recomendacion_id,decision,motivo,usuario) VALUES ($1,'descartado','Descarte directo sin retirar la entrada del plan','prueba')`,[reco.id]);
      await assert.rejects(()=>c.query('COMMIT'),e=>e.code==='23514');checks++;console.log('OK descartar sin retirar del plan se rechaza al COMMIT');
    }finally{await c.query('ROLLBACK').catch(()=>{});c.release();}
  }
  // A04: una fila histórica no duplica a la persona ni cambia la ficha vigente.
  await pg.query(`INSERT INTO clasificaciones_tendencia(cedula,modelo_version_id,hasta_periodo,etiqueta_modelo,features,atencion,generado_en)
    SELECT cedula,modelo_version_id,'2024-Q1',etiqueta_modelo,features,atencion,now()+interval '1 hour' FROM clasificaciones_tendencia WHERE id=$1`,[detalle.id]);
  const lista=(await api('/analitica/tendencias',{token:admin})).data;
  ok(lista.length===7 && new Set(lista.map(x=>x.cedula)).size===7,'A04 listado/KPI una persona una fila');
  ok((await api('/analitica/tendencias/'+r.cedula,{token:admin})).data.hasta_periodo===detalle.hasta_periodo,'A04 ficha y listado coinciden aunque un horizonte antiguo se genere después');
  const historica=(await pg.query(`SELECT id,generado_en FROM clasificaciones_tendencia WHERE cedula=$1 AND hasta_periodo='2024-Q1'`,[r.cedula])).rows[0];
  const sobreHistorica=await api('/analitica/correccion',{token:admin,body:{id:historica.id,generado_en:historica.generado_en.toISOString(),
    etiqueta:'volatil',motivo:'Intento de corregir una clasificación que ya no está vigente.'}});
  ok(sobreHistorica.status===409,'CH-02 no se corrige una clasificación no vigente');
  // Fallo de auditoría: rollback completo de decisión.
  await pg.query(`CREATE FUNCTION public.ia_test_fallar_bitacora() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.accion='decidir_curso' THEN RAISE EXCEPTION 'fallo inyectado'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER ia_test_fallo BEFORE INSERT ON bitacora FOR EACH ROW EXECUTE FUNCTION public.ia_test_fallar_bitacora()`);
  const n=(await pg.query('SELECT count(*)::int AS n FROM ia_decisiones')).rows[0].n;
  const fallo=await api(`/analitica/recomendaciones/${r.id}/decision`,{token:admin,body:{...decision,revision:descartar.data.revision}});
  ok(fallo.status===500 && (await pg.query('SELECT count(*)::int AS n FROM ia_decisiones')).rows[0].n===n,'bitácora fallida revierte decisión y plan');
  await pg.query('DROP TRIGGER ia_test_fallo ON bitacora; DROP FUNCTION public.ia_test_fallar_bitacora()');
  const otra=await api('/analitica/clasificar',{token:admin,body:{}});
  ok(otra.status===200,'reclasificación tras corrección');
  const tras=(await api('/analitica/tendencias/'+r.cedula,{token:admin})).data;
  ok(tras.etiqueta_corregida===correccion.etiqueta && tras.atencion===despues.atencion,'A05 reclasificar conserva criterio humano y atención');
  // Revisión 2026-11-09: reclasificar renueva la revisión; una ficha abierta antes da 409.
  const vieja=await api('/analitica/correccion',{token:admin,body:{id:despues.id,generado_en:new Date(despues.generado_en).toISOString(),
    etiqueta_anterior:despues.etiqueta_corregida,etiqueta:'volatil',motivo:'Corrección enviada desde una ficha abierta antes de reclasificar.'}});
  ok(tras.id===despues.id && vieja.status===409,'corrección con revisión anterior a la reclasificación rechazada');
  const catalogo=(await api('/analitica/catalogo',{token:admin})).data;
  ok(catalogo.length>=24 && catalogo.every(c=>!c.semantica || (c.semantica.vector===undefined && c.semantica.competencias)),'listado del catálogo sin vectores');
  console.log(`IA PostgreSQL: ${checks} comprobaciones OK`);
}finally{await pg.end();}
