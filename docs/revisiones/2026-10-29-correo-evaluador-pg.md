# Verificación independiente PostgreSQL — correo del evaluador

Fecha: **2026-10-29**. HEAD: **`423b59cf24e6046c9659bfea913aae9b7581dc33`**.

Alcance: cambios **sin commitear sobre HEAD** relativos al seguimiento del cambio de correo, evaluador no válido y rechazo de huérfanos CE-03/HC-01/HC-02. La protección de destinatarios ya commiteada no se vuelve a auditar; se reproduce expresamente su migración, como pide A. Se usaron `git status --short`, `git diff HEAD --stat`, `git diff HEAD` de los caminos afectados y lecturas directas de archivos nuevos. Este informe reemplaza la versión de la ronda anterior: los resultados siguientes fueron **ejecutados de nuevo** para esta solicitud.

## Resultado

**A, B1–B4, C y D conformes en los escenarios ejecutados. Sin hallazgos en esas reproducciones.** HC-01 no se reproduce en 22 carreras de tres operaciones; HC-02 devuelve 409 antes de escribir en el caso de colisión con un huérfano. No se infiere de ello que cualquier calendario concurrente posible esté libre de defectos.

| Punto | Veredicto | Evidencia ejecutada en esta ronda |
|---|---|---|
| A | Conforme | Dos aplicaciones por base; CHECK único, nueve filas conservadas por base, motivo nuevo aceptado y motivo inventado `23514`. |
| B1 | Conforme | Evaluadores mutuos: 200/200, espera real observada, punteros correctos. |
| B2 | Conforme | Dos cambios solapados sobre la misma cuenta: 200/200; todos sus evaluados quedaron en el correo final. |
| B3 / HC-01 | Conforme | 22 carreras, dos con barreras explícitas; cero herencias por quien ocupa el correo viejo. |
| B4 | Conforme | Seis pares en ambos órdenes contra CSV, sincronización y activación: todos 200/200. Bloqueo psql: 409 en **5.025 ms**, sin cambios en las filas comprobadas. |
| C | Conforme | Los cuatro casos inválidos aparecen avisados y sin evaluación; partición exacta de 11 sujetos en una evaluación y diez avisos. |
| D | Conforme | Tras cierre/asignación/reapertura reales, vista previa anuncia una evaluación; cambio intermedio produce 409; confirmación vigente mueve y cuenta exactamente una. |
| HC-02, complemento del alcance | Conforme en el caso estático reproducido | Generación real con semilla y huérfano colisionante: 409, volcado completo idéntico. |

No corresponde asignar severidad ni proponer una corrección de producto para los escenarios que pasan. Las ubicaciones siguientes documentan qué código se ejercitó; no son hallazgos.

## Entorno y método

PostgreSQL **16.15**, imagen `postgres:16-alpine`, contenedor desechable `revision-correo-pg-r2-20261029`, publicado solo en `127.0.0.1:4199`. Tres bases:

- `correo_r2`: esquema actual, para A, C, D y HC-02.
- `correo_r2_anterior`: esquema completo de `git show 3e8ea6a:db/schema.sql`, para A.
- `correo_r2_b`: esquema actual, para concurrencia B.

Se prepararon empresa, formatos, usuarios y colaboradores sintéticos. Solo la variante de sincronización leyó además el JSON solicitado del repositorio `db/fuente/fuente_corporativa.json`, sin modificarlo. No se conectó a desarrollo.

Los scripts independientes se enviaron a Node por entrada estándar. Se fijaron `DATABASE_URL`, `NODE_ENV=test`, `AUTH_MODE=dev` y SMTP sin host antes de importar **`backend/src/index.js` real**. El servidor escuchó en loopback con puerto efímero. Se obtuvo sesión por dev-login y se usaron HTTP, permisos, controladores, servicios, repositorios y transacciones reales, sin dobles. Se confirmó mediante consulta desde el pool del backend la base desechable y **`current_user=app_rw`**. Preparación, inspección y triggers de prueba usaron `postgres` únicamente en las bases desechables.

