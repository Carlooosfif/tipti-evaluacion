# Segunda revisión independiente: login-correo

- **Fecha:** 2026-10-30.
- **HEAD:** `17b07feb7e06619e5b247d1aae540824cfb96d6d`.
- **Alcance:** cambios sin commitear contra ese HEAD, incluidos archivos nuevos. Inventario inicial: 26 modificados y 8 nuevos; este informe se añade después. Segunda pasada limitada a las correcciones de LC-01, LC-02 y LC-03 y sus pruebas. La lectura de los demás archivos tocados sirve de contexto; no constituye una nueva auditoría integral de funcionalidades ajenas a esas correcciones.
- **Foco solicitado, copiado literalmente:**

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> Segunda pasada: verificar SOLO las correcciones de LC-01, LC-02 y LC-03 de docs/revisiones/2026-10-29-login-correo.md.
> - LC-01: backend/src/services/loginCorreo.service.js verificarEnTx: si todos los caminos (sin cuenta, sin rol, inactiva, sin codigo, codigo incorrecto, agotado, vencido, correcto) ejecutan las mismas sentencias en el mismo orden; el piso PISO_MS de verificar() con exito y sin el; diferencias de tiempo residuales que queden
> - LC-02: decision de vencimiento con clock_timestamp() tras los bloqueos y su re-exigencia en el UPDATE de consumo; lock_timeout y el tratamiento de 55P03; coherencia con el CHECK de vigencia
> - LC-03: normalizacion de AUTH_MODE en config/env.js y su uso coherente en validar.js, rutas y metodo_acceso
> - tests nuevos en tests/loginCorreo.test.js (LC-01, LC-02, 55P03, piso), tests/auth.rutas.test.js (LC-03) y la comprobacion LC-02 de tests/e2e/correo.pg.mjs: si comprueban lo que dicen

## Resultado

**2 hallazgos: 0 críticos, 0 altos, 2 medios y 0 bajos.** LC-01 homogeneiza las sentencias pero conserva un canal temporal bajo contención; LC-03 corrige el montaje con espacios pero deja una validación incoherente de Google. LC-02 contiene la defensa de consumo necesaria por lectura y pasa las pruebas simuladas; su confirmación en PostgreSQL sigue pendiente por falta de acceso a Docker.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| LC2-01 | Media | El piso de 300 ms no oculta esperas por cuenta superiores al piso | Ejecutado con servicio real y espera artificial; explotación en despliegue inferida |
| LC2-02 | Media | AUTH_MODE con espacios omite la exigencia del client ID de Google en producción | Ejecutado con configuración sintética y montaje real del router |

## LC2-01 — Subsiste la diferencia temporal bajo bloqueo de una cuenta

- **Severidad:** media. Residuo de LC-01.
- **Ubicación:** `backend/src/services/loginCorreo.service.js:135`, `:192`, `:193` y `:221`; bloqueo de cuenta en `:57`.
- **Defecto:** seis sentencias iguales no implican igual espera. La búsqueda de una cuenta existente toma su bloqueo de fila; la de un correo inexistente no espera ese bloqueo. El piso es 300 ms y `lock_timeout` admite 5 s por adquisición de bloqueo. Al superar el piso, `esperarHasta` deja salir la respuesta enseguida. Incluso un timeout convertido correctamente en 401 conserva aproximadamente los cinco segundos que lo provocaron. No se necesita acertar el código.
- **Reproducción ejecutada:** desde `backend/`, enviar este JavaScript a `node` por stdin (`@' ... '@ | node` en PowerShell). Dependencias sustituidas solo en memoria, sin conexión a PostgreSQL. Se conserva el piso predeterminado de producción; los 600 ms son una simulación explícita de espera en la consulta de una cuenta existente.

```js
process.env.NODE_ENV = 'test';
const inject = (p, exports) => {
  const id = require.resolve(p);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
const a = { cedula: 'REVIEW', correo: 'existe@example.com',
  rol: 'evaluador', activo_app: true, sesion_generacion: 1 };
let waits = false, seq = [];
inject('./src/config/db', { tx: async fn => fn({
  query: async (sql, p) => {
    seq.push(sql.replace(/\s+/g, ' ').trim().slice(0, 40));
    if (sql.includes('FROM colaboradores') && p[0] === a.correo) {
      if (waits) await new Promise(r => setTimeout(r, 600));
      return { rows: [a] };
    }
    return { rows: [], rowCount: 0 };
  }
}) });
inject('./src/services/correo.service', {});
inject('./src/services/auth.service', { emitirSesion: () => ({}) });
const s = require('./src/services/loginCorreo.service');
(async () => {
  for (waits of [false, true]) {
    for (const correo of ['nadie@example.com', a.correo]) {
      seq = [];
      const t = performance.now();
      let status;
      try { await s.verificar(correo, '123456'); }
      catch (e) { status = e.status; }
      console.log(JSON.stringify({ waits, correo, status,
        ms: Math.round(performance.now() - t), queries: seq.length }));
    }
  }
})();
```

