# Resultado — LOTE 1 de la auditoría lógica

Fecha: 2026-10-29. Worktree: `C:\Users\Carlos\Desktop\tipti-lote1`. Rama: `fix/auditoria-lote1`.

Implementados M01–M08, B01, B04 y D04. **Sin commit y pendiente de revisión independiente por otro agente antes de integrar.** No se ejecutó `scripts/revisar-con-codex.ps1` ni se realizó una revisión independiente propia. No se tocó la rama main ni se aplicó la migración a la base compartida. La auditoría ya existía; no fue necesario merge.

## Comportamiento y decisiones aplicadas

- Pesos obligatorios de objetivos: números finitos, > 0 y <= 100. Normalización a dos decimales; suma exacta de 10.000 centésimas para lista. El borrador permite suma menor, pero rechaza suma mayor que 100. La interfaz usa la misma regla.
- Entradas normalizadas a la precisión persistida antes de calcular. Redondeo decimal de mitades alejándose de cero, incluidos negativos. Metas/resultados a dos decimales y competencias a una, validando su rango original 1–5. Las contribuciones conservan cuatro decimales; los agregados publicados se redondean una vez, y el final usa los subtotales redondeados a dos decimales, iguales a los persistidos y mostrados (decisión R3 posterior a la revisión). PDF/Excel siguen consumiendo los agregados persistidos; no reconstruyen el total desde cifras de presentación.
- Metas en orden estricto según sentido; nulos permitidos en borrador, completitud exigida al marcar lista. Metas y resultados negativos admitidos. Se revalidan los datos persistidos y se derivan de nuevo los puntajes desde las entradas originales.
- NaN, Infinity, cadenas numéricas del payload HTTP, cadenas especiales y booleanos numéricos: 400. La conversión de cadenas NUMERIC de PostgreSQL es explícita y separada del payload HTTP. Los literales JSON inválidos NaN/Infinity también responden 400.
- Objetivo recortado y obligatorio, máximo 200 caracteres; palanca 200, unidad 40, observaciones 5.000, comentarios 2.000 y motivos de reapertura de evaluación/período 1.000. Opcionales en blanco se normalizan a NULL. Límites aprobados por el usuario.
- Pendientes sin sello de un período cerrado: guardar y marcar lista devuelven 409. Período bloqueado antes de evaluación; el formulario informa de la congelación y deshabilita edición/lista. Reabrir el período permite completar. La corrección H8 de evaluaciones selladas sigue disponible, con el sello y el puntaje oficial originales intactos.
- `activo`, `aplica` y `confirmar` exigen booleanos JSON; campos de estado obligatorios ausentes producen 400. `confirmar` ausente equivale a no confirmar; con pendientes solo `confirmar === true` permite cerrar. Se validan los booleanos de matriz antes de escribir otros campos del formato.
- No se crearon endpoints ni se cambiaron permisos. Se amplió la respuesta de evaluaciones con `periodo_estado`.

## Cambios por archivo

