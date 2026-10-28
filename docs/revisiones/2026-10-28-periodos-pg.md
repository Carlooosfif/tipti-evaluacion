# Verificación independiente PostgreSQL — límite para activar períodos

Fecha: **2026-10-28**. HEAD: **`eeacbbfce97cee275e3f1d4749e1ec4613973590`**.

Alcance: cambios **sin commitear sobre HEAD**, incluidos la migración y `backend/src/config/zona.js`, para los cinco escenarios solicitados. Se consultaron `git status --short`, `git diff HEAD` y el código de la migración, esquema, repositorio, controlador, servicios y utilidades implicados. No se trata de una revisión completa de los demás cambios presentes.

## Resultado

**Los cinco puntos pasan las reproducciones independientes. Sin hallazgos en los escenarios ejecutados.**

| Punto | Veredicto | Evidencia ejecutada |
|---|---|---|
| 1. Migración e integridad | Conforme | Dos aplicaciones sobre esquema actual conservan el volcado completo; desde esquema anterior crea la columna con 30. Se rechazan 367, -1 y NULL en ambas bases. |
| 2. Concurrencia y espera a psql | Conforme | 20 POST concurrentes terminan con 200; otro POST espera el bloqueo de psql y termina con 200 tras su COMMIT. |
| 3. Orden de bloqueos | Conforme | Se forzaron ambos órdenes entre PUT y activación. Se observó espera real, resultados compatibles con el valor confirmado y ningún interbloqueo. |
| 4. Rollback y auditoría concurrente | Conforme | Fallo inducido del INSERT de auditoría devuelve 500 y conserva toda la fila de empresa. Dos PUT solapados producen `30 → 40 → 50`. |
| 5. Fecha guardada futura con período vencido | Conforme | 2002-Q3, con fecha guardada en 2099, devuelve 409, conserva `configuracion` y genera cero evaluaciones. |

## Entorno y método ejecutados

- PostgreSQL **16.15**, imagen `postgres:16-alpine`, contenedor desechable `revision-periodos-pg-20261028`, publicado exclusivamente en `127.0.0.1:4199`.
- `revision_periodos_actual`: creada con el `db/schema.sql` de la copia de trabajo.
- `revision_periodos_anterior`: creada con el esquema completo de `git show HEAD:db/schema.sql`, comprobando antes de migrar que la columna no existía.
- Datos sintéticos: empresa con frecuencia mensual, formato `REV`, una competencia con un ítem, administrador `ADM`, evaluador `EV` y dos colaboradores elegibles `A` y `B`, todos con correos `example.test`. Ninguna conexión apuntó a la base de desarrollo.
- Scripts independientes Node por entrada estándar, con `pg`, `assert/strict` y `fetch`. Se importó **`backend/src/index.js` real**, se abrió un servidor HTTP en loopback con puerto asignado por el sistema y se obtuvo la sesión mediante `POST /api/auth/dev-login`. Autenticación, permisos, controladores, servicios, repositorios y transacciones fueron los reales, sin dobles.
- Antes de importar la aplicación se fijaron `DATABASE_URL` a la base desechable, `NODE_ENV=test`, `AUTH_MODE=dev` y SMTP sin host. La consulta desde el pool del backend confirmó `base=revision_periodos_actual`, `rol=app_rw`; el pool conservó su máximo real de **10** conexiones. Importar la aplicación no inicia el consumidor de correos.
- El reloj real de la aplicación, sin sustituirlo, devolvió **2026-10-28**, zona `America/Guayaquil`. Cada petición tuvo `AbortSignal.timeout(15000)` para que un eventual bloqueo hiciera fallar el arnés. No se alcanzó ese plazo.

El script concluyó con **`VERIFICACION_OK`, salida 0**. Las cifras siguientes proceden de esta ejecución, no de pruebas históricas de la bitácora ni de los informes anteriores.

## 1. Migración aplicada dos veces y restricciones

Referencias: `db/schema.sql:108`; `db/migraciones/2026-10-29-dias-activacion-periodo.sql:19`, `:24` y `:26`.

En la base actual se insertó primero una empresa sintética. Se obtuvo un volcado completo y se aplicó el archivo de migración dos veces, comparando otro volcado **después de cada aplicación** con el inicial: ambos idénticos. Se usó `pg_dump --no-owner --no-privileges`, normalizando únicamente las líneas `\restrict` y `\unrestrict`, cuyos identificadores aleatorios no representan estado de la base.