**Salida observada:**

```text
{"waits":false,"correo":"nadie@example.com","status":401,"ms":310,"queries":6}
{"waits":false,"correo":"existe@example.com","status":401,"ms":313,"queries":6}
{"waits":true,"correo":"nadie@example.com","status":401,"ms":310,"queries":6}
{"waits":true,"correo":"existe@example.com","status":401,"ms":623,"queries":6}
```

- **Impacto concreto:** durante operaciones que retienen cuentas o verificaciones concurrentes sobre ellas, un cliente sin sesión puede obtener indicios temporales de existencia o actividad del correo. Los límites reducen muestras, pero no eliminan la diferencia. Los resultados anteriores prueban la respuesta del servicio ante latencia selectiva; **no** prueban una tasa de clasificación por HTTP ni que un atacante externo pueda imponer por sí solo un bloqueo de 600 ms en una instalación real.
- **Corrección propuesta:** diseñar una política temporal que cubra también contención: presupuesto absoluto de la operación de base inferior al instante común de respuesta, cancelación efectiva y misma respuesta al agotarlo. El presupuesto debe incluir conexión, consultas y cierre transaccional; `lock_timeout` por sí solo no lo hace. Otra alternativa requiere eliminar o desacoplar la espera selectiva de filas sin perder la atomicidad del consumo. Verificar después por HTTP con PostgreSQL y bloqueos controlados, incluidos inexistente, sin rol, inactiva y código incorrecto. Subir únicamente el piso sin acotar todo el trabajo no ofrece esa garantía.
- **Arquitectura y prueba:** permanece una excepción al objetivo «Sin enumeración» de `CLAUDE.md` y al cierre solicitado de LC-01. El test del piso solo ejercita operaciones rápidas; no mide esperas que lo superen.

## LC2-02 — La normalización permite omitir la validación de Google

- **Severidad:** media. Residuo de LC-03.
- **Ubicación:** `backend/src/config/validar.js:255` y `:258`; normalización en `backend/src/config/env.js:79` y `backend/src/config/validar.js:218`.
- **Defecto:** la admisión del método usa `metodo = env.AUTH_MODE.trim()`, y el módulo de entorno exporta ese modo limpio. Sin embargo, las dos condiciones que exigen presencia y formato de `GOOGLE_CLIENT_ID` siguen comparando `env.AUTH_MODE === 'google'` sobre el texto original. Por tanto, `AUTH_MODE=' google '` selecciona Google en rutas y configuración pública, pero omite sus requisitos de arranque.
- **Reproducción ejecutada:** desde `backend/`, ejecutar por stdin con `node` el siguiente script. Solo valores sintéticos; no consulta la base ni Google.

```js
const { validarConfiguracion: v } = require('./src/config/validar');
const base = {
  NODE_ENV: 'production', JWT_SECRET: 'J'.repeat(40),
  SERVICE_TOKEN: 'S'.repeat(40),
  DATABASE_URL: 'postgresql://app:SecureOnly@127.0.0.1:1/disposable',
  CORS_ORIGINS: 'https://eval.example.com',
  SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587', SMTP_SECURE: 'false',
  SMTP_USER: 'test@example.com', SMTP_PASS: 'only-test',
  SMTP_FROM: 'test@example.com', APP_URL_PUBLICA: 'https://eval.example.com',
  SMTP_DESTINATARIOS_PERMITIDOS: ''
};
for (const AUTH_MODE of ['google', ' google ', ' correo ']) {
  for (const GOOGLE_CLIENT_ID of ['', 'invalid']) {
    console.log(JSON.stringify({ AUTH_MODE, GOOGLE_CLIENT_ID,
      errores: v({ ...base, AUTH_MODE, GOOGLE_CLIENT_ID }).map(e => e.variable) }));
  }
}
Object.assign(process.env, base, { AUTH_MODE: ' google ', GOOGLE_CLIENT_ID: '' });
const env = require('./src/config/env');
const routes = require('./src/routes');
console.log('exportado', env.AUTH_MODE, 'rutas', routes.stack
  .filter(x => x.route?.path.startsWith('/auth/')).map(x => x.route.path));
require('./src/middleware/limitadores').todos.forEach(l => l.store?.shutdown?.());
require('./src/config/db').pool.end();
```

