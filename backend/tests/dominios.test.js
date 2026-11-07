// ============================================================================
// Dominios de acceso: quién puede iniciar sesión en la instalación.
//
// Lo edita solo el superadministrador, y con dos reglas de distinto peso:
//   - BLOQUEANTE: no se puede guardar una lista que excluya a quien la guarda.
//   - AVISO: cuántas cuentas activas quedarían fuera.
// ============================================================================
jest.mock('../src/repositories/empresa.repo');
jest.mock('../src/config/db');

const empresaRepo = require('../src/repositories/empresa.repo');
const db = require('../src/config/db');
const empresa = require('../src/services/empresa.service');
const { normalizarDominios, correoPermitido, dominioDe, soloDominios, dominiosParaHd, textoPermitidos }
  = require('../src/utils/dominios.util');

const SUPER = { rol: 'superadministrador', correo: 'superadmin@tipti.market', cedula: 'M000000000' };

// ----------------------------------------------------------------------------
describe('normalizarDominios', () => {
  test('minúsculas, sin espacios, sin @ inicial y sin duplicados', () => {
    expect(normalizarDominios([' Tipti.Market ', '@tipti.ec', 'tipti.market', '']))
      .toEqual({ dominios: ['tipti.market', 'tipti.ec'], invalidos: [] });
  });

  test('separa los inválidos sin descartarlos en silencio', () => {
    expect(normalizarDominios(['tipti.market', 'no es dominio', 'sinpunto']).invalidos)
      .toEqual(['no es dominio', 'sinpunto']);
  });

  test('una entrada que no es lista se trata como vacía', () => {
    expect(normalizarDominios(null).dominios).toEqual([]);
  });
});

describe('correoPermitido: coincidencia EXACTA tras la @', () => {
  test.each([
    ['ana@tipti.market', true],
    ['ANA@TIPTI.MARKET', true],
    ['ana@eviltipti.market', false],   // con un endsWith a secas, pasaría
    ['ana@tipti.market.evil.com', false],
    ['ana@sub.tipti.market', false],   // los subdominios se declaran aparte
    ['sin-arroba', false],
    ['', false],
  ])('%s -> %s', (correo, esperado) => {
    expect(correoPermitido(correo, ['tipti.market'])).toBe(esperado);
  });

  test('dominioDe toma lo que va tras la ÚLTIMA @', () => {
    expect(dominioDe('"a@b"@tipti.market')).toBe('tipti.market');
  });
});

