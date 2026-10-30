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
  SMTP_HOST: 'smtp.zoho.com',
  SMTP_PORT: '587',
  SMTP_SECURE: 'false',
  SMTP_USER: 'evaluaciones@miempresa.com',
  SMTP_PASS: 'contraseña-de-aplicación',
  SMTP_FROM: 'evaluaciones@miempresa.com',
  APP_URL_PUBLICA: 'https://evaluacion.miempresa.com',
};
const variantes = (cambios) => ({ ...SEGURA, ...cambios });
const variables = (env) => validarConfiguracion(env).map((e) => e.variable);

describe('producción bien configurada', () => {
  test('no produce errores', () => {
    expect(validarConfiguracion(SEGURA)).toEqual([]);
  });
});

describe('el generador de datos de muestra no existe en producción (plan del seed)', () => {
  test('DATOS_MUESTRA_HABILITADOS con valor en producción aborta el arranque', () => {
    expect(variables(variantes({ DATOS_MUESTRA_HABILITADOS: '1' }))).toEqual(['DATOS_MUESTRA_HABILITADOS']);
    expect(variables(variantes({ DATOS_MUESTRA_HABILITADOS: '' }))).toEqual([]);
  });
  test('fuera de producción se admite (la pila de la e2e la usa)', () => {
    expect(variables({ NODE_ENV: 'development', DATOS_MUESTRA_HABILITADOS: '1' })).toEqual([]);
  });
});

describe('H1 — el login simulado no puede existir en producción', () => {
  test.each([
    ['dev', 'el antiguo login simulado'],
    [undefined, 'sin definir'],
    ['', 'vacío'],
    ['simulado', 'cualquier otro valor'],
  ])('AUTH_MODE=%p aborta el arranque (%s)', (AUTH_MODE) => {
    expect(variables(variantes({ AUTH_MODE }))).toContain('AUTH_MODE');
  });

  test.each([' google ', 'google'])('LC2-02: AUTH_MODE=%p exige igual el client ID de Google (vacío o inválido)', (AUTH_MODE) => {
    expect(variables(variantes({ AUTH_MODE, GOOGLE_CLIENT_ID: '' }))).toContain('GOOGLE_CLIENT_ID');
    expect(variables(variantes({ AUTH_MODE, GOOGLE_CLIENT_ID: 'invalido' }))).toContain('GOOGLE_CLIENT_ID');
  });

  test('AUTH_MODE=" correo " se admite normalizado, sin exigir Google', () => {
    expect(variables(variantes({ AUTH_MODE: ' correo ', GOOGLE_CLIENT_ID: '' }))).toEqual([]);
  });

  test('AUTH_MODE=correo con SMTP real autenticado y TLS arranca', () => {
    expect(variables(variantes({ AUTH_MODE: 'correo', GOOGLE_CLIENT_ID: '' }))).toEqual([]);
  });

  test('AUTH_MODE=correo con un SMTP de captura (Mailpit) aborta: los códigos no llegarían', () => {
    expect(variables(variantes({ AUTH_MODE: 'correo', SMTP_HOST: 'mailpit' }))).toContain('SMTP_HOST');
  });

  test('AUTH_MODE=correo sin usuario SMTP aborta', () => {
    expect(variables(variantes({ AUTH_MODE: 'correo', SMTP_USER: '', SMTP_PASS: '' }))).toContain('SMTP_USER');
  });

  test('AUTH_MODE=correo exige el TLS de producción (revisarSmtp)', () => {
    expect(variables(variantes({ AUTH_MODE: 'correo', SMTP_SECURE: 'quizas' }))).toContain('SMTP_SECURE');
  });
});