| Archivo | Cambio |
|---|---|
| `backend/src/utils/evaluacionValidacion.util.js` | Nuevo núcleo de redondeo decimal, finitud/rangos/tipos, pesos, objetivos, metas, textos, booleanos y payload parcial |
| `backend/src/services/motor.service.js` | Metas normalizadas; agrupamiento sin prototipo; subtotal desde puntaje × peso; suma en unidades de cuatro decimales; final desde los subtotales redondeados; comprobaciones de escala y snapshot |
| `backend/src/services/evaluaciones.service.js` | Validación antes de escribir y al finalizar; recálculo desde datos normalizados; contribuciones de cuatro decimales; bloqueo período → evaluación; congelación de pendientes; motivos limitados; H8 conservado |
| `backend/src/repositories/evaluaciones.repo.js` | Incluye estado del período para formulario/listado |
| `backend/src/services/periodos.service.js` | Confirmación estricta también en servicio; motivos limitados |
| `backend/src/controllers/periodos.controller.js` | Elimina coerción de `confirmar` |
| `backend/src/controllers/cuentas.controller.js` | Booleano JSON obligatorio para estado |
| `backend/src/services/usuarios.service.js` | Defensa de tipo booleano en servicio |
| `backend/src/controllers/formatos.controller.js` | Booleano estricto de estado y prevalidación de `aplica` antes de actualizar campos |
| `backend/src/repositories/config.repo.js` | Booleanos estrictos de estado y matriz antes de la transacción |
| `backend/src/middleware/error.js` | JSON inválido responde 400 con mensaje funcional, sin exponer el cuerpo |
| `backend/src/services/datosMuestra.service.js` | Reparte el residuo de centésimas en el último objetivo; conserva cuatro decimales en contribuciones; usa el motor para el final; agrupamientos sin prototipo |
| `frontend/src/evaluacionValidacion.js` | Espejo del núcleo de validación, verificado contra backend |
| `frontend/src/pages/FormularioEvaluacion.jsx` | Pesos exactos, validación antes de enviar, conversión de números leídos de DB, agrupamiento seguro, límites de texto, mensaje junto al control de guardado y bloqueo por período cerrado |
| `db/schema.sql` | CHECK de pesos/rangos/finitud/textos/metas/estado lista/cadencia; FK compuesta de snapshot; contribuciones NUMERIC(8,4) |
| `db/migraciones/2026-10-29-lote1-integridad.sql` | Misma integridad para bases existentes: preflight con lista completa, bloqueo, transacción e idempotencia; no sanea ni recalcula históricos |
| `db/migraciones/README.md` | Registra la migración y sus condiciones |
| `backend/tests/lote1.validacion.test.js` | Casos de dominio, precisión, regresiones, textos y booleanos |
| `backend/tests/lote1.frontend.test.js` | Ejecuta el módulo frontend en VM y comprueba paridad con backend |
| `backend/tests/lote1.http.test.js` | Express/Supertest: errores 400 y ausencia de escritura para entradas inválidas |
| `backend/tests/evaluaciones.correccion.test.js` | Fixtures completos y consultas de bloqueo actualizadas, preservando las comprobaciones H8 |
| `backend/tests/outbox.test.js` | Fixtures normalizados y consultas de período, preservando notificación/rollback |
| `backend/tests/e2e/lote1.pg.cjs` | Harness contra PostgreSQL desechable en 55439: constraints, migración, rollback, servicios y concurrencia; referencia inmutable del esquema anterior |
| `docs/revisiones/2026-10-29-lote1-plan.md` | Plan aprobado y sustitución del paso de revisión por la instrucción expresa del usuario |
| `docs/revisiones/2026-10-29-lote1-resultado.md` | Este informe |
| `docs/bitacora-tecnica.md` | Entrada técnica del lote, con revisión independiente pendiente |

## Hallazgo → corrección → test