Cada petición HTTP tuvo `AbortSignal.timeout(20000)`; ninguna llegó a ese plazo. Las barreras fueron bloqueos asesores y triggers exclusivos de las bases de prueba. Se observaron las esperas en `pg_stat_activity` para acreditar solapamiento efectivo. No se modificaron archivos para instrumentar la aplicación. Los scripts finalizaron con salida **0** y sus aserciones conformes. No se tomaron las cifras del implementador ni las ejecuciones de la ronda anterior como resultados de esta ronda.

## A. Migración del CHECK de outbox

Archivo: `db/migraciones/2026-10-29-outbox-destinatario-no-permitido.sql`.

En cada base se insertaron ocho filas canceladas con los motivos anteriores: `cuenta_inexistente`, `cuenta_inactiva`, `sin_permiso`, `sin_pendientes`, `sin_asignaciones`, `ya_no_lista`, `plantilla_retirada` y `sin_destinatario`. Se añadió una novena fila enviada con motivo NULL.

Tras **cada una de las dos aplicaciones** se compararon todas sus columnas con la instantánea anterior: nueve filas idénticas en ambas bases. La consulta de catálogo, filtrada por tabla y nombre de restricción, devolvió **un solo** `notificaciones_outbox_cancelacion_check`. `pg_get_constraintdef` incluyó `destinatario_no_permitido` y fue idéntico tras repetir.

En cada base se ejecutó un UPDATE real:

```sql
UPDATE notificaciones_outbox
SET estado='cancelado', motivo_cancelacion='destinatario_no_permitido'
WHERE clave_idempotencia='update';
-- Aceptado.
UPDATE notificaciones_outbox SET motivo_cancelacion='inventado'
WHERE clave_idempotencia='update';
-- SQLSTATE 23514.
```

**Veredicto: conforme.** La comprobación incluye datos existentes y comportamiento del motor, no solo lectura del DDL.

## B1. Evaluadores mutuos

Referencias: `backend/src/services/usuarios.service.js:249`, `:252`, `:276`; `backend/src/services/asignaciones.service.js:154`.

Se preparó `JEFE1 → JEFE2` y `JEFE2 → JEFE1`, con otra persona evaluada por JEFE1. Se lanzaron los dos PUT de cambio de correo en `Promise.all`. Un trigger BEFORE UPDATE OF correo con pausa de 250 ms aseguró solapamiento y se observó a una petición esperando en `LOCK TABLE`.

**Resultado: 200/200**, punteros mutuos apuntando a los respectivos correos nuevos, sin 500 y con contador de interbloqueos cero. Se retiró el trigger tras la variante. **Veredicto: conforme.**

## B2. Dos cambios de la misma cuenta

Referencias: `backend/src/services/usuarios.service.js:249` y `:252`.

Se pausó el primer UPDATE, hacia `j1-b@example.test`, con un trigger que pedía `pg_advisory_xact_lock(741033)`, retenido por otra conexión. Antes de permitir su COMMIT se lanzó el segundo PUT hacia `j1-c@example.test`; se observó su espera en `LOCK TABLE`.

Al liberar la barrera, ambos respondieron **200**. El correo final fue `j1-c@example.test`; tanto `DEP01` como `JEFE2` quedaron asignados a ese correo. Se comprobó que ningún evaluado permaneciera en el intermedio. Se ejercitó la relectura bajo bloqueo con la lectura inicial de la segunda petición aún obsoleta. **Veredicto: conforme.**

## B3. HC-01: alta, cambio y ocupación del correo viejo

Referencias: `backend/src/services/usuarios.service.js:153`, `:158`, `:249`; `backend/src/services/replica.service.js:48`.

Se ejecutaron **22 carreras independientes**, cada una con un evaluador sintético distinto, lanzando tres peticiones:

1. POST de cuenta evaluada con formato REV y `correo_evaluador` igual al correo inicial de esa cuenta.
2. PUT del cambio de correo del evaluador.
3. POST de otra cuenta que intenta ocupar el correo inicial.

En dos carreras se forzó el orden con un trigger BEFORE INSERT OR UPDATE y bloqueo asesor: primero el alta del evaluado, o primero el cambio, mientras las otras dos operaciones ya estaban esperando. Las veinte restantes alternaron el orden de lanzamiento de las tres peticiones concurrentes.

Resultados, en orden **alta de evaluado / cambio / otra alta**:

