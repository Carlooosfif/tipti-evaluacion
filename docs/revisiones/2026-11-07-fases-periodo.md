# Segunda revisión independiente: fases-periodo

- **Fecha:** 2026-11-07.
- **HEAD completo:** `492791806122c66b01cc6bc858b6ab95dce11228`.
- **Alcance:** cambios sin commitear contra ese HEAD. Inventario inicial: 40 archivos modificados y 7 nuevos, antes de añadir este informe. Se identificaron con `git status --short`, `git diff HEAD` y lectura de los archivos nuevos. Esta segunda pasada se limita a FP-01 a FP-04; no constituye una nueva aprobación del resto del diff.
- **Foco solicitado, transcripción literal:**

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> Segunda pasada: verificar SOLO las correcciones de los hallazgos de docs/revisiones/2026-11-06-fases-periodo.md, sin abrir una revisión nueva del resto.
> - FP-01: frontend/src/pages/ObjetivosEvaluacion.jsx (confirmar, puedeEditar/editable, enviar, enCurso, edicion) y su test en backend/tests/formularioObjetivos.test.js: si existe todavía algún orden de eventos (edición inválida, guardado pendiente, guardado en curso, guardado fallido, edición durante la confirmación) en el que el servidor confirme una definición distinta de la visible; si el test ejecuta el código real.
> - FP-02: fn_detalle_objetivos_bloqueo en db/schema.sql y en db/migraciones/2026-11-07-fases-periodo.sql: si el rechazo del cambio de evaluacion_id cierra el traslado en ambos sentidos, si queda otra forma de alterar la definición o la cantidad de objetivos de una evaluación confirmada, y si esquema y migración siguen idénticos; sondas en backend/tests/e2e/fases.pg.mjs.
> - FP-03: config_periodo_fase_check en esquema y migración: si alguna combinación estado/fase fuera de las cuatro del plan (incluidos NULL) pasa el CHECK; sondas en fases.pg.mjs.
> - FP-04: no se corrigió editando migraciones antiguas. Motivo: el runner de despliegue (rama feat/despliegue, deploy/operaciones.py, que no forma parte de este diff) registra cada migración aplicada con su sha256 en deploy_control.migrations, no reaplica las registradas y aborta si cambia el hash de una ya aplicada. Se documentó la condición en la cabecera de la migración nueva. Verificar si esta justificación es correcta para el flujo de una base nueva (schema.sql y luego todas las migraciones en orden) y para una base existente, y si queda algún escenario de ese runner en el que el problema se manifieste.
> Codex CLI no tiene Docker ni PostgreSQL: indica qué conclusiones son inferencia. Para referencia, quien implementó ejecutó npm run test:rbac en Docker con resultado 644/644; no lo tomes como prueba sin comprobar lo que puedas.

## Resultado

**1 hallazgo: 0 críticos, 0 altos, 1 medio y 0 bajos.** FP-01 queda corregido en los escenarios locales comprobados; FP-02 y FP-03 quedan corregidos por inspección, pendientes de ejecución SQL independiente. FP-04 sigue siendo aplicable al adoptar con el runner una base que ya utilizó las fases nuevas y carece del registro de migraciones correspondiente.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| FP-04 | Media | El registro no evita el fallo al adoptar una base actualizada sin historial del runner | Inferido del runner real y del CHECK antiguo; no se ejecutó PostgreSQL |

## FP-04 — Adopción de una base actualizada sin registro

- **Severidad:** media. Hallazgo anterior parcialmente resuelto por la condición operativa, con un escenario residual concreto.
- **Ubicación:** `db/migraciones/2026-11-07-fases-periodo.sql:21`. Dependencia: `db/migraciones/2026-10-29-outbox-destinatario-no-permitido.sql:21`. El comportamiento que hace insuficiente la justificación está en `deploy/operaciones.py:102`, `:113` y `:122` del worktree de despliegue.
- **Evidencia comprobada por lectura:** el runner reconoce una base existente comprobando dos tablas, crea `deploy_control` si falta y considera pendientes todos los archivos no registrados. No reconstruye el historial desde el esquema ni exige un procedimiento de adopción. La migración de octubre sustituye incondicionalmente el CHECK por una lista que excluye `plazo_cambiado`.
- **Reproducción propuesta, NO ejecutada:** exclusivamente en una base desechable y con los roles/variables del runner correctamente configurados:

  1. Inicializarla con el `schema.sql` actual, sin crear `deploy_control`; esto representa una instalación creada mediante el esquema o una restauración que solo conservó `public`.
  2. Insertar un estado válido que el consumidor nuevo puede producir:

```sql
INSERT INTO public.notificaciones_outbox
 (clave_idempotencia,tipo,para,asunto,cuerpo,estado,motivo_cancelacion)
VALUES ('revision-fp04','plazo_por_vencer','revision@example.test',
        'Prueba','Prueba','cancelado','plazo_cambiado');
```

  3. Con backend y analítica detenidos, ejecutar en el entorno aislado el runner real, apuntando `TIPTI_SQL_DIR` al directorio `db` de esta revisión:

```text
python deploy/operaciones.py migrate
```

- **Resultado inferido:** `empty=False`; el runner crea un registro vacío y recorre todas las migraciones. Al llegar a `2026-10-29-outbox-destinatario-no-permitido.sql`, el ADD del CHECK rechaza la fila con SQLSTATE `23514`. La operación se detiene antes de la migración de noviembre que restaura la lista amplia. El mensaje del runner sería `Operación detenida: error PostgreSQL 23514; revisar SQL/datos sin borrarlos`. No es una salida observada. Las migraciones anteriores ya confirmadas permanecen registradas; reintentar conserva el mismo bloqueo.
- **Impacto concreto:** impide incorporar al despliegue una base previamente actualizada manualmente o restaurada sin `deploy_control`, aunque sus datos y esquema sean válidos para el código actual. La propia arquitectura local documenta migraciones aplicadas a mano, por lo que el historial del runner no puede darse por existente en toda base adoptada. No se afirma que este escenario haya ocurrido en producción.
- **Corrección propuesta:** conservar intactas las migraciones antiguas ya registradas y definir una adopción verificable para bases existentes sin historial: preflight que detecte el esquema actual y un baseline auditado de las migraciones ya representadas, sin ejecutar los CHECK antiguos reductores. Alternativamente, rechazar explícitamente esa adopción antes de aplicar nada y documentar un procedimiento soportado de incorporación/restauración que preserve el registro. Añadir al despliegue una prueba desechable con `plazo_cambiado` y registro ausente; la migración nueva no puede reparar un error que ocurre antes de alcanzarla.
- **Arquitectura:** no se propone editar migraciones antiguas ni eludir sus hashes. La condición nueva no contradice las garantías de integridad de `CLAUDE.md`, pero no sustituye el flujo de adopción de las bases administradas manualmente que ese documento describe.

## Lo comprobado sin hallazgos

### FP-01: confirmación y autoguardado

**Ejecutado:** además de las pruebas del repositorio, se extrajeron de la pantalla actual las funciones completas `enviar`, `programarGuardado` y `confirmar`, y se ejecutaron con `node:vm`, validación real y API simulada. Se controló la resolución de un PUT previo con una promesa retenida. Resultados observados:

| Entrada y orden | Llamadas observadas | Resultado |
|---|---|---|
| Nombre visible vacío; sin temporizador | Ninguna | Faltante `Objetivo 1, campo objetivo: Texto obligatorio o demasiado largo (máximo 200)` |
| Definición válida y temporizador pendiente | `PUT:Visible`, `POST:confirmar` | El guardado precede a la confirmación |
| PUT anterior retenido, edición visible posterior, confirmar, resolver anterior | `PUT:Anterior`, `PUT:Visible`, `POST:confirmar` | La respuesta antigua no sobrescribe la revisión visible |
| Mismo orden, pero falla el PUT anterior | `PUT:Anterior`, `PUT:Visible`, `POST:confirmar` | La cola recupera el error y guarda lo visible antes del POST |
| Estado de guardado fallido; falla también el reintento de lo visible | `PUT:Visible` | No hay POST; faltante `PUT fallido` |

El método de reproducción fue cargar `frontend/src/evaluacionValidacion.js` sin su última declaración `export`, extraer cada función desde `const <nombre> =` hasta la declaración siguiente y publicarla en el contexto VM. La API simulada devolvió para PUT `{objetivos: body.objetivos}` y registró método/nombre. Para el PUT antiguo se retuvo una promesa antes de resolver o lanzar error; `edicion.current=2` y el guardado antiguo usó revisión 1. Los setters actualizaron el contexto y la definición visible. No se crearon archivos de prueba en el repositorio.

