# Verificación independiente: correo-evaluador-verificacion

Fecha: **2026-10-29**. HEAD completo: **423b59cf24e6046c9659bfea913aae9b7581dc33**.

Alcance: cambios sin commitear contra ese HEAD, incluidos los archivos nuevos, limitando el dictamen de esta segunda pasada a las correcciones de CE-01, CE-02 y CE-04. CE-03 permanece fuera del dictamen por instrucción expresa. Se excluyen Dashboard.jsx y package-lock.json. El informe anterior se usó para identificar los defectos denunciados, no como prueba de sus conclusiones.

## Foco solicitado, literal

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> SEGUNDA PASADA: verificar SOLO las correcciones de CE-01, CE-02 y CE-04 de docs/revisiones/2026-10-29-correo-evaluador.md (CE-03 queda pendiente de decision de diseno y NO se corrigio; ignorar Dashboard.jsx y package-lock.json).
> - CE-01 y CE-04: backend/src/services/usuarios.service.js (actualizar: con cambio de correo toma replica.bloquearColaboradores antes de cualquier escritura, relee el correo bajo bloqueo y lo usa como anterior; 55P03/40P01 -> 409). Comprobar que ya no hay correo anterior obsoleto ni interbloqueo entre dos cambios de correo (tambien evaluadores mutuos), el orden de bloqueos frente a activar(), carga CSV, sincronizacion y Asignaciones, y que no se rompe la gestion sin cambio de correo.
> - CE-02: backend/src/services/asignaciones.service.js (seguirCambioDeCorreo cuenta evaluaciones_actualizadas), backend/src/utils/cargaColaboradores.util.js (evaluaciones_por_seguimiento en el plan, huella y aviso; solo si la cuenta podra evaluar) y backend/src/services/replica.service.js (invariante y suma). Comprobar que toda evaluacion activa que mueva el seguimiento este en el plan y en la huella, y que el resumen la cuente.
> - Tests nuevos: backend/tests/seguirCorreoEvaluador.test.js, cargaColaboradores.util.test.js y cargaColaboradores.service.test.js (casos CE-01, CE-02, CE-04).

## Resultado

**0 críticas, 0 altas, 0 medias y 0 bajas. No se encontraron hallazgos en las correcciones revisadas.** La lectura y las ejecuciones con simulación respaldan las correcciones; no se ejecutó una prueba de concurrencia PostgreSQL y no se certifica ausencia universal de interbloqueos.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| — | — | Ningún hallazgo dentro del foco | Pruebas ejecutadas y análisis de código descritos abajo |

No hay apartados individuales de hallazgos porque no se identificaron defectos reproducibles o sustentados por el código dentro de esta segunda pasada.

## Lo comprobado sin hallazgos

### CE-01: correo anterior releído bajo bloqueo

**Ubicaciones:** `backend/src/services/usuarios.service.js:232`, `backend/src/services/replica.service.js:48`.

**Ejecutado:** el test específico de CE-01/CE-04 pasa con una cuenta leída inicialmente como `a@tipti.market`, una relectura simulada como `b@tipti.market` y destino `c@tipti.market`. Verifica que seguimiento recibe `b@tipti.market`, y que las primeras consultas son, en este orden:

```sql
SET LOCAL lock_timeout = '5s';
SELECT id FROM public.config_periodo ORDER BY id FOR SHARE;
LOCK TABLE public.colaboradores IN EXCLUSIVE MODE;
SELECT correo FROM colaboradores WHERE cedula = $1;
```

El test también verifica que el bloqueo precede al UPDATE de la cuenta. Los casos de ambas políticas, usuarios y administradores, pasan y comprueban escritura antes de seguimiento con el mismo client.

**Inferido del código:** el bloqueo está antes de aplicarFormato, aplicarEvaluador y repo.actualizar, no solamente antes del último UPDATE. En READ COMMITTED, que es el aislamiento que usa este camino, la consulta posterior al LOCK ve el correo confirmado por quien lo modificó antes. Por ello la secuencia a→b→c sigue desde b en el segundo cambio. Si el destino ya coincide con el correo releído, seguirCambioDeCorreo retorna sin arrastrar otra vez. La transacción real de `config/db.js` hace rollback ante una excepción.

**Límite:** el test sustituye db.tx por una llamada al callback. Su caso titulado «se revierte» demuestra rechazo y ausencia del evento posterior, no un rollback PostgreSQL.

### CE-04: serialización y compatibilidad del orden de bloqueos

**Ubicaciones:** `backend/src/services/usuarios.service.js:234`, `backend/src/services/usuarios.service.js:274`, `backend/src/services/replica.service.js:48`, `backend/src/services/periodos.service.js:131`, `backend/src/services/asignaciones.service.js:266`.

