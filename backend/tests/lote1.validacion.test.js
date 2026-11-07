const v = require('../src/utils/evaluacionValidacion.util');
const motor = require('../src/services/motor.service');
const obj = extra => ({ objetivo: 'Ventas', sentido: 'directa', cumplimiento_minimo: 10, cumplimiento_meta: 20, cumplimiento_supera: 30, resultado_alcanzado: 30, peso_objetivo: 100, ...extra });
test.each([NaN, Infinity, -Infinity, 'NaN', 'Infinity', '20', true, false, {}, []])('M06 rechaza %p', value => {
  expect(() => v.objetivo(obj({ resultado_alcanzado: value }))).toThrow();
});
test.each([0, -1, 100.5, 101, 0.001, null, undefined])('M01 peso inválido %p', peso_objetivo => expect(() => v.objetivo(obj({ peso_objetivo }))).toThrow());
test.each([99.49, 99.5, 99.99])('M02 suma incompleta %p', peso_objetivo => expect(v.pesos([v.objetivo(obj({ peso_objetivo }))], true)).toBe(false));
test('M02 suma exacta en centésimas', () => expect(v.pesos([33.33,33.33,33.34].map(peso_objetivo => v.objetivo(obj({ peso_objetivo }))), true)).toBe(true));
test('M03 tres objetivos máximos producen 5, no 5.01', () => {
 const objetivos = [33.33,33.33,33.34].map(peso_objetivo => ({ ...obj({ peso_objetivo }), puntaje: 5, puntaje_ponderado: 1.67 }));
 expect(motor.calcular({ usa_objetivos: true, usa_competencias: false, peso_objetivos: 100, peso_competencias: 0 }, { objetivos, competencias: [] }).puntaje_final).toBe(5);
});
test.each([[19.999,20],[-1.005,-1.01],[1.005,1.01],[-0.005,-0.01]])('M04 normaliza %p a %p', (a,b) => expect(v.decimal(a)).toBe(b));
test('M04 clasificación y reenvío son estables', () => {
 const o=v.objetivo(obj({resultado_alcanzado:19.999}));
 expect(motor.puntajeDesdeResultado(o)).toBe(3);
 expect(motor.puntajeDesdeResultado(v.objetivo(o))).toBe(3);
});
test.each([{cumplimiento_minimo:20}, {cumplimiento_supera:15}, {cumplimiento_meta:10.004}, {sentido:'indirecta'}])('M05 orden inválido %p', extra => expect(() => v.objetivo(obj(extra))).toThrow());
test('M05 borrador permite nulos y negativos válidos', () => {
 expect(v.objetivo(obj({cumplimiento_minimo:null})).cumplimiento_minimo).toBeNull();
 expect(motor.puntajeDesdeResultado(v.objetivo(obj({cumplimiento_minimo:-30,cumplimiento_meta:-20,cumplimiento_supera:-10,resultado_alcanzado:-20})))).toBe(3);
});
test.each(['constructor','__proto__','toString'])('M07 agrupa %s', competencia => expect(motor.puntajeCompetencias([{competencia,puntaje:3}])).toBe(3));
test.each(['',' ','\t\n'])('M08 objetivo vacío %p', objetivo => expect(() => v.objetivo(obj({objetivo}))).toThrow());
test.each([2000,5000,1000])('M08 límites %p', n => {
 expect(v.texto('a'.repeat(n),n)).toHaveLength(n);
 expect(()=>v.texto('a'.repeat(n+1),n)).toThrow();
 expect(()=>v.texto(123,n)).toThrow();
});
test.each(['false','true',0,1,null,undefined,{},[]])('B04 booleano inválido %p', b=>expect(()=>v.booleano(b)).toThrow());
test.each([true,false])('B04 booleano válido %p', b=>expect(v.booleano(b)).toBe(b));
test('M08 payload estructural inválido',()=>{expect(()=>v.validarParcial({objetivos:{}})).toThrow();expect(()=>v.validarParcial({competencias:[null]})).toThrow();});

test('R6: el error identifica el segundo objetivo y el campo inválido',()=>{
 expect(()=>v.validarDefinicion({objetivos:[obj({peso_objetivo:50}),obj({objetivo:'   ',peso_objetivo:50})]})).toThrow('Objetivo 2, campo objetivo');
 expect(()=>v.objetivo(obj({peso_objetivo:0}),false,3)).toThrow('Objetivo 3, campo peso_objetivo');
 expect(()=>v.objetivo(obj({cumplimiento_meta:10}),false,2)).toThrow('Objetivo 2, campo cumplimiento_meta');
});
