import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs';
const {Client}=createRequire(import.meta.url)('pg');
const url='postgresql://postgres:ia_test_only@127.0.0.1:55443/';
const admin=new Client({connectionString:url+'tipti_ia_reco_test'});
const nombre='tipti_ia_reco_migracion_test';
const old=new Client({connectionString:url+nombre});
let creada=false;
const migration=fs.readFileSync(new URL('../../../db/migraciones/2026-11-09-ia-recomendaciones.sql',import.meta.url),'utf8');
const ddl=`SELECT c.relname,a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod) AS tipo,a.attnotnull
 FROM pg_class c JOIN pg_namespace ns ON ns.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
 WHERE ns.nspname='public' AND a.attnum>0 AND NOT a.attisdropped AND c.relkind='r'
 ORDER BY c.relname,a.attnum`;
try{
 await admin.connect();assert.equal((await admin.query('SELECT current_database() AS db')).rows[0].db,'tipti_ia_reco_test');
 assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1',[nombre])).rowCount,0,'no sobrescribir bases existentes');
 await admin.query('CREATE DATABASE '+nombre);creada=true;await old.connect();
 // Esquema ANTERIOR a la IA, fijado por commit (510835e: main con el historial
 // importado, antes del merge de la IA). Con HEAD, tras el commit de la rama,
 // el «anterior» ya traía el bloque IA y la prueba no probaba nada.
 const schema=execFileSync('git',['show',(process.env.IA_SCHEMA_ANTERIOR||'510835e')+':db/schema.sql'],{encoding:'utf8'});
 await old.query(schema);
 // CH-02 (revisión 2026-11-09): base anterior CON datos. El respaldo marca una
 // sola vigente por persona (su horizonte más reciente) y una segunda pasada no
 // resucita vigencias que una corrida posterior ya retiró.
 await old.query(`INSERT INTO colaboradores(cedula,nombre_completo,correo) VALUES ('0999999991','Persona de prueba','p1@prueba.test');
   INSERT INTO clasificaciones_tendencia(cedula,hasta_periodo,etiqueta_modelo,features,atencion) VALUES
   ('0999999991','2025-Q4','estable','{}','sin_alerta'),('0999999991','2026-Q2','declive','{}','monitoreo'),
   ('0999999991','2026-Q1','estable','{}','sin_alerta')`);
 await old.query(migration);
 assert.deepEqual((await old.query('SELECT hasta_periodo FROM clasificaciones_tendencia WHERE vigente')).rows,[{hasta_periodo:'2026-Q2'}]);
 await old.query('UPDATE clasificaciones_tendencia SET vigente=FALSE');
 await old.query(migration);
 assert.equal((await old.query('SELECT count(*)::int AS n FROM clasificaciones_tendencia WHERE vigente')).rows[0].n,0);
 await old.query('DELETE FROM clasificaciones_tendencia; DELETE FROM colaboradores');
 const antes=(await old.query(ddl)).rows;
 await old.query(migration);
 assert.deepEqual((await old.query(ddl)).rows,antes);
 assert.deepEqual(antes,(await admin.query(ddl)).rows);
 for(const consulta of [
  `SELECT relname,polname,polcmd FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid ORDER BY relname,polname`,
  `SELECT c.relname,con.conname,pg_get_constraintdef(con.oid) FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid
   JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname,con.conname`,
  `SELECT table_name,grantee,privilege_type,column_name FROM information_schema.column_privileges WHERE table_schema='public' ORDER BY 1,2,3,4`,
  `SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY 1,2`
 ]) assert.deepEqual((await old.query(consulta)).rows,(await admin.query(consulta)).rows);
 console.log('Migración sobre esquema anterior dos veces: columnas, constraints, índices y permisos equivalentes al schema nuevo.');
}finally{
 await old.end().catch(()=>{});
 if(admin._connected) {if(creada) await admin.query('DROP DATABASE '+nombre);await admin.end();}
}
