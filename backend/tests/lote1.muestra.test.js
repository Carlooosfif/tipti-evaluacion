jest.mock('../src/config/db');
jest.mock('../src/repositories/config.repo');
jest.mock('../src/repositories/empresa.repo');
const db=require('../src/config/db');
const configRepo=require('../src/repositories/config.repo');
const empresaRepo=require('../src/repositories/empresa.repo');
const muestra=require('../src/services/datosMuestra.service');
beforeEach(()=>{
 jest.clearAllMocks();
 empresaRepo.obtener.mockResolvedValue({frecuencia_evaluacion:'trimestral'});
 db.query.mockImplementation(async sql=>{
  if(sql.includes("WHERE codigo = 'ED-1A2'"))return {rows:[{}]};
  if(sql.includes('JOIN colaboradores ev'))return {rows:[{cedula:'C1',formato_codigo:'LT'}]};
  if(sql.includes('FROM formatos WHERE activo'))return {rows:[{codigo:'LT'}]};
  return {rows:[]};
 });
 configRepo.catalogoCompetencias.mockResolvedValue([]);
});
test('R5: competencias sin catálogo producen 422 antes de generar períodos',async()=>{
 configRepo.seccionesVigentes.mockResolvedValue([{seccion:'competencias',aplica:true,peso:100}]);
 await expect(muestra.generar('admin@x')).rejects.toMatchObject({status:422,message:expect.stringContaining('LT')});
 expect(db.tx).not.toHaveBeenCalled();expect(db.query.mock.calls.some(([sql])=>sql.includes('INSERT'))).toBe(false);
});
test('R5: matriz incompleta produce 422 antes de generar períodos',async()=>{
 configRepo.seccionesVigentes.mockResolvedValue([]);
 await expect(muestra.generar('admin@x')).rejects.toMatchObject({status:422});expect(db.tx).not.toHaveBeenCalled();
});
