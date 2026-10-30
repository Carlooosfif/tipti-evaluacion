// Carga íntegra del demo en una base nueva, solo en el PostgreSQL desechable del lote.
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const { etiquetaDebil } = require('../../scripts/seed-demo');
const raiz = path.resolve(__dirname, '../../..');
const demo = JSON.parse(fs.readFileSync(path.join(raiz,'db/seed/demo.json'),'utf8'));
const esquema = fs.readFileSync(path.join(raiz,'db/schema.sql'),'utf8');
const config = {host:'127.0.0.1',port:55439,user:'postgres',password:'lote1_desechable',database:'lote1_test'};
async function insertar(conexion, tabla, datos) {
 const campos=Object.keys(datos);
 if(![tabla,...campos].every(c=>/^[a-z_]+$/.test(c)))throw Error('Identificador inesperado');
 const {rows}=await conexion.query(`INSERT INTO public.${tabla} (${campos.join(',')}) VALUES (${campos.map((_,i)=>'$'+(i+1)).join(',')}) RETURNING *`,campos.map(c=>datos[c]));
 return rows[0];
}
(async()=>{
 const admin=new Client(config);await admin.connect();await admin.query('CREATE DATABASE lote1_demo');await admin.end();
 const conexion=new Client({...config,database:'lote1_demo'});await conexion.connect();
 try {
  await conexion.query(esquema);await conexion.query('BEGIN');
  await insertar(conexion,'config_empresa',{...demo.empresa,actualizado_por:'seed'});
  for(const cuenta of demo.cuentas)await insertar(conexion,'colaboradores',{...cuenta,activo_app:true,origen:'manual'});
  for(const formato of demo.formatos){
   const creado=await insertar(conexion,'formatos',{codigo:formato.codigo,nombre:formato.nombre,niveles:formato.niveles});
   for(const escala of demo.escala)await insertar(conexion,'escalas_cumplimiento',{formato_id:creado.id,...escala});
   for(const fila of formato.matriz)await insertar(conexion,'formato_periodo_secciones',{formato_id:creado.id,...fila,modificado_por:'seed'});
   for(const [indice,competencia] of formato.competencias.entries()){
    const comp=await insertar(conexion,'catalogo_competencias',{formato_id:creado.id,orden:indice+1,competencia:competencia.competencia});
    for(const [item,descripcion] of competencia.items.entries())await insertar(conexion,'catalogo_competencia_items',{competencia_id:comp.id,orden:item+1,descripcion});
   }
  }
  for(const intervencion of demo.intervenciones){
   const creada=await insertar(conexion,'catalogo_intervenciones',{codigo:intervencion.codigo,nombre:intervencion.nombre,tipo:intervencion.tipo});
   for(const comp of intervencion.competencias)await conexion.query('INSERT INTO intervencion_competencias VALUES($1,$2)',[creada.id,comp]);
  }
  for(const colaborador of demo.colaboradores)await insertar(conexion,'colaboradores',{...colaborador,activo_app:true,origen:'csv'});
  for(const periodo of demo.periodos){
   const {etiqueta,evaluaciones,...camposPeriodo}=periodo;
   const creado=await insertar(conexion,'config_periodo',{...camposPeriodo,estado:'cerrado'});
   for(const evaluacion of evaluaciones){
    const {objetivos,competencias,jefe,correo_evaluador,cedula_evaluador,...campos}=evaluacion;
    const creada=await insertar(conexion,'evaluaciones',{...campos,periodo_id:creado.id,anio:periodo.anio,numero_periodo:periodo.numero_periodo,
     jefe_original:jefe,jefe_actual:jefe,correo_evaluador_original:correo_evaluador,correo_evaluador_actual:correo_evaluador,
     cedula_evaluador_original:cedula_evaluador,cedula_evaluador_actual:cedula_evaluador,
     fecha_ultima_edicion:evaluacion.fecha_lista,editada_por:correo_evaluador,marcada_lista_por:correo_evaluador});
    for(const objetivo of objetivos)await insertar(conexion,'detalle_objetivos',{evaluacion_id:creada.id,...objetivo});
    for(const competencia of competencias)await insertar(conexion,'detalle_competencias',{evaluacion_id:creada.id,...competencia});
   }
  }
  await conexion.query('COMMIT');
  // Evaluar otra vez los CHECK del lote sobre las filas ya persistidas.
  const {rows:restricciones}=await conexion.query("SELECT conrelid::regclass::text AS tabla,conname,pg_get_expr(conbin,conrelid) AS expresion FROM pg_constraint WHERE contype='c' AND conname LIKE 'lote1_%'");
  let violaciones=0;
  for(const restriccion of restricciones){
   const r=await conexion.query(`SELECT count(*)::int AS total FROM ${restriccion.tabla} WHERE NOT (${restriccion.expresion})`);
   violaciones+=r.rows[0].total;
  }
  assert.equal(violaciones,0);
  const trayectorias=[];
  for(const prevista of demo.trayectorias){
   const {rows}=await conexion.query('SELECT e.puntaje_final FROM evaluaciones e JOIN config_periodo p ON p.id=e.periodo_id WHERE e.cedula=$1 ORDER BY p.anio,p.numero_periodo',[prevista.cedula]);
   const etiqueta=etiquetaDebil(rows.map(f=>Number(f.puntaje_final)));
   assert.equal(etiqueta,prevista.prevista);assert.equal(etiqueta,prevista.etiqueta_debil);
   trayectorias.push({correo:prevista.correo,etiqueta});
  }
  const cantidades=(await conexion.query('SELECT (SELECT count(*)::int FROM evaluaciones) evaluaciones,(SELECT count(*)::int FROM detalle_objetivos) objetivos,(SELECT count(*)::int FROM detalle_competencias) competencias')).rows[0];
  assert.equal(cantidades.evaluaciones,35);assert.equal(trayectorias.length,7);
  console.log(JSON.stringify({base:'lote1_demo',puerto:55439,checks:restricciones.length,violaciones,...cantidades,trayectorias},null,2));
 } finally {await conexion.end();}
})().catch(error=>{console.error(error);process.exitCode=1;});
