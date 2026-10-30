# Revisión independiente — LOTE 1 (M01–M08, B01, B04, D04)

Fecha: 2026-10-29. Worktree `tipti-lote1`, rama `fix/auditoria-lote1` (confirmada con
`git branch --show-current`). Revisor: agente distinto del que implementó. **No se
modificó código**; este informe es el único archivo añadido.

Insumos leídos completos: `2026-10-29-auditoria-logica.md` (M01–M08, B01, B04, D04),
`2026-10-29-lote1-plan.md`, `2026-10-29-lote1-resultado.md`, `git diff main` y los
archivos tocados (`evaluacionValidacion.util.js`, `motor.service.js`,
`evaluaciones.service.js`, `periodos.service.js`, `datosMuestra.service.js`,
controladores y repositorios modificados, `FormularioEvaluacion.jsx`, el espejo
`frontend/src/evaluacionValidacion.js`, `schema.sql`, la migración, los tests
modificados y el arnés `tests/e2e/lote1.pg.cjs`). Además, los caminos que bloquean
evaluaciones sin haber sido tocados: `asignaciones.service.js`,
`replica.service.js`, `evaluaciones.repo.js::propagarReasignacion`, `reportes.service.js`
y la analítica (`analytics/app/*.py`).

## Verificación ejecutada

| Comprobación | Resultado |
|---|---|
| `npm test` (backend) | **39 suites, 1.223/1.223**, 9,4 s |
| `npm run build` (frontend) | **Aprobado**, 851 módulos; mismas advertencias previas (API CJS de Vite, chunk > 500 kB) |
| Arnés `node tests/e2e/lote1.pg.cjs` sobre PostgreSQL 16 **propio y desechable** (`127.0.0.1:55439`, contenedor `tipti-revision-lote1-pg`, retirado con su volumen al terminar) | **29/29**: se reproducen de forma independiente las cifras del resultado |
| Sondas propias de concurrencia sobre ese mismo PostgreSQL (servicios reales, base `revision`) | Ver R1 y R2: las dos se reproducen |
| Sondas Node del motor y de la política decimal | Ver §2 y R3 |
| `npm run test:rbac` | **No ejecutado** (instrucción expresa: hay otra pila en uso). No se tocó la pila `tipti-evaluacion-*` ni el puerto 5432 |

Un intento de contar filas legadas en la base de desarrollo (solo lectura) falló por
credenciales y no se insistió: R4 queda como inferencia.

## 1. ¿Cada hallazgo queda corregido? (no solo testeado)

| Hallazgo | Veredicto | Evidencia en el código |
|---|---|---|
| M01 | **Corregido** | Peso individual en (0,100]: `evaluacionValidacion.util.js:38-39`; borrador sin sobrepeso: `:44-47`, aplicado en `payload()` `:54` y tras releer en `evaluaciones.service.js:80`; snapshot de pesos validado en `motor.service.js:111`; `range()` en cada agregado `motor.service.js:23,91,104,125`. CHECK `lote1_peso`, `lote1_pesos`, `lote1_puntaje_*` en `schema.sql:808-822` |
| M02 | **Corregido** | Suma exacta en centésimas: `evaluacionValidacion.util.js:44-47` y `evaluaciones.service.js:269`; el frontend usa la misma regla (`FormularioEvaluacion.jsx:96`) |
| M03 | **Corregido** | Subtotal = Σ puntaje × centésimas de peso / 10 000, sin redondear contribuciones: `motor.service.js:88-90`; `puntaje_ponderado` a `NUMERIC(8,4)`: `schema.sql:594`. Sonda: 33,33/33,33/33,34 con puntaje 5 → **5,00** |
| M04 | **Corregido** | Normalización antes de calcular: `payload()` (`util:54`) y relectura normalizada en `recalcularYPersistir` (`evaluaciones.service.js:74-79`); el motor normaliza con `numeric(…, {stored:true})` (`motor.service.js:56`). Arnés: 19,999 → 20,00 con puntaje 3, estable al reenviar |
| M05 | **Corregido** | Orden estricto con nulos en borrador: `util:40-41`; completitud al marcar lista: `evaluaciones.service.js:266`; el motor rechaza umbrales mal ordenados: `motor.service.js:57`; CHECK `lote1_metas` |
| M06 | **Corregido** | Solo `number` finito en el payload (`util:17`); cadenas de PostgreSQL solo por la vía `stored` con regex estricta (`util:16`, `"NaN"` no pasa); JSON inválido → 400 (`middleware/error.js:73`); CHECK `<> 'NaN'` en metas y resultados |
| M07 | **Corregido** | `Object.create(null)` en `motor.service.js:97`, `FormularioEvaluacion.jsx:84-88` y `datosMuestra.service.js:533,535`. No queda otro agrupamiento por nombre de competencia en `backend/src` ni en `frontend/src` (búsqueda de `[x.competencia]`) |
| M08 | **Corregido** | `text()` con trim, máximo en puntos de código y NUL rechazado (`util:22-28`); límites 200/200/40/2000/5000/1000 aplicados en el payload, al marcar lista y en los motivos (`evaluaciones.service.js:304-305`, `periodos.service.js:396-397`); el conjunto de espacios del CHECK `lote1_textos` coincide con el de `String.prototype.trim` |
| B01 | **Corregido** (con R2 como agujero vecino que ya existía) | Período `FOR SHARE` antes que la evaluación `FOR UPDATE` (`evaluaciones.service.js:39-45`); 409 para pendientes sin sello en período cerrado (`:173`, `:254`); interfaz congelada (`FormularioEvaluacion.jsx:35`, `:109`). Arnés: el cierre gana en ambos órdenes y no hay escritura tardía |
| B04 | **Corregido** | `boolean()` estricto en `cuentas.controller.js:28`, `usuarios.service.js:298`, `formatos.controller.js:61,82`, `config.repo.js:140,165-166,180`, `periodos.service.js:330,347`. No queda ningún `!!` sobre entradas en `backend/src` (solo `confirmado: !!confirmar` en la bitácora, inocuo). El frontend envía literales (`PanelAdmin.jsx:119,429,523-616`, `Usuarios.jsx:70`, `Administradores.jsx:48`) |
| D04 | **Corregido** | `lote1_cadencia`, `lote1_pesos` (rangos y coherencia con `usa_*`), `lote1_lista`, `UNIQUE (id, anio, numero_periodo)` y FK compuesta `lote1_periodo_snapshot` (`schema.sql:808-828`). `activar` ya deriva `usa_* = peso > 0` (`periodos.service.js:182`), así que una matriz con `aplica=true` y peso 0 no rompe el CHECK |

