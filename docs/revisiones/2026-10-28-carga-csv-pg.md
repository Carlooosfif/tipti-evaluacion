# Verificación independiente PostgreSQL — carga CSV y sincronización

Fecha: **2026-10-28**. HEAD: **`3e8ea6a497aaed4591e8d8298aea749520655af5`**.

Alcance: cambios **sin commitear sobre HEAD**, incluidos archivos nuevos, para los siete escenarios solicitados. Se inventariaron con `git status --short` y `git diff HEAD`; se leyó el núcleo compartido, la carga, la sincronización, el planificador y las rutas de asignación y propagación implicadas. No es una revisión completa del frontend ni de todos los cambios del árbol.

## Resultado

**Puntos 1–6 conformes en las reproducciones ejecutadas. Punto 7 no conforme: una alta CSV se da de baja al sincronizar. Un hallazgo de severidad media.** La migración del enum solicitada no existe en esta copia de trabajo y su idempotencia no pudo verificarse.

| Punto | Veredicto | Evidencia ejecutada |
|---|---|---|
| 1. Orden de bloqueos CSV / activar | Conforme | Ambos órdenes forzados mediante bloqueos asesores: 200 / 200; la activación insertó la evaluación de una persona nueva en cada variante. Contador de interbloqueos: 0. |
| 2. `lock_timeout` | Conforme | Con psql reteniendo colaboradores: 409 en 5.024 ms; reteniendo período: 409 en 5.023 ms. Filas de dominio y auditoría idénticas. |
| 3. Atomicidad ante fallo de bitácora | Conforme | Fallo final inducido: 500 esperado y ninguna diferencia en personas, evaluaciones, asignaciones de formato, historial, formatos ni auditoría. |
| 4. Huella de identidad y de período | Conforme | Correo reasignado entre personas: 409. Período sustituido por otro con tres evaluaciones también: 409. Ninguna escritura de las confirmaciones rechazadas. |
| 5. Propagación e historial concurrente | Conforme | Evaluador huérfano: 200, anterior tomado de la evaluación. Dos reasignaciones solapadas: 200 / 200 y cadena de cédulas coherente. |
| 6. Fuente corporativa del repositorio | Conforme | POST real: 200; `1710001123` rechazada con motivo; reasignación activa `EVLOCAL → 1710001654` con historial por cédula. |
| 7. Origen CSV y migración | **No conforme / migración ausente** | Alta CSV: `sincronizado, activo=true`; después de sincronizar: `sincronizado, activo=false`, evento `baja_implicita`. Enum actual y de HEAD sin valor `csv`. |

## Entorno y separación de datos

Se ejecutó PostgreSQL **16.15**, imagen `postgres:16-alpine`, en el contenedor desechable `revision-csv-pg-20261028`, publicado solo en `127.0.0.1:4199`. Bases:

- `revision_csv_a`: esquema actual y datos sintéticos para puntos 1–5.
- `revision_csv_fuente`: esquema actual, preparación sintética y lectura del **archivo solicitado** `db/fuente/fuente_corporativa.json` para puntos 6–7.
- `revision_csv_enum_anterior`: esquema completo obtenido con `git show HEAD:db/schema.sql`, para contrastar el enum anterior.

Los scripts independientes Node se ejecutaron por entrada estándar, con `pg`, `assert/strict` y `fetch`; no se añadieron scripts al repositorio. Se fijó `DATABASE_URL` a la base desechable **antes** de importar `backend/src/index.js`, y se verificó desde el pool real `current_database()` y `current_user=app_rw`. Se usó el servidor Express real en loopback con puerto asignado por el sistema, login de desarrollo y todas las guardas, controladores y transacciones reales. Las consultas de preparación, inspección y triggers se ejecutaron como `postgres` en esas mismas bases desechables.

No se sustituyeron repositorios ni consultas por dobles. `NODE_ENV=test`, `AUTH_MODE=dev`, SMTP sin host; importar la aplicación no inicia el consumidor de correos. Las peticiones tuvieron `AbortSignal.timeout` de 20 s en puntos 1–5 y 30 s para la fuente. No se alcanzaron esos plazos. El reloj real devolvió **2026-10-28**, zona de empresa `America/Guayaquil`.

