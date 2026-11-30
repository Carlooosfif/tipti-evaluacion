jest.mock('../src/config/db',()=>({tx:jest.fn(),query:jest.fn()}));
const fs=require('fs');
const path=require('path');
const db=require('../src/config/db');
const csv=require('../src/services/catalogoCursos.service');
const ia=require('../src/services/ia.service');
const {atencion}=require('../src/utils/atencion.util');
const archivo=s=>Buffer.from('\uFEFF'+csv.COLUMNAS+'\n'+s);
test('el catálogo entregado contiene 24 cursos válidos, incluso sin duración',()=>{
  const demo=fs.readFileSync(path.join(__dirname,'../src/assets/demo-catalogo-cursos.csv'),'utf8').replace(/^\uFEFF/,'');
  const filas=csv.leer(Buffer.from('\uFEFF'+demo));
  expect(filas).toHaveLength(24);expect(filas.flatMap(f=>f.errores)).toEqual([]);
});
test.each(['-1','0','11','999','1.5','abc','3&k=10'])('k=%s rechazado',k=>expect(()=>ia.kDe(k)).toThrow());
test.each(['1','3','10'])('k=%s válido',k=>expect(ia.kDe(k)).toBe(Number(k)));
test('CSV valida enlaces, duración y duplicados sin escribir',()=>{
  expect(csv.leer(archivo('A;B;javascript:alert(1);Desc;-2;es'))[0].errores.length).toBeGreaterThan(1);
  expect(csv.leer(archivo('A;B;https://example.com;Desc;;es\n a ;b;https://example.com;Desc;;es'))[1].errores).toContain('Título y proveedor duplicados en archivo');
  expect(db.query).not.toHaveBeenCalled();
});
test('corrección exige motivo y no accede a BD con body vacío',async()=>{
  await expect(ia.corregir({},'actor')).rejects.toThrow('motivo');expect(db.tx).not.toHaveBeenCalled();
});
test('corregir a estable conserva alerta justificada solo por Z',()=>{
  expect(atencion('estable',{zscore:-2,declives:0}).atencion).toBe('atencion_prioritaria');
  expect(atencion('estable',{zscore:0,declives:2}).atencion).toBe('sin_alerta');
  expect(atencion('declive',{zscore:0,declives:2}).atencion).toBe('atencion_prioritaria');
});
function clienteFalso(filas){
  const sql=[];
  const c={sql,query:jest.fn(async(q,params)=>{sql.push({q,params});
    if(/FROM clasificaciones_tendencia WHERE id/.test(q)) return {rows:filas};
    return {rows:[]};})};
  db.tx.mockImplementation(async fn=>fn(c));
  return c;
}
const fila={id:7,vigente:true,etiqueta_modelo:'estable',etiqueta_corregida:null,
  generado_en:new Date('2026-11-09T10:00:00Z'),features:{zscore:0,declives:2}};
const pedido={id:7,generado_en:'2026-11-09T10:00:00.000Z',etiqueta:'declive',
  motivo:'Revisión humana de la serie con evidencia adicional del área.',usuario:'intruso@x.com'};
test('corrección: actor de la sesión, atención recalculada y bitácora en la misma transacción',async()=>{
  const c=clienteFalso([fila]);
  await ia.corregir(pedido,'admin@tipti-evaluacion.com');
  const upd=c.sql.find(s=>/UPDATE clasificaciones_tendencia/.test(s.q));
  expect(upd.params).toEqual([7,'declive','admin@tipti-evaluacion.com',pedido.motivo,'atencion_prioritaria','declive sostenido (2 períodos)']);
  expect(c.sql.find(s=>/INSERT INTO ia_correcciones/.test(s.q)).params[4]).toBe('admin@tipti-evaluacion.com');
  // R-07: la corrección guarda el vector que se vio al corregir.
  expect(JSON.parse(c.sql.find(s=>/INSERT INTO ia_correcciones/.test(s.q)).params[5])).toEqual(fila.features);
  expect(c.sql.find(s=>/INSERT INTO bitacora/.test(s.q)).params[0]).toBe('admin@tipti-evaluacion.com');
  expect(JSON.stringify(c.sql)).not.toContain('intruso');
});
test('CH-02: corregir una clasificación no vigente da 409 sin escribir',async()=>{
  const c=clienteFalso([{...fila,vigente:false}]);
  await expect(ia.corregir(pedido,'admin@tipti-evaluacion.com')).rejects.toMatchObject({status:409});
  expect(c.sql.some(s=>/^\s*(UPDATE|INSERT)/.test(s.q))).toBe(false);
});
test('motivo se cuenta en puntos de código, como char_length de la base',()=>{
  expect(()=>ia.motivoDe({motivo:'😀'.repeat(10)})).toThrow('motivo');
  expect(ia.motivoDe({motivo:'😀'.repeat(20)})).toBe('😀'.repeat(20));
  expect(()=>ia.motivoDe({motivo:'😀'.repeat(1001)})).toThrow('motivo');
});
test.each(['0','-1','2147483648','99999999999','1e3','01'])('decisión con id %s rechazada antes de la base',async id=>{
  db.tx.mockClear();
  await expect(ia.decidir(id,{decision:'aprobado',revision:0,motivo:'Motivo suficientemente largo para decidir'},'actor'))
    .rejects.toMatchObject({status:400});
  expect(db.tx).not.toHaveBeenCalled();
});
test('decisión exige motivo y revisión explícita',async()=>{
  await expect(ia.decidir('1',{motivo:'Motivo suficientemente largo',decision:'aprobado'},'actor')).rejects.toThrow('revisión');
});