## 2. Política decimal: ¿puede salir un puntaje fuera de [0,5]?

**No, por ningún camino de la aplicación.** Recorrido:

- **Objetivo:** `puntajeDesdeResultado` solo devuelve enteros 0..5 (`motor.service.js:59-73`).
- **Subtotal de objetivos:** Σ puntaje × centésimas, con pesos > 0 (`motor.service.js:85`) y suma ≤ 10 000 (`util:46`, comprobada antes de llamar al motor en `evaluaciones.service.js:80`), entre 10 000 → división exacta ≤ 5. `range()` sobre el valor **sin redondear** (`:91`).
- **Competencias:** cada ítem va de 1 a 5 (`:99` y CHECK de la columna), así que la media de medias es ≤ 5.
- **Final:** pesos snapshot cuya suma en centésimas es exactamente 10 000 (`:111`), y `round2` antes de `range()` (`:118-125`). El ruido de coma flotante (5,000000000000001) lo absorbe `decimal()`, que redondea sobre la representación decimal.
- **Datos de muestra:** pesos 50/50 o 33,33/33,33/33,34 con residuo en el último (`datosMuestra.service.js:506-509`); final por el motor real (`:545`).
- **`puntaje_al_cierre`** copia `puntaje_final` (`periodos.service.js:372`).
- **Respaldo en la base:** los CHECK `lote1_puntaje*` cubren todo lo anterior y también la escritura directa por SQL. Los cálculos que violan una invariante lanzan `Error` (500) en vez de recortar el valor: es la política que pidió el plan.

`decimal()` coincide con el redondeo de `NUMERIC` (mitades alejándose de cero, también negativas): las sondas dan `1.005 → 1.01`, `-2.5 → -3` y `19.999 → 20`. No sirve para magnitudes ≥ 1e21 (`decimal(1e21) → 9.999…e20`), pero `numeric()` rechaza esos valores antes de llamarla.

## 3. Orden de bloqueo período → evaluación

| Camino | Orden real | Veredicto |
|---|---|---|
| Guardar, marcar lista, reabrir evaluación | período `FOR SHARE` → evaluación `FOR UPDATE` (`evaluaciones.service.js:39-45`) | ✔ |
| Cerrar período | período `FOR UPDATE` → `UPDATE evaluaciones` del sello (`periodos.service.js:332-373`) | ✔ |
| Reabrir período | solo el período (`:402-419`) | ✔ |
| Activar | período `FOR UPDATE` → INSERT de filas nuevas; `ON CONFLICT DO NOTHING` no bloquea filas existentes ya confirmadas (`:134-197`) | ✔ |
| Sincronización, carga CSV y usuarios | todos los períodos `FOR SHARE` → `colaboradores EXCLUSIVE` → evaluaciones (`replica.service.js:48-56`) | Orden ✔, pero **interbloqueo por `colaboradores`** con marcar lista: **R1** |
| Asignación manual individual y masiva | fila de `colaboradores` → evaluaciones; **nunca bloquea el período** (`asignaciones.service.js:88-117,295-341`; `evaluaciones.repo.js:121-132`) | ✗ No sigue el orden: carrera con cerrar, **R2** |
| Datos de muestra | crea sus propios períodos y evaluaciones | ✔ |

El bloqueo nuevo (período `FOR SHARE` al editar) no crea ningún ciclo: es compatible con
el `FOR SHARE` de la réplica y con el `FOR KEY SHARE` de las FK, y solo choca con el
`FOR UPDATE` de activar, cerrar y reabrir, que nunca bloquean una evaluación antes
que su período. **Sin embargo, no se pueden descartar interbloqueos en todos los
caminos:** R1 existe y se reprodujo. No lo introdujo este lote.

## 4. Migración

- **Idempotente:** sí. Cada `ADD CONSTRAINT` va protegido por `pg_catalog.pg_constraint`, y `ALTER COLUMN … TYPE numeric(8,4)` sobre el mismo tipo no reescribe nada. El arnés la aplicó dos veces sobre el esquema nuevo y dos veces sobre el anterior.
- **Sin saneamiento silencioso:** sí. La comprobación previa cubre las 19 reglas CHECK más la coherencia del snapshot y aborta con `tabla:id [regla]` antes de cualquier `ALTER`, con todas las tablas bloqueadas en `ACCESS EXCLUSIVE` dentro de la transacción (`2026-10-29-lote1-integridad.sql:3-50`). No borra, no recalcula, no usa `NOT VALID`. El arnés comprobó que con datos inválidos hace rollback total (cero restricciones `lote1_%` y la escala sigue en 2).
- **Nombres calificados y `search_path`:** **no crea funciones ni triggers**, así que la regla S1 no aplica. Todo lo DDL va calificado (`public.*`, `pg_catalog.pg_constraint`, `'public.x'::regclass`). Las expresiones CHECK usan `char_length`, `btrim`, `chr` y `numeric` sin calificar, pero quedan ligadas por OID al crearse y las resuelve `pg_catalog`, que va implícito primero.
- **Dependencias:** no hay vistas sobre `puntaje_ponderado`, así que el `ALTER TYPE` no se bloquea.
- Consecuencia operativa: ver **R4**.