**Inferido, no ejecutado contra PostgreSQL:** dos cambios de correo piden EXCLUSIVE sobre la misma tabla antes de adquirir filas de colaboradores. Solo uno puede avanzar a las escrituras; el otro todavía no retiene la fila de su propia cuenta. Esto elimina el ciclo original entre cuentas que se evalúan mutuamente, además del caso de dos cambios de la misma cuenta. Ordenar únicamente los seguidores no era suficiente; ahora la serialización precede a ambos conjuntos de filas.

CSV y sincronización llaman al mismo bloquearColaboradores antes de leer el contexto y aplicar el plan. Activar toma su período FOR UPDATE antes de insertar evaluaciones y obtener bloqueos de FK sobre colaboradores. El cambio de correo toma primero los períodos FOR SHARE, luego colaboradores y finalmente las evaluaciones. Para un período existente se conserva el mismo orden: si activar ya tiene el período, el cambio de correo espera sin retener colaboradores; si el cambio ya tiene FOR SHARE, activar espera antes de llegar a colaboradores.

Asignaciones comienza con SELECT FOR UPDATE sobre colaboradores: obtiene ROW SHARE sobre la tabla, incompatible con EXCLUSIVE. Una asignación que ya empezó termina antes de que el cambio de correo obtenga la tabla; una nueva espera antes de retener filas. Su lectura ordinaria de períodos durante la propagación no pide FOR UPDATE. No se encontró en estos caminos un nuevo orden inverso que recree el interbloqueo denunciado. Esto no declara libres de interbloqueos todas las operaciones de la aplicación.

**Ejecutado con errores simulados:** los dos SQLSTATE, `55P03` y `40P01`, producen status 409 en usuarios. La traducción se aplica también a fallos posteriores al bloqueo inicial. lock_timeout queda local a la transacción; el código no cambia la configuración persistente.

### Gestión sin cambio de correo

**Ubicación:** `backend/src/services/usuarios.service.js:217`.

**Ejecutado:** pasan los casos de edición de nombre sin bloqueo de tabla y de correo equivalente en mayúsculas sin seguimiento. Pasó también la suite completa de usuarios y asignaciones dentro de los 1122 tests del backend.

**Inferido:** la rama del bloqueo depende de cambios.correo; no modifica las delegaciones de formato y evaluador cuando solo se editan asignaciones. La salida temprana para ausencia de cambios se conserva. Sesión se invalida después de terminar db.tx. No se introduce otra conexión al pool dentro de la transacción para la relectura ni para el seguimiento.

### CE-02: plan, huella, propagación y resumen

**Ubicaciones:** `backend/src/utils/cargaColaboradores.util.js:422`, `backend/src/utils/cargaColaboradores.util.js:489`, `backend/src/utils/cargaColaboradores.util.js:517`, `backend/src/services/asignaciones.service.js:166`, `backend/src/services/replica.service.js:158`.

**Ejecutado:** el caso de servicio CE-02 parte de Ana apuntando a Jefa Uno y de su evaluación activa asignada a Jefe Dos. La vista previa avisa que la evaluación pasará a la primera persona; confirmar devuelve `evaluaciones_actualizadas: 1` y la evaluación simulada queda con la cédula de Jefa Uno. Se usan los núcleos reales de asignaciones y propagación, con almacenamiento SQL simulado.

Los tests del plan verifican la lista `{id, periodo_id, cedula_evaluador_anterior}`, cambio de huella cuando aparece una evaluación movible, ausencia de movimiento cuando la identidad ya coincide y ausencia de movimiento cuando la cuenta queda inactiva. También pasan la precedencia de asignaciones explícitas, las filas rechazadas que siguen siendo seguidoras y la detección de un conjunto de seguidores divergente al aplicar.

**Comprobación adicional ejecutada, independiente de Jest:** script Node por stdin con `node:assert/strict` y el planificador real. Contexto: JEFE1 activo/evaluador con correo a, JEFE2 activo/evaluador con correo b y ANA01 con puntero a; evaluación 77 del período 5 asignada a JEFE2, estado `lista`. Entrada: cambio de JEFE1 a `nuevo@tipti.market`. Se comprobó:

- La lista planificada contiene exactamente `{id:77, periodo_id:5, cedula_evaluador_anterior:'JEFE2'}`.
- Base y tres variantes individuales de ID (88), período (6) y evaluador anterior (OTRO1) producen **4 huellas distintas** para el mismo archivo.
- Añadir `activo:no` o `rol:lectura` al cambio produce listas de movimientos vacías.
- Si la evaluación ya pertenece a JEFE1, la lista queda vacía.
- Si ANA01 recibe explícitamente a JEFE2 en otra fila, el seguimiento no planifica su evaluación.

El proceso terminó con código 0; las seis aserciones cubrieron estos ocho escenarios. No abrió conexiones ni creó archivos.

