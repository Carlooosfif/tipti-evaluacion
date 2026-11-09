const crypto = require('crypto');
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const { leerCsv } = require('../utils/csv.util');
const COLUMNAS = 'titulo;proveedor;enlace;descripcion;duracion_horas;idioma';
const normalizar = s => s.trim().normalize('NFKC').toLocaleLowerCase('es');
const hash = x => crypto.createHash('sha256').update(x).digest('hex');
function leer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer[0]!==239 || buffer[1]!==187 || buffer[2]!==191) {
    throw new AppError(400, 'El CSV debe ser UTF-8 con BOM y separador ;');
  }
  const csv = leerCsv(buffer);
  if (csv.separador !== ';' || csv.cabecera.join(';') !== COLUMNAS) throw new AppError(400, `Cabecera requerida: ${COLUMNAS}`);
  const claves = new Set();
  return csv.filas.map(f => {
    const errores = [];
    const [titulo='',proveedor='',enlace='',descripcion='',duracion='',idioma=''] = f.campos.map(x=>x.trim());
    if (f.campos.length !== 6) errores.push('Se requieren seis columnas');
    if (!titulo || titulo.length>160) errores.push('Título requerido (máximo 160)');
    if (!proveedor || proveedor.length>160) errores.push('Proveedor requerido (máximo 160)');
    if (!descripcion || descripcion.length>10000) errores.push('Descripción requerida (máximo 10000)');
    try { const u=new URL(enlace); if (!['https:','http:'].includes(u.protocol) || u.username || u.password || enlace.length>2048) throw Error(); }
    catch { errores.push('Enlace http/https válido sin credenciales requerido'); }
    if (!/^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/.test(idioma)) errores.push('Idioma inválido (ejemplo es)');
    // El catálogo real entregado por RRHH admite duración desconocida.
    const duracion_horas = duracion === '' ? null : Number(duracion);
    if (duracion_horas !== null && (!/^\d+(?:\.\d+)?$/.test(duracion) || !Number.isFinite(duracion_horas) || duracion_horas<=0 || duracion_horas>10000)) errores.push('Duración inválida');
    const clave_csv = normalizar(titulo)+'\n'+normalizar(proveedor);
    if (claves.has(clave_csv)) errores.push('Título y proveedor duplicados en archivo');
    claves.add(clave_csv);
    return {fila:f.numero, errores, curso:{titulo,proveedor,enlace,descripcion,duracion_horas,idioma,clave_csv}};
  });
}
async function calcular(c, buffer) {
  const entrada = leer(buffer);
  const existentes = (await c.query(`SELECT id,nombre,proveedor,enlace,descripcion,duracion_horas,idioma,clave_csv
    FROM catalogo_intervenciones WHERE clave_csv IS NOT NULL ORDER BY id`)).rows;
  const version = (await c.query('SELECT max(id) AS id FROM ia_catalogo_versiones')).rows[0].id;
  const filas = entrada.map(f => {
    const previo=existentes.find(x=>x.clave_csv===f.curso.clave_csv);
    const valores=previo && {titulo:previo.nombre,proveedor:previo.proveedor,enlace:previo.enlace,
      descripcion:previo.descripcion,duracion_horas:previo.duracion_horas===null?null:Number(previo.duracion_horas),idioma:previo.idioma,clave_csv:previo.clave_csv};
    return {...f,id:previo?.id,accion:f.errores.length?'error':!previo?'alta':JSON.stringify(valores)===JSON.stringify(f.curso)?'sin_cambios':'cambio'};
  });
  return {filas,version,huella:hash(JSON.stringify({sha:hash(buffer),version,filas})),
    resumen:Object.fromEntries(['alta','cambio','sin_cambios','error'].map(k=>[k,filas.filter(f=>f.accion===k).length]))};
}
async function previa(buffer) { return db.tx(async c=> {
  await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
  return calcular(c,buffer);
}); }
async function confirmar(buffer,huella,usuario,embeddings) {
  if (!/^[a-f0-9]{64}$/.test(huella || '')) throw new AppError(400,'Haz la vista previa antes de confirmar');
  const preview = await previa(buffer);
  if (preview.huella!==huella) throw new AppError(409,'El catálogo cambió: repite la vista previa');
  if (preview.resumen.error) throw new AppError(400,'Corrige las filas con errores');
  if (!preview.filas.length) throw new AppError(400,'El catálogo está vacío');
  // CPU/red fuera del bloqueo. Se recalcula y verifica otra vez antes de escribir.
  const semanticas = await embeddings(preview.filas.map(f=>f.curso));
  if (!Array.isArray(semanticas) || semanticas.length!==preview.filas.length) throw new AppError(503,'Embeddings incompletos; no se publicó el catálogo');
  return db.tx(async c=> {
    await c.query("SET LOCAL lock_timeout='5s'");
    await c.query('LOCK TABLE catalogo_intervenciones IN SHARE ROW EXCLUSIVE MODE');
    const actual=await calcular(c,buffer);
    if(actual.huella!==huella) throw new AppError(409,'El catálogo cambió: repite la vista previa');
    const version=(await c.query('INSERT INTO ia_catalogo_versiones(usuario) VALUES ($1) RETURNING id',[usuario])).rows[0].id;
    for(let i=0;i<actual.filas.length;i++) {
      const f=actual.filas[i],s=f.curso;
      await c.query(`INSERT INTO catalogo_intervenciones(codigo,nombre,tipo,descripcion,proveedor,enlace,duracion_horas,idioma,clave_csv,semantica,catalogo_version)
        VALUES ($1,$2,'curso',$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT(clave_csv) WHERE clave_csv IS NOT NULL DO UPDATE SET nombre=EXCLUDED.nombre,
        descripcion=EXCLUDED.descripcion,proveedor=EXCLUDED.proveedor,enlace=EXCLUDED.enlace,
        duracion_horas=EXCLUDED.duracion_horas,idioma=EXCLUDED.idioma,semantica=EXCLUDED.semantica,catalogo_version=EXCLUDED.catalogo_version`,
      ['C'+hash(s.clave_csv).slice(0,14),s.titulo,s.descripcion,s.proveedor,s.enlace,s.duracion_horas,s.idioma,s.clave_csv,JSON.stringify(semanticas[i]),version]);
    }
    await c.query(`INSERT INTO bitacora(usuario,accion,detalle) VALUES ($1,'cargar_catalogo_cursos',$2)`,
      [usuario,JSON.stringify({version,resumen:actual.resumen,sha256:hash(buffer),filas:actual.filas})]);
    return {version,resumen:actual.resumen};
  });
}
module.exports={leer,previa,confirmar,COLUMNAS};