| Resultado | Veces |
|---|---|
| 201 / 200 / 409 | 21 |
| 400 / 200 / 201 | 1 |

El primer orden forzado produjo `201/200/409`; el segundo `400/200/201`. En cada repetición se consultó la persona evaluada, la cuenta original y el propietario final del correo viejo. Se afirmó explícitamente que **nunca** una cuenta distinta propietaria del correo viejo quedara como evaluadora de la persona recién creada. Si el evaluado existía y el cambio se confirmó, su puntero debía coincidir con el correo final de la cuenta original: pasó en todas las repeticiones.

El 400 del segundo calendario rechazó el alta del evaluado cuya asignación ya había quedado obsoleta; no fue un fallo interno. **Veredicto: HC-01 no se reproduce en los calendarios ejecutados.**

## B4. Contra CSV, sincronización y activación; timeout psql

Referencias: `backend/src/services/replica.service.js:48`, `:50`, `:51`; `backend/src/services/usuarios.service.js:249`.

Se forzaron **ambos órdenes** para cada pareja. Cuando el cambio de correo iba primero, un trigger pausaba su UPDATE y se esperaba a observar la otra petición bloqueada. En el orden inverso, un trigger pausaba el INSERT final de bitácora de `cargar_colaboradores_csv`, `sincronizar` o `activar_periodo`, cuando la operación ya retenía sus bloqueos y escrituras; entonces se lanzaba el PUT y se observaba su espera.

| Primera transacción retenida | Otra operación | Cambio / otra |
|---|---|---|
| Cambio | Confirmar CSV | 200 / 200 |
| Cambio | Sincronización | 200 / 200 |
| Cambio | Activación | 200 / 200 |
| CSV | Cambio | 200 / 200 |
| Sincronización | Cambio | 200 / 200 |
| Activación | Cambio | 200 / 200 |

En todos los casos `DEP01` quedó apuntando al correo final de JEFE1. La primera sincronización **insertó 292 filas** del JSON; la segunda fue una repetición sin altas. La última activación creó realmente la evaluación de `REVNEW`, añadida para esa variante. Se comprobó así más que una transacción vacía o una respuesta HTTP sin verificar el efecto relevante.

Para el timeout se abrió un proceso **psql real**:

```sql
BEGIN;
SELECT * FROM colaboradores WHERE cedula='JEFE1' FOR UPDATE;
-- Se mantiene retenido hasta recibir la respuesta del PUT.
ROLLBACK;
```

Una vez confirmada la adquisición del bloqueo se pidió cambiar el correo. Respondió **409 en 5.025 ms**, dentro del intervalo comprobado de 4,5–9 s y antes del límite HTTP de 20 s. Se compararon **todas las columnas** de JEFE1, JEFE2 y DEP01 antes y después: idénticas. No hubo un cambio parcial de correo o puntero. **Veredicto: conforme.**

## C. Evaluador inválido y partición exacta

Referencias: `backend/src/repositories/colaboradores.repo.js:34`; `backend/src/services/periodos.service.js:190`, `:214`, `:235`.

Se prepararon cuatro personas activas con formato válido, asignadas respectivamente a un evaluador inactivo, una cuenta de lectura, un correo huérfano y sí mismas. La activación real respondió **200** y nombró exactamente sus cédulas `CINA1`, `CLEC1`, `CORPH`, `CSELF` en `no_evaluables.evaluador_no_valido`. Ninguna recibió evaluación.

La preparación incluyó además una persona válida, otra sin formato, una con formato inactivo y otra sin evaluador, junto con las cuentas activas no administrativas. Se consultaron **todos los sujetos activos**, excluyendo administrador y superadministrador, y se compararon con la unión de cédulas evaluadas y cédulas de todos los grupos de aviso:

```text
11 sujetos = 1 evaluación (PERS01) + 10 avisos
Igualdad de conjuntos exacta; sin duplicados ni intersección.
```

**Veredicto: conforme.** Esta partición se comprobó en un período nuevo, sin evaluaciones previas, no sobre una lista parcial de los cuatro casos principales.

## D. Arrastre por CSV tras reapertura real

Referencias: `backend/src/utils/cargaColaboradores.util.js:495`, `:508`, `:535`; `backend/src/services/replica.service.js:155`.