**Salida observada del validador y del montaje:**

```text
{"AUTH_MODE":"google","GOOGLE_CLIENT_ID":"","errores":["GOOGLE_CLIENT_ID"]}
{"AUTH_MODE":"google","GOOGLE_CLIENT_ID":"invalid","errores":["GOOGLE_CLIENT_ID"]}
{"AUTH_MODE":" google ","GOOGLE_CLIENT_ID":"","errores":[]}
{"AUTH_MODE":" google ","GOOGLE_CLIENT_ID":"invalid","errores":[]}
{"AUTH_MODE":" correo ","GOOGLE_CLIENT_ID":"","errores":[]}
{"AUTH_MODE":" correo ","GOOGLE_CLIENT_ID":"invalid","errores":[]}
exportado google rutas [ '/auth/google', '/auth/me' ]
```

- **Impacto concreto:** la instalación arranca en producción con su único método de acceso sin configurar. Con client ID vacío, `verificarIdentidadGoogle` responde 503 para un intento que incluya token; con formato inválido, no hay una audiencia de Google utilizable. Esas respuestas se deducen del servicio; no se contactó Google. No se encontró una vía para entrar sin credenciales: el defecto es indisponibilidad y omisión de validación.
- **Corrección propuesta:** usar `metodo` también en las dos condiciones de Google, o compartir una función de normalización entre validación y exportación. Añadir casos de producción para ambos modos con espacios, con client ID válido, vacío e inválido; comprobar también `metodo_acceso` por HTTP.
- **Arquitectura y prueba:** contradice «El arranque falla antes que arrancar inseguro» en su exigencia de configuración coherente y el requisito documentado de Google. El test LC-03 nuevo solo usa correo en desarrollo, por lo que no alcanza este defecto. Su título dice «la publica limpia», pero no solicita `/config-empresa` ni comprueba ese campo.

## Lo comprobado sin hallazgos

### LC-01: secuencia y piso en operaciones rápidas

**Ejecutado:** suite nueva y comprobación independiente por stdin con servicio real y dependencias de base/SMTP/emisión de sesión sustituidas en memoria. Esta última comparó las **cadenas SQL completas**, sin truncarlas, para nueve escenarios. Se construyó una huella real con `codigoAcceso.util.huella`, el secreto de test y código `123456`; el código incorrecto fue `000000`. Los resultados fueron:

| Escenario | Estado del servicio | Sentencias | Idénticas y en igual orden | Duración observada |
|---|---|---|---|---|
| Sin cuenta | 401 | 6 | Sí | 300 ms |
| Sin rol, código correcto | 401 | 6 | Sí | 311 ms |
| Inactiva, código correcto | 401 | 6 | Sí | 309 ms |
| Sin código | 401 | 6 | Sí | 309 ms |
| Código incorrecto | 401 | 6 | Sí | 311 ms |
| Agotado, invalidado e intentos=5 | 401 | 6 | Sí | 310 ms |
| Vencido | 401 | 6 | Sí | 312 ms |
| Correcto | 200, sesión sintética | 6 | Sí | 311 ms |
| Lectura en plazo, UPDATE devuelve 0 | 401 | 6 | Sí | 311 ms |

Secuencia comprobada: `SET LOCAL lock_timeout`, SELECT de cuenta, SELECT del último código, SELECT de dominios, UPDATE de código, INSERT de bitácora. Los parámetros y el trabajo efectivo cambian, pero no las sentencias. En éxito se auditó `login_correo`; en los otros casos `login_correo_fallido` con el motivo correspondiente. El piso predeterminado de 300 ms se conservó para esta ejecución, también en éxito. El test del repositorio usa 200 ms y tolera 190 ms; por sí solo no fija el valor predeterminado ni demuestra un mínimo estricto de 200 ms.

