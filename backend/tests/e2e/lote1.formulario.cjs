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
let evaluacion={id:1,estado:'en_progreso',periodo_estado:'activo',anio:2026,numero_periodo:4,frecuencia:'trimestral',nombre_colaborador:'Prueba de formulario',cargo:'Pruebas',area:'Pruebas',formato_codigo:'LT',usa_objetivos:true,usa_competencias:false,peso_objetivos:100,peso_competencias:0,puntaje_final:null,competencias:[],escala_referencia:[],objetivos:[{orden:1,objetivo:'Existente',sentido:'directa',peso_objetivo:75,cumplimiento_minimo:10,cumplimiento_meta:20,cumplimiento_supera:30,resultado_alcanzado:null}]};
let guardados=0,reaperturas=0;
const servidor=http.createServer(async(req,res)=>{
 if(req.url.startsWith('/api/')){
  const trozos=[];for await(const trozo of req)trozos.push(trozo);const cuerpo=trozos.length?JSON.parse(Buffer.concat(trozos)):{};
  res.setHeader('Content-Type','application/json');
  if(req.url==='/api/config-empresa')return res.end(JSON.stringify({nombre_empresa:'Pruebas',nombre_sistema:'LOTE 1',color_primario:'#ef7800',metodo_acceso:'correo'}));
  if(req.url==='/api/evaluaciones/1'&&req.method==='PATCH'){guardados++;evaluacion={...evaluacion,...cuerpo};return res.end(JSON.stringify(evaluacion));}
  if(req.url==='/api/evaluaciones/1/reabrir'){reaperturas++;evaluacion.estado='reabierta';return res.end(JSON.stringify({id:1,estado:'reabierta'}));}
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
  await enviar('Page.navigate',{url:`http://127.0.0.1:${puerto}/evaluaciones/1`});await hasta("!![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Agregar objetivo')");
  await clic('Agregar objetivo');await hasta("!!document.getElementById('nuevo-objetivo-nombre')");
  assert.equal(await evaluar("document.getElementById('nuevo-objetivo-peso').value"),'25');comprobaciones++;
  await clic('Añadir');await hasta("!!document.querySelector('form[aria-label=\"Añadir objetivo\"] [role=alert]')");
  assert.match(await evaluar("document.querySelector('form[aria-label=\"Añadir objetivo\"] [role=alert]').textContent"),/campo objetivo/);assert.equal(guardados,0);comprobaciones++;
  await rellenar('nuevo-objetivo-nombre','Nuevo objetivo válido');await rellenar('nuevo-objetivo-peso','-1');await clic('Añadir');
  await hasta("document.querySelector('form[aria-label=\"Añadir objetivo\"] [role=alert]')?.textContent.includes('peso_objetivo')");comprobaciones++;
  await rellenar('nuevo-objetivo-peso','25');await clic('Añadir');await hasta("document.querySelectorAll('.objetivo-card').length===2");
  await hasta("document.body.textContent.includes('Todos los cambios guardados')");assert.equal(guardados,1);assert.equal(evaluacion.objetivos[1].objetivo,'Nuevo objetivo válido');comprobaciones++;
  await clic('Agregar objetivo');await hasta("!!document.getElementById('nuevo-objetivo-nombre')");await clic('Cancelar');await hasta("!document.getElementById('nuevo-objetivo-nombre')");assert.equal(evaluacion.objetivos.length,2);comprobaciones++;
  evaluacion.estado='lista';await enviar('Page.reload');await hasta("!![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Reabrir evaluación')");
  await clic('Reabrir evaluación');await hasta("!!document.getElementById('motivo-reapertura')");await clic('Confirmar reapertura');await hasta("!!document.querySelector('form[aria-label=\"Reabrir evaluación\"] [role=alert]')");assert.equal(reaperturas,0);comprobaciones++;
  await rellenar('motivo-reapertura','Revisión de prueba');await clic('Confirmar reapertura');await hasta("!document.getElementById('motivo-reapertura')");assert.equal(reaperturas,1);comprobaciones++;
  assert.equal(dialogos,0);comprobaciones++;console.log(`Navegador Edge: ${comprobaciones} comprobaciones aprobadas; API simulada, cero diálogos nativos`);
 } finally {
  try { await cerrarNavegador?.(); } catch { /* Puede haberse cerrado ya. */ }
  socket?.close();navegador.kill();servidor.close();
 }
})().catch(error=>{console.error(error);process.exitCode=1;servidor.close();});