Primero se repitió la variante con una discrepancia preparada por SQL sintético: puntero local a JEFE1 y evaluación activa a JEFE2. La vista previa anunció la evaluación, un cambio intermedio produjo **409**, y la confirmación vigente devolvió **200**, `evaluaciones_actualizadas=1`, con único historial `JEFE2 → JEFE1`.

Después se ejecutó también el caso **mediante el ciclo HTTP real solicitado**, sin simular la reapertura:

1. Se cerró el período por HTTP con confirmación.
2. Mientras estuvo cerrado, PATCH de Asignaciones cambió a PERS01 hacia JEFE2. La evaluación histórica conservó a JEFE1.
3. Se reabrió por HTTP, con motivo. Se comprobó el puntero local a JEFE2 y la evaluación activa todavía con JEFE1.
4. Se pidió vista previa del cambio CSV del correo de JEFE2 a `j2-reabierto@example.test`: anunció que una evaluación con otro evaluador pasaría a esta cuenta.
5. PATCH de Asignaciones cambió la situación antes de confirmar: la confirmación con huella obsoleta respondió **409**.
6. Se repitió cierre → asignación en cerrado → reapertura para restablecer la discrepancia. Una nueva vista previa y confirmación respondió **200** y **`evaluaciones_actualizadas=1`**.

Se capturó el último ID de historial antes de confirmar y se consultaron solo los eventos posteriores: **una única fila `JEFE1 → JEFE2`**. Por tanto el movimiento real y el resumen coincidieron con lo anunciado. **Veredicto: conforme.**

## Complementos CE-03 y HC-02

**CE-03:** con `CORPH` apuntando a un correo sin dueño, crear en Usuarios, crear en Administradores y cambiar un correo hacia él devolvieron **400**. En los tres casos `detalle.evaluados_huerfanos` nombró CORPH. Se usaron las sesiones reales correspondientes a cada permiso. La cascada completa del planificador para CSV/fuente no se volvió a probar como una revisión aparte.

**HC-02:** se obtuvo la lista prevista de correos con la función pura real `generarColaboradoresTipti`, evaluando el módulo en el arnés con sus dependencias reales, sin editar archivos. Se controló únicamente `Math.random` en ese proceso mediante semilla **12345** y se restauró al terminar. El primer evaluador previsto usó `luis.vega274@tipti.market`.

Se insertó una persona huérfana sintética apuntando a ese correo, sin crear su dueño ni el formato ED-1A2. Se obtuvo un volcado completo de la base, se reinició la misma semilla y se llamó al endpoint real `POST /api/datos-muestra/generar`.

**Resultado: 409**, con el correo previsto en `detalle.correos`. El volcado posterior fue **idéntico** al anterior. Se usó `pg_dump --no-owner --no-privileges`, normalizando solo las líneas aleatorias `\restrict`/`\unrestrict`. No se sustituyeron consultas del generador por mocks. Esto comprueba su rechazo previo a escrituras ante un huérfano ya existente; no ejercita una carrera concurrente entre ese prechequeo y las escrituras del generador, que no es transaccional.

Referencia de HC-02: `backend/src/services/datosMuestra.service.js:361`. **Veredicto: conforme para el caso estático reproducido.**

## Límites, limpieza y archivos

Los contadores finales `pg_stat_database.deadlocks` fueron **0 en las tres bases**. No hubo 500 en las carreras ni se contabilizó como éxito un HTTP abortado por el cliente. Las duraciones son observaciones locales; no una garantía de latencia en producción.

No se ejecutaron de nuevo npm test completo, test:rbac completo ni build; esta ronda se apoya en las reproducciones independientes descritas. No se certifican calendarios no ejecutados ni escrituras SQL externas a la aplicación.

Se retiraron las barreras y se cerraron HTTP, conexiones, temporizadores y psql. Se detuvo el contenedor creado con `--rm`, eliminando sus tres bases. No se accedió a desarrollo, no se enviaron correos y no se modificaron `.env`, `schema.sql`, `seed.py`, código, tests ni el JSON corporativo.

El único archivo escrito en el repositorio por esta ronda es **`docs/revisiones/2026-10-29-correo-evaluador-pg.md`**. Sin commit.