| Hallazgo | Corrección | Evidencia |
|---|---|---|
| M01 | Pesos individuales estrictos, borrador sin sobrepeso, snapshot y agregados acotados; CHECK SQL | `lote1.validacion`, `lote1.http`, `lote1.pg`: pesos 0/negativos/>100/nulos, final >5 y snapshot −20/120 rechazados |
| M02 | Suma de centésimas exactamente 10.000 | Unitarios y paridad FE/BE; PostgreSQL real: 99,5 no puede marcarse lista |
| M03 | Contribución exacta de cuatro decimales y agregación única | Unitario y servicio con PostgreSQL: 33,33/33,33/33,34 → 1,6665/1,6665/1,6670 → final 5,00 |
| M04 | Normalización anterior al cálculo, incluida política de mitades negativas | Unitarios y paridad; PostgreSQL real: 19,999 se guarda como 20,00 con puntaje 3 y conserva puntaje al guardar de nuevo |
| M05 | Orden estricto según sentido y comprobación de completitud | Unitarios de igualdad/inversión/colapso tras normalizar y negativos; CHECK real rechaza metas iguales; lista revalida metas/resultados |
| M06 | Tipos y finitud antes de persistir; cadenas de DB controladas; NaN excluido en SQL | Unitarios, HTTP 400 para cadenas/booleanos/literales JSON inválidos y SQL real rechaza NaN |
| M07 | Contenedores sin prototipo en motor, formulario y generador | Unitarios del motor con constructor/__proto__/toString; build del formulario |
| M08 | Objetivo obligatorio tras trim y límites aprobados | Unitarios de vacíos/límites/tipos, paridad y CHECK real de objetivo vacío/comentario excesivo |
| B01 | Orden de bloqueo período → evaluación, 409 para pendientes cerradas e interfaz congelada; H8 preservado | PostgreSQL real: guardar/lista bloqueados, reapertura permite completar, sello y marca H8 conservados; cierre gana frente a guardar/lista; bloqueo de escritura impide cierre anticipado |
| B04 | Booleanos JSON estrictos, confirmación solo con true | Unitarios y HTTP para strings/números/null/ausencia; pruebas existentes de cierre con true y confirmación requerida; inválidos de matriz rechazados antes de escritura |
| D04 | Cadencia coherente, FK compuesta, pesos/flags y lista con fecha/puntajes | PostgreSQL real: cadencia incorrecta, año discordante y lista sin resultados rechazados; migración válida dos veces y preflight inválido con lista/rollback |

Estas pruebas no constituyen una revisión independiente.

## Verificación ejecutada antes de la revisión

- **Backend:** `npm.cmd test -- --runInBand` (script `npm test`, con cobertura). **39 suites, 1.223/1.223 tests aprobados**, salida 0, 29,507 s.
- **Frontend:** `npm.cmd run build`: aprobado, **851 módulos**, 2,58 s en la última compilación registrada. Advertencias existentes de API CJS de Vite y chunk >500 kB. El build no demuestra interacción en navegador.
- **PostgreSQL 16**, contenedor dedicado `tipti-lote1-pg-55439`, publicado solo en `127.0.0.1:55439`: **29 comprobaciones aprobadas**, salida 0 con `node backend/tests/e2e/lote1.pg.cjs`. Bases `lote1_test`, `lote1_legacy` y `lote1_invalid`, todas dentro de ese contenedor. No se usaron 5432/4098/4099 del host ni la pila de desarrollo/e2e.
- Esquema final inicializado desde cero con `psql -v ON_ERROR_STOP=1`. Migración sobre esquema nuevo dos veces; esquema anterior con datos válidos y segunda aplicación; datos inválidos simultáneos con lista de reglas y rollback total, conservando la precisión anterior cuando falla.
- Pruebas HTTP locales con base simulada, no autenticación real de extremo a extremo. Las pruebas PostgreSQL llaman servicios reales y usan transacciones/conexiones reales. La prueba donde gana la escritura mantiene sus bloqueos mediante SQL explícito mientras llama el servicio real de cierre; las pruebas donde gana el cierre ejecutan los servicios reales de guardar/marcar lista esperando al período.
- `git diff --check`: correcto. No se ejecutó `npm run test:rbac`.
- Se instalaron dependencias de los lockfiles en este worktree con `npm ci --ignore-scripts`; no se cambiaron dependencias ni lockfiles. El sandbox bloqueó inicialmente red/Docker/esbuild; las operaciones autorizadas se completaron con escalación.

## Pendientes registrados antes de la revisión

