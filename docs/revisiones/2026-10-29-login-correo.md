# Revisión independiente de seguridad e integridad: login-correo

- Fecha: 2026-10-29.
- HEAD: `17b07feb7e06619e5b247d1aae540824cfb96d6d`.
- Alcance: cambios sin commitear contra ese HEAD, incluidos los archivos nuevos. Inventario inicial: 26 archivos modificados y 7 nuevos, identificado con `git status --short`, `git diff HEAD` y lectura de los nuevos. El informe se añade después de revisar ese inventario.
- Foco solicitado, copiado literalmente:

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> Tarea: login por codigo de correo configurable por instalacion (AUTH_MODE google|correo), segun docs/revisiones/2026-10-29-login-correo-plan.md (L1-L6 aprobados). Revisar:
> - services/loginCorreo.service.js y utils/codigoAcceso.util.js: enumeracion de cuentas (cuerpo, estado y TIEMPO de respuesta de solicitar y verificar; trabajo en segundo plano), hash HMAC con clave HKDF de JWT_SECRET (nunca el codigo en claro, ni en base, logs o bitacora), vencimiento de 10 min con la hora de la base, un solo uso, invalidacion al pedir otro, 5 intentos, comparacion en tiempo constante, revalidacion de la cuenta (activa, rol, dominio permitido incl. correos exactos) al verificar, vinculo con el correo, concurrencia (dos solicitudes o verificaciones simultaneas, orden de bloqueos), emision de sesion con emitirSesion y la generacion vigente
> - envio directo por correo.service fuera de la outbox (L1): que respete SMTP_DESTINATARIOS_PERMITIDOS y TLS, que un fallo no afecte a la respuesta ni filtre datos, contenido del correo
> - middleware/limitadores.js (limites por correo e IP, skip de limitadorAuth) y su orden en routes/index.js
> - montaje de rutas por NODE_ENV/AUTH_MODE (dev-login solo con NODE_ENV=test; en test las tres), config/validar.js (google|correo; con correo SMTP real autenticado con TLS; 'dev' rechazado fuera de test), config/env.js
> - db/schema.sql y db/migraciones/2026-10-29-codigos-acceso.sql: CHECK, indice unico parcial, permisos de app_rw y exclusion de analytics_ro, idempotencia, limpieza en el seed
> - metodo_acceso en GET /config-empresa y frontend/src/pages/Login.jsx (dos pasos, reenvio a los 60 s, avisos dentro del formulario, retirada de VITE_AUTH_MODE y del login de desarrollo), Dockerfile y compose (dev y e2e con NODE_ENV=test)
> - tests: tests/loginCorreo.test.js, tests/codigoAcceso.util.test.js, cambios en auth.rutas/config.validar/permisos, y la e2e tests/e2e/correo.pg.mjs: si comprueban lo que dicen
> - documentacion (README, CLAUDE.md, docs/despliegue.md, .env.example) frente al codigo

## Resultado

**3 hallazgos: 0 críticos, 0 altos, 3 medios y 0 bajos.** Las pruebas unitarias pasan, pero no acreditan ausencia de enumeración temporal ni vencimiento estricto bajo bloqueo; además se reprodujo una configuración admitida que inutiliza el acceso.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| LC-01 | Media | Verificar distingue temporalmente cuentas existentes e inexistentes | Ejecutado con el servicio real y base simulada con latencia; exposición en despliegue inferida |
| LC-02 | Media | Una espera por bloqueo permite aceptar un código ya vencido | Inferido del SQL y del inicio de la transacción; PostgreSQL no disponible |
| LC-03 | Media | AUTH_MODE con espacios pasa validación y elimina las rutas de acceso | Ejecutado: configuración de producción sin errores y solo `/auth/me` montada |

## LC-01 — Verificar distingue temporalmente cuentas existentes e inexistentes