**Lectura:** `confirmar` valida siempre, cancela el debounce, reenvía la revisión visible si el estado no es sincronizado y espera la cola antes del POST. `enviar` serializa PUT y solo aplica una respuesta si su número coincide con `edicion.current`. La edición inválida incrementa también esa revisión, evitando que una respuesta anterior la borre. `editable = puedeEditar && !confirmando` deshabilita los campos de definición y oculta alta/quitar mientras confirma; el botón también queda deshabilitado. No se identificó otra secuencia local de las solicitadas que confirme una definición anterior.

**Qué prueba realmente el test:** `backend/tests/formularioObjetivos.test.js:116` sí ejecuta la función real `confirmar` y el espejo real de validación. Sin embargo, en `:113` sustituye `enviar` por un stub y arranca `enCurso` resuelto; el caso llamado «guardando» solo cambia un string. La deshabilitación se comprueba con una expresión regular en `:138`, sin montar React. Por tanto, sus resultados no demuestran por sí solos la cola real, los fallos de red ni eventos DOM durante la espera. Las cinco sondas independientes anteriores amplían esa evidencia, sin equivaler a una prueba de navegador.

### FP-02: traslado y bloqueo de objetivos

**Ejecutado:** comparación textual, normalizando CRLF, de las tres funciones SQL desde `CREATE OR REPLACE FUNCTION` hasta `$$;`: las tres son idénticas en esquema y migración. También pasan los tests que comparan esos cuerpos y su `search_path`.

**Inferido por lectura:** en `db/schema.sql:838` y migración `:217`, cualquier UPDATE que cambie `evaluacion_id` lanza `23514` antes del retorno rápido y antes de consultar la confirmación. Cubre ambos sentidos y también el traslado entre dos evaluaciones sin confirmar. `evaluacion_id` es NOT NULL, y el rechazo usa `IS DISTINCT FROM`.

Las diez columnas de definición del plan están comparadas con `IS NOT DISTINCT FROM`; modificarlas lleva a la consulta del padre con `FOR SHARE`. INSERT y DELETE toman también ese camino y rechazan un padre confirmado. El retorno rápido permite exclusivamente cambios ajenos a la definición, conforme al plan. No se encontró otro escape en esas operaciones manteniendo el padre confirmado y los triggers habilitados. Un borrado en cascada del padre elimina la evaluación completa; no deja una evaluación confirmada superviviente con menos objetivos. Modificar directamente la confirmación del padre sigue siendo una capacidad del escritor SQL compartido, ya utilizada por el desbloqueo autorizado; este trigger no implementa identidad del usuario HTTP.

**Sondas, leídas pero NO ejecutadas:** `fases.pg.mjs:221` prueba el traslado hacia la confirmada si encuentra origen; en la base migrada hay un origen fijo, evaluación 3, y destino confirmado 2, por lo que allí no depende de ese condicional. Las sondas comprueban `23514`, no cualquier error. No prueban explícitamente el traslado inverso ni cada columna por separado; su cobertura no debe describirse como exhaustiva.

### FP-03: cuatro combinaciones estado/fase

**Inferido:** el CHECK actual solo usa comparaciones de `estado` NOT NULL y predicados de fase con resultado booleano definido (`IS NULL`, `IS NOT NULL`, `IS NOT DISTINCT FROM`). El enum de fase solo tiene dos valores. Por tanto, ninguna alternativa produce el NULL que antes permitía `cerrado/NULL`; `estado=NULL` queda rechazado por NOT NULL.

**Ejecutado como tabla lógica en JavaScript, NO como CHECK PostgreSQL:** 9 combinaciones de los tres estados y las dos fases más NULL: 4 aceptadas y 5 rechazadas. Las aceptadas fueron exactamente `configuracion/NULL`, `activo/definicion_objetivos`, `activo/evaluacion` y `cerrado/evaluacion`. Esquema y migración expresan el mismo predicado; el cast de la migración califica además `public`.

**Sondas leídas, NO ejecutadas:** la nueva de `fases.pg.mjs:227` inserta `cerrado/NULL` y exige `23514`; se conserva la de `configuracion/evaluacion` y la de UPDATE de activo a fase NULL. No hay una matriz SQL de todas las combinaciones. La corrección respeta «Estados inválidos estructuralmente imposibles» de `CLAUDE.md`; no se identificó contradicción arquitectónica en FP-02/FP-03 corregidos.

