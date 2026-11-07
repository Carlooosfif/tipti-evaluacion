// Navegador headless real, perfil aislado y API simulada; no toca la pila compartida.
const http=require('http');
const fs=require('fs');
const path=require('path');
const {spawn}=require('child_process');
const assert=require('assert/strict');
const raiz=path.resolve(__dirname,'../../..');
const perfil=path.join(raiz,'.lote1-browser-profile');
const distribucion=path.join(raiz,'frontend/dist');
const puertoDepuracion=55391;
let evaluacion={id:1,estado:'en_progreso',periodo_estado:'activo',periodo_fase:'definicion_objetivos',anio:2026,numero_periodo:4,frecuencia:'trimestral',nombre_colaborador:'Prueba de formulario',cargo:'Pruebas',area:'Pruebas',formato_codigo:'LT',usa_objetivos:true,usa_competencias:false,peso_objetivos:100,peso_competencias:0,puntaje_final:null,competencias:[],escala_referencia:[],objetivos:[{orden:1,objetivo:'Existente',sentido:'directa',peso_objetivo:75,cumplimiento_minimo:10,cumplimiento_meta:20,cumplimiento_supera:30,resultado_alcanzado:null}]};
let guardados=0,reaperturas=0,confirmaciones=0,diasEnviados=null;const resultados=[];
const servidor=http.createServer(async(req,res)=>{
 if(req.url.startsWith('/api/')){
  const trozos=[];for await(const trozo of req)trozos.push(trozo);const cuerpo=trozos.length?JSON.parse(Buffer.concat(trozos)):{};
  res.setHeader('Content-Type','application/json');
  if(req.url==='/api/config-empresa')return res.end(JSON.stringify({nombre_empresa:'Pruebas',nombre_sistema:'LOTE 1',color_primario:'#ef7800',metodo_acceso:'correo'}));
  if(req.url==='/api/evaluaciones/1/objetivos'&&req.method==='PUT'){guardados++;evaluacion={...evaluacion,...cuerpo};return res.end(JSON.stringify(evaluacion));}
  if(req.url==='/api/evaluaciones/1/objetivos/confirmar'){confirmaciones++;if(!cuerpo||evaluacion.objetivos.reduce((a,o)=>a+Number(o.peso_objetivo),0)!==100){res.statusCode=422;return res.end(JSON.stringify({error:'Los objetivos no están completos',detalle:['faltan metas']}));}evaluacion.objetivos_confirmados_en='2026-11-07T00:00:00Z';return res.end(JSON.stringify({id:1}));}
  if(req.url==='/api/evaluaciones/1'&&req.method==='PATCH'){resultados.push(cuerpo);return res.end(JSON.stringify({id:1,estado:evaluacion.estado}));}
  if(req.url==='/api/evaluaciones/1/reabrir'){reaperturas++;diasEnviados=cuerpo.dias_plazo;evaluacion.estado='reabierta';evaluacion.plazo_edicion_hasta='2026-11-20';return res.end(JSON.stringify({id:1,estado:'reabierta',evaluador_notificado:true}));}
  return res.end(JSON.stringify(evaluacion));
 }
 const relativa=req.url.split('?')[0];
 let archivo=path.join(distribucion,relativa);
 if(!archivo.startsWith(distribucion+path.sep))archivo=path.join(distribucion,'index.html');
 if(!fs.existsSync(archivo)||fs.statSync(archivo).isDirectory())archivo=path.join(distribucion,'index.html');
 res.setHeader('Content-Type',archivo.endsWith('.js')?'text/javascript':archivo.endsWith('.css')?'text/css':'text/html');res.end(fs.readFileSync(archivo));
});
const esperar=ms=>new Promise(resolver=>setTimeout(resolver,ms));
(async()=>{
 await new Promise(resolver=>servidor.listen(0,'127.0.0.1',resolver));const puerto=servidor.address().port;
 const navegador=spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking',`--remote-debugging-port=${puertoDepuracion}`,`--user-data-dir=${perfil}`],{stdio:'ignore',windowsHide:true});
 let socket,cerrarNavegador;const pendientes=new Map();let secuencia=0,dialogos=0,comprobaciones=0;
 try{
  let destino;
  for(let i=0;i<100;i++){try{destino=await(await fetch(`http://127.0.0.1:${puertoDepuracion}/json/new?about:blank`,{method:'PUT'})).json();break;}catch{await esperar(100);}}
  if(!destino)throw Error('No arrancó Edge headless');
  socket=new WebSocket(destino.webSocketDebuggerUrl);await new Promise((resolver,rechazar)=>{socket.onopen=resolver;socket.onerror=rechazar;});
  socket.onmessage=evento=>{const mensaje=JSON.parse(evento.data);if(mensaje.method==='Page.javascriptDialogOpening')dialogos++;if(mensaje.id){const pendiente=pendientes.get(mensaje.id);pendientes.delete(mensaje.id);if(mensaje.error)pendiente.rechazar(Error(mensaje.error.message));else pendiente.resolver(mensaje.result);}};
  const enviar=(method,params={})=>new Promise((resolver,rechazar)=>{const id=++secuencia;pendientes.set(id,{resolver,rechazar});socket.send(JSON.stringify({id,method,params}));});
  cerrarNavegador=()=>enviar('Browser.close');
  const evaluar=async expression=>{const r=await enviar('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text+': '+r.exceptionDetails.exception?.description);return r.result.value;};
  const hasta=async expresion=>{for(let i=0;i<100;i++){if(await evaluar(expresion))return;await esperar(50);}throw Error('No se cumplió: '+expresion);};
  const clic=texto=>evaluar(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(texto)});if(!b)throw Error('Botón no encontrado');b.click();})()`);
  const rellenar=(id,valor)=>evaluar(`(()=>{const e=document.getElementById(${JSON.stringify(id)});const p=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${JSON.stringify(valor)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await enviar('Page.enable');await enviar('Page.addScriptToEvaluateOnNewDocument',{source:"localStorage.setItem('token','prueba-local');localStorage.setItem('usuario',JSON.stringify({rol:'administrador',cedula:'A1',nombre:'Pruebas'}));"});
  await enviar('Page.navigate',{url:`http://127.0.0.1:${puerto}/evaluaciones/1/objetivos`});await hasta("!![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Agregar objetivo')");
  await clic('Agregar objetivo');await hasta("!!document.getElementById('nuevo-objetivo-nombre')");
  assert.equal(await evaluar("document.getElementById('nuevo-objetivo-peso').value"),'25');comprobaciones++;
  await clic('Añadir');await hasta("!!document.querySelector('form[aria-label=\"Añadir objetivo\"] [role=alert]')");
  assert.match(await evaluar("document.querySelector('form[aria-label=\"Añadir objetivo\"] [role=alert]').textContent"),/campo objetivo/);assert.equal(guardados,0);comprobaciones++;
  await rellenar('nuevo-objetivo-nombre','Nuevo objetivo válido');await rellenar('nuevo-objetivo-peso','-1');await clic('Añadir');
  await hasta("document.querySelector('form[aria-label=\"Añadir objetivo\"] [role=alert]')?.textContent.includes('peso_objetivo')");comprobaciones++;
  await rellenar('nuevo-objetivo-peso','25');await clic('Añadir');await hasta("document.querySelectorAll('.objetivo-card').length===2");
  await hasta("document.body.textContent.includes('Todos los cambios guardados')");assert.equal(guardados,1);assert.equal(evaluacion.objetivos[1].objetivo,'Nuevo objetivo válido');comprobaciones++;
  await clic('Agregar objetivo');await hasta("!!document.getElementById('nuevo-objetivo-nombre')");await clic('Cancelar');await hasta("!document.getElementById('nuevo-objetivo-nombre')");assert.equal(evaluacion.objetivos.length,2);comprobaciones++;
  // Confirmar: el faltante se avisa junto al botón y, sin faltantes, la definición queda de solo lectura.
  evaluacion.objetivos[1].peso_objetivo=10;await enviar('Page.reload');await hasta("!![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Confirmar objetivos')");
  await clic('Confirmar objetivos');await hasta("document.body.textContent.includes('No se pudieron confirmar')");assert.equal(confirmaciones,1);comprobaciones++;
  evaluacion.objetivos[1].peso_objetivo=25;await enviar('Page.reload');await hasta("!![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Confirmar objetivos')");
  await clic('Confirmar objetivos');await hasta("document.body.textContent.includes('Solo el administrador puede desbloquearlos')");
  assert.equal(await evaluar("document.getElementById('meta-0').disabled"),true);assert.equal(await evaluar("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Agregar objetivo')"),false);comprobaciones++;
  // Formulario en definición: nada editable, con enlace a la pantalla de objetivos.
  await enviar('Page.navigate',{url:`http://127.0.0.1:${puerto}/evaluaciones/1`});await hasta("!!document.getElementById('resultado-0')");
  assert.equal(await evaluar("document.getElementById('resultado-0').disabled"),true);assert.equal(await evaluar("document.getElementById('meta-0')"),null);assert.ok(await evaluar("document.body.textContent.includes('la evaluación todavía no ha comenzado')"));comprobaciones++;
  // En evaluación: solo el resultado se escribe, y el PATCH lleva solo orden, resultado y comentario.
  evaluacion.periodo_fase='evaluacion';await enviar('Page.reload');await hasta("document.getElementById('resultado-0')&&!document.getElementById('resultado-0').disabled");
  await rellenar('resultado-0','15');await hasta("document.body.textContent.includes('Todos los cambios guardados')&&"+JSON.stringify(true));await esperar(1500);
  await hasta("true");assert.ok(resultados.length>=1);assert.deepEqual(Object.keys(resultados.at(-1).objetivos[0]).sort(),['comentario','orden','resultado_alcanzado']);assert.equal(resultados.at(-1).objetivos[0].resultado_alcanzado,15);comprobaciones++;
  evaluacion.estado='lista';await enviar('Page.reload');await hasta("!![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Reabrir evaluación')");
  await clic('Reabrir evaluación');await hasta("!!document.getElementById('motivo-reapertura')");await clic('Confirmar reapertura');await hasta("!!document.querySelector('form[aria-label=\"Reabrir evaluación\"] [role=alert]')");assert.equal(reaperturas,0);comprobaciones++;
  assert.equal(await evaluar("document.getElementById('dias-reapertura').value"),'3');comprobaciones++;
  await rellenar('dias-reapertura','9');await rellenar('motivo-reapertura','Revisión de prueba');await clic('Confirmar reapertura');await hasta("!document.getElementById('motivo-reapertura')");assert.equal(reaperturas,1);assert.equal(diasEnviados,'9');comprobaciones++;
  await hasta("document.body.textContent.includes('se puede editar hasta el 20/11/2026')");comprobaciones++;
  // Vencido: aviso, campos bloqueados y, para el admin, la salida.
  evaluacion.plazo_vencido=true;await enviar('Page.reload');await hasta("document.body.textContent.includes('venció el 20/11/2026')");
  assert.equal(await evaluar("document.getElementById('resultado-0').disabled"),true);assert.ok(await evaluar("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Extender plazo')"));comprobaciones++;
  assert.equal(dialogos,0);comprobaciones++;console.log(`Navegador Edge: ${comprobaciones} comprobaciones aprobadas; API simulada, cero diálogos nativos`);
 } finally {
  try { await cerrarNavegador?.(); } catch { /* Puede haberse cerrado ya. */ }
  socket?.close();navegador.kill();servidor.close();
 }
})().catch(error=>{console.error(error);process.exitCode=1;servidor.close();});