- **Severidad:** media.
- **Ubicación:** `backend/src/services/loginCorreo.service.js:127`, `:134` y `:137`. Prueba insuficiente relacionada: `backend/tests/loginCorreo.test.js:204`.
- **Defecto:** para un correo inexistente se consulta la cuenta y se inserta auditoría: 2 consultas dentro del callback transaccional. Para una cuenta existente sin código se consulta además el código vigente y el último código: 4 consultas. Ambas respuestas son 401 y calculan/comparan HMAC, pero el trabajo de base y el bloqueo de la cuenta son distintos. Esto también alcanza a colaboradores sin rol y cuentas inactivas: se busca el código antes de decidir acceso.
- **Reproducción ejecutada:** desde `backend/`, pasar a `node` por stdin el siguiente script. No abre conexiones ni escribe archivos; sustituye dependencias solo en la memoria del proceso. La demora de 15 ms por consulta es artificial y explícita. BEGIN/COMMIT no se simulan: añadirlos a ambos caminos no elimina las dos consultas de diferencia.

```js
process.env.NODE_ENV = 'test';
const { performance } = require('node:perf_hooks');
const inject = (p, exports) => require.cache[require.resolve(p)] = {
  id: require.resolve(p), filename: require.resolve(p), loaded: true, exports
};
const account = { cedula: 'REVIEW', correo: 'existe@example.com',
  rol: 'evaluador', activo_app: true, sesion_generacion: 1 };
let count = 0;
const query = async (sql, p) => {
  count++;
  await new Promise(r => setTimeout(r, 15));
  if (sql.includes('FROM colaboradores'))
    return { rows: p[0] === account.correo ? [account] : [] };
  return { rows: [] };
};
inject('./src/config/db', { tx: async fn => fn({ query }) });
inject('./src/services/correo.service', { enviar: async () => {} });
inject('./src/services/auth.service', { emitirSesion: () => ({}) });
const svc = require('./src/services/loginCorreo.service');
(async () => {
  await svc.verificar('warmup@example.com', '123456').catch(() => {});
  const results = {};
  for (let i = 0; i < 10; i++) {
    for (const email of ['noexiste@example.com', account.correo]) {
      count = 0;
      const t = performance.now();
      let status;
      try { await svc.verificar(email, '123456'); }
      catch (e) { status = e.status; }
      (results[email] ??= []).push({ queries: count,
        ms: performance.now() - t, status });
    }
  }
  for (const [email, a] of Object.entries(results)) {
    const times = a.map(x => x.ms).sort((a, b) => a - b);
    console.log(JSON.stringify({ email, n: a.length,
      queries: a[0].queries, medianMs: Math.round((times[4] + times[5]) / 2),
      statuses: [...new Set(a.map(x => x.status))] }));
  }
})();
```

Salida observada:

```text
{"email":"noexiste@example.com","n":10,"queries":2,"medianMs":32,"statuses":[401]}
{"email":"existe@example.com","n":10,"queries":4,"medianMs":70,"statuses":[401]}
```

- **Impacto:** un cliente sin sesión puede intentar distinguir correos registrados mediante tiempos de verificación, sin conocer un código válido. El límite por correo reduce las muestras por ventana, pero no iguala los caminos. No se midió la capacidad de clasificación en una instalación real: los milisegundos anteriores corresponden exclusivamente al experimento simulado.
- **Corrección propuesta:** homogeneizar el trabajo y las esperas de los caminos negativos, evitar consultas adicionales solo para clasificar el motivo de auditoría y diseñar una mitigación temporal que también contemple la espera de bloqueos. Verificar estadísticamente por HTTP los casos inexistente, existente sin código, inactivo, sin rol y código incorrecto con base real. Un retardo mínimo por sí solo no protege frente a esperas de base mayores que ese mínimo.
- **Arquitectura y pruebas:** contradice el objetivo de «Sin enumeración» de `CLAUDE.md` y el requisito temporal de 2.2 del plan. El test titulado «tiempo constante» solo espía una llamada a `timingSafeEqual`; no mide la duración del servicio y ni siquiera ejecuta el caso sin código de una cuenta existente en ese test.