En la base anterior, ya con su fila de empresa y sin la columna, la migración creó `dias_activacion_periodo` y la fila existente recibió **30**. Una segunda aplicación conservó idéntico el volcado posterior a la primera.

En conexiones independientes como `app_rw` se ejecutó, en **cada base**:

```sql
UPDATE config_empresa SET dias_activacion_periodo = 367;
UPDATE config_empresa SET dias_activacion_periodo = -1;
UPDATE config_empresa SET dias_activacion_periodo = NULL;
```

Resultados: 367 y -1 devolvieron **`23514`**, con restricción `config_empresa_dias_activacion_periodo_check`; NULL devolvió **`23502`** por NOT NULL. Técnicamente NULL lo rechaza NOT NULL, no el CHECK. Son **seis rechazos verificados** entre ambas bases.

**Veredicto:** conforme; sin hallazgo en estas rutas de instalación y migración.

## 2. Más peticiones que conexiones y bloqueo externo psql

Referencias: `backend/src/config/db.js:12`, `backend/src/services/periodos.service.js:131`, `:133`, `:140`; `backend/src/repositories/empresa.repo.js:19`.

Se insertó un período mensual **2026-M10** en configuración, con inicio 2026-10-01 y ventana vigente de 30 días. Con una sesión de administrador se lanzaron simultáneamente:

```js
await Promise.all(Array.from({ length: 20 }, () =>
  post(`/api/periodos/${id}/activar`)));
```

**Resultado ejecutado:** veinte respuestas **200**, lote completo en **344 ms**, dos evaluaciones en total y `pool.waitingCount=0` al finalizar. No se duplicaron evaluaciones pese a los reintentos concurrentes.

Después se abrió un proceso **psql real**, mediante `docker exec -i`, contra esa misma base desechable:

```sql
BEGIN;
SELECT id FROM config_empresa FOR UPDATE;
-- Se mantiene abierta esta transacción mientras llega otro POST de activación.
COMMIT;
```

El script esperó la confirmación de adquisición del bloqueo antes de lanzar el POST. `pg_stat_activity` mostró el SELECT `FOR SHARE` del backend esperando por **`transactionid`**, y `pg_blocking_pids` identificó al proceso bloqueador de psql. Se mantuvo el bloqueo otros **600 ms**, comprobando que la petición seguía pendiente. Tras enviar COMMIT a psql, respondió **200**; duración total de la petición: **659 ms**.

**Veredicto:** conforme. Hubo espera normal por el bloqueo externo y recuperación tras liberarlo, sin fallo ni espera permanente en esta reproducción.

## 3. Activar en paralelo con PUT de días

Referencias: `backend/src/services/periodos.service.js:133`, `:140`, `:141`; `backend/src/services/empresa.service.js:198`, `:199`; `backend/src/repositories/empresa.repo.js:21`.

Se cerró el período usado anteriormente y se preparó **2026-M09**, activable con 366 días y vencido con cero. El PUT real fue `PUT /api/config-empresa/frecuencia`, cuerpo `{"dias_activacion_periodo":0}`. No se sustituyeron las transacciones: para controlar el calendario se añadieron triggers únicamente en la base desechable y un bloqueo asesor retenido por una conexión observadora.

### PUT adquiere primero la configuración

Con valor confirmado 366, un trigger BEFORE INSERT en bitácora hacía `pg_advisory_xact_lock(741029)` solo para la acción `editar_dias_activacion_periodo`. El observador retenía ese bloqueo. Se lanzó el PUT de cero y se comprobó que esperaba en el trigger: ya había bloqueado y actualizado la empresa, pero todavía no había confirmado. Desde otra conexión se seguía leyendo **366**.

Entonces se lanzó la activación. Se observó su `FOR SHARE` esperando por `transactionid`. Al liberar el bloqueo asesor, el PUT confirmó **200** y la activación respondió **409**:

> El período 2026-M09 solo podía activarse hasta el 01/09/2026.

Quedaron **cero evaluaciones** para ese período. La decisión se tomó con **cero, el valor recién confirmado**, no con 366 leído antes de la espera.

### Activación adquiere primero la configuración

Se retiró el trigger anterior, se restauraron 366 días y se instaló otro BEFORE UPDATE en el período objetivo, pausando con el mismo bloqueo asesor. La activación llegó a ese trigger **después** de leer y retener `FOR SHARE` sobre la empresa. Se lanzó entonces el PUT de cero y se observó su SELECT `FOR UPDATE` esperando por `transactionid`.