## 5. Corrección trazada H8

**Intacta.** El sello decide (`estaCerrada`, `evaluaciones.service.js:36,238`). La
congelación solo afecta a lo que no tiene sello (`:173,254`). `cerrar` sigue sellando
solo con `cerrada_en IS NULL` (`periodos.service.js:370-373`). `puntaje_al_cierre`
nunca se reescribe. El arnés lo comprobó con el período cerrado: reabrir la evaluación,
corregirla y conservar el sello y el puntaje oficial (`lote1.pg.cjs:60-63`). El caso
central de `evaluaciones.correccion.test.js` (período reabierto → igual se marca) sigue
afirmando la marca. Matices en R3 y R7.

## 6. Regresiones en consumidores

- **Analítica:** solo lee `puntaje_final` (`analytics/app/db.py:61`, `main.py:83`). Sin impacto.
- **PDF:** `num()` redondea a 2 decimales (`reportes.service.js:68-69,226`). Los totales salen de agregados persistidos, sin reconstruirlos. Ver R9 (presentación).
- **Excel y consolidado:** usan `puntaje_objetivos`, `puntaje_competencias` y `puntaje_final` (`reportes.service.js:338-412`). Sin cambio de escala.
- **Formulario:** muestra `puntaje_ponderado` en crudo (`FormularioEvaluacion.jsx:172`): «1.6665». Ver R9.
- **Seed:** `db/seed/seed.py` no inserta períodos ni evaluaciones. Sin riesgo con los CHECK nuevos.
- **Datos de muestra:** ver R5.

## Hallazgos

Severidad con el criterio de la auditoría. «Previo» = existía en `main` y este lote no
lo introdujo, pero entra en lo que se pidió comprobar.

### R1 — Media — Previo — Interbloqueo real entre sincronización/CSV y marcar lista (500 al evaluador)

**Dónde:** `replica.service.js:51-52` (toma `colaboradores` en `EXCLUSIVE` y luego reasigna
evaluaciones) frente a `evaluaciones.service.js:252` → `:285` (`notificarLista`) →
`outboxRepo.encolar`. La FK `notificaciones_outbox.cedula_destinatario → colaboradores`
(`schema.sql:678`) pide `ROW SHARE` sobre `colaboradores`, que choca con `EXCLUSIVE`.

**Ciclo:** la réplica tiene `colaboradores` y espera la evaluación E; marcar lista tiene E
y espera `colaboradores`.

**Reproducción ejecutada** (PostgreSQL 16 desechable, servicios reales):
1. T1: `BEGIN; SELECT … config_periodo FOR SHARE; LOCK colaboradores IN EXCLUSIVE MODE`.
2. Se llama a `marcarLista(1)` real del evaluador, con un administrador activo.
3. T1 ejecuta `propagarReasignacion` real sobre la evaluación 1.

Resultado: réplica `OK` y `marcarLista` → **`40P01 deadlock detected`, sin `status`**, es
decir, 500 para el evaluador. La réplica traduce 40P01 a 409 (`replica.service.js:60-62`);
el servicio de evaluaciones no.

**Corrección propuesta:** que marcar lista adquiera el bloqueo de tabla sobre
`colaboradores` **antes** que la evaluación, en el mismo orden que la réplica (período →
colaboradores → evaluación). Por ejemplo, `LOCK TABLE public.colaboradores IN ROW SHARE
MODE` dentro de `cargarEvaluacion` (solo en el camino de marcar lista) después del
período. Como red de seguridad, traducir 40P01/55P03 a 409 «reintenta» también en
`evaluaciones.service`. Test: la misma sonda, en `tests/e2e`.

### R2 — Media — Previo — La reasignación manual puede mover el evaluador de una evaluación ya sellada de un período recién cerrado

**Dónde:** `asignaciones.service.js:295-341` → `aplicarEvaluador` (`:88-117`) →
`evaluaciones.repo.js:121-132`. El filtro `p.estado = 'activo'` lee el período **sin
bloquearlo**. Si el UPDATE espera a una evaluación que `cerrar` está sellando, PostgreSQL
revalida solo la fila de `evaluaciones` (EvalPlanQual), no la de `config_periodo`.

**Reproducción ejecutada:**
1. T_C reproduce `cerrar` (`periodos.service.js:332-373`): período `FOR UPDATE`, estado `cerrado` y sello de la evaluación 2 (`lista`).
2. T_R llama a `propagarReasignacion` real para C2 → E2 y queda esperando.
3. `COMMIT` de T_C.

Resultado: T_R reasigna `[{id:2}]` y la evaluación 2 queda con evaluador E2, sellada y
con el período cerrado. Viola «las evaluaciones históricas conservan el evaluador que
tenían al cerrarse». Por la réplica no ocurre: bloquea los períodos antes.

**Corrección propuesta:** en `propagarReasignacion`, o en `aplicarEvaluador`, bloquear el
período activo `FOR SHARE` antes de la CTE (`SELECT id FROM public.config_periodo WHERE
estado='activo' FOR SHARE`) y volver a evaluar. Así la asignación manual sigue el orden
común. Test: la misma sonda, esperando 0 reasignadas.

### R3 — Media — Nuevo (decisión aprobada en el plan, con efectos visibles) — El final ya no cuadra con los subtotales que se muestran, y recalcular un histórico lo mueve ±0,01

**Dónde:** `motor.service.js:112-125`. El final sale de los agregados **sin redondear**,
pero se persisten y se muestran redondeados a 2 decimales (`FormularioEvaluacion.jsx:304-305`
y el PDF en `reportes.service.js:230,280`).