1. Revisión independiente por el otro agente, incluida inspección de constraints, migración, política decimal y orden de bloqueos. No hay veredicto independiente aún.
2. PostgreSQL: no se han probado estrés de muchas sesiones, interacción de estos bloqueos con sincronización/asignaciones/activación en paralelo, ni todas las combinaciones de datos legados en una copia representativa. Las carreras básicas y las tres modalidades de migración descritas sí fueron ejecutadas en la base desechable.
3. Navegador: verificar visualmente congelación/reapertura, mensajes y límites. El autosave conserva la arquitectura previa; F01–F04 continúan fuera de alcance y no se declaran corregidos.
4. No se generó y exportó una cohorte nueva completa para comprobar PDF/Excel y datos de muestra de extremo a extremo; los reportes consumen los totales persistidos y las pruebas existentes pasaron.
5. Aplicación futura de la migración: no autorizada sobre la base compartida en esta tarea. Si lista violaciones, resolverlas explícitamente antes de reintentar; no cambiar resultados oficiales silenciosamente.

**Se modificó `db/schema.sql`; `db/seed/seed.py` no cambió.** Una base nueva usa el esquema completo. Para conservar una existente se incluye la migración; no hace falta destruir su volumen. Reconstruir mediante `down -v` borra la base y no se ejecutó. Tampoco se levantó el perfil dev que relanza el seed.

Estado final: implementación y pruebas locales terminadas; detenerse para revisión independiente, **sin commit**.

El contenedor de pruebas y su volumen desechable fueron retirados al terminar. Para repetir el harness, crear un contenedor limpio postgres:16-alpine con base lote1_test, usuario postgres, contraseña sintética lote1_desechable y publicación 127.0.0.1:55439:5432; cargar db/schema.sql con ON_ERROR_STOP y ejecutar node backend/tests/e2e/lote1.pg.cjs. El harness crea además lote1_legacy y lote1_invalid dentro de ese mismo contenedor; requiere una instancia limpia en cada ejecución.

## Correcciones tras la revisión

Se leyó completo `docs/revisiones/2026-10-29-lote1-revision.md` y se corrigieron R1–R10 en `fix/auditoria-lote1`. Esta sección contiene la verificación vigente y sustituye las cifras y pendientes iniciales donde corresponda. **Sin commit, sin test:rbac y sin revisor automático.**

| Revisión | Corrección y archivos | Prueba |
|---|---|---|
| R1 | `evaluaciones.service.js`: marcar lista toma período FOR SHARE → colaboradores ROW SHARE → evaluación FOR UPDATE. Todas sus transacciones traducen 40P01/55P03 a 409 con «intenta de nuevo» | Sonda real de `lote1.pg.cjs`: con colaboradores EXCLUSIVE en la réplica, marcar lista espera sin retener la evaluación; la propagación termina y después se marca lista con notificación para un administrador activo. lock_timeout real → 409. Jest comprueba ambos SQLSTATE |
| R2 | `aplicarEvaluador` bloquea el período antes del colaborador; asignación masiva lo hace antes de sus filas; `propagarReasignacion` bloquea el período activo antes de la CTE | Sonda del informe en PostgreSQL: cierre sin COMMIT y propagación esperando; al confirmar devuelve **0 reasignadas** y conserva evaluador y sello históricos. Fixtures de propagación y cambio de correo adaptadas |
| R3 | `motor.service.js`: final desde subtotales redondeados a dos decimales, iguales a los persistidos y mostrados | Jest reproduce pesos 30,61/22,57/46,82, puntajes 0/3/1, medias de competencias 2,5/2/3,125 y snapshot 80/20: **1,15 / 2,54 → 1,43**. Sigue pasando 33,33/33,33/33,34 → 5,00 |
| R4 | README: diagnóstico SELECT con los mismos predicados del preflight, consultas de contexto y decisión por clase de dato | Diagnóstico derivado del preflight. No se ejecutó ni se reparó la base compartida. La migración conserva su lista completa y aborto sin saneamiento |
| R5 | `datosMuestra.service.js`: valida formatos usados, pesos y catálogo antes del primer período; revalida ponderaciones dentro de la transacción antes de insertar | `lote1.muestra.test.js`: catálogo vacío y matriz incompleta → 422 identificando formato/período, sin generar períodos |
| R6 | El formulario pide nombre y peso antes de añadir; propone el porcentaje restante. Si suma 100, indica reducir pesos antes de añadir. Los validadores FE/BE señalan objetivo y campo | VM ejecuta la función del componente con prompts simulados: 75% → propone 25% y añade fila válida; 100% → no añade fila. Jest comprueba errores del objetivo 2/campo objetivo, objetivo 3/peso y meta inválida |
| R7 | Comentario H8 corregido: el período se bloquea para serializar; el sello decide la marca | Jest parametrizado para sellada + período **cerrado y activo**: permite editar y conserva marca/bitácora de corrección |
| R8 | Nombres/comentarios nuevos en español; require en el bloque inicial, sin require en línea de producción; cada CHECK y las claves de snapshot documentados junto a su tabla en `schema.sql` | Inicialización del esquema nuevo y comparación mediante `pg_get_constraintdef` contra una base anterior migrada: **restricciones equivalentes**. Semántica de migración intacta |
| R9 | Helpers `formatoPonderado.util.js` y `frontend/src/formatoPonderado.js`: cuatro decimales con locale es-EC, usados por PDF y formulario | Paridad Jest para NULL/0/1,6665/1,667/5; se muestra **1,6665**, conservando las contribuciones visibles exactas |
| R10 | Mismo texto en guardar, marcar lista y formulario: «El período está cerrado; pide al administrador que lo reabra para completar esta evaluación» | Casos de congelación de PostgreSQL y build del formulario; reemplazo comprobado en los tres puntos |

