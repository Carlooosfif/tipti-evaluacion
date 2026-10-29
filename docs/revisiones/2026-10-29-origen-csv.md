# Revisión independiente de seguridad e integridad: origen-csv

Fecha: 2026-10-29.

HEAD: `3e8ea6a497aaed4591e8d8298aea749520655af5`.

Alcance: cambios sin commitear contra ese HEAD, identificados mediante `git status --short` y `git diff HEAD`, incluyendo los archivos nuevos. El dictamen se limita al ajuste de origen solicitado; no reabre la revisión general de la carga CSV. Se leyeron los archivos del foco completos y se siguieron las dependencias necesarias. Los comentarios, bitácoras y revisiones anteriores no se usaron como prueba de ejecución.

## Foco que se pidió revisar

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> SOLO el ajuste "origen 'csv'" sobre la carga CSV ya revisada (no re-revisar el resto de la tarea). Archivos: db/schema.sql (enum origen_colaborador), db/migraciones/2026-10-29-origen-csv.sql y su README, backend/src/utils/cargaColaboradores.util.js (opcion origen, origenNuevo, bajas implicitas, cambios/aplicar/resumen), backend/src/services/replica.service.js (INSERT/UPDATE con origen, WHERE de la baja implicita y su comprobacion de rowCount), backend/src/services/cargaColaboradores.service.js y sincronizacion.service.js (opciones), frontend/src/theme.css, y los tests nuevos (cargaColaboradores.util.test.js bloque "origen", cargaColaboradores.service.test.js dos tests nuevos, tests/e2e/carga.pg.mjs parte H y su uso en rbac.e2e.mjs).
> Revisar:
> - que toda alta por CSV quede con origen 'csv' y toda alta por sincronizacion con 'sincronizado', y si algun camino de escritura de colaboradores (datos de muestra, usuarios, seed) queda inconsistente con la regla.
> - que las bajas implicitas solo alcancen filas 'sincronizado' (plan y escritura), y que 'csv' y 'manual' nunca se den de baja por ausencia.
> - la transicion csv -> sincronizado: cuando ocurre, cuando no (fila rechazada, carga CSV sobre fila sincronizada), su efecto en accion/huella/eventos/bitacora, y si deberia ocurrir o no en otros casos.
> - la migracion: idempotencia sobre base nueva y migrada, uso de ADD VALUE dentro de transaccion en PostgreSQL 16, orden del enum frente a schema.sql, y si falta reetiquetar filas existentes.
> - concurrencia: el origen leido en el plan frente al escrito bajo el bloqueo EXCLUSIVE; la comprobacion de rowCount en la baja implicita.
> - otros consumidores del valor origen (frontend Usuarios, analitica, repositorios) que asuman solo dos valores.
> - si los tests cubren de verdad "cargar por CSV + sincronizar -> los del CSV siguen activos" y la transicion.

## Resultado

**0 críticas, 0 altas, 0 medias y 0 bajas.** No se identificaron defectos nuevos atribuibles al ajuste solicitado dentro de la evidencia disponible. Esto no equivale a certificar una ejecución contra PostgreSQL: migración y concurrencia real quedaron sin ejecutar por falta de acceso al motor Docker.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| — | — | Sin hallazgos en el ajuste revisado | Ejecución de Jest y comprobaciones independientes en memoria; lectura y contraste documental para PostgreSQL |

No hay apartados individuales de hallazgos porque no se confirmó ninguno.

## Lo comprobado sin hallazgos

### Altas y protección por ausencia

**Ejecutado:** `npm test -- --coverage=false --runInBand`, desde `backend/`: **34/34 suites, 1034/1034 pruebas**, 0 snapshots, salida 0, 23,453 s. Incluye los tests nuevos de origen del planificador y los dos tests nuevos de servicio.

**Ejecutado independientemente de los tests existentes:** 36 casos del planificador, con el producto de tres orígenes (`manual`, `csv`, `sincronizado`), dos estados de actividad, dos operaciones y tres entradas (ausencia, identidad sola, correo inválido). Salida: `36 casos independientes OK (ausencia, identidad sola, rechazo; tres origenes, dos estados y dos operaciones)`.

En esos casos, solo una fila activa sincronizada y ausente en una sincronización produce baja implícita. Una fila manual se rechaza; una fila rechazada carece de instrucciones de aplicación y su presencia impide la baja por ausencia. La identidad sola basta para adoptar una fila CSV aceptada, incluso si está inactiva: la adopción no la reactiva. Esto coincide con la regla declarada en `CLAUDE.md`, que exige presencia aceptada, sin exigir cambios personales ni actividad.

**Ejecutado con cliente SQL simulado, no con PostgreSQL:** otros 5 casos invocaron el escritor real: dos altas verificaron que el último parámetro del INSERT fuera respectivamente `csv` y `sincronizado`; tres bajas comprobaron el predicado `AND origen = 'sincronizado'` y las respuestas con `rowCount` 0, 1 y 2. Solo 1 se acepta. Salida: `5 casos escritor OK: parametros de altas csv/sincronizado y rowCount 0/1/2`.