**Reproducción ejecutada** (búsqueda aleatoria con el motor real): pesos 30,61/22,57/46,82
con puntajes 0/3/1, competencias con medias (2,5; 2; 3,125) y snapshot 80/20.
Subtotales mostrados: **1,15 y 2,54**; final **1,42**. Quien recalcule en el PDF firmado
obtiene 1,15 × 0,8 + 2,54 × 0,2 = **1,43**, que es el valor que daba la política anterior.
Se encontraron 3 casos así en menos de 200 000 intentos al azar.

**Consecuencias:**
1. Un documento firmado aparenta un error aritmético.
2. Toda evaluación previa que se vuelva a guardar puede cambiar su final sin cambiar sus entradas. Si está sellada (H8), la corrección queda registrada con `vario: true` por un cambio de política, no de datos. La traza existe, pero atribuye a la persona que corrige una diferencia que no causó.

**Corrección propuesta (requiere decisión):** M03 ya queda resuelto con contribuciones
exactas. Calcular el final desde los subtotales **redondeados** (2 decimales) también
garantiza ≤ 5 y cuadra con lo que se ve. Si se mantiene la política actual, documentarla
en el PDF y anotar en la bitácora de corrección cuándo `vario` se debe solo al recálculo.

### R4 — Media — Nuevo (operativo, inferido) — La migración muy probablemente abortará sobre bases reales por borradores legados

**Dónde:** «Agregar objetivo» crea `{objetivo:'', peso_objetivo:0}` y lanza el autosave
(`FormularioEvaluacion.jsx:243-247`, sin cambios respecto a `main`), y el backend
anterior lo guardaba sin validar (`peso = o.peso_objetivo ?? 100` → 0). Toda base que se
haya usado probablemente tiene filas que violan `lote1_peso` y `lote1_textos`. Además,
cualquier resultado ya cerrado con el caso M03 (5,01) viola `lote1_puntaje_final`. La
migración aborta, como se diseñó, pero no hay un procedimiento para resolverlo.

**Reproducción propuesta:** en una copia, `SELECT count(*) FROM detalle_objetivos WHERE
btrim(objetivo)='' OR peso_objetivo<=0;` y `SELECT id FROM evaluaciones WHERE
puntaje_final>5 OR puntaje_al_cierre>5;`. No se ejecutó sobre la base compartida.

**Corrección propuesta:** antes de aplicarla, añadir al README de migraciones la consulta
de diagnóstico y la decisión explícita para cada clase. Por ejemplo, los objetivos en
blanco de borradores no `lista` se pueden eliminar con bitácora. Los resultados oficiales
mayores que 5 necesitan una decisión de RRHH y no se corrigen automáticamente.

### R5 — Baja — Nuevo — «Generar datos de muestra» falla con un formato que tiene competencias pero no tiene catálogo

**Dónde:** `datosMuestra.service.js:531-546,565-566`. Con `pComp > 0` y catálogo vacío,
`motor.calcular` devuelve `puntaje_final: null` (sonda: `{puntaje_objetivos:5,
puntaje_competencias:null, puntaje_final:null}`). Se inserta `estado='lista'` con final
NULL, lo que viola `lote1_lista` y revierte el período entero (500). Antes se insertaba
con un final calculado ignorando competencias. Solo fuera de producción.

**Corrección propuesta:** omitir esos colaboradores con aviso, o validar la configuración
de cada formato antes de generar (relacionado con B06).

### R6 — Media — Nuevo — Un objetivo recién agregado bloquea el autosave de toda la sección de objetivos

**Dónde:** `FormularioEvaluacion.jsx:38-45` y `:243-247`. El objetivo nuevo nace inválido
(nombre vacío, peso 0), así que `objective()` falla en cada cambio de cualquier objetivo
de la lista y no se envía nada hasta que el nuevo sea válido **y** la suma no supere 100.
Por ejemplo: con el objetivo 1 al 100 %, el 2 no puede tener peso hasta bajar el 1, pero
bajar el 1 tampoco se guarda mientras el 2 siga sin nombre. Además, el mensaje es genérico
(«Texto obligatorio o demasiado largo (máximo 200)», «Número fuera de rango…») y no dice
qué objetivo ni qué campo falla. Agrava F01–F04, que están fuera de alcance: si se sale de
la página en ese estado, se pierden cambios de otros objetivos. El mensaje de error está
a la vista, pero no hay protección `beforeunload`.

**Corrección propuesta (decisión de producto):** pedir nombre y peso antes de añadir la
fila (o proponer como peso el porcentaje restante), e indicar en el mensaje el índice y el
campo. Comprobarlo en el navegador.

### R7 — Baja — Nuevo — El test central de H8 contradice su propio comentario

**Dónde:** `evaluaciones.correccion.test.js:219-220,231-232`. Los comentarios dicen «el
servicio no lo consulta» y «ninguna consulta lo toca», pero la aserción ahora exige
`config_periodo.*FOR SHARE`. La protección que importa sigue en pie (con el período
`activo` se exige la marca). Aun así, el test ya no documenta por qué, y en Jest no hay
ningún caso «sellada + período `cerrado` → se puede corregir y queda marcada»: solo está
en el arnés de PostgreSQL, que no corre en CI.

**Corrección propuesta:** reescribir el comentario («el período se bloquea para
serializar, pero no decide la marca») y añadir los casos con período `cerrado` y `activo`
a la suite de Jest.

### R8 — Baja — Nuevo — Coherencia con el código del proyecto (defendibilidad ante el tribunal)