describe('fuera de producción también: google o correo (el login simulado solo en test)', () => {
  test.each(['dev', 'simulado'])('AUTH_MODE=%p en desarrollo aborta, con un mensaje que dice qué hacer', (AUTH_MODE) => {
    const e = validarConfiguracion({ NODE_ENV: 'development', AUTH_MODE }).find((x) => x.variable === 'AUTH_MODE');
    expect(e.mensaje).toMatch(/AUTH_MODE=correo/);
  });
  test.each(['google', 'correo', undefined])('AUTH_MODE=%p en desarrollo arranca', (AUTH_MODE) => {
    expect(variables({ NODE_ENV: 'development', AUTH_MODE })).toEqual([]);
  });
  test('con NODE_ENV=test no se mira (Jest y la e2e)', () => {
    expect(variables({ NODE_ENV: 'test', AUTH_MODE: 'dev' })).toEqual([]);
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

// H6 (revisión 2026-10-21) — en producción el correo no viaja en claro. Las
// dos configuraciones de Zoho (465 con TLS implícito y 587 con STARTTLS) son
// válidas; cualquier combinación que con TLS impuesto no podría enviar, o que
// apaga la verificación de certificados, aborta el arranque.
describe('H6 — TLS de SMTP en producción', () => {
  test.each([
    [{ SMTP_PORT: '465', SMTP_SECURE: 'true' }],
    [{ SMTP_PORT: '587', SMTP_SECURE: 'false' }],
    [{ SMTP_PORT: '587', SMTP_SECURE: 'FALSE' }],
  ])('%j es válida', (cambios) => {
    expect(validarConfiguracion(variantes(cambios))).toEqual([]);
  });

  test.each([
    [{ SMTP_SECURE: undefined }, 'SMTP_SECURE', 'sin definir: no se elige la política de TLS por omisión'],
    [{ SMTP_SECURE: 'si' }, 'SMTP_SECURE', 'valor no admitido'],
    [{ SMTP_PORT: '465', SMTP_SECURE: 'false' }, 'SMTP_SECURE', '465 es TLS implícito'],
    [{ SMTP_PORT: '587', SMTP_SECURE: 'true' }, 'SMTP_PORT', 'TLS implícito contra un puerto STARTTLS'],
    [{ NODE_TLS_REJECT_UNAUTHORIZED: '0' }, 'NODE_TLS_REJECT_UNAUTHORIZED', 'sin verificar certificados'],
    [{ SMTP_PASS: '' }, 'SMTP_PASS', 'usuario sin contraseña'],
    [{ SMTP_USER: '' }, 'SMTP_PASS', 'contraseña sin usuario'],
    [{ SMTP_FROM: '' }, 'SMTP_FROM', 'sin remitente'],
    [{ APP_URL_PUBLICA: '' }, 'APP_URL_PUBLICA', 'sin enlace para los correos'],
    [{ APP_URL_PUBLICA: 'http://evaluacion.miempresa.com' }, 'APP_URL_PUBLICA', 'enlace sin https'],
  ])('%j aborta en %s (%s)', (cambios, variable) => {
    expect(variables(variantes(cambios))).toContain(variable);
  });

  test('fuera de producción no se exige nada de esto (Mailpit sin TLS)', () => {
    expect(validarConfiguracion({ NODE_ENV: 'development', SMTP_HOST: 'mailpit', SMTP_PORT: '1025' }))
      .toEqual([]);
  });
});

// H7 — la relación entre plazos se exige en TODOS los entornos: es una
// invariante, no un secreto de producción.
describe('H7 — coherencia de los plazos de la outbox', () => {
  test.each(['development', 'production'])('valores por defecto: coherentes (%s)', (NODE_ENV) => {
    expect(variables(NODE_ENV === 'production' ? SEGURA : { NODE_ENV })).toEqual([]);
  });

  test.each([
    [{ OUTBOX_PLAZO_RECLAMO_SEGUNDOS: '100', SMTP_PLAZO_TOTAL_SEGUNDOS: '60' }, 'OUTBOX_PLAZO_RECLAMO_SEGUNDOS'],
    [{ OUTBOX_PLAZO_SQL_SEGUNDOS: '120' }, 'OUTBOX_PLAZO_SQL_SEGUNDOS'],
    [{ SMTP_PLAZO_TOTAL_SEGUNDOS: '0' }, 'SMTP_PLAZO_TOTAL_SEGUNDOS'],
    [{ OUTBOX_PLAZO_SQL_SEGUNDOS: 'diez' }, 'OUTBOX_PLAZO_SQL_SEGUNDOS'],
  ])('%j aborta en %s, también en desarrollo', (cambios, variable) => {
    expect(variables({ NODE_ENV: 'development', ...cambios })).toContain(variable);
  });

  test('justo el doble se acepta', () => {
    expect(variables({ NODE_ENV: 'development', OUTBOX_PLAZO_RECLAMO_SEGUNDOS: '120',
                       SMTP_PLAZO_TOTAL_SEGUNDOS: '60' })).toEqual([]);
  });

  // O1 (revisión 2026-10-28): con una fila reclamada, el consumidor hace dos
  // operaciones de base (revalidar y registrar), cada una con plazo absoluto
  // OUTBOX_PLAZO_SQL_SEGUNDOS, y un envío, más el margen tras cerrar uno
  // vencido. Todo debe caber en el reclamo: 60 + 2 × sql + 2 < 120.
  test.each([['28', true], ['29', false], ['30', false]])(
    'OUTBOX_PLAZO_SQL_SEGUNDOS=%s con reclamo 120 y envío 60 -> válido: %s', (sql, valido) => {
      const r = variables({ NODE_ENV: 'development', OUTBOX_PLAZO_RECLAMO_SEGUNDOS: '120',
                            SMTP_PLAZO_TOTAL_SEGUNDOS: '60', OUTBOX_PLAZO_SQL_SEGUNDOS: sql });
      expect(r.includes('OUTBOX_PLAZO_SQL_SEGUNDOS')).toBe(!valido);
    });

  test('el margen tras cerrar un envío es el mismo que usa el transporte', () => {
    const { MARGEN_TRAS_CIERRE_SEGUNDOS } = require('../src/config/validar');
    const { MARGEN_TRAS_CIERRE_MS } = require('../src/services/correo.service');
    expect(MARGEN_TRAS_CIERRE_SEGUNDOS * 1000).toBe(MARGEN_TRAS_CIERRE_MS);
  });
});

describe('desarrollo: los valores locales son legítimos', () => {
  // Es lo que permite que `docker compose --profile dev up` siga arrancando
  // con los valores *_dev y el login simulado.
  test.each(['development', undefined, 'test'])('NODE_ENV=%p no exige nada', (NODE_ENV) => {
    expect(validarConfiguracion({
      NODE_ENV,
      AUTH_MODE: 'correo',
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