// ----------------------------------------------------------------------------
describe('correos exactos (D1, plan del seed 2026-10-29)', () => {
  const LISTA = ['tipti-evaluacion.com', 'carlos@gmail.com'];

  test('una entrada con @ en medio es un correo exacto; @ inicial sigue siendo dominio', () => {
    expect(normalizarDominios([' Carlos@Gmail.com ', '@tipti.ec', 'tipti-evaluacion.com']))
      .toEqual({ dominios: ['carlos@gmail.com', 'tipti.ec', 'tipti-evaluacion.com'], invalidos: [] });
  });

  test.each(['a@b@gmail.com', 'a b@gmail.com', '.a@gmail.com', 'a@gmail', 'a(x)@gmail.com',
    'ana@gma\u0456l.com', '\u212Aarla@gmail.com'])('rechaza un correo que no es simple: %s', (e) => {
    expect(normalizarDominios([e]).invalidos).toEqual([e]);
  });

  test.each([
    ['carlos@gmail.com', true],
    ['CARLOS@gmail.com', true],
    ['otro@gmail.com', false],       // no abre gmail.com entero
    ['ana@tipti-evaluacion.com', true],
    ['carlos@gmail.com.evil.com', false],
  ])('correoPermitido(%s) -> %s', (correo, esperado) => {
    expect(correoPermitido(correo, LISTA)).toBe(esperado);
  });

  test('lo público y los mensajes no revelan los correos exactos', () => {
    expect(soloDominios(LISTA)).toEqual(['tipti-evaluacion.com']);
    expect(textoPermitidos(LISTA)).toBe('@tipti-evaluacion.com y 1 correo(s) autorizado(s) individualmente');
    expect(textoPermitidos(['tipti.market'])).toBe('@tipti.market');
  });

  test('hd admitido: los dominios y el dominio de cada correo exacto', () => {
    expect(dominiosParaHd(['tipti.market', 'ana@socio.com', 'carlos@gmail.com']))
      .toEqual(['tipti.market', 'socio.com', 'gmail.com']);
  });

  test('SD-01: el GET público proyecta sus campos: ni actualizado_por ni otros metadatos de la fila', async () => {
    empresaRepo.obtener.mockResolvedValue({ id: 1, nombre_empresa: 'Demo', nombre_sistema: 'S', color_primario: '#F26A21',
      logo_texto: 't', logo_imagen: null, frecuencia_evaluacion: 'trimestral', dias_activacion_periodo: 60,
      dominios_correo: LISTA, actualizado_por: 'carlos@gmail.com', actualizado_en: '2026-10-29' });
    const r = await empresa.obtener();
    expect(Object.keys(r).sort()).toEqual(['color_primario', 'dias_activacion_periodo', 'dominios_correo',
      'frecuencia_evaluacion', 'logo_imagen', 'logo_texto', 'metodo_acceso', 'nombre_empresa',
      'nombre_sistema', 'pct_minimo_meta', 'pct_supera_meta', 'periodos_por_anio', 'dias_plazo_reapertura'].sort());
    expect(JSON.stringify(r)).not.toMatch(/gmail/);
  });

  test('SD-03: RRHH lee en la bitácora los dominios y cuántos correos exactos, no cuáles', () => {
    const { detalleVisible } = require('../src/repositories/bitacora.repo');
    expect(detalleVisible('editar_dominios', { anteriores: ['a.com'], nuevos: LISTA, cuentas_fuera: 0 }))
      .toEqual({ anteriores: ['a.com'], correos_exactos_anteriores: 0,
                 nuevos: ['tipti-evaluacion.com'], correos_exactos_nuevos: 1, cuentas_fuera: 0 });
    // Otras acciones, intactas.
    const otro = { motivo: 'x', correo: 'carlos@gmail.com' };
    expect(detalleVisible('editar_usuario', otro)).toBe(otro);
  });

  test('GET /config-empresa (público) devuelve solo dominios; el endpoint del superadmin, todo', async () => {
    empresaRepo.obtener.mockResolvedValue({ dominios_correo: LISTA, frecuencia_evaluacion: 'trimestral' });
    expect((await empresa.obtener()).dominios_correo).toEqual(['tipti-evaluacion.com']);
    expect((await empresa.obtenerDominios()).dominios_correo).toEqual(LISTA);
  });
});