**Lectura:** esos ocho caminos no contienen consultas adicionales ni retornos anteriores a la auditoría; BEGIN/COMMIT los añade el mismo `db.tx`. Los errores de SQL y 55P03 interrumpen la secuencia y revierten, como corresponde. Un cuerpo mal formado produce 400 antes del piso; depende del formato enviado, no de la existencia de cuenta. El canal residual bajo contención se registra en LC2-01.

### LC-02: consumo condicionado y tratamiento del bloqueo

- **Lectura:** `verificarEnTx` fija `SET LOCAL lock_timeout = '5s'` antes de buscar la cuenta; lee `expira_en > clock_timestamp()` y el UPDATE exige nuevamente `expira_en > clock_timestamp()` cuando `$4` pide consumir. Si el UPDATE devuelve cero filas, no emite sesión y audita vencido. Así el consumo no depende únicamente de la hora congelada de `now()` al inicio de la transacción.
- **Matiz de lectura:** no debe suponerse que la expresión de la lista SELECT se evalúa necesariamente después de adquirir el bloqueo de la propia fila de código; la protección decisiva es la condición temporal del UPDATE posterior. No se confirmó el plan de ejecución en PostgreSQL. El bloqueo de la cuenta sí precede a esa consulta por orden de llamadas.
- **Ejecutado con simulación:** el test LC-02 avanza once minutos tras devolver la lectura y comprueba 401, `usado_en` nulo y motivo vencido. La comprobación independiente de `rowCount=0` también produjo ese rechazo. Esto verifica la reacción del JavaScript al resultado de base, no la ejecución del predicado SQL.
- **Ejecutado con simulación:** el test de 55P03 pasa y devuelve exactamente estado 401 y `RECHAZO`. **Lectura:** `db.tx` hace ROLLBACK antes de propagarlo; `verificar` lo traduce a rechazo y ejecuta el piso en `finally`. No se emite sesión. Ese fallo no inserta auditoría transaccional: la transacción abortó. El límite de 5 s es por espera de bloqueo, no un plazo absoluto de toda la operación ni del pool.
- **Lectura de esquema/migración:** ambos CHECK de vigencia exigen duración positiva y como máximo diez minutos. El INSERT usa `creado_en DEFAULT now()` y `expira_en = now() + 10 min`, coherentes dentro de la transacción. Consumir no cambia esas fechas. La e2e ajusta ambas mediante un único reloj en CTE: `t-599 s` y `t+1 s`, exactamente 600 s; no introduce un vencimiento incompatible con el CHECK.

### LC-03: exportación, rutas y configuración pública

- **Ejecutado por las suites:** correo con espacios en desarrollo monta sus rutas (400 por cuerpo vacío), Google y dev-login responden 404; modos canónicos mantienen el montaje previsto. Test monta las tres vías.
- **Ejecutado independientemente:** con `AUTH_MODE=' correo '`, `NODE_ENV=test` y `empresa.repo.obtener` sustituido solo en memoria por una configuración sintética, `empresa.service.obtener()` devolvió `metodo_acceso="correo"`. No abrió conexión de base. Con Google y espacios en producción el montaje real también usa el modo limpio, como demuestra LC2-02.
- **Lectura:** `empresa.service.publica` importa el mismo `AUTH_MODE` que las rutas; el JSX compara con `google` o `correo`. El defecto original de no montar ninguna puerta con correo y espacios está corregido. La normalización incompleta de los requisitos de Google sigue en LC2-02.

## Validación realizada y límites

### Comandos y resultados

