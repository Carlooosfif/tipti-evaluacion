const express = require('express');
const fs = require('fs');
const path = require('path');
const svc = require('../services/catalogoCursos.service');
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const { llamar } = require('./analitica.controller');
function archivo(req) {
  if (!Buffer.isBuffer(req.body)) throw new AppError(400,'Envía un archivo CSV');
  return req.body;
}
function enviar(res,nombre,texto) {
  res.set('Content-Type','text/csv; charset=utf-8');
  res.set('Content-Disposition',`attachment; filename="${nombre}"`);
  res.send(texto);
}
module.exports = {
  cuerpo: [express.raw({type:['text/csv','application/octet-stream'],limit:'1mb'}),
    (e,_req,_res,next)=>next(e?.type==='entity.too.large'?new AppError(413,'El CSV supera 1 MB'):e)],
  plantilla: (_req,res)=>enviar(res,'plantilla-cursos.csv','\uFEFF'+svc.COLUMNAS+'\r\n'),
  demo: (_req,res)=> {
    const texto=fs.readFileSync(path.join(__dirname,'../assets/demo-catalogo-cursos.csv'),'utf8').replace(/^\uFEFF/,'');
    enviar(res,'demo-catalogo-cursos.csv','\uFEFF'+texto);
  },
  listar: async (_req,res,next)=> {
    // Sin el vector de 384 dimensiones: la pantalla solo muestra modelo y similitudes.
    try { res.json((await db.query(`SELECT id,codigo,nombre,proveedor,enlace,duracion_horas,idioma,
      semantica - 'vector' AS semantica,catalogo_version,activo FROM catalogo_intervenciones ORDER BY nombre`)).rows); }
    catch(e) { next(e); }
  },
  previa: async (req,res,next)=> {try {res.json(await svc.previa(archivo(req)));}catch(e){next(e);}},
  confirmar: async(req,res,next)=> {
    try {res.json(await svc.confirmar(archivo(req),req.query.huella,req.user.correo,
      cursos=>llamar('POST','/catalogo/embeddings',{cursos})));} catch(e){next(e);}
  },
};