### Verificación vigente

- **npm test**: `npm.cmd test --prefix backend -- --runInBand --silent`, con cobertura: **40 suites, 1.232/1.232 tests aprobados**, salida 0, **25,106 s**.
- **Build**: `npm.cmd run build` en frontend, salida 0: **852 módulos**, **2,34 s**. Permanecen las advertencias de API CJS de Vite y bundle superior a 500 kB.
- **PostgreSQL 16 desechable**: `node backend/tests/e2e/lote1.pg.cjs`, **35 comprobaciones aprobadas**, salida 0. Puerto **127.0.0.1:55439**, contenedor propio `tipti-lote1-pg-55439`. Incluye las 29 previas, equivalencia de constraints, sonda R1 con notificación real en outbox, timeout traducido y sonda R2 con cero reasignaciones.
- `git diff --check`: correcto. No se ejecutó `npm run test:rbac` ni `scripts/revisar-con-codex.ps1`.

### Pendiente de verificar

- Revisión independiente de estas correcciones por otro agente antes de integrar.
- Navegación real y presentación del PDF: se probaron la función de alta y los formateadores, no una sesión de navegador ni una inspección visual del documento firmado completo.
- Estrés de múltiples sincronizaciones/asignaciones/activaciones concurrentes. Las sondas concretas R1/R2 y los órdenes básicos de cierre/escritura sí se ejecutaron en PostgreSQL.
- Diagnóstico y decisiones operativas sobre una copia representativa de datos reales antes de migrar. Un puntaje oficial legado fuera de rango sigue requiriendo decisión expresa de RRHH y conservación de su evidencia; no se lo corrige ni trunca automáticamente.

Se modificó `schema.sql`; `seed.py` no cambia. La migración no se aplicó a la base compartida; main y las pilas del proyecto/e2e permanecen intactas. El contenedor de prueba y su volumen se retiran al finalizar. **Sin commit.**

## Tercera entrega

Fecha: 2026-10-30. Rama: `fix/auditoria-lote1`. Se leyó la sección «Segunda ronda» completa y se corrigieron R2-a, R6-a/R6-b y el resto de R10. **Sin commit y sin test:rbac.** Las cifras de esta sección son las vigentes después de integrar main.

### Integración de main y resolución de conflictos