Al liberar el bloqueo asesor, la activación terminó **200**, con **dos evaluaciones**; después el PUT terminó **200**, dejando cero días. Durante la activación, 366 era el valor confirmado y el PUT no pudo sustituirlo antes de su COMMIT.

**Veredicto:** conforme en ambos órdenes forzados. El contador `pg_stat_database.deadlocks` fue **0** en las dos bases al finalizar. Por lectura, activar bloquea período y luego empresa; el PUT de días bloquea empresa y no adquiere un bloqueo de fila de período. Esa explicación concuerda con las esperas observadas; no es una garantía universal sobre otras operaciones ajenas al alcance.

## 4. Rollback y cadena de auditoría

Referencias: `backend/src/services/empresa.service.js:198`, `:199`, `:218` y `:220`; `backend/src/repositories/empresa.repo.js:27`; `backend/src/config/db.js:18`.

### Fallo inducido al insertar bitácora

Con 30 días confirmados se tomó una instantánea de **todas las columnas de config_empresa** y del número de entradas de esa acción. Se creó en la base desechable:

```sql
CREATE FUNCTION public.revision_falla_audit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.accion = 'editar_dias_activacion_periodo' THEN
    RAISE EXCEPTION 'fallo sintetico';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER revision_falla_audit BEFORE INSERT ON bitacora
FOR EACH ROW EXECUTE FUNCTION public.revision_falla_audit();
```

Se envió un PUT de **7 días**. **Resultado ejecutado:** HTTP **500** esperado, error SQL `P0001`; la fila completa de empresa permaneció idéntica, incluidos los **30 días** y los metadatos de actualización. No se añadió ninguna entrada de esa acción. Se retiró el trigger después de la prueba.

### Dos PUT simultáneos

Se lanzó `Promise.all([put(40), put(50)])` desde 30. Para asegurar solapamiento efectivo se instaló un trigger de prueba que hacía `pg_sleep(0.3)` al insertar la auditoría de días. Se observó a una petición esperando en `FOR UPDATE` mientras la otra retenía la fila.

**Resultado ejecutado:** ambos PUT respondieron **200**. Consultando las nuevas entradas de bitácora por ID:

```json
[{"nuevo":40,"anterior":30},{"nuevo":50,"anterior":40}]
```

El valor final de empresa fue **50**. Se comprobó explícitamente que `anterior` de la segunda entrada coincidía con `nuevo` de la primera, además de la coincidencia del último `nuevo` con el estado final. El orden 40 y luego 50 es el observado, no una promesa de orden por llegada HTTP.

**Veredicto:** conforme; el fallo de auditoría revierte la configuración y las ediciones concurrentes conservan una cadena coherente.

## 5. Fecha futura almacenada no rescata un período vencido

Referencias: `backend/src/services/periodos.service.js:140`, `:141`; `backend/src/utils/periodo.util.js:149`.

Se restauraron 30 días y se insertó directamente una fila legada sintética:

```sql
INSERT INTO config_periodo
  (anio, numero_periodo, frecuencia, periodos_por_anio, fecha_inicio, fecha_fin)
VALUES (2002, 3, 'trimestral', 4, '2099-01-01', '2099-12-31')
RETURNING id;
```

Se solicitó `POST /api/periodos/:id/activar`. **Resultado ejecutado: 409**, con mensaje exacto:

> El período 2002-Q3 solo podía activarse hasta el 31/07/2002.

La fila conservó **`estado=configuracion`** y quedó con **cero evaluaciones**. Por lectura, el inicio se deriva de año, número y períodos por año; la ejecución confirmó que la fecha guardada en 2099 no prevalece. El rechazo se produjo por la ventana, antes de intentar activar otro período.

**Veredicto:** conforme; sin hallazgo.

## Límites y limpieza

Se ejecutaron reproducciones propias contra PostgreSQL y HTTP reales; no se ejecutó la suite general ni se tomó la suite existente como evidencia propia. Los triggers y bloqueos de prueba solo vivieron en las bases sintéticas. Las duraciones son observaciones locales, no límites de producción.

Se cerraron servidor HTTP, conexiones, psql y temporizadores del arnés. Se detuvo el contenedor creado con `--rm`, eliminando las dos bases desechables. No se enviaron correos, no se accedió a la base de desarrollo y no se modificó código, migraciones ni otros informes. El único archivo escrito en el repositorio por esta verificación es **`docs/revisiones/2026-10-28-periodos-pg.md`**. Sin commit.