Para «sin cambios» se compararon mediante `assert.deepEqual` **todas las columnas y filas**, ordenadas por ID/cédula, de `colaboradores`, `evaluaciones`, `historial_reasignacion`, `formatos`, `config_periodo`, `detalle_competencias` y `bitacora`. Se incluyen las asignaciones de formato y de evaluador de personas y evaluaciones. No se exige conservar secuencias: un intento de INSERT revertido puede consumir identificadores en PostgreSQL sin persistir filas.

## 1. Orden de bloqueos forzado

Referencias: `backend/src/services/replica.service.js:48`, `:50`, `:51`; `backend/src/services/periodos.service.js:133` y su inserción de evaluaciones.

Se preparó un período mensual de octubre de 2026 activo y en plazo, formato `REV`, dos evaluadores adicionales y una persona `PERS01` ya evaluada. Las altas sintéticas `NEW01` y `NEW02` eran elegibles y **no tenían evaluación** antes de su variante. El CSV de cada confirmación modificaba solo el área de `PERS01`.

### CSV obtiene primero los bloqueos

Una conexión observadora retuvo `pg_advisory_lock(741030)`. Un trigger BEFORE UPDATE de colaboradores, condicionado a `PERS01` y al área `gate_csv1`, pidió `pg_advisory_xact_lock(741030)`. Se lanzó la confirmación con huella vigente y se esperó a verla detenida en el trigger. En ese punto ya había ejecutado `config_periodo ... FOR SHARE` y `LOCK TABLE colaboradores IN EXCLUSIVE MODE`.

`pg_locks` confirmó para su PID `ExclusiveLock` concedido sobre colaboradores y `RowShareLock` sobre config_periodo. Se lanzó después `POST /api/periodos/:id/activar` y se observó su SELECT del período esperando por `transactionid`, con bloqueador identificado mediante `pg_blocking_pids`.

Se liberó el bloqueo asesor: **confirmación 200, activación 200**, y `NEW01` pasó de cero a **una evaluación**. La activación no se limitó a un reintento sin inserciones.

### Activación obtiene primero el período

Se retiró el trigger anterior. Un trigger BEFORE UPDATE de config_periodo pausó la activación mediante el mismo bloqueo asesor, después de que hubiera adquirido `FOR UPDATE` sobre su período. Se lanzó la confirmación del CSV y se observó su `SELECT ... ORDER BY id FOR SHARE` esperando por `transactionid`.

Se liberó el bloqueo asesor: **activación 200, confirmación 200**, y `NEW02` pasó de cero a **una evaluación**. Las dos variantes concluyeron sin 409, sin 500 y sin interbloqueo; `pg_stat_database.deadlocks=0` al finalizar. Los bloqueos asesores se usaron solo como barrera de pruebas y se liberaron antes del timeout.

**Veredicto:** conforme en ambos órdenes reproducidos. Por lectura, el orden período → colaboradores evita el ciclo con la FK al insertar evaluaciones; las esperas reales anteriores concuerdan con ese orden.

## 2. `lock_timeout` con psql real

Referencia: `backend/src/services/replica.service.js:48` y `:59`.

En cada variante se obtuvo primero una vista previa válida y una instantánea. Se abrió un proceso **psql real** mediante `docker exec -i`, manteniendo sin confirmar:

```sql
BEGIN;
SELECT * FROM colaboradores LIMIT 1 FOR UPDATE;
-- En la segunda variante: SELECT * FROM config_periodo LIMIT 1 FOR UPDATE;
```

Solo después de la señal de psql confirmando que tenía el bloqueo se envió el POST de confirmación. El bloqueo se conservó hasta recibir la respuesta; después se envió ROLLBACK y se cerró psql.

