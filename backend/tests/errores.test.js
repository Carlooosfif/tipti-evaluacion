// ============================================================================
// Manejador global de errores (revisión 2026-10-21, extra de H3/H6/H7): el log
// de un 500 no copia el error. Un error de PostgreSQL cita valores de la fila
// ("Key (correo)=(ana@…) already exists"); el log lleva solo un código
// cerrado, el id de la petición, el método y el PATRÓN de la ruta. El stack,
// solo fuera de producción. El cliente recibe el id para que soporte
// correlacione.
// ============================================================================
const express = require('express');
const request = require('supertest');

// Configuración de producción válida (la validación de arranque la exige).
const PRODUCCION = {
  NODE_ENV: 'production', AUTH_MODE: 'google',
  GOOGLE_CLIENT_ID: '123456789-abcdef.apps.googleusercontent.com',
  JWT_SECRET: 'K7mQp2vR9xL4nT8wY3zB6cF1hJ5sD0gA7eU2iO9kM4pV',
  SERVICE_TOKEN: 'Z3xN8bV5cM2qW7eR4tY1uI6oP9aS0dF3gH8jK5lQ2wE7',
  DATABASE_URL: 'postgresql://app_rw:S3cr3t0Real@db:5432/tipti_eval',
  CORS_ORIGINS: 'https://evaluacion.miempresa.com',
  SMTP_HOST: 'smtp.zoho.com', SMTP_PORT: '587', SMTP_SECURE: 'false',
  SMTP_FROM: 'evaluaciones@miempresa.com', APP_URL_PUBLICA: 'https://evaluacion.miempresa.com',
};

function appCon(entorno) {
  let app;
  const antes = { ...process.env };
  Object.assign(process.env, entorno);
  jest.isolateModules(() => {
    const { errorHandler, AppError } = require('../src/middleware/error');
    const { asignarPeticion } = require('../src/middleware/peticion');
    app = express();
    app.use(asignarPeticion);
    const router = express.Router();
    router.get('/usuarios/:cedula', () => {
      throw Object.assign(new Error('duplicate key value violates unique constraint "colaboradores_correo_key": ' +
        'Key (correo)=(ana.perez@tipti.market) already exists.'), { code: '23505' });
    });
    router.get('/raro', () => { throw new TypeError('Cannot read properties of undefined (reading "ana.perez")'); });
    router.get('/negocio', () => { throw new AppError(409, 'Ya existe un usuario con ese correo'); });
    app.use('/api', router);
    app.use(errorHandler);
  });
  process.env = antes;
  return app;
}

let log;
beforeEach(() => { log = jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => log.mockRestore());
const registrado = () => JSON.parse(log.mock.calls[0][1]);

describe('500 en producción', () => {
  const app = appCon(PRODUCCION);

  test('el log lleva código, id de petición, método y PATRÓN de ruta; nada del mensaje ni stack', async () => {
    const r = await request(app).get('/api/usuarios/1710001659');
    expect(r.status).toBe(500);
    const reg = registrado();
    expect(reg).toEqual({ evento: 'error_interno', peticion: r.headers['x-request-id'],
                          metodo: 'GET', ruta: '/usuarios/:cedula', codigo: '23505' });
    const texto = log.mock.calls.map((a) => a.join(' ')).join('\n');
    expect(texto).not.toMatch(/ana\.perez|duplicate key|1710001659|at /);
  });

  test('la respuesta es genérica y trae el id de petición para soporte', async () => {
    const r = await request(app).get('/api/usuarios/1');
    expect(r.body).toEqual({ error: 'Error interno del servidor', detalle: { peticion: r.headers['x-request-id'] } });
    expect(r.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('un error sin código registra el nombre de su clase, no el mensaje', async () => {
    await request(app).get('/api/raro');
    expect(registrado().codigo).toBe('TypeError');
    expect(JSON.stringify(registrado())).not.toMatch(/ana\.perez|Cannot read/);
  });

  test('un id de petición del cliente se ignora: siempre lo genera el servidor', async () => {
    const r = await request(app).get('/api/raro').set('X-Request-Id', 'elegido-por-el-cliente');
    expect(r.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(registrado().peticion).toBe(r.headers['x-request-id']);
  });

  test('un AppError sigue respondiendo su estado y su mensaje, sin log', async () => {
    const r = await request(app).get('/api/negocio');
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('Ya existe un usuario con ese correo');
    expect(log).not.toHaveBeenCalled();
  });
});

describe('500 fuera de producción', () => {
  const app = appCon({ NODE_ENV: 'development' });

  test('añade el stack, que en desarrollo sirve para depurar', async () => {
    await request(app).get('/api/usuarios/1');
    const reg = registrado();
    expect(reg.codigo).toBe('23505');
    expect(reg.stack).toMatch(/duplicate key/);
  });
});