Los cambios del lote estaban sin commit. Se guardaron temporalmente, se ejecutó `git merge --no-commit main` y se reaplicaron. El merge fue un avance rápido desde `6ebf4e9` a `281c9dd`, por lo que no creó un commit nuevo. Durante la tarea main recibió `1f51743` (generador determinista de muestra); también se integró con `--no-commit --autostash`. La referencia base final comprobada es **`1f51743`**. No se modificó la rama main ni su worktree.

| Archivo | Resolución, conservando ambos cambios |
|---|---|
| `backend/src/services/datosMuestra.service.js` | Fusión automática comprobada: conserva `catalogos` para el seed de demo y el generador determinista de main (`DATOS_MUESTRA_SEMILLA` y reinicio por corrida); conserva la validación previa de formatos/catálogos, el residuo exacto de pesos, contribuciones de cuatro decimales, agrupamientos seguros y cálculo por el motor del lote |
| `backend/src/repositories/config.repo.js` | Fusión automática comprobada: conserva la exportación `ESCALA_DEFECTO` que usa el seed, y las validaciones estrictas de booleanos/matriz del lote |
| `backend/src/services/usuarios.service.js` | Fusión automática comprobada: conserva `textoPermitidos` y el soporte de dominios/correos exactos del login por correo, junto con booleanos estrictos. Añade el bloqueo del período al comenzar la transacción cuando toca asignaciones |
| `db/migraciones/README.md` | Conflicto textual resuelto concatenando las dos aportaciones: registro de `codigos-acceso` de main y registro/diagnóstico/decisiones de la migración del lote |
| `docs/bitacora-tecnica.md` | Conflictos textuales de ambas reaplicaciones resueltos conservando las entradas de seed/login/generador determinista de main y las entradas del lote; se añade la presente entrega |
| `db/schema.sql` | Fusión automática: conserva la tabla, índices y privilegios de códigos de acceso de main y todas las restricciones del lote junto a sus tablas |

No hubo conflictos textuales en los tres archivos de código previstos; sí se comprobó la conservación semántica de ambas aportaciones. El índice quedó sin rutas en conflicto ni cambios preparados para commit.

### Correcciones y archivos

| Hallazgo | Corrección | Verificación |
|---|---|---|
| R2-a | Helper `asignaciones.bloquearPeriodoActivo` (FOR SHARE) usado antes de filas de colaboradores en ambos núcleos (`aplicarFormato`, `aplicarEvaluador`) y asignaciones masivas. `usuarios.actualizar` lo toma al inicio de su transacción si `tocaAsignaciones`; los cambios de correo y la réplica conservan su bloqueo previo de períodos/tabla. `activar` traduce 40P01/55P03 a 409 reintentable | P3b en el arnés: formato → reactivar período YA activo → evaluador; ambos terminan sin 40P01 y la persona nueva recibe su evaluación. Segunda variante con `usuarios.actualizar` real, pausada después de aplicarFormato, también completa ambas operaciones. Jest comprueba traducción de ambos SQLSTATE |
| R6-a/R6-b | Formulario dentro de la página bajo la lista, con nombre obligatorio, peso restante propuesto, Añadir/Cancelar y `errorAlta` independiente junto al botón (`role="alert"`). Reapertura también en formulario inline: no queda ningún `window.prompt/confirm/alert` en `FormularioEvaluacion.jsx` | Jest ejecuta los handlers y valida restante, nombre vacío, peso inválido y fila válida. Edge headless real: ocho comprobaciones de alta, errores visibles antes de guardar, cancelación y reapertura; cero diálogos nativos |
| R10 | Un único texto para motivo vacío/no válido al reabrir período: «El motivo de reapertura del período es obligatorio». Eliminada la rama duplicada inalcanzable | Jest parametrizado con cadena vacía, espacios, null, undefined y tipo numérico: 400 con el mismo mensaje |
| Seed de demo | Se ejecutó `npm run seed:demo` con el motor integrado; `demo.json` y el CSV resultaron idénticos a los versionados porque los pesos enteros y los subtotales redondeados ya coinciden. No se maquilló el JSON ni se cambiaron trayectorias para hacer pasar pruebas | `seedDemo.test.js` pasa. Nuevo arnés `lote1-demo.pg.cjs` carga el JSON íntegro en otra base dentro del PostgreSQL desechable, con schema.sql nuevo, y verifica todos los CHECK y las siete etiquetas desde los puntajes persistidos |