- Comentarios e identificadores en inglés en un código escrito en español: `objective`, `weights`, `payload` y `range`, y los comentarios de `motor.service.js:16-18,87`, `evaluacionValidacion.util.js:2` y `error.js:72`.
- `require` colocado encima del encabezado documental (`cuentas.controller.js:1`, `periodos.controller.js:1`, `config.repo.js:1`, `periodos.service.js:1`, `usuarios.service.js:1`) y `require` en línea (`config.repo.js:164`, `datosMuestra.service.js:519`).
- Las 21 restricciones nuevas se añaden al final de `schema.sql` (`:807-828`) en una sola línea cada una y sin el comentario de «por qué» que lleva el resto del esquema.

**Corrección propuesta:** traducir, mover los `require` y documentar cada invariante
junto a su tabla, sin cambiar la semántica.

### R9 — Baja — Nuevo — Presentación del ponderado inconsistente

El PDF muestra «1,67 / 1,67 / 1,67» con subtotal 5 (`reportes.service.js:226`), y el
formulario muestra «1.6665» sin formato (`FormularioEvaluacion.jsx:172`). **Corrección
propuesta:** mostrar 4 decimales en el detalle del PDF o una nota de que el subtotal no
se obtiene sumando las cifras mostradas; en el formulario, el mismo formato que en el resto.

### R10 — Baja — Nuevo — El mensaje 409 se dirige a quien no puede actuar

`evaluaciones.service.js:173,254`: «Reabre el período…» también lo recibe el evaluador,
que no tiene permiso para reabrirlo. El mensaje de `periodos.service.js:396` también es
distinto del de `:399` para el mismo caso. **Corrección propuesta:** «El período está
cerrado; pide al administrador que lo reabra para completar esta evaluación», un solo
texto.

## Tabla resumen

| ID | Severidad | Origen | Estado | Bloquea integrar |
|---|---|---|---|---|
| R1 | Media | Previo | Reproducido (40P01) | No (no es regresión; abrir tarea) |
| R2 | Media | Previo | Reproducido | No (no es regresión; abrir tarea) |
| R3 | Media | Nuevo, decisión aprobada | Reproducido | Requiere confirmar la decisión |
| R4 | Media | Nuevo, operativo | Inferido | No para integrar; **sí para aplicar la migración a una base real** |
| R5 | Baja | Nuevo | Motor reproducido, INSERT inferido | No |
| R6 | Media | Nuevo | Inferido del código, sin navegador | Recomendado antes del commit |
| R7 | Baja | Nuevo | Leído | Recomendado antes del commit |
| R8 | Baja | Nuevo | Leído | No |
| R9 | Baja | Nuevo | Leído | No |
| R10 | Baja | Nuevo | Leído | No |

## Veredicto

**Integrable con condiciones.** Los 11 hallazgos del lote están corregidos en el código,
no solo en los tests. La política decimal garantiza [0,5] por todos los caminos, con la
base de respaldo. La migración es idempotente, transaccional y no sanea nada en silencio.
H8 sigue intacta. El bloqueo nuevo no introduce ciclos. No encontré ningún hallazgo alto
ni crítico introducido por el lote.

Condiciones:
1. Que el usuario **confirme R3** (final desde agregados sin redondear frente a redondeados), porque cambia lo que ve el evaluado en el PDF firmado.
2. Corregir R7, y preferiblemente R6, antes del commit.
3. **No aplicar la migración a una base real** sin el diagnóstico de R4.
4. Abrir una tarea propia para R1 y R2 (concurrencia previa al lote, ahora reproducida).

Siguen pendientes, como declaró el resultado: la verificación visual en el navegador y la
exportación PDF/Excel de una cohorte nueva de punta a punta.

---

## Segunda ronda — verificación de las correcciones R1–R10

Fecha: 2026-10-29. Alcance: **solo** las correcciones descritas en
«Correcciones tras la revisión» de `2026-10-29-lote1-resultado.md`, contrastadas con
cada hallazgo de este informe. **No se modificó código.**

### Verificación ejecutada

| Comprobación | Resultado |
|---|---|
| `npm test` (backend) | **40 suites, 1.232/1.232** en verde |
| `npm run build` (frontend) | **Aprobado** (mismas advertencias de Vite) |
| Arnés `tests/e2e/lote1.pg.cjs` sobre PostgreSQL 16 desechable propio (`127.0.0.1:55439`, contenedor `tipti-revision2-lote1-pg`, retirado con su volumen) | **35/35** |
| Sondas propias de concurrencia con servicios reales sobre esa misma base (P1–P4, abajo) | P1, P2 y P4 bien; **P3b, interbloqueo nuevo** |
| `npm run test:rbac` | **No ejecutado** (instrucción expresa) |

Sondas (`asignaciones.service`, `periodos.service`, `evaluaciones.service` y
`evaluaciones.repo` reales):

| Sonda | Escenario | Resultado |
|---|---|---|
| P1 (R1) | La réplica tiene períodos `FOR SHARE` + `colaboradores EXCLUSIVE`; se lanza `marcarLista` y la réplica reasigna esa evaluación | **Sin interbloqueo.** Marcar lista espera sin retener la evaluación, la réplica termina (1 reasignada) y luego marcar lista responde 403 porque ya no es el evaluador asignado, que es lo correcto |
| P2 (R2) | Cierre sin COMMIT (sello incluido) frente a `asignarIndividual` real | **0 reasignadas**; la evaluación sellada conserva E1 |
| P3 | Usuarios (`aplicarFormato` → `aplicarEvaluador` en el mismo client) frente a `activar` de un período en `configuracion` | Ambos OK |
| **P3b** | Lo mismo, pero **reactivando un período ya activo** (persona incorporada después, sin evaluación) | **`activar` → `40P01 deadlock detected`, sin traducir (500)** |
| P4 | Asignación masiva que bloquea antes una cuenta administradora (A1, luego C1) frente a `marcarLista` | Masiva OK; marcar lista → **409 «intenta de nuevo»** (el ciclo previo existe, pero ahora sale como reintento y no como 500) |