### FP-04: casos cubiertos por la justificación

**Lectura del runner real:** `git show feat/despliegue:deploy/operaciones.py` falla porque ese archivo aún no está en el commit de la rama. Se localizó mediante `git worktree list --porcelain` y se leyó completo en `C:/Users/Carlos/Desktop/tipti-deploy/deploy/operaciones.py`. SHA256 observado: `5eca43f0e19556707ee03d3bd3db61ab4a07a09bf7436da4c04136c1a0c38a89`. Se utilizó solo como dependencia solicitada; no se revisó el despliegue en general ni se modificó ese worktree.

| Flujo | Conclusión inferida |
|---|---|
| Base nueva vacía: esquema actual y después todos los SQL ordenados | No reproduce FP-04: no hay cancelaciones nuevas que violen la lista antigua; noviembre restaura la restricción amplia antes de arrancar la aplicación |
| Base existente anterior a fases, sin registro, actualizada por primera vez | No reproduce FP-04 con datos válidos para la versión anterior: aún no existe `plazo_cambiado` |
| Base con migraciones antiguas registradas y hashes intactos | Las omite; aplica noviembre si está pendiente. La justificación es correcta |
| Base actual con historial completo del runner preservado | Las omite. Reejecutar no reduce el CHECK |
| Archivo antiguo registrado cuyo contenido fue editado | Aborta por hash antes de aplicar las pendientes. Esto confirma que editar migraciones antiguas sería una corrección incompatible con ese flujo |
| Base que ya usó fases, sin registro suficiente, con una cancelación `plazo_cambiado` | Sigue fallando: hallazgo FP-04 |

`git diff --name-only HEAD -- db/migraciones` solo mostró el README entre los archivos versionados modificados; noviembre es nuevo. No se corrigió editando un SQL antiguo. Las sondas actuales de migración aplican noviembre sobre el esquema anterior y la repiten; no recorren toda la cadena con una cancelación nueva ni ejercitan la adopción por el runner.

## Validación realizada y límites

- **Inventario y lectura:** `git status --short`, `git diff HEAD`, `git diff HEAD --stat`, `git rev-parse HEAD`; archivos nuevos incluidos explícitamente. Se examinaron los archivos completos del foco, el informe anterior, `CLAUDE.md` y las dependencias pertinentes de validación, servicio y migraciones. El inventario global no amplía la revisión a defectos nuevos del resto de la tarea.
- **Backend ejecutado:** desde `backend/`, `npm test -- --runInBand --coverage=false`: **50/50 suites, 1689/1689 tests**, 0 snapshots, **37,26 s**, código 0. Se desactivó la escritura de cobertura para respetar la restricción de archivos. Las pruebas con mocks no validan la persistencia o concurrencia real en PostgreSQL.
- **Sondas ejecutadas:** Node por entrada estándar, 5 escenarios de frontend con funciones reales/API simulada; 3 comparaciones textuales de funciones SQL idénticas; tabla lógica de 9 combinaciones con 4 válidas. La tabla lógica no se presenta como ejecución SQL.
- **Build intentado:** se invocó el mismo CLI Vite del script `build`, con salida en un directorio temporal externo. Falló con código 1 al cargar `vite.config.js`: `Cannot read directory "../../..": Access is denied` y `Could not resolve ... vite.config.js`. No demuestra un defecto del cambio ni un build aprobado. El directorio temporal se eliminó en `finally` (`TEMP_BUILD_REMOVED`). Un intento previo mediante Python no arrancó por restricciones del ejecutable; el comando PowerShell inicial con limpieza fue rechazado por la política del entorno antes de ejecutarse.
- **Entorno comprobado:** `Get-Command docker,psql` localiza `docker.exe`, pero no `psql`; `docker version` no puede conectar al motor por permisos en `npipe`. No se ejecutó `npm run test:rbac` ni se tocó ninguna base. Los **644/644** comunicados por quien implementó no se adoptan como evidencia de esta revisión.
- **No probado:** navegador/React real, múltiples pestañas o escritores HTTP concurrentes, PostgreSQL real, matriz SQL completa, bloqueos del trigger, aplicación completa de migraciones y runner con una base restaurada. Las conclusiones SQL y el escenario residual de despliegue están marcados como inferencias.
- No se corrigió código, no se añadieron pruebas al repositorio, no se hicieron commits ni cambios de configuración o datos. Este informe es el único archivo añadido por la revisión.