| Fila retenida | HTTP | Duración de la confirmación | Persistencia |
|---|---|---|---|
| colaboradores | 409 | **5.024 ms** | Instantánea completa idéntica. |
| config_periodo | 409 | **5.023 ms** | Instantánea completa idéntica. |

Ambas respuestas llevaron `Hay otra operación en curso sobre los colaboradores; intenta de nuevo`. Se comprobó duración entre 4,5 y 9 s, además del estado y la ausencia de cambios. **Veredicto:** conforme; no fue un corte del cliente HTTP ni un error 500.

## 3. Atomicidad ante fallo final de auditoría

Referencias: `backend/src/services/cargaColaboradores.service.js:93`, `:104`; `backend/src/services/replica.service.js:96` y siguientes.

El CSV incluía una persona nueva `NEW03` y modificaciones de `PERS01`: área, formato `REV → REV2` y evaluador `EVAL1 → EVAL2`. La vista previa anunció una alta, una modificación, dos asignaciones de formato y dos de evaluador, sin rechazos.

Se instaló un trigger BEFORE INSERT en bitácora condicionado a **`NEW.accion='cargar_colaboradores_csv'`**. Antes de lanzar la excepción, comprobó dentro de la misma transacción que ya existían `NEW03`, la asignación `PERS01.formato_codigo='REV2'` y un historial con `cedula_nueva='EVAL2'`. Si faltaban, emitía un error distinto de precondición del arnés.

**Resultado ejecutado:** HTTP **500** esperado y SQL `P0001`, con el mensaje observado `fallo_final_con_alta_formato_e_historial_verificados`. Por tanto el fallo se produjo después de las escrituras relevantes, no antes de ejercitarlas. La instantánea completa posterior fue idéntica a la anterior: ni alta, ni reasignación, ni historial, ni asignación de formato, ni auditoría persistieron. La tabla formatos tampoco cambió.

**Veredicto:** conforme. Se retiraron trigger y función al terminar la variante.

## 4. Huellas obsoletas

Referencias: `backend/src/utils/cargaColaboradores.util.js:379`, `:411`, `:416`, `:417`; comprobación de huella en `backend/src/services/cargaColaboradores.service.js`.

El archivo usado asignaba `PERS01` a `dos@example.test`.

**a) Cambio de identidad detrás del mismo correo.** Tras obtener la vista previa, se cambió el correo de `EVAL2` para liberarlo y se asignó `dos@example.test` a `EVAL3`. Ambas cuentas eran evaluadores válidos. Confirmar el mismo archivo con la huella anterior devolvió **409**, `detalle.requiere_vista_previa=true`. La instantánea tomada después del cambio externo quedó idéntica tras el rechazo. Después se restauraron los correos.

**b) Otro período con igual número de evaluaciones.** Se obtuvo una vista previa nueva; mediante HTTP se cerró el período activo, y se activó otro período mensual de 2027 con **tres evaluaciones**, las mismas tres personas que antes. Se comprobó explícitamente `evalAntes=3` y `evalDespues=3`, con IDs de período distintos (`1` y `2`). Confirmar con la huella anterior devolvió **409** y no cambió la instantánea posterior al cambio de período.

**Veredicto:** conforme en ambas variantes. Por lectura, la huella incluye la cédula del evaluador resuelto y las evaluaciones que se moverán con su ID, período y anterior; no depende solo de contar evaluaciones.

## 5. Anterior tomado de la evaluación e historial concurrente

Referencias: `backend/src/repositories/evaluaciones.repo.js:123`, `:126`, `:131`, `:139`; bloqueo del colaborador en `backend/src/services/asignaciones.service.js`.

Se dejó `PERS01.correo_evaluador='huerfano@example.test'`, sin cuenta propietaria, conservando `EVAL1` como cédula evaluadora actual en su evaluación activa. Se envió PATCH real de Asignaciones para asignarle `dos@example.test`.

**Resultado:** **200**, con historial **`EVAL1 → EVAL2`**. La cédula anterior coincidió con la de la evaluación capturada antes del PATCH, no con una resolución fallida del correo de colaboradores. No hubo NULL ni 500.