**Lectura:** `cargaColaboradores.service.js:34` declara `origen: 'csv'`; `sincronizacion.service.js:81` declara `origen: 'sincronizado'`. `cargaColaboradores.util.js:254` rechaza la opción ausente o inválida; las altas llevan ese origen. `replica.service.js:108` lo pasa explícitamente al INSERT. Las bajas tienen la lista blanca tanto en `cargaColaboradores.util.js:345` como en `replica.service.js:152`. Un `activo = no` explícito puede desactivar una fila CSV: la protección solicitada es contra ausencia, no contra una orden explícita.

### Transición, huella y auditoría

**Ejecutado por Jest:** el test de servicio carga realmente mediante `vistaPrevia` y `confirmar` sobre su base simulada; comprueba ambas altas CSV, sincroniza con solo una presente, verifica que la ausente sigue activa y CSV y que la presente pasa a sincronizada. Verifica el evento `modificacion` con `campos: ['origen']`. Una segunda sincronización omite la adoptada y comprueba su baja, conservando activa a la otra fila CSV. No es un test que se limite a inspeccionar las opciones del llamador.

**Ejecutado por Jest:** el bloque `origen` comprueba obligación de la opción, altas de ambos orígenes, exclusión de CSV/manual de bajas, transición sin otro cambio, rechazo sin transición, conservación de origen en sentido inverso y cambio de huella. El segundo test nuevo de servicio fuerza `rowCount: 0` y verifica que la modificación anterior se revierte en la base simulada.

**Inferido del código:** `origenNuevo` solo alcanza la salida aplicable de las filas aceptadas. La transición agrega un cambio `origen` (`cargaColaboradores.util.js:426`), evita `sin_cambios` aunque no cambie otro campo, entra en `aplicar`, en `pasan_a_sincronizado` y en la huella de todo el plan. El servicio de sincronización incluye esa fila en sus eventos de modificación y la bitácora almacena resumen y campos de eventos. El resumen público de sincronización informa `modificados`; no expone el contador separado `pasan_a_sincronizado`. La bitácora conserva como máximo 50 eventos por ciclo, límite ya presente en HEAD, no introducido por este ajuste.

Una carga CSV sobre una fila sincronizada mantiene su origen, aunque la modifique o reactive. Una fila CSV que la fuente acepta con baja explícita también pasa a sincronizada y queda inactiva. Las cuentas manuales y de administración se rechazan antes de la adopción. No se encontró contradicción con las decisiones de arquitectura de `CLAUDE.md` dentro de este foco.

### Migración y concurrencia

