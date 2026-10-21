// ============================================================================
// Pruebas de la validación de arranque (H1/H3): el proceso NO debe levantar
// con una configuración insegura en producción.
//
// La verificación por rol encontró que el despliegue por defecto traía
// AUTH_MODE=dev (login sin credencial) y secretos con valor conocido publicado
// en .env.example. Estos tests fijan que esa combinación aborta el arranque.
// ============================================================================
const { validarConfiguracion, explicarErrores,
        LONGITUD_MINIMA_SECRETO } = require('../src/config/validar');

// Configuración de producción CORRECTA, base de las variaciones de abajo.
const SEGURA = {
  NODE_ENV: 'production',
  AUTH_MODE: 'google',
  GOOGLE_CLIENT_ID: '123456789-abcdef.apps.googleusercontent.com',
  JWT_SECRET: 'K7mQp2vR9xL4nT8wY3zB6cF1hJ5sD0gA7eU2iO9kM4pV',
  SERVICE_TOKEN: 'Z3xN8bV5cM2qW7eR4tY1uI6oP9aS0dF3gH8jK5lQ2wE7',
  DATABASE_URL: 'postgresql://app_rw:S3cr3t0Real@db:5432/tipti_eval',
  CORS_ORIGINS: 'https://evaluacion.miempresa.com',
  SMTP_HOST: 'smtp.miempresa.com',
};
const variantes = (cambios) => ({ ...SEGURA, ...cambios });
const variables = (env) => validarConfiguracion(env).map((e) => e.variable);

describe('producción bien configurada', () => {
  test('no produce errores', () => {
    expect(validarConfiguracion(SEGURA)).toEqual([]);
  });
});

describe('H1 — el login simulado no puede existir en producción', () => {
  test.each([
    ['dev', 'el valor por defecto de docker-compose'],
    [undefined, 'sin definir'],
    ['', 'vacío'],
    ['simulado', 'cualquier otro valor'],
  ])('AUTH_MODE=%p aborta el arranque (%s)', (AUTH_MODE) => {
    expect(variables(variantes({ AUTH_MODE }))).toContain('AUTH_MODE');
  });

  test('AUTH_MODE=google sin GOOGLE_CLIENT_ID también aborta', () => {
    expect(variables(variantes({ GOOGLE_CLIENT_ID: '' }))).toContain('GOOGLE_CLIENT_ID');
  });
});

describe('H3 — secretos', () => {
  test.each(['JWT_SECRET', 'SERVICE_TOKEN'])('%s ausente aborta', (nombre) => {
    expect(variables(variantes({ [nombre]: undefined }))).toContain(nombre);
    expect(variables(variantes({ [nombre]: '   ' }))).toContain(nombre);
  });

  test.each([
    ['JWT_SECRET', 'dev-secret-cambiar-en-produccion'],
    ['SERVICE_TOKEN', 'dev-service-token'],
  ])('%s con el valor de .env.example aborta aunque esté definido', (nombre, valor) => {
    const errores = validarConfiguracion(variantes({ [nombre]: valor }));
    const e = errores.find((x) => x.variable === nombre);
    expect(e).toBeDefined();
    expect(e.motivo).toBe('ejemplo');
  });

  test('un secreto corto aborta (adivinable por fuerza bruta)', () => {
    const corto = 'a'.repeat(LONGITUD_MINIMA_SECRETO - 1);
    const e = validarConfiguracion(variantes({ JWT_SECRET: corto }))
      .find((x) => x.variable === 'JWT_SECRET');
    expect(e.motivo).toBe('corto');
  });

  test('justo en la longitud mínima se acepta', () => {
    expect(variables(variantes({ JWT_SECRET: 'b'.repeat(LONGITUD_MINIMA_SECRETO) })))
      .not.toContain('JWT_SECRET');
  });

  test('DATABASE_URL con una contraseña de desarrollo aborta', () => {
    const e = validarConfiguracion(variantes({
      DATABASE_URL: 'postgresql://app_rw:app_rw_dev@db:5432/tipti_eval' }))
      .find((x) => x.variable === 'DATABASE_URL');
    expect(e.motivo).toBe('ejemplo');
  });
});

describe('H12 — CORS obligatorio en producción', () => {
  test('sin CORS_ORIGINS aborta', () => {
    expect(variables(variantes({ CORS_ORIGINS: '' }))).toContain('CORS_ORIGINS');
  });
});

describe('M-15 — correo real obligatorio en producción', () => {
  test.each([[undefined], [''], ['   ']])('SMTP_HOST=%p aborta el arranque', (SMTP_HOST) => {
    const e = validarConfiguracion(variantes({ SMTP_HOST })).find((x) => x.variable === 'SMTP_HOST');
    expect(e).toBeDefined();
    expect(e.motivo).toBe('ausente');
    // El mensaje dice POR QUÉ: sin SMTP las notificaciones solo se simularían.
    expect(e.mensaje).toMatch(/simular/);
  });

  test('fuera de producción, sin SMTP_HOST se arranca (modo consola)', () => {
    expect(validarConfiguracion({ NODE_ENV: 'development' })).toEqual([]);
  });
});

describe('desarrollo: los valores locales son legítimos', () => {
  // Es lo que permite que `docker compose --profile dev up` siga arrancando
  // con los valores *_dev y el login simulado.
  test.each(['development', undefined, 'test'])('NODE_ENV=%p no exige nada', (NODE_ENV) => {
    expect(validarConfiguracion({
      NODE_ENV,
      AUTH_MODE: 'dev',
      JWT_SECRET: 'dev-secret-cambiar-en-produccion',
      SERVICE_TOKEN: 'dev-service-token',
      DATABASE_URL: 'postgresql://app_rw:app_rw_dev@db:5432/tipti_eval',
    })).toEqual([]);
  });
});

describe('el mensaje de error explica QUÉ falta y POR QUÉ', () => {
  const errores = validarConfiguracion({ NODE_ENV: 'production', AUTH_MODE: 'dev' });

  test('acumula TODOS los problemas, no solo el primero', () => {
    // Un despliegue debe poder arreglarlo todo de una vez, no descubrir un
    // fallo nuevo en cada reintento.
    expect(errores.length).toBeGreaterThanOrEqual(5);
    expect(variables({ NODE_ENV: 'production', AUTH_MODE: 'dev' })).toEqual(
      expect.arrayContaining(['AUTH_MODE', 'JWT_SECRET', 'SERVICE_TOKEN',
                              'DATABASE_URL', 'CORS_ORIGINS']));
  });

  test('cada error nombra su variable y da un motivo legible', () => {
    for (const e of errores) {
      expect(e.mensaje).toContain(e.variable);
      expect(e.mensaje.length).toBeGreaterThan(40);
      expect(e.motivo).toBeTruthy();
    }
  });

  test('el volcado de consola lista todas las variables afectadas', () => {
    const texto = explicarErrores(errores);
    for (const e of errores) expect(texto).toContain(e.variable);
    expect(texto).toMatch(/no puede arrancar/i);
  });
});