Después se enviaron en `Promise.all` dos PATCH para el mismo colaborador, hacia `EVAL1` y `EVAL3`. Para asegurar solapamiento, un trigger de prueba en historial hizo `pg_sleep(0.3)`; se observó un SELECT `FOR UPDATE` esperando mientras la otra petición conservaba el bloqueo.

**Resultado:** **200 / 200**, cadena observada **`EVAL2 → EVAL3 → EVAL1`**. Se comprobó que el anterior del segundo evento era el nuevo del primero y que el último nuevo era la cédula final de la evaluación. El orden observado no se presupone por el orden de lanzamiento HTTP. **Veredicto:** conforme por el camino público de Asignaciones que invoca el núcleo real de propagación.

## 6. Sincronización con `fuente_corporativa.json`

Se fijó explícitamente `FUENTE_CORPORATIVA_PATH` al archivo del repositorio y se dejó vacío `FUENTE_CORPORATIVA_URL`. Se leyó el JSON **sin modificarlo ni filtrar sus 293 filas**. La preparación local fue sintética: cuatro formatos con los códigos esperados, administrador manual, evaluador manual `EVLOCAL` y una persona con cédula/correo compatibles con la fuente, evaluada en el período activo por `EVLOCAL`.

`POST /api/sincronizacion` respondió **200**:

```json
{"altas":291,"bajas":1,"modificados":1,"reasignaciones":292,
 "evaluaciones_actualizadas":1,"campos_conservados":0,"rechazados":1}
```

La respuesta rechazó **`1710001123`** con columna `rol`, valor `administrador` y motivo **«las cuentas de administración no se asignan por carga: las crea Sistemas»**. En esta preparación ese es el motivo observado; no se afirma que el rechazo haya sido por colisión de correo.

La evaluación activa preexistente pasó de **`EVLOCAL` a `1710001654`**; su historial guardó esas mismas cédulas, con motivo `Sincronización con base maestra corporativa`. El conteo `reasignaciones=292` representa asignaciones del plan; se comprobó separadamente la **única evaluación activa actualizada**, no se confunden ambos contadores.

La baja del resumen corresponde al caso CSV del punto siguiente. **Veredicto del punto 6:** conforme; el rechazo de la fila no abortó el resto y la propagación dejó historial por identidad.

## 7. CPG-01 — Las altas CSV se dan de baja al sincronizar

**Severidad: media — integridad y disponibilidad funcional. Reproducido.**

**Ubicaciones:** `backend/src/services/replica.service.js:108` fija el origen de todas las altas a `sincronizado`; `backend/src/utils/cargaColaboradores.util.js:323` y `:325` calculan bajas por ausencia excluyendo solo manuales y cuentas de administración. `db/schema.sql:51` admite únicamente `manual` y `sincronizado`.

### Reproducción ejecutada

En `revision_csv_fuente`, antes de sincronizar, se envió a vista previa y confirmación el archivo:

```csv
cedula;nombre;correo;formato;correo_evaluador;activo
CSVONLY;Persona solo CSV;csv.solo@tipti.market;ED-1A2;eval.local@tipti.market;si
```

La vista previa anunció una alta y la confirmación respondió **200**. Consulta posterior:

```json
{"cedula":"CSVONLY","origen":"sincronizado","activo_app":true}
```

Se ejecutó el POST de sincronización del punto 6, cuya fuente no contiene `CSVONLY`. Respondió **200** y devolvió para esa cédula el evento **`baja_implicita`**. Consulta posterior:

```json
{"cedula":"CSVONLY","origen":"sincronizado","activo_app":false}
```

No fue una orden CSV explícita de baja ni una fila presente como inactiva en la fuente: fue ausencia en un origen distinto. **El requisito de conservar las altas CSV falla.** Por inferencia del predicado de bajas, la misma ruta afecta al conjunto de altas CSV ausentes de la fuente, incluidos evaluadores no administrativos; no se ejecutó aquí una baja masiva de usuarios.

### Enum y migración solicitada