### Veredicto por corrección

| Hallazgo | Veredicto | Evidencia |
|---|---|---|
| **R1** | **Corregido** | Orden período `FOR SHARE` → `LOCK colaboradores IN ROW SHARE` → evaluación `FOR UPDATE`, solo al marcar lista (`evaluaciones.service.js:45-54`, `:261`). `ROW SHARE` solo choca con `EXCLUSIVE`/`ACCESS EXCLUSIVE`, que únicamente toma `bloquearColaboradores` *después* de los períodos (`replica.service.js:51-52`): mismo orden, sin ciclo con sincronización, CSV ni usuarios. Con cerrar y activar no cambia nada: ninguno toma la tabla `colaboradores` en modo exclusivo. 40P01/55P03 → 409 en las tres transacciones (`:33-39`, `:179`, `:260`, `:318`). Probado en P1 y con Jest (`evaluaciones.correccion.test.js`, último `test.each`). Contrapartida aceptable: marcar lista espera sin `lock_timeout` mientras dure una sincronización |
| **R2** | **Corregido para el hallazgo, pero introduce un ciclo nuevo (R2-a)** | Período activo `FOR SHARE` antes del colaborador en `aplicarEvaluador` (`asignaciones.service.js:89`) y en la masiva (`:307`), y antes de la CTE (`evaluaciones.repo.js:121-122`). La revalidación funciona porque la CTE es otra sentencia con un snapshot nuevo (P2: 0 reasignadas). Ver R2-a |
| **R3** | **Corregido; [0,5] garantizado** | `calcular` usa los subtotales redondeados (`motor.service.js:112-113`, por defecto `redondeado = true`). `exigirEscala` se aplica a cada subtotal ya redondeado (`:91`, `:104`): ambos ≤ 5,00. Con pesos snapshot que suman exactamente 10 000 centésimas (`:111`), el final es ≤ 5,00 y se comprueba otra vez (`:125`). Cabecera actualizada (`:16-18`). Jest reproduce 1,15 / 2,54 / 80-20 → 1,43 y mantiene 33,33×3 → 5,00 |
| **R4** | **Corregido** | `db/migraciones/README.md`: diagnóstico con los mismos predicados que el *preflight* y decisión por clase. No se ejecutó sobre datos reales: sigue siendo condición antes de migrar |
| **R5** | **Corregido** | `datosMuestra.service.js`: valida todos los formatos usados, pesos y catálogo **antes del primer período** (422 con formato y período) y lo revalida dentro de cada transacción antes de insertar. Test `lote1.muestra.test.js` |
| **R6** | **No cumple** (R6-a, R6-b) | `FormularioEvaluacion.jsx:67-79`: el alta usa **`window.prompt`** dos veces (nombre `:68`, peso `:72`), **no un formulario en la página**. Lo demás sí se hizo: propone el restante (`:70-72`) y los validadores indican objetivo y campo (`evaluacionValidacion.util.js:36`, con `detalle {objetivo, campo}`) |
| **R7** | **Corregido** | Comentario coherente (`evaluaciones.correccion.test.js:219-220,231`) y `test.each(['cerrado','activo'])` con sellada → corrección permitida y marcada (`:212-233`) |
| **R8** | **Corregido** | Identificadores en español (`decimal, numero, texto, booleano, objetivo, pesos, validarParcial`, `util:77` y su espejo); comentarios traducidos (`error.js`, `motor.service.js`); no queda `require` en línea en producción (`datosMuestra.service.js:32`, `reportes.service.js:15`); cada `ALTER TABLE … lote1_*` está documentado junto a su tabla (`schema.sql:464-467`, `:577-616`, `:647-680`, `:700-703`). El arnés compara `pg_get_constraintdef` entre el esquema nuevo y una base anterior migrada: equivalentes (incluido en los 35) |
| **R9** | **Corregido** | `formatoPonderado` con 4 decimales y `es-EC`, idéntico en `backend/src/utils/formatoPonderado.util.js` y `frontend/src/formatoPonderado.js`; usado en el PDF (`reportes.service.js:227`) y en el formulario (`FormularioEvaluacion.jsx:187`) |
| **R10** | **Corregido** (con un resto menor) | Texto único en guardar y marcar lista (`evaluaciones.service.js:182,263`) y en el formulario (`FormularioEvaluacion.jsx:124`). Sigue habiendo dos textos distintos para el motivo vacío al reabrir un período (`periodos.service.js:396` frente a `:399`), que el informe mencionaba como secundario |

### Hallazgos nuevos de esta ronda

#### R2-a — Media — Interbloqueo nuevo entre gestión de usuarios y reactivar el período activo

**Dónde:** `usuarios.service.js:258-265` llama a `aplicarFormato` (que bloquea la fila
del colaborador `FOR UPDATE`, `asignaciones.service.js:222-223`) **antes** que a
`aplicarEvaluador`, que ahora pide el período `FOR SHARE` (`:89`). Es el orden
colaborador → período, inverso al común. `activar` toma el período `FOR UPDATE` y al
insertar la evaluación la FK pide `KEY SHARE` sobre esa misma fila
(`periodos.service.js:134-197`): un ciclo.

**Reproducción ejecutada (P3b):** período 2026-Q4 activo, C1 sin evaluación; T_U:
`aplicarFormato(C1)`; se lanza `activar(1)` real; T_U: `aplicarEvaluador(C1)`.
Resultado: **`activar` → `40P01`**, sin traducir (500), y la reactivación se revierte
entera. No ocurre si el período aún no estaba activo (P3: `FOR SHARE … WHERE
estado='activo'` no encuentra fila). Antes de R2 no existía, porque `aplicarEvaluador`
no pedía el período. Basta con un PATCH de Usuarios que traiga a la vez
`formato_codigo` y `correo_evaluador` mientras se reactiva el período para incorporar
a alguien nuevo.