## LC-02 — El vencimiento usa la hora anterior a la espera por bloqueo

- **Severidad:** media.
- **Ubicación:** `backend/src/services/loginCorreo.service.js:128`; dependencia `backend/src/config/db.js:24` (BEGIN antes del callback) y bloqueo de cuenta en `backend/src/services/loginCorreo.service.js:58`.
- **Evidencia inferida:** PostgreSQL mantiene `now()` en la hora de inicio de la transacción. La verificación empieza una transacción, espera `FOR UPDATE` sobre la cuenta y después decide `expira_en > now()`. Si el código vence durante la espera, sigue apareciendo en plazo. No hay una segunda comprobación de caducidad al consumirlo ni un plazo de bloqueo en este servicio. La sesión usa la generación actual, pero eso no corrige el reloj congelado.
- **Reproducción propuesta, no ejecutada:** en una base desechable, crear una cuenta activa de dominio permitido y pedir un código con `procesarSolicitud`, capturando el transporte. Como superusuario, dejar ese código con un segundo de vigencia, conservando el CHECK:

```sql
WITH reloj AS (SELECT clock_timestamp() AS t)
UPDATE public.codigos_acceso
   SET creado_en = reloj.t - interval '599 seconds',
       expira_en = reloj.t + interval '1 second'
  FROM reloj
 WHERE cedula = '<cedula-de-prueba>'
   AND usado_en IS NULL AND invalidado_en IS NULL;
BEGIN;
SELECT cedula FROM public.colaboradores
 WHERE cedula = '<cedula-de-prueba>' FOR UPDATE;
```

Inmediatamente, en otro proceso, llamar `svc.verificar(correo, codigoCorrecto)` contra esa misma base desechable. Mantener el bloqueo 3 segundos y hacer COMMIT en la primera conexión. La transacción de verificar debe haber comenzado antes de vencer el segundo de margen. **Resultado deducido:** devuelve sesión aunque `clock_timestamp()` ya supere `expira_en`, y marca usado con el `now()` antiguo. **Salida observada:** ninguna; no se ejecutó en PostgreSQL. Docker respondió `permission denied while trying to connect to the docker API at npipe:////./pipe/docker_engine`.
- **Impacto:** se amplía la ventana efectiva de uso de un código por el tiempo de espera. Puede darse durante cargas o sincronizaciones que retienen colaboradores; no requiere que la cuenta cambie. No se demostró que un atacante externo pueda imponer por sí solo una espera arbitraria.
- **Corrección propuesta:** tras adquirir los bloqueos, consultar la hora real de la base con `clock_timestamp()` y consumir mediante una condición que vuelva a exigir `expira_en > clock_timestamp()`. Acotar las esperas. Usar coherentemente la hora elegida al crear el código y comprobar el CHECK para evitar fechas de creación incoherentes. Añadir una comprobación con base real que atraviese el vencimiento mientras espera una fila bloqueada.
- **Arquitectura y pruebas:** incumple la vigencia efectiva de 10 minutos declarada en `CLAUDE.md`. La prueba unitaria avanza un reloj antes de verificar; la e2e atrasa fechas antes de verificar. Ninguna hace vencer el código durante una espera transaccional.

## LC-03 — AUTH_MODE admitido con espacios deja sin acceso a toda la instalación

- **Severidad:** media.
- **Ubicación:** `backend/src/config/validar.js:218`, `backend/src/config/env.js:76`, `backend/src/routes/index.js:52` y `:59`.
- **Defecto:** el validador decide sobre `.trim()`, pero `env.js` exporta el valor original. Las rutas y el frontend comparan con cadenas exactas. Un valor citado como `" correo "` pasa el arranque, pero no corresponde a ninguna puerta de entrada.
- **Reproducción ejecutada:** desde `backend/`, pasar a `node` por stdin este script. Usa exclusivamente valores sintéticos; la base apunta al puerto 1 y no se consulta. El entorno solo cambia dentro de ese proceso:

