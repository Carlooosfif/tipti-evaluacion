jest.mock('../src/config/db');
const express=require('express');
const request=require('supertest');
const db=require('../src/config/db');
const {errorHandler}=require('../src/middleware/error');
const ev=require('../src/controllers/evaluaciones.controller');
const periods=require('../src/controllers/periodos.controller');
const accounts=require('../src/controllers/cuentas.controller')('usuarios');
const formats=require('../src/controllers/formatos.controller');
const app=express();app.use(express.json());app.use((req,res,next)=>{req.user={rol:'administrador',correo:'a@lote.test',cedula:'A1'};next();});
app.patch('/evaluaciones/:id',ev.guardarParcial);app.post('/periodos/:id/cerrar',periods.cerrar);app.patch('/cuentas/:cedula',accounts.cambiarEstado);app.patch('/formatos/:codigo',formats.cambiarEstado);app.put('/formatos/:codigo',formats.actualizar);app.use(errorHandler);
beforeEach(()=>jest.clearAllMocks());
test.each(['NaN','Infinity','-Infinity'])('M06 JSON literal %s es 400', async v=>{await request(app).patch('/evaluaciones/1').set('Content-Type','application/json').send('{"resultado":'+v+'}').expect(400);expect(db.tx).not.toHaveBeenCalled();});
test.each(['NaN','Infinity',true,false])('M06 entrada especial %p no escribe',async resultado_alcanzado=>{await request(app).patch('/evaluaciones/1').send({objetivos:[{objetivo:'V',peso_objetivo:100,resultado_alcanzado}]}).expect(400);expect(db.tx).not.toHaveBeenCalled();});
test.each(['false','true',0,1,null])('B04 confirmar %p es 400',async confirmar=>{await request(app).post('/periodos/1/cerrar').send({confirmar}).expect(400);expect(db.tx).not.toHaveBeenCalled();});
test.each(['/cuentas/C1','/formatos/LT'])('B04 activo ausente o string en %s es 400',async url=>{await request(app).patch(url).send({}).expect(400);await request(app).patch(url).send({activo:'false'}).expect(400);expect(db.tx).not.toHaveBeenCalled();});

test.each(['false',null,0])('B04 aplica %p es 400 antes de escribir formato', async aplica=>{await request(app).put('/formatos/LT').send({nombre:'Nuevo',matriz:[{numero_periodo:1,seccion:'objetivos',aplica,peso:100}]}).expect(400);expect(db.query).not.toHaveBeenCalled();});