**Corrección propuesta:** bloquear el período activo `FOR SHARE` al comienzo de la
transacción de `usuarios.actualizar` cuando `tocaAsignaciones` (o al inicio de
`aplicarFormato`). La regla queda «todo camino que llame a
`aplicarFormato`/`aplicarEvaluador` toma el período antes que cualquier fila de
`colaboradores`». Como red de seguridad, traducir 40P01 en `activar`. Test: P3b
esperando que ambos terminen sin 40P01.

#### R6-a — Media — R6 usa `window.prompt`, no un formulario dentro de la página

`FormularioEvaluacion.jsx:68` y `:72`. No cumple el requisito, que pide un formulario
dentro de la página. El diálogo nativo además no admite validación en línea ni
indicaciones accesibles, y algunos navegadores lo suprimen. **Corrección propuesta:**
un formulario en línea bajo la lista (nombre obligatorio, peso con el restante
propuesto, botones *Añadir* y *Cancelar*) con su error junto al botón (`role="alert"`),
según la regla de CLAUDE.md para pantallas largas.

#### R6-b — Media — Los errores del alta de objetivo no se ven

`agregarObjetivo` solo hace `setErrorValidacion(...)` (`FormularioEvaluacion.jsx:71`,
`:78`), pero el texto solo se pinta cuando `estadoGuardado === 'error'` (`:323`). Con
el estado en `sincronizado`, un nombre vacío, un peso inválido o el aviso «Reduce
primero el peso…» **no se muestran**. Además, el párrafo pasa a `role="alert"`
(`:319`) y anuncia «Todos los cambios guardados». También está en la tarjeta de
resumen, lejos del botón «Agregar objetivo» (`:256-259`). Inferido del código; sin
navegador. **Corrección propuesta:** el mismo formulario de R6-a, con su propio
mensaje junto al botón.

#### N1 — Informativo — `main` avanzó y la integración requiere fusionar y volver a verificar

`main` está en `17b07fe` (seed de demostración: `backend/scripts/seed-demo.js`,
`db/seed/demo.json`, `seed.py` reescrito); la rama parte de `6ebf4e9`. Ese seed inserta
evaluaciones con la política anterior (`seed-demo.js:93,236`: `round2` por
contribución). Tras fusionar, puede violar los CHECK nuevos (`lote1_puntaje_final`,
`lote1_metas`, `lote1_lista`…) o calcular finales distintos de los del motor nuevo.
También habrá conflictos en `datosMuestra.service.js` (main añade el export
`catalogos`), `config.repo.js` y `usuarios.service.js`. No es un defecto de R1–R10,
pero el veredicto vale para la rama tal como está.

### Veredicto final

**No integrable todavía.** R1, R3, R4, R5, R7, R8, R9 y R10 quedan corregidos (en R10
queda un resto menor). R3 garantiza [0,5]. R1 no crea ciclos con cerrar, activar,
sincronización/CSV ni la asignación masiva, y el ciclo previo de la masiva sale ahora
como 409. Bloquean:

1. **R2-a:** el bloqueo de R2 introduce un interbloqueo reproducible entre la gestión de usuarios y la reactivación del período (500 en `activar`).
2. **R6-a/R6-b:** el alta de objetivo usa `window.prompt` y sus errores no se muestran.

Con esos dos puntos corregidos (más una sonda P3b en el arnés y una verificación en
el navegador del alta de objetivo), y tras fusionar `main` y volver a correr
`npm test`, el seed de demostración contra el esquema nuevo y el arnés, la rama sería
integrable. Sigue sin aplicarse la migración a una base real sin el diagnóstico de R4.

---

## Tercera ronda — verificación de la «Tercera entrega»

Fecha: 2026-10-30. Alcance: **solo** la sección «Tercera entrega» de
`2026-10-29-lote1-resultado.md`. **No se modificó código.** La rama está en
`1f51743`, igual que `main` (avance rápido; `git merge-base --is-ancestor main HEAD`
es verdadero); el lote sigue sin commitear encima.

### Verificación ejecutada

| Comprobación | Resultado |
|---|---|
| `npm test` (backend) | **44 suites, 1.409/1.409** en verde, incluidos `seedDemo`, el login por correo y la semilla determinista de `main` |
| `npm run build` (frontend) | **Aprobado** (mismas advertencias de Vite) |
| `tests/e2e/lote1.pg.cjs` sobre PostgreSQL 16 desechable propio (`127.0.0.1:55439`, `tipti-revision3-lote1-pg`, retirado con su volumen) | **39/39** |
| `tests/e2e/lote1-demo.pg.cjs` sobre ese mismo contenedor | Salida 0: 35 evaluaciones cargadas, **19 CHECK `lote1_*` validados (0 `NOT VALID`)**, etiquetas 1-2 `mejora_sostenida`, 3-4 `estable`, 5-6 `declive`, 7 `volatil` |
| Sondas propias P1–P4 de la segunda ronda, repetidas | P1 sin interbloqueo; P2 con 0 reasignadas; **P3b: ahora ambos OK** (`activar` genera la evaluación nueva); P4: 409 «intenta de nuevo» |
| `git ls-files -u` / `git diff --check` | Vacío / correcto |
| `npm run test:rbac` | **No ejecutado** (instrucción expresa) |

### R2-a — **Corregido**

Hay un único punto de bloqueo, `asignaciones.service.js:89-91`
(`bloquearPeriodoActivo`), que se toma **antes de cualquier fila de `colaboradores`**
en todos los caminos que llaman a los núcleos:

| Camino | Primer bloqueo | Evidencia |
|---|---|---|
| `aplicarEvaluador` / `aplicarFormato` (núcleos) | período activo `FOR SHARE` | `asignaciones.service.js:94`, `:228` |
| Asignación individual de evaluador o formato | vía el núcleo | `:303`, `:356` |
| Asignación masiva de evaluador o formato | antes del bucle de `FOR UPDATE` | `:313`, `:365` |
| `usuarios.actualizar` con asignaciones | al inicio de la transacción | `usuarios.service.js:238` |
| `usuarios.actualizar` con cambio de correo | además, `bloquearColaboradores` (todos los períodos y luego la tabla) | `:251` |
| `usuarios.crear` | `bloquearColaboradores`; no llama a los núcleos | `:154` |
| Réplica (CSV, sincronización) | `bloquearColaboradores` antes de `aplicarFormato`/`aplicarEvaluador`/`seguirCambioDeCorreo` | `replica.service.js:48-56,131-157` |

Análisis de ciclos:
- **Cerrar, reabrir y activar** toman su período `FOR UPDATE` y solo después tocan
  evaluaciones o colaboradores. Ahora todos los caminos de asignación esperan en el
  período antes de bloquear ninguna fila, así que no queda ningún orden inverso. P3b lo
  confirma.
- **Si el período aún no está activo**, el `FOR SHARE … WHERE estado='activo'` no
  encuentra fila y no espera (P3).
- **Réplica:** todos los `FOR SHARE` son compatibles entre sí. Que `usuarios.actualizar`
  tome primero el período activo y luego todos los demás no crea ciclo: entre
  `FOR SHARE` no hay conflicto, y `activar`/`reabrir` de otro período falla de
  inmediato por `ux_periodo_activo` o por la comprobación previa, sin esperar.
- **Marcar lista** (período → `ROW SHARE` de tabla → evaluación) es compatible: los
  bloqueos de fila de las asignaciones no chocan con `ROW SHARE`.
- **Lo que queda:** el ciclo previo de P4 (masiva que bloquea una cuenta
  administradora, frente al `KEY SHARE` de la outbox) sigue posible, pero termina en
  409 reintentable, no en 500.
- **`activar`** traduce 40P01/55P03 a 409 (`periodos.service.js:322-325`).

### R6 — **Corregido**

- **Sin diálogos nativos:** `FormularioEvaluacion.jsx` no contiene `window.`,
  `prompt(`, `confirm(` ni `alert(` (búsqueda vacía).
- **Formulario de alta:** dentro de la página, bajo la lista (`:271-290`), con nombre
  obligatorio (`:280-281`), peso propuesto con el porcentaje restante (`:73-76`,
  `:283-285`), Añadir/Cancelar (`:286-287`) y su propio error junto al botón con
  `role="alert"` (`:288`).
- **Validación:** el alta valida con los mismos `objetivo()`/`pesos()` que el
  autosave (`:78-87`).
- **R6-b resuelto:** el error del alta ya no depende de `estadoGuardado`, y
  `setErrorValidacion` solo se usa junto con `setEstadoGuardado('error')` (`:51-52`).
- **Reapertura:** la de la evaluación también pasó a un formulario en línea
  (`:364-368`, `role="alert"`).
- **Navegador:** no repetí la prueba con un navegador real; el arnés
  `lote1.formulario.cjs` (Edge sin interfaz, API simulada) es evidencia del autor.

### R10 — **Corregido**

Un solo texto y una sola comprobación: `periodos.service.js:399`, «El motivo de
reapertura del período es obligatorio». Se eliminó la rama duplicada.

### Integración con `main` — **Conservada**

HEAD es `main`. En los archivos donde se resolvieron conflictos, `git diff HEAD` solo
elimina líneas que el lote sustituye a propósito (coerciones `!!`, `round2` por
contribución, objetos `{}` de agrupamiento, el antiguo `cargarEvaluacion` y la
tolerancia de 0,5): no se perdió ninguna aportación de `main`.

- **Login por correo:** la tabla y los privilegios de códigos de acceso siguen en
  `schema.sql`, y `textoPermitidos`/dominios exactos en `usuarios.service.js`; sus
  tests pasan.
- **Seed de demostración:** `catalogos` y `ESCALA_DEFECTO` siguen exportados; el JSON
  carga sin violaciones y conserva las 7 etiquetas.
- **Generador determinista:** `DATOS_MUESTRA_SEMILLA` y el reinicio por corrida
  intactos; sus tests pasan.

### Observación no bloqueante

- **Baja.** `lote1-demo.pg.cjs` no se puede repetir sobre la misma instancia: si
  `lote1_demo` ya existe, `CREATE DATABASE` falla y el proceso queda colgado con la
  conexión abierta (lo provoqué al repetirlo; tuve que detenerlo). Está documentado que
  necesita una instancia limpia. Conviene cerrar el cliente en un `finally` o empezar
  con `DROP DATABASE IF EXISTS`.

### Veredicto final

**Integrable sin condiciones bloqueantes.** R2-a, R6 y R10 están corregidos y
verificados. Los cambios de R1, R3 y R2 siguen garantizando [0,5] y el orden período →
colaboradores → evaluación sin ciclos nuevos con cerrar, activar, la réplica ni marcar
lista. La integración con `main` conserva el login por correo, el seed de demostración
y el generador determinista.

Siguen siendo condiciones **operativas**, no de integración:
- No aplicar la migración `2026-10-29-lote1-integridad.sql` a una base con datos sin
  ejecutar antes el diagnóstico de R4 y tomar sus decisiones.
- **Se modificó `db/schema.sql`:** las bases nuevas necesitan reconstruirse con `-v`,
  o aplicar la migración.