```js
Object.assign(process.env, {
  NODE_ENV: 'production', AUTH_MODE: ' correo ',
  JWT_SECRET: 'J'.repeat(40), SERVICE_TOKEN: 'S'.repeat(40),
  DATABASE_URL: 'postgresql://app_rw:OnlyTestSecure@127.0.0.1:1/disposable',
  CORS_ORIGINS: 'https://eval.example.com', SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: '587', SMTP_SECURE: 'false', SMTP_USER: 'test@example.com',
  SMTP_PASS: 'only-test', SMTP_FROM: 'test@example.com',
  APP_URL_PUBLICA: 'https://eval.example.com', SMTP_DESTINATARIOS_PERMITIDOS: ''
});
const v = require('./src/config/validar');
console.log('errores:', JSON.stringify(v.validarConfiguracion(process.env)));
const env = require('./src/config/env');
const router = require('./src/routes');
console.log('AUTH_MODE exportado:', JSON.stringify(env.AUTH_MODE));
console.log('rutas auth:', router.stack
  .filter(x => x.route?.path.startsWith('/auth/')).map(x => x.route.path));
require('./src/middleware/limitadores').todos.forEach(l => l.store?.shutdown?.());
require('./src/config/db').pool.end();
```

Salida observada:

```text
errores: []
AUTH_MODE exportado: " correo "
rutas auth: [ '/auth/me' ]
```

- **Impacto:** indisponibilidad del inicio de sesión para toda la instalación con una configuración que el backend declara válida. Además `metodo_acceso` devuelve la cadena con espacios y `Login.jsx` no dibuja ninguno de los dos formularios. Esa consecuencia visual se infiere del JSX; no se ejecutó un navegador.
- **Corrección propuesta:** normalizar AUTH_MODE una sola vez y usar el mismo valor en validación, exportación, publicación de configuración y montaje; alternativamente rechazar explícitamente los espacios. Cubrir valores con espacios tanto en desarrollo como en producción.
- **Arquitectura:** contradice «El arranque falla antes que arrancar inseguro» en su exigencia de configuración coherente y «Un método de acceso por instalación»: arranca sin montar ninguno.

## Lo comprobado sin hallazgos

Se distingue evidencia ejecutada de propiedades confirmadas solo por lectura:

- **Ejecutado, conjunto unitario:** 39 suites, 1.301 pruebas, todas correctas. Incluye generación y HMAC, rutas por entorno, validación, permisos, matriz RBAC y las nuevas pruebas del servicio. El resultado acredita sus aserciones, con los límites que se detallan abajo.
- **Ejecutado con simulación de base:** `loginCorreo.test.js` cubre la misma respuesta de solicitud para cuenta válida, inexistente, inactiva, sin rol y dominio excluido; solo envía para la válida. Comprueba correo exacto permitido, invalidación al reenviar después de 60 s, rechazo temprano, agotamiento tras 5 fallos, uso único, cambio de correo y desactivación. Verifica JWT firmado con `gen: 7` y los datos públicos esperados. No son pruebas de concurrencia SQL.
- **Lectura y pruebas unitarias:** `codigoAcceso.util.js` usa `crypto.randomInt`, HKDF-SHA256 con etiqueta propia y HMAC-SHA256 ligado a cédula, correo normalizado y código. `timingSafeEqual` compara huellas de 32 bytes. El INSERT guarda únicamente la huella, sin columna de código. No se encontró el código ni el hash entre los argumentos de bitácora o los logs del nuevo servicio. La plantilla contiene código, sistema y vigencia, sin nombre, cédula, rol o enlace de la cuenta. La ausencia de una cadena decimal en el hexadecimal de un hash, comprobada por algunos tests, no demuestra por sí sola confidencialidad: la evidencia relevante es el algoritmo y lo que se persiste.
- **Lectura y prueba del programador:** `solicitar()` valida el formato y programa con `setImmediate`; devuelve el mensaje sin esperar base ni SMTP. El controlador escribe 202 inmediatamente. El test confirma que todavía no llamó `db.tx` al devolver. No se midió su distribución de tiempos por HTTP bajo carga real.
- **Lectura:** el envío llama a `correo.service.enviar` después del COMMIT y no usa outbox. Ese transporte aplica la lista de destinatarios antes del envío; en producción impone TLS, verificación de certificado y plazo total con cierre de socket. No registra el cuerpo en modo consola. El nuevo servicio captura rechazos del envío y del trabajo asíncrono sin trasladarlos a la respuesta ya emitida. El test de destinatario rechazado simula `EDESTINO_NO_PERMITIDO`; la suite existente del transporte también pasó. No se envió ningún correo real.
- **Lectura:** solicitar y verificar bloquean primero la cuenta y después sus códigos; dos solicitudes sobre la misma cuenta se serializan por esa fila. Verificar marca el código usado e inserta bitácora en la misma transacción; un fallo de transacción impide devolver la sesión. La cuenta bloqueada aporta rol, actividad, correo y generación a `emitirSesion`; el código correcto vuelve a exigir acceso y dominios/correos exactos. Los caminos nuevos no piden otra conexión del pool dentro de la transacción. La serialización con PostgreSQL real queda pendiente.
- **Lectura y pruebas HTTP unitarias:** límites de solicitud por correo 5/h y verificación 10/15 min comprobados por los tests. Por lectura, límites IP de 20 y 30 por 15 min, respectivamente, antes de los controladores; el limitador general omite `/correo/*`. El techo global por IP sigue montado. Almacenes en memoria por proceso, como se documenta. No hay test nuevo que agote específicamente los dos límites por IP.
- **Lectura y pruebas de montaje:** para modos canónicos, desarrollo monta solo el elegido y no dev-login; test monta los tres. La defensa del servicio dev-login también exige test. El compose principal mantiene `NODE_ENV: development`; el compose e2e usa `NODE_ENV: test`. El plan coincide con esa separación; la mención a dev y e2e en el foco no se tomó como autorización para habilitar dev-login en desarrollo.
- **Lectura y validación unitaria:** en producción, correo exige SMTP no de captura y autenticado; SMTP_PASS acompaña al usuario y el transporte impone TLS. `dev` se rechaza fuera de test. La excepción de normalización se recoge en LC-03.
- **Lectura SQL:** esquema y migración contienen CHECK de longitud de hash, intentos 0..5, vigencia positiva de hasta 10 min y exclusión de usado/invalidado simultáneos. Índice único parcial por cédula; permisos de tabla/secuencia para app_rw y REVOKE para analytics_ro. La migración usa transacción y DDL repetible sobre el esquema esperado. El seed elimina códigos antes de colaboradores. No se ejecutaron CHECK, privilegios ni doble aplicación de migración.
- **Lectura y tests de proyección:** `/config-empresa` incorpora metodo_acceso conservando proyección pública y exclusión de correos exactos/metadatos privados. El JSX implementa dos pasos, avisos dentro del formulario y reenvío deshabilitado durante 60 s; retira accesos de desarrollo. `rg -n VITE_AUTH_MODE frontend docker-compose.yml docker-compose.e2e.yml` no encontró coincidencias. Dockerfile y compose solo conservan el build arg de client ID de Google. No se probó interacción de navegador.
- **Documentación:** README, `.env.example` y despliegue describen el acceso por correo y la diferencia Mailpit/SMTP real. La nueva decisión de CLAUDE refleja HMAC, envío directo y sesión compartida. Hay texto histórico desactualizado en CLAUDE que aún habla de compilar el login de desarrollo según AUTH_MODE; prevalece su decisión nueva de configuración en ejecución. La e2e implementada difiere del plan en que captura mensajes sustituyendo el transporte en memoria: no hay Mailpit en su compose. Se registra como límite de cobertura, sin afirmar entrega SMTP.