1. `git status --short`, `git diff HEAD`, `git diff HEAD --stat`, `git rev-parse HEAD` y búsquedas `rg`: inventario y comparación contra HEAD. Las salidas grandes se volvieron a leer por archivos y fragmentos. Se leyeron completos los archivos tocados, incluidos los nuevos y el informe previo, y las dependencias necesarias de transacción y sesión. Los cambios generales contienen **467 inserciones y 162 eliminaciones en 26 archivos ya rastreados**; los ocho nuevos no aparecen en ese diff. El análisis de defectos se mantuvo en la segunda pasada solicitada.
2. Desde `backend/`: `npm test -- --runInBand --coverage=false`. **39/39 suites, 1306/1306 pruebas, 0 snapshots, 31,013 s; salida 0.** Se desactivó cobertura para evitar generar archivos en el repositorio. Pasar tests no demuestra las propiedades que sus simuladores dan por supuestas.
3. Desde `frontend/`: `npm run build -- --outDir "$env:TEMP/tipti-review-20261030-build"`. **Salida 1**, dos errores de esbuild al cargar Vite: `Cannot read directory "../../..": Access is denied` y `Could not resolve ...frontend\\vite.config.js`. No hubo compilación ni evidencia de fallo funcional del JSX. `Test-Path` confirmó que el directorio de salida no se creó.
4. `docker version --format '{{.Server.Version}}'`: acceso denegado al archivo de configuración y al motor `npipe:////./pipe/docker_engine`. **Cero pruebas PostgreSQL ejecutadas.** No se lanzó `npm run test:rbac` porque no podía acceder a su dependencia Docker; no se levantó ni destruyó ninguna pila.
5. Scripts Node por stdin: cuatro mediciones con espera artificial de LC2-01; seis combinaciones de validación y montaje de producción de LC2-02; nueve caminos comparando SQL completo y piso predeterminado; proyección pública de correo normalizado con repositorio simulado. Ninguno envió correo ni alteró datos. En la primera ejecución del script de configuración hubo además un intento de lectura contra el destino sintético `127.0.0.1:1/disposable`, que falló y no devolvió datos; nunca apuntó a la base de desarrollo. Los scripts de reproducción conservados arriba omiten esa lectura innecesaria.
6. Comprobaciones de estado antes y después del trabajo: no se modificó código, pruebas, configuración, seed ni datos; no hubo commits. Solo se escribió este informe. No se crearon scripts, tablas, bases ni datos temporales persistentes que requirieran limpieza.

### Qué acreditan realmente las pruebas nuevas

- **LC-01, secuencia (`loginCorreo.test.js:203`):** compara solo los primeros 40 caracteres normalizados de cada sentencia. No detectaría diferencias posteriores en WHERE o expresiones. Incluye seis caminos; faltan agotado y vencido en esa comparación concreta, y sin rol/inactiva se prueban sin código. La comprobación independiente descrita arriba amplía esos casos y compara SQL completo. La homogeneidad actual se confirma; el test es menos fuerte que su título.
- **Piso (`:227`):** prueba éxito y sin cuenta con base rápida, piso sustituido por 200 ms y tolerancia de 10 ms. No prueba piso bajo 55P03, temporizador de 300 ms por defecto ni comportamiento bajo contención o carga. El script independiente comprobó el valor por defecto en los nueve casos rápidos.
- **LC-02 (`:241`):** el simulador de UPDATE (`:69–74`) devuelve cero por vencimiento basándose en parámetros y su reloj interno, sin comprobar que el texto SQL incluya `expira_en > clock_timestamp()`. Por lectura, quitar esa condición del SQL dejaría esa prueba verde: el simulador seguiría rechazando. No se ejecutó esa mutación. Hace falta una comprobación SQL real que venza después de leer el código y antes de consumirlo, o al menos una aserción específica del predicado además de la prueba funcional.
- **55P03 (`:256`):** inyecta la excepción directamente desde `db.tx`. Comprueba su traducción; no comprueba que el SET tenga 5 s efectivos, que PostgreSQL produzca ese código, que haya ROLLBACK real ni que no se consuma tras la espera.
- **LC-03 (`auth.rutas.test.js:83`):** comprueba montaje de correo con espacios en desarrollo. No consulta configuración pública pese al título y no ejecuta Google con espacios en producción; esa ausencia permitió LC2-02.
- **E2e LC-02 (`correo.pg.mjs:142–162`), solo lectura:** toma un bloqueo de cuenta, deja al código un segundo de vida, inicia verificar, espera 2,5 s, libera y exige 401 con `usado_en` nulo. Es una comprobación pertinente del defecto original si la transacción de verificar empieza antes de vencer. **No sincroniza** con la adquisición de conexión/BEGIN/espera de verificar ni demuestra que esta haya empezado antes del segundo de margen; en una máquina lenta podría pasar incluso con el `now()` antiguo. Tampoco aísla una expiración entre lectura y UPDATE ni ejercita timeout de cinco segundos. Añadir una barrera observable de transacción en espera y margen de reloj suficiente haría la regresión concluyente. No se afirma que haya pasado: Docker impidió ejecutarla.

No se probaron navegador, Google real, SMTP, migraciones aplicadas, privilegios ni concurrencia en PostgreSQL, ni distribuciones de tiempo por HTTP. No se reutilizan como evidencia ejecutada las cifras ni las conclusiones de la revisión anterior. El esquema y el seed forman parte de los cambios revisados, pero no se modificaron ni ejecutaron durante esta revisión.