En la base creada desde el esquema actual y en la creada desde HEAD:

```sql
SELECT enum_range(NULL::origen_colaborador); -- {manual,sincronizado}
SELECT 'csv'::origen_colaborador;            -- 22P02
```

Se comprobó el directorio `db/migraciones` y se buscó la referencia al enum: **no hay migración que incorpore `csv`**. Por ello no se ejecutó una migración de enum inexistente ni puede darse por conforme su idempotencia en base nueva o migrada. El enum anterior se contrastó con una base real; no se fabricó una migración para suplir la ausencia.

### Corrección propuesta

Agregar `csv` al esquema y una migración idempotente con `ALTER TYPE public.origen_colaborador ADD VALUE IF NOT EXISTS 'csv'`. Desplegar y confirmar la migración antes de que las escrituras utilicen el valor nuevo, respetando la restricción PostgreSQL sobre usar en una transacción un valor de enum recién añadido.

Permitir que el núcleo compartido reciba el origen de las altas: CSV debe insertar `csv`, sincronización `sincronizado`. Limitar las bajas implícitas corporativas explícitamente a origen **`sincronizado`**. Repetir carga → sincronización y la migración dos veces sobre esquema nuevo y anterior. Para altas CSV ya existentes, reconstruir la procedencia con la auditoría antes de corregirla: no convertir indiscriminadamente todas las filas `sincronizado` en `csv`.

## Limpieza y límites

Ambos scripts independientes terminaron con salida **0**: puntos 1–5 con sus aserciones conformes y puntos 6–7 con aserciones que comprobaron el éxito de sincronización y la reproducción del defecto. No se ejecutó la suite general ni se atribuyen sus resultados como evidencia propia.

Los contadores finales de interbloqueo fueron **0 en las tres bases**. Se cerraron servidor HTTP, conexiones, procesos psql y temporizadores; los triggers y bloqueos de prueba solo existieron en las bases desechables. Se detuvo el contenedor creado con `--rm`, eliminando todas esas bases. No se tocó la base de desarrollo ni el archivo fuente corporativo, y no se enviaron correos.

El único archivo escrito en el repositorio por esta verificación es **`docs/revisiones/2026-10-28-carga-csv-pg.md`**. No se corrigió código ni se hizo commit.

## Verificación de correcciones

Fecha: **2026-10-29**. HEAD: **`3e8ea6a497aaed4591e8d8298aea749520655af5`**. Verificación independiente de la copia de trabajo sin commitear, limitada a CPG-01 y los cuatro puntos solicitados. Se conserva arriba la evidencia histórica del defecto; los resultados siguientes corresponden al código corregido.

**Veredicto general: CPG-01 corregido en las reproducciones ejecutadas. Los cuatro puntos son conformes, sin hallazgos adicionales dentro de este alcance.**

### Entorno y ejecución

PostgreSQL **16.15**, contenedor desechable `correccion-csv-pg-20261029`, imagen `postgres:16-alpine`, puerto local `4199`. Se crearon dos bases independientes:

- `correccion_csv_nueva`, desde `db/schema.sql` actual.
- `correccion_csv_head`, desde el esquema completo de `git show HEAD:db/schema.sql`.

Las migraciones se ejecutaron como `postgres`. Para la carga y la sincronización se importó el servidor real `backend/src/index.js`, con `DATABASE_URL` fijada previamente a `correccion_csv_nueva`, y se confirmó mediante SQL `current_database()` y **`current_user=app_rw`**. Se hicieron peticiones HTTP reales a un puerto efímero de loopback, con sesión de administrador obtenida por dev-login, sin sustituir servicios, repositorios ni transacciones.

Preparación sintética: empresa, cuatro formatos, administrador manual, evaluador manual y filas de control. La sincronización leyó el archivo solicitado **`db/fuente/fuente_corporativa.json` completo, sin modificar sus 293 filas**, mediante `FUENTE_CORPORATIVA_PATH` explícito. SMTP quedó sin host y no se inició el consumidor. El script independiente por entrada estándar terminó con **`VERIFICACION_CORRECCIONES_OK`, salida 0**; no se ejecutó la suite general.