Archivos adicionales de pruebas: `backend/tests/e2e/lote1.pg.cjs` (dos variantes P3b), `backend/tests/e2e/lote1-demo.pg.cjs` (carga de demo), `backend/tests/e2e/lote1.formulario.cjs` (Edge/CDP aislado), `backend/tests/lote1.frontend.test.js` (formulario inline) y `backend/tests/periodos.cierre.test.js` (motivo y conflictos).

### Verificación final

| Comprobación | Resultado |
|---|---|
| `npm.cmd test -- --runInBand --silent`, en backend (con cobertura) | **44 suites, 1.409/1.409 tests**, salida 0, **39,058 s**; incluye seedDemo, login por correo y semilla determinista |
| `npm.cmd run build`, en frontend | Salida 0, **852 módulos**, **2,67 s**; avisos existentes de API CJS y bundle >500 kB |
| `npm.cmd run seed:demo --prefix backend` | Salida 0, JSON y CSV regenerados; sin diferencias respecto a los archivos integrados de main |
| `node backend/tests/e2e/lote1.pg.cjs` | **39 comprobaciones aprobadas**, salida 0; incluye P3b con núcleos reales y con Usuarios real, además de las 35 anteriores |
| `node backend/tests/e2e/lote1-demo.pg.cjs` | Salida 0; **19 CHECK lote1, cero violaciones**; **35 evaluaciones, 105 objetivos y 336 ítems de competencias** insertados con el esquema nuevo |
| `node backend/tests/e2e/lote1.formulario.cjs` | **8 comprobaciones en Edge headless**, salida 0; API simulada, perfil y servidor locales aislados, cero diálogos nativos |
| Conflictos y formato | `git ls-files -u` vacío; `git diff --check` correcto |

La carga de demo usa INSERT parametrizados desde el JSON sin recalcular puntajes, como el perfil demo de seed.py; no ejecuta el borrado inicial del seed ni entrena un modelo. Las etiquetas se recalculan con `etiquetaDebil` desde los puntajes finales leídos de PostgreSQL y se comparan tanto con `prevista` como con `etiqueta_debil` del JSON:

| Empleado | Etiqueta conservada |
|---|---|
| 1 y 2 | mejora_sostenida |
| 3 y 4 | estable |
| 5 y 6 | declive |
| 7 | volatil |

PostgreSQL se ejecutó exclusivamente en `127.0.0.1:55439`, contenedor `tipti-lote1-pg-55439`; la demo se cargó en `lote1_demo`, separada de las sondas. El navegador usó otro servidor local y un perfil de prueba propio. Los recursos desechables se retiran al terminar. No se tocó la base compartida ni los puertos de las pilas de desarrollo/e2e, ni se ejecutó `npm run test:rbac`.

### Pendientes y límites

- Revisión independiente de esta entrega antes de integrar o aprobar commit. No se ejecutó el revisor automático.
- El navegador demuestra interacción real del componente con API simulada; no sustituye un flujo autenticado completo con el backend. No hubo prueba de envío SMTP real.
- No se ejecutó el entrenamiento/clasificación Random Forest del perfil demo: se verificaron las etiquetas de trayectoria calculadas con las reglas deterministas del seed desde la serie persistida.
- El estrés concurrente amplio, la inspección visual de PDF y el diagnóstico operativo de datos reales antes de aplicar la migración siguen pendientes.

`schema.sql` conserva los cambios del lote y los del login integrados. `seed.py` se recibió de main sin modificaciones adicionales; la carga desechable usó el JSON nuevo. **La migración del lote no se aplicó a la base compartida y no se creó ningún commit.**