## Validación realizada y límites

### Comandos y resultados

1. `git status --short`, `git rev-parse HEAD`, `git diff HEAD --stat` y `git diff HEAD`: inventario de 33 archivos de entrada; diff de los 26 modificados con 457 inserciones y 162 eliminaciones. Los 7 nuevos se leyeron directamente. Se leyeron los archivos tocados completos y las dependencias necesarias; las lecturas grandes se dividieron en fragmentos.
2. Desde `backend/`: `npm test -- --runInBand --coverageDirectory=$env:TEMP/tipti-login-review-coverage`. **39/39 suites, 1301/1301 tests, 0 snapshots; 28,026 s; salida 0.** La cobertura se dirigió fuera del repositorio.
3. Desde `frontend/`: `npm run build -- --outDir $env:TEMP/tipti-login-review-build`. **Salida 1 antes de compilar:** esbuild no pudo cargar `frontend/vite.config.js`, con `Cannot read directory "../../..": Access is denied` y `Could not resolve ...vite.config.js`. No se atribuye a un defecto del cambio ni se declara build correcto.
4. `docker version --format '{{.Server.Version}}'` y `docker image ls postgres --format '{{.Repository}}:{{.Tag}}'`: acceso denegado a configuración de Docker y al motor. **0 comprobaciones ejecutadas contra PostgreSQL/Docker**; no se lanzó `npm run test:rbac`, ya que la dependencia necesaria no era accesible.
5. Scripts Node por stdin de LC-01 y LC-03: servicio real con base simulada en LC-01, montaje real de router y validación de producción en LC-03. Ninguno consulta la base de desarrollo. LC-01 tuvo una primera ejecución de 2 casos (61/92 ms, mismas 2/4 consultas) y una segunda de 20 mediciones tras calentamiento (medianas 32/70 ms); se conserva el script de la segunda.
6. Búsquedas `rg` de rutas, bloqueos, borrados, configuración y VITE_AUTH_MODE; comprobación posterior con `git status --short`. El directorio temporal de cobertura se eliminó con Node tras verificar destino bajo el directorio temporal y ausencia de enlace simbólico. El directorio de build no llegó a crearse. No se crearon scripts temporales persistentes ni tablas/bases. No se modificó código, configuración o datos de desarrollo, ni se hicieron commits.

### Cobertura que no debe darse por demostrada

- La e2e `correo.pg.mjs` se revisó, pero no se ejecutó. Sus aserciones sobre índice, reuso y tres verificaciones concurrentes son pertinentes; no prueban dos solicitudes simultáneas, intentos fallidos concurrentes, la migración aplicada dos veces ni expiración durante bloqueos.
- Esa e2e sustituye `correo.service.enviar` y el programador, llama directamente al servicio para el camino exitoso y comprueba por HTTP solo respuestas negativas/solicitudes. No completa petición HTTP → trabajo asíncrono → SMTP/Mailpit → lectura del mensaje → verificación HTTP → uso de sesión protegida. Tampoco mide tiempos.
- No se probaron un servidor SMTP real, entrega final a buzón, cambios de rol/dominio concurrentes, latencias bajo carga, procesos múltiples ni un navegador. La revalidación de rol y dominio se constató por código; la prueba nueva ejecutada de revocación intermedia cubre desactivación, no esas dos variantes.
- La aceptación de un código vencido bajo bloqueo (LC-02) requiere comprobación manual en PostgreSQL desechable con los pasos indicados; queda explícitamente como inferencia. La disponibilidad de esa base no se suplió usando ni alterando la base de desarrollo.
- Los cambios revisados **sí incluyen `db/schema.sql` y `db/seed/seed.py`**. Este informe no los modifica ni ejecuta el seed. Para verificar una base existente debe aplicarse y repetirse la migración en un entorno desechable; no se requiere borrar la base de desarrollo para continuar esta revisión.