### 1. Migración en base nueva y de HEAD — Conforme

Se ejecutó **dos veces por base** el archivo `db/migraciones/2026-10-29-origen-csv.sql`, respetando su COMMIT antes de insertar con el valor nuevo. Después de cada aplicación se consultó:

```sql
SELECT enum_range(NULL::public.origen_colaborador)::text;
```

| Base | Antes | Primera aplicación | Segunda aplicación |
|---|---|---|---|
| Esquema actual | `{manual,sincronizado,csv}` | `{manual,sincronizado,csv}` | `{manual,sincronizado,csv}` |
| Esquema de HEAD | `{manual,sincronizado}` | `{manual,sincronizado,csv}` | `{manual,sincronizado,csv}` |

No hubo errores. En **ambas bases**, tras las dos aplicaciones, se ejecutó satisfactoriamente un INSERT en colaboradores con `origen='csv'` y se releyó ese origen. La igualdad comprobada es la lista y el orden del enum, tal como se solicitó; no se atribuye aquí una comparación de volcados completos.

### 2. Alta CSV ausente de la fuente — Conforme; CPG-01 no se reproduce

Por vista previa y confirmación HTTP se dio de alta de nuevo el caso original:

```csv
cedula;nombre;correo;formato;correo_evaluador;activo
CSVONLY;Persona solo CSV;csv.solo@tipti.market;ED-1A2;eval.local@tipti.market;si
```

La confirmación respondió **200**. Antes y después de `POST /api/sincronizacion` (**200**) se comprobó:

```json
{"cedula":"CSVONLY","origen":"csv","activo_app":true,"es_muestra":false}
```

No hubo evento `baja_implicita` para esa cédula. Se repitió la sincronización completa, también con **200**, y se conservó el mismo estado. Esta es la secuencia que antes dejaba la fila inactiva.

### 3. Alta CSV presente en la fuente — Conforme

En la misma carga se dio de alta mediante CSV a la cédula **`1710000012`**, presente en el JSON, con datos locales sintéticos y un evaluador manual válido. Se comprobó que la fila se aceptaba, no era rechazada, y que después de confirmar su origen era **`csv`**, con `activo_app=true`.

La sincronización real la dejó con **`origen='sincronizado'` y `activo_app=true`**. La segunda sincronización conservó ese resultado. Por lectura, `cargaColaboradores.util.js:319` planifica la transición y `replica.service.js` escribe el origen del plan; la observación anterior verifica el camino completo.

### 4. Muestra excluida de bajas implícitas — Conforme

Se prepararon dos personas ausentes del JSON, ambas activas y con origen `sincronizado`, sin rol administrativo:

| Cédula sintética | `es_muestra` | Después de sincronizar |
|---|---|---|
| `MUESTRA01` | true | Sigue activa y con origen `sincronizado`; sin evento `baja_implicita`. |
| `CONTROL01` | false | Inactiva; con evento `baja_implicita`. |

La segunda sincronización mantuvo ambos estados. El control comprueba que el camino de bajas implícitas **sí se ejecutó**: la protección de la muestra no se deduce de una operación vacía. Por lectura, el plan excluye `es_muestra=true` en `backend/src/utils/cargaColaboradores.util.js:350`, y el UPDATE repite la protección con `AND NOT es_muestra` en `backend/src/services/replica.service.js:152`.

### Límites y limpieza de esta verificación

Los resultados verifican nuevas altas y las transiciones reproducidas; no certifican la reparación de filas mal etiquetadas antes de la corrección. La exclusión de muestra comprobada corresponde a bajas **implícitas por ausencia**, no a una baja explícita presente en la fuente.

Se cerraron el servidor HTTP, las conexiones y los temporizadores; se detuvo el contenedor creado con `--rm`, eliminando las dos bases. No se accedió a la base de desarrollo, no se modificó el JSON y no se enviaron correos. Solo se añadió esta sección al informe. Sin cambios de código ni commit.