**Inferido del código:** leerContexto trae todas las evaluaciones cuyo período está activo, sin filtrar estado. El plan filtra por seguidores y cédula anterior distinta; es el mismo conjunto que selecciona propagarReasignacion mediante `IS DISTINCT FROM`. La cédula actual de evaluador es NOT NULL en el esquema, de modo que la comparación JavaScript no introduce aquí una diferencia por NULL. El estado `lista` tampoco se excluye por accidente. La condición de capacidad usa rol y activo finales, coherente con que réplica escribe primero las personas.

seguirCambioDeCorreo suma las longitudes devueltas por aplicarEvaluador, las devuelve y las audita. Réplica compara cantidad con el plan y agrega esa cantidad al total. CSV devuelve y audita ese total; sincronización lo incorpora a su resumen. La huella serializa el plan completo, incluido evaluaciones_por_seguimiento. Cuando no podrá evaluar, ambas ramas se limitan al puntero y contabilizan cero evaluaciones.

La invariante de réplica comprueba las cédulas seguidoras y la **cantidad** de evaluaciones, no compara sus IDs efectivos. En los caminos examinados, los períodos bloqueados impiden que activar/cerrar/reabrir sustituya el conjunto activo durante la operación, y EXCLUSIVE impide las reasignaciones competidoras por colaboradores. No se presenta esa comprobación por cantidad como una comparación de IDs ni como protección contra un escritor SQL ajeno que ignore el protocolo.

### Arquitectura

Se contrastaron las correcciones con CLAUDE.md: siguen por el núcleo aplicarEvaluador y por propagarReasignacion; mantienen identidad por cédula, snapshots de contacto cuando no cambia la persona y propagación solo a períodos activos. Se deriva la capacidad de evaluar del permiso RBAC. No se encontró contradicción nueva con las decisiones de arquitectura en estas correcciones. CE-03 no se reconsideró ni se contabilizó como resuelto.

## Validación realizada y límites

| Comando / comprobación | Resultado observado |
|---|---|
| `git status --short`, `git diff HEAD`, diffs focalizados y `git diff HEAD --stat` | Inventario inicial: 18 modificados y 3 nuevos. Los nuevos eran el e2e evaluador, el test de seguimiento y el informe anterior. Dos modificados excluidos expresamente. |
| `git rev-parse HEAD` | `423b59cf24e6046c9659bfea913aae9b7581dc33` |
| Lecturas con `Get-Content -Encoding utf8`, búsquedas con `rg` | Servicios y utilidad del foco, los tres tests completos, arquitectura y dependencias de transacción, réplica, CSV, sincronización, propagación, activación, repositorio y esquema. |
| Desde backend: `npm test -- --runInBand` | Código 0; **36/36 suites, 1122/1122 tests, 0 snapshots**; 24,651 s informados por Jest. El script incluye `--coverage`. |
| Desde backend: `npm test -- --runInBand --coverage=false seguirCorreoEvaluador.test.js cargaColaboradores.util.test.js cargaColaboradores.service.test.js` | Código 0; **3/3 suites, 113/113 tests, 0 snapshots**; 0,912 s. |
| Script Node por stdin descrito en CE-02 | Código 0; **6 aserciones**, sin datos persistentes. |
| `docker version --format '{{.Server.Version}}'` | No obtuvo versión: acceso denegado a configuración Docker y al pipe docker_engine. No se inició ninguna pila. |
| `git status --short` posterior a tests | Mismo inventario de cambios versionados y nuevos, antes de escribir este informe. |

Los archivos nuevos se leyeron aparte: git diff no los incorpora. El dictamen cubre solo las tres correcciones solicitadas; no constituye una nueva auditoría funcional de los demás cambios acumulados.

No se ejecutó `npm run test:rbac`: sin acceso al motor no podía levantar su pila desechable. Tampoco se conectó a la base de desarrollo. No se ejecutaron carreras reales de dos correos, evaluadores mutuos, correo contra activar, CSV, sincronización o Asignaciones; las conclusiones de bloqueo anteriores son inferencias explícitas a partir de las consultas y su orden. No se ejecutó frontend build ni navegador, al no ser necesarios para estas correcciones backend y quedar los cambios visuales fuera del foco de esta segunda pasada.

Los mocks de las pruebas no implementan locks, aislamiento, triggers ni FK. Los tests de activación que reemplazan condicionEvaluadorValido por TRUE no validan ese predicado SQL. La prueba de servicio CSV tiene rollback en memoria, no PostgreSQL. El e2e existente leído no añade una carrera de dos conexiones que cierre esta limitación. Por eso el número de tests aprobados no se usa como prueba de concurrencia real.

No se corrigió código ni se añadieron pruebas, commits, configuración o datos de desarrollo. No se crearon scripts, tablas ni bases temporales propios; el script adicional se pasó por stdin. Las pruebas de sincronización usan temporales del sistema con limpieza en afterAll. La suite general autorizada genera sus artefactos de cobertura ignorados por Git; no son evidencia de un cambio de código. El único archivo fuente/documental escrito deliberadamente por la revisión es este informe.