**Contraste documental y lectura, no ejecución SQL:** el enum de `schema.sql:59` es `manual, sincronizado, csv`. La migración agrega `csv` al final con `IF NOT EXISTS`, entre BEGIN y COMMIT, sin usar el valor nuevo antes del COMMIT. PostgreSQL 16 documenta que el valor agregado dentro de una transacción solo se puede usar después de confirmarla, que la posición predeterminada es al final y que `IF NOT EXISTS` evita el error si ya existe. Por ello se deduce que el archivo es válido e idempotente tanto sobre el enum anterior como sobre el nuevo. Fuente: [PostgreSQL 16, ALTER TYPE](https://www.postgresql.org/docs/16/sql-altertype.html).

**Lectura del test, no ejecución e2e:** la parte H aplica dos veces la migración sobre una base creada con el esquema nuevo y comprueba el orden exacto. No prueba agregar por primera vez el valor a un enum antiguo; ese escenario quedó sin verificación ejecutada en esta revisión.

**Ejecutado:** `git grep -n cargar_colaboradores_csv HEAD -- backend db` no devolvió coincidencias. Los servicios de carga son nuevos y no están en HEAD. Esto apoya que no hace falta reetiquetar datos producidos por la versión de HEAD. **No demuestra** que ninguna instalación haya ejecutado una versión intermedia sin commitear: no se inspeccionaron bases reales. Para una base que ya hubiera usado la carga anterior, el archivo no corrige las altas mal etiquetadas; la propia migración describe esa condición y su tratamiento manual. No se asumió verdadera su afirmación de que nunca se publicó.

**Inferido:** ambos servicios de escritura toman primero los bloqueos y después leen el contexto y calculan el plan usando el mismo cliente transaccional. El EXCLUSIVE se conserva hasta el fin de la transacción. PostgreSQL documenta su conflicto con ROW EXCLUSIVE (INSERT/UPDATE/DELETE) y ROW SHARE (lecturas con bloqueo), por lo que otra transacción no puede cambiar `origen` entre esa lectura y la escritura. Fuente: [PostgreSQL 16, bloqueos explícitos](https://www.postgresql.org/docs/16/explicit-locking.html). La comprobación estricta de `rowCount` añade defensa contra planes inconsistentes; el fallo se propaga a `db.tx`, cuyo manejador ejecuta ROLLBACK. Los tests simulados no demuestran esos bloqueos reales.

### Otros productores y consumidores

**Lectura y búsquedas con `rg`:** `colaboradores.repo.js:159` crea usuarios explícitamente manuales; los tres INSERT del seed también usan `manual`. La gestión ordinaria de usuarios no reescribe el origen. El frontend Usuarios muestra el valor recibido sin bifurcación entre solo dos valores y `theme.css:127` añade `.chip.csv`. Los repositorios devuelven el origen sin una conversión binaria. Las consultas analíticas revisadas no filtran colaboradores por origen; el campo `origen` de `modelo_versiones` es otro concepto.

**Excepción heredada identificada, no defecto nuevo del ajuste:** `datosMuestra.service.js:391` omite la columna y recibe el DEFAULT `sincronizado` de `schema.sql:350`, aunque esas filas sintéticas no provengan de una lectura corporativa. Siguen siendo candidatas a baja implícita. Este comportamiento ya existía contra HEAD; no se atribuye al ajuste CSV ni se afirma que los datos de muestra queden protegidos como CSV. Se distinguen mediante `es_muestra`; la ruta de generación solo se monta fuera de producción. Cambiar su política requeriría una decisión específica sobre datos de demostración, no reetiquetarlos como si hubieran entrado por CSV.

**Lectura del e2e:** F crea las dos altas por HTTP CSV. H consulta esas mismas cédulas antes y después de la sincronización real de los diferidos, comprueba actividad y origen CSV y que no figuren entre las bajas. La adopción e2e usa una fila existente reetiquetada por SQL a CSV, no un alta CSV que luego se agrega a la fuente; esa combinación completa sí la ejecuta el test de servicio simulado. `rbac.e2e.mjs` llama a preparar H antes de los diferidos y a comprobar H después de POST /sincronizacion. No se confundió cobertura escrita con ejecución observada.

## Validación realizada y límites

Comandos de inventario y lectura: `git status --short`, `git rev-parse HEAD`, `git diff HEAD --stat`, `git diff HEAD`, `git grep -n cargar_colaboradores_csv HEAD -- backend db`, `rg --files -g AGENTS.md -g CLAUDE.md`, búsquedas de `origen` e `INSERT INTO colaboradores` con `rg` y lectura UTF-8 con `Get-Content` (también por tramos). Git avisó que no podía leer el archivo global de exclusiones y de la conversión futura CRLF/LF de la bitácora; las consultas de status/diff sí devolvieron resultados.

Validaciones ejecutadas:

| Comando / comprobación | Resultado observado |
|---|---|
| `npm test -- --coverage=false --runInBand` en backend | Salida 0; 34 suites y 1034 tests aprobados; 0 snapshots |
| Script Node por entrada estándar: matriz del planificador | 36 casos aprobados; sin archivos temporales |
| Script Node por entrada estándar: escritor con cliente simulado | 5 casos aprobados; sin conexión a base |
| `docker version --format '{{.Server.Version}}'` | Salida 1; acceso denegado al pipe `docker_engine` y al archivo de configuración Docker |
| `Get-Command psql,postgres -ErrorAction SilentlyContinue` | No se encontraron ejecutables en PATH |

Los scripts independientes se ejecutaron desde backend mediante here-string de PowerShell canalizado a `node`. El primero llamó al planificador real con contexto mínimo de una persona (`12345`, Ana, `ana@tipti.market`), formatos y evaluaciones vacíos, dominio permitido y las combinaciones descritas; comprobó con `node:assert/strict` las bajas, origen a aplicar, actividad y rechazo sin aplicación. El segundo sustituyó exclusivamente en memoria la dependencia de asignaciones, llamó a `aplicarPlan` y comprobó parámetros y SQL mediante el cliente simulado. Son pruebas de lógica JavaScript, no pruebas de semántica SQL.

No se ejecutó `npm run test:rbac`, ya que el diagnóstico previo mostró que no se podía usar Docker. Por tanto no se comprobaron en ejecución la migración en PostgreSQL 16, los bloqueos, la concurrencia ni las aserciones e2e de H. Tampoco se consultó o alteró la base de desarrollo.

No se ejecutó el build del frontend: generaría artefactos dentro del repositorio, fuera del único archivo cuya modificación permite esta revisión. El cambio visual del foco es una regla CSS; se revisó por lectura, sin navegador ni comprobación visual.

El inventario inicial tenía 19 archivos rastreados modificados y 16 entradas no rastreadas (una de ellas el directorio de fixtures). Se distinguieron los archivos nuevos del diff, que no los muestra. La revisión del resto de cambios de la carga CSV quedó fuera del dictamen por la restricción explícita de foco. No se crearon scripts, tablas ni bases temporales; no hubo recursos desechables pendientes de limpiar. Se desactivó coverage para evitar escribir su informe en el repositorio. El único archivo creado por la revisión es este informe.
