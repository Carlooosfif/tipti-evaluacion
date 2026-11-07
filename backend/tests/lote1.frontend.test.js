const fs = require('fs');
const path = require('path');
const { formatoPonderado } = require('../src/utils/formatoPonderado.util');
const vm = require('vm');
const backend = require('../src/utils/evaluacionValidacion.util');
const source = fs.readFileSync(path.join(__dirname, '../../frontend/src/evaluacionValidacion.js'), 'utf8').replace('export { decimal, numero, texto, booleano, objetivo, pesos, validarParcial, validarResultados };','globalThis.validation = { decimal, numero, texto, booleano, objetivo, pesos, validarParcial, validarResultados };');
const context = vm.createContext({}); vm.runInContext(source, context); const frontend=context.validation;
const base = { objetivo:'Meta',cumplimiento_minimo:10,cumplimiento_meta:20,cumplimiento_supera:30,resultado_alcanzado:19.999,peso_objetivo:100,sentido:'directa' };
test.each([33.33,33.34,-1.005,1.005,19.999,0.005])('paridad decimal %p', n=>expect(frontend.decimal(n)).toBe(backend.decimal(n)));
test.each([base,{...base,objetivo:' '},{...base,peso_objetivo:0},{...base,peso_objetivo:Infinity},{...base,resultado_alcanzado:true},{...base,cumplimiento_meta:10.004}])('paridad objetivo %p', o=>{
 const run=v=>{try{return JSON.stringify(v.objetivo(o));}catch(e){return [e.status,e.message];}};
 expect(run(frontend)).toEqual(run(backend));
});
test.each([[[{orden:1,resultado_alcanzado:19.999,comentario:' x '}]],[[{orden:1,objetivo:'Cambiada'}]],[[{orden:0}]],[[{orden:1,resultado_alcanzado:true}]],[{}]])('paridad resultados %j',lista=>{
 const run=v=>{try{return JSON.stringify(v.validarResultados(lista));}catch(e){return [e.status,e.message];}};
 expect(run(frontend)).toEqual(run(backend));
});
test('paridad suma exacta y textos',()=>{
 for(const v of [backend,frontend]){
  expect(v.pesos([33.33,33.33,33.34].map(peso_objetivo=>v.objetivo({...base,peso_objetivo})),true)).toBe(true);
  expect(v.pesos([v.objetivo({...base,peso_objetivo:99.5})],true)).toBe(false);
  expect(v.texto('   ',2000)).toBeNull();expect(()=>v.texto('a'.repeat(2001),2000)).toThrow();
 }
});

test('R9: mismo ponderado a cuatro decimales en formulario y PDF',()=>{
 const codigo=fs.readFileSync(path.join(__dirname,'../../frontend/src/formatoPonderado.js'),'utf8').replace('export { formatoPonderado };','globalThis.formatoPonderado = formatoPonderado;');
 const entorno=vm.createContext({});vm.runInContext(codigo,entorno);
 for(const valor of [null,0,1.6665,1.667,5])expect(entorno.formatoPonderado(valor)).toBe(formatoPonderado(valor));
 expect(formatoPonderado(1.6665)).toBe('1,6665');
});

test('R6-a/b: alta en página, restante propuesto y error independiente junto al botón',()=>{
 const pagina=fs.readFileSync(path.join(__dirname,'../../frontend/src/pages/ObjetivosEvaluacion.jsx'),'utf8');
 expect(pagina).not.toMatch(/window\.(prompt|confirm|alert)/);
 expect(pagina).toContain('aria-label="Añadir objetivo"');
 expect(pagina).toContain('{errorAlta && <p role="alert">{errorAlta}</p>}');
 const inicio=pagina.indexOf('  const abrirAltaObjetivo =');const fin=pagina.indexOf('  // Se confirma lo que el evaluador',inicio);
 const codigo=pagina.slice(inicio,fin).replace('const abrirAltaObjetivo =','globalThis.abrirAltaObjetivo =').replace('const agregarObjetivo =','globalThis.agregarObjetivo =');
 const cambios=[];context.sumaPeso=75;context.ev={objetivos:[{...base,peso_objetivo:75}]};
 context.setNuevoObjetivo=valor=>{context.nuevoObjetivo=valor;};context.setErrorAlta=jest.fn();
 context.mutar=(fn)=>cambios.push(fn(context.ev.objetivos));
 vm.runInContext(codigo,context);context.abrirAltaObjetivo();expect(context.nuevoObjetivo.peso).toBe('25');
 const evento={preventDefault:jest.fn()};context.agregarObjetivo(evento);
 expect(context.setErrorAlta).toHaveBeenLastCalledWith(expect.stringContaining('campo objetivo'));expect(cambios).toHaveLength(0);
 context.nuevoObjetivo={nombre:'Nueva meta',peso:'25'};context.agregarObjetivo(evento);
 expect(cambios[0][1].objetivo).toBe('Nueva meta');expect(cambios[0][1].peso_objetivo).toBe(25);expect(context.nuevoObjetivo).toBeNull();
 context.sumaPeso=100;context.abrirAltaObjetivo();context.nuevoObjetivo.nombre='Sin espacio';context.agregarObjetivo(evento);
 expect(cambios).toHaveLength(1);expect(context.setErrorAlta).toHaveBeenLastCalledWith(expect.stringContaining('campo peso_objetivo'));
});