// ----------------------------------------------------------------------------
describe('actualizarDominios', () => {
  let ejecutado;
  const cuentasFuera = (filas) => {
    ejecutado = [];
    db.query = jest.fn(async (sql, params) => {
      ejecutado.push({ sql, params });
      if (/GROUP BY rol/.test(sql)) return { rows: filas };
      return { rows: [] };
    });
  };
  beforeEach(() => {
    jest.clearAllMocks();
    empresaRepo.obtener.mockResolvedValue({ dominios_correo: ['tipti.market'], frecuencia_evaluacion: 'trimestral' });
    empresaRepo.actualizar.mockImplementation(async (c) => ({ frecuencia_evaluacion: 'trimestral', ...c }));
    cuentasFuera([]);
  });

  test('RECHAZA una lista que excluye el dominio del propio superadmin, con mensaje claro', async () => {
    let err;
    try { await empresa.actualizarDominios(['otraempresa.com'], SUPER); } catch (e) { err = e; }
    expect(err.status).toBe(400);
    expect(err.message).toMatch(/dejaría fuera tu propia cuenta/);
    expect(err.message).toMatch(/tipti\.market/);         // dice qué dominio añadir
    expect(err.detalle).toEqual({ dominio_requerido: 'tipti.market' });
    // Y no guardó nada ni dejó bitácora.
    expect(empresaRepo.actualizar).not.toHaveBeenCalled();
    expect(ejecutado.some((e) => /INSERT INTO bitacora/.test(e.sql))).toBe(false);
  });

  test('acepta varios dominios si uno es el suyo, y los guarda normalizados', async () => {
    const r = await empresa.actualizarDominios(['Tipti.Market', '@tipti.ec'], SUPER);
    expect(empresaRepo.actualizar).toHaveBeenCalledWith(
      { dominios_correo: ['tipti.market', 'tipti.ec'] }, SUPER.correo);
    expect(r.dominios_correo).toEqual(['tipti.market', 'tipti.ec']);
    expect(r.advertencia).toBeNull();
  });

  test('AVISA, sin bloquear, cuántas cuentas activas quedan fuera y de qué rol', async () => {
    cuentasFuera([{ rol: 'administrador', total: 2 }, { rol: 'evaluador', total: 5 }]);
    const r = await empresa.actualizarDominios(['tipti.market'], SUPER);
    expect(empresaRepo.actualizar).toHaveBeenCalled();        // se guardó igual
    expect(r.advertencia).toMatch(/7 cuenta\(s\) activa\(s\)/);
    expect(r.advertencia).toMatch(/2 administrador, 5 evaluador/);
  });

  test('el conteo usa coincidencia exacta del dominio, como el login', async () => {
    await empresa.actualizarDominios(['tipti.market'], SUPER);
    const consulta = ejecutado.find((e) => /GROUP BY rol/.test(e.sql));
    expect(consulta.sql).toMatch(/substring\(correo from '@\(\[\^@\]\*\)\$'\)/);
    expect(consulta.params).toEqual([['tipti.market'], []]);
  });

  test('con un correo exacto: el superadmin puede guardarse por su correo; el conteo lo considera', async () => {
    const yo = { ...SUPER, correo: 'carlos@gmail.com' };
    const r = await empresa.actualizarDominios(['tipti-evaluacion.com', 'Carlos@gmail.com'], yo);
    expect(r.dominios_correo).toEqual(['tipti-evaluacion.com', 'carlos@gmail.com']);   // completa: es su editor
    // SD2-01: el resto de la respuesta (que la interfaz cachea) va proyectado: sin el correo del editor.
    empresaRepo.actualizar.mockImplementationOnce(async (c, actor) => ({ frecuencia_evaluacion: 'trimestral', ...c, actualizado_por: actor }));
    const r2 = await empresa.actualizarDominios(['tipti-evaluacion.com', 'carlos@gmail.com'], yo);
    expect(r2).not.toHaveProperty('actualizado_por');
    const consulta = ejecutado.find((e) => /GROUP BY rol/.test(e.sql));
    expect(consulta.sql).toMatch(/lower\(correo\) = ANY\(\$2::text\[\]\)/);
    expect(consulta.params).toEqual([['tipti-evaluacion.com'], ['carlos@gmail.com']]);
    await expect(empresa.actualizarDominios(['tipti-evaluacion.com'], yo)).rejects.toThrow(/dejaría fuera/);
  });

  test('deja en la bitácora la lista anterior, la nueva y cuántas cuentas quedaron fuera', async () => {
    cuentasFuera([{ rol: 'lectura', total: 1 }]);
    await empresa.actualizarDominios(['tipti.market', 'tipti.ec'], SUPER);
    const b = ejecutado.find((e) => /INSERT INTO bitacora/.test(e.sql));
    expect(b.sql).toContain("'editar_dominios'");
    expect(b.params[0]).toBe(SUPER.correo);
    expect(JSON.parse(b.params[1])).toEqual({
      anteriores: ['tipti.market'], nuevos: ['tipti.market', 'tipti.ec'], cuentas_fuera: 1 });
  });

  test.each([
    [[], /al menos un dominio/],
    [['   ', ''], /al menos un dominio/],
    [['tipti.market', 'no válido'], /no válido/],
    ['tipti.market', /lista/],
  ])('rechaza %p', async (entrada, mensaje) => {
    await expect(empresa.actualizarDominios(entrada, SUPER)).rejects.toThrow(mensaje);
    expect(empresaRepo.actualizar).not.toHaveBeenCalled();
  });
});

// ----------------------------------------------------------------------------
describe('la marca ya no acepta dominios', () => {
  test('mandar dominios a PUT /config-empresa es un error que dice dónde van', async () => {
    await expect(empresa.actualizar({ dominios_correo: ['x.com'] }, SUPER.correo))
      .rejects.toThrow(/config-empresa\/dominios/);
    await expect(empresa.actualizar({ dominio_correo: 'x.com' }, SUPER.correo))
      .rejects.toThrow(/config-empresa\/dominios/);
  });
});
