# Auditoría independiente de lógica y validación

Fecha: 29 de octubre de 2026. Alcance: árbol de trabajo actual, incluidos sus cambios locales previos, backend Express, frontend React, motor, analítica Python, esquema PostgreSQL, seed y caminos de carga/sincronización. No se aplicaron correcciones. Este informe es el único archivo añadido al repositorio por la auditoría.

Se documentan **35 hallazgos: 16 de severidad alta, 16 media y 3 baja**. Los riesgos principales son resultados fuera de escala que pueden marcarse lista, pérdida de cambios de autosave, edición de pendientes con período cerrado y desalineación entre el modelo activo registrado y su artefacto. Cada apartado especifica el nivel real de comprobación; no todos fueron reproducidos de extremo a extremo.

## Método y alcance de la evidencia

Se contrastaron controladores, servicios, repositorios, interfaz y restricciones. Se revisaron las reglas declaradas en CLAUDE.md para distinguir defectos de decisiones intencionales. No se tomaron los informes anteriores como prueba de corrección.

Tipos de evidencia usados en cada hallazgo:

- **Ejecución local:** código del árbol de trabajo, funciones puras, fragmento real extraído de la interfaz o servicio con dependencias sustituidas en memoria. Un mock demuestra el comportamiento del servicio, no una transacción real ni una petición autenticada completa.
- **Ejecución PostgreSQL:** consultas SELECT en transacción `READ ONLY`, terminada con ROLLBACK. No se insertaron datos de prueba, ni siquiera con rollback, para evitar secuencias, triggers o notificaciones.
- **Ejecución analítica:** contenedor existente, Python con `-B`, datos sintéticos y escrituras/modelos sustituidos por mocks. Se compararon las huellas SHA-256 de `features.py`, `modelo.py` y `recomendador.py`: coinciden con los archivos locales.
- **Inferencia:** recorrido de código y restricciones; se proporciona escenario reproducible, pero no se ejecutó el flujo completo ni una carrera concurrente.

Verificación general:

| Comprobación | Resultado |
|---|---|
| `npm.cmd test -- --runInBand --coverage=false`, en backend | **36 suites, 1.141 tests aprobados** |
| `npm.cmd run build -- --outDir <TEMP>/tipti-auditoria-build-20261029`, en frontend | **Aprobado**, 850 módulos; advertencias de API CJS de Vite y tamaño del bundle |
| PostgreSQL: restricciones de evaluaciones, detalles y períodos | Consultadas; coinciden con los huecos descritos abajo |
| Analítica: un punto, dos puntos, constantes, ascenso y cohorte unipersonal | Ejecutados; ver controles sin hallazgo |
| Suite completa pytest de analytics | **No ejecutada**: Python local no accesible; ni pytest ni los tests están empaquetados en el contenedor. Se confirmó `ModuleNotFoundError: No module named 'pytest'`. No se instalaron dependencias ni se alteró la imagen |
| Navegador / HTTP autenticado con escrituras / carreras reales | No ejecutados; las reproducciones correspondientes están identificadas como inferencias o mocks |

El primer intento de npm con PowerShell fue impedido por la política de scripts; se usó `npm.cmd`. Docker y la compilación requirieron salir del sandbox por permisos del entorno; se completaron. Para cargar servicios locales en las reproducciones se usó `SMTP_HOST=mailpit` solo en el proceso, sin cambiar `.env` ni enviar correo. No se publicaron secretos ni datos personales. No hubo modificaciones a esquema, seed, aplicación ni tests.

Severidades: **Alta** = pérdida de cambios, resultados oficiales incorrectos, incumplimiento de estados o trazabilidad del modelo; **Media** = rechazo/aceptación incorrecta, consultas o configuración inconsistentes; **Baja** = presentación o información técnica de impacto acotado. No se identificó un hallazgo que justificara severidad crítica con la evidencia obtenida.

## 1. Motor y captura de evaluaciones

### M01 — Alta — Pesos negativos o superiores a 100 generan resultados oficiales fuera de 0–5

**Ubicación:** `backend/src/services/evaluaciones.service.js:171`, `:179`, `:246`; `backend/src/services/motor.service.js:77`; `db/schema.sql:591`, `:523`.

El guardado no limita cada peso y `marcarLista` solo comprueba su suma. La base no limita `peso_objetivo`, `puntaje_ponderado` ni los puntajes agregados. Dos objetivos con pesos 200 y −100 suman 100 y pasan la completitud. Si sus puntajes son 5 y 0, el final es 10/5. También es posible construir resultados negativos.

**Reproducción ejecutada:** motor real: pesos `[200,-100]`, ponderados `[10,0]` → subtotal **10**. Servicio real con DB simulada: `marcarLista` → `{estado:'lista', puntaje_final:10}`. PostgreSQL confirmó que los CHECK de `evaluaciones` no incluyen el rango de sus resultados y que `detalle_objetivos` solo limita el puntaje individual. La persistencia integral no se ejecutó.

**Corrección propuesta:** validar números finitos y pesos individuales en `[0,100]` antes de escribir; decidir si un objetivo de peso cero es admisible. Repetir rango y consistencia en la base, incluyendo agregados en `[0,5]`. No resolver mediante un clamp que oculte la entrada inválida.

### M02 — Alta — Se aceptan sumas entre 99,5 y 100,5 como si fueran 100

**Ubicación:** `backend/src/services/evaluaciones.service.js:247`; `frontend/src/pages/FormularioEvaluacion.jsx:85`.

El backend rechaza solo diferencias mayores que 0,5. El frontend usa menor estricto que 0,5: los límites exactos además discrepan entre capas.

**Reproducción ejecutada:** `marcarLista` con DB simulada y un objetivo máximo de peso **100,5** devolvió estado `lista` y final **5,03**; con **99,5**, final **4,98**. La interfaz considera inválidos ambos extremos. No se necesita precisión flotante extrema para desencadenarlo.

**Corrección propuesta:** sumar centésimas enteras y exigir exactamente 10.000 centésimas; unificar la regla visual. Validar de nuevo al marcar lista, además de la validación de captura.

### M03 — Alta — Redondear cada objetivo antes de sumar produce 5,01/5 con pesos correctos

**Ubicación:** `backend/src/services/evaluaciones.service.js:179`; `backend/src/services/motor.service.js:77`.

**Reproducción ejecutada:** tres objetivos con puntaje 5 y pesos **33,33 / 33,33 / 33,34** producen ponderados **1,67 / 1,67 / 1,67**. El motor devuelve **5,01**, aunque los pesos suman exactamente 100. La sección puede transferir ese exceso al resultado final.

**Corrección propuesta:** conservar precisión suficiente en las contribuciones y redondear una vez al agregar; documentar una política decimal común para motor, persistencia y reportes. Añadir un caso de regresión con esos tres pesos.

### M04 — Alta — Se calcula con más precisión que la almacenada; guardar otra vez cambia el puntaje

**Ubicación:** `backend/src/services/evaluaciones.service.js:172`; `db/schema.sql:586`, `:592`.

El motor calcula sobre el payload original, pero PostgreSQL reduce metas y resultados a dos decimales. Queda almacenada una clasificación que no corresponde a los números visibles y persistidos.

**Reproducción mixta:** motor ejecutado con mínima 10, meta 20, supera 30 y resultado **19,999** → **2**. El almacenamiento `NUMERIC(12,2)` lo convierte en **20,00**; reenviar el valor persistido produce **3**. La discrepancia del flujo completo es inferida a partir de esa conversión, sin INSERT.

**Corrección propuesta:** rechazar decimales excedentes o normalizarlos mediante una política explícita **antes** de calcular, y derivar todas las salidas de esos mismos valores normalizados.

### M05 — Alta — Metas iguales, invertidas o incompatibles con el sentido se aceptan

**Ubicación:** `backend/src/services/motor.service.js:51`; `backend/src/services/evaluaciones.service.js:172`; `db/schema.sql:586`.

No se exige `mínimo < meta < supera` en directa ni el orden inverso en indirecta. Tampoco se valida esta regla al marcar lista.

**Reproducción ejecutada:** directa, umbrales **30/20/10**, resultado 30 → **1**; umbrales **10/10/10**, resultado 10 → **1**. La meta o el umbral superior dejan de significar los puntajes esperados. La aceptación por la API/base es inferida del recorrido sin validación y de la ausencia de CHECK.

**Corrección propuesta:** validar orden estricto según sentido, permitiendo NULL únicamente durante borradores; exigir metas completas y válidas al finalizar. Los límites de resultados negativos o porcentajes superiores a 100 deben depender del dominio de cada KPI, no de una prohibición global sobre cualquier métrica.

### M06 — Alta — `"NaN"` recibe puntaje máximo y PostgreSQL puede almacenar NaN en el resultado

**Ubicación:** `backend/src/services/motor.service.js:51`; `backend/src/services/evaluaciones.service.js:172`; `db/schema.sql:592`.

No existe `Number.isFinite`. Cuando `Number(resultado)` es NaN, todas las comparaciones fallan y se retorna 5, tanto en directa como en indirecta. JSON permite la cadena `"NaN"`, aunque no permita el literal numérico NaN.

**Reproducción ejecutada:** resultado `"NaN"`, umbrales 10/20/30 → **5**. SELECT PostgreSQL: `'NaN'::numeric(12,2)` → **NaN**. Por ello el CHECK del puntaje calculado no protege el resultado crudo. `"Infinity"` también produce 5 en la función; no se afirma que Infinity quepa en la columna NUMERIC acotada.

**Corrección propuesta:** validar tipos numéricos y finitud en todos los campos; rechazar strings especiales y booleanos. Agregar defensa SQL contra NaN en metas/resultados/pesos y restricciones de dominio donde corresponda.

### M07 — Alta — Nombres de competencias válidos bloquean el motor por colisión con Object.prototype

**Ubicación:** `backend/src/services/motor.service.js:84`, `:86`; `backend/src/utils/catalogoCompetencias.util.js:63`; `frontend/src/pages/FormularioEvaluacion.jsx:71`.

El agrupamiento usa `{}` y accede por el nombre suministrado por configuración. El catálogo permite nombres como `constructor`, `toString` o `__proto__`.

**Reproducción ejecutada:** `puntajeCompetencias([{competencia:'constructor',puntaje:3}])` → **TypeError: ...push is not a function**. Se repitió con `__proto__` y `toString`; un nombre normal devolvió 3. La interfaz usa un agrupamiento equivalente y puede fallar antes del guardado.

**Corrección propuesta:** utilizar `Map` o `Object.create(null)` en ambos agrupamientos. No reservar artificialmente nombres que son texto legítimo si el contenedor puede manejarlos correctamente.

### M08 — Media — Objetivos vacíos y textos sin límites funcionales

**Ubicación:** `backend/src/services/evaluaciones.service.js:186`, `:202`, `:282`; `db/schema.sql:584`, `:595`, `:526`.

`objetivo` es NOT NULL pero admite `''` y espacios; la completitud solo considera puntaje y pesos. Observaciones, comentarios y motivos son TEXT sin límite de negocio. El límite HTTP global de 3 MB no equivale a un máximo por campo. Los VARCHAR sí limitan tamaño físico, pero sus errores no se traducen consistentemente.

**Reproducción:** inferencia: enviar objetivo `'   '` con metas completas, resultado y peso 100, guardar y marcar lista; no hay predicado que lo rechace. Ejecución con servicio/DB simulada: observaciones `'   '` fueron aceptadas. No se ejecutó la persistencia del objetivo vacío.

**Corrección propuesta:** trim y validación de texto obligatorio, límites explícitos por campo y cantidad de objetivos; CHECK de objetivo no vacío. Definir normalización de opcionales y límites de comentarios/motivos, sin confundir texto opcional vacío con un error obligatorio.

## 2. Backend, estados y configuración

### B01 — Alta — Evaluaciones sin terminar siguen editables dentro de un período cerrado

**Ubicación:** `backend/src/services/evaluaciones.service.js:153`, `:233`; `backend/src/services/periodos.service.js:331`.

Guardar y marcar lista comprueban únicamente `evaluaciones.estado`; no consultan ni bloquean el período. Cerrar con pendientes deja esos estados intactos, aunque el mensaje de cierre promete que quedarán congelados y no podrán completarse mientras siga cerrado.

**Reproducción:** servicio ejecutado con DB simulada: se guardó una evaluación `en_progreso` y se comprobó que **no hubo consulta alguna a config_periodo**. Escenario completo inferido: cerrar confirmando pendientes y después PATCH/marcar-lista como evaluador asignado. Al no llevar sello inicial, incluso puede completarse sin marca de corrección.

**Corrección propuesta:** hacer explícita la política de edición de pendientes en períodos cerrados y aplicarla en backend e interfaz. Bloquear período y evaluación con un orden común para serializar cierre/edición. **No eliminar** la corrección trazada de resultados ya sellados: esa reapertura es una decisión intencional del proyecto.

### B02 — Media — Guardados de competencias inexistentes o secciones deshabilitadas responden éxito

**Ubicación:** `backend/src/services/evaluaciones.service.js:165`, `:193`, `:196`.

No se valida que la sección esté habilitada. El UPDATE de competencia no exige una fila afectada, de modo que un identificador equivocado se ignora y la respuesta afirma éxito. Objetivos enviados a una evaluación sin objetivos sí se escriben, aunque el motor los ignore.

**Reproducción ejecutada con DB simulada:** enviar competencia `inexistente`, orden 999; UPDATE devolvió cero filas y el servicio terminó exitosamente. El camino de escritura de objetivos en sección deshabilitada es inferido.

**Corrección propuesta:** validar secciones contra el snapshot, pertenencia y unicidad de ítems enviados; comprobar rowCount. Rechazar campos desconocidos con 400/422 y evitar éxitos silenciosos.

### B03 — Media — Tipos, tamaños, parámetros y errores de entrada terminan como 500

**Ubicación:** `backend/src/middleware/error.js:43`; `backend/src/index.js:56`; `backend/src/controllers/colaboradores.controller.js:9`; `backend/src/controllers/bitacora.controller.js:9`; `backend/src/controllers/cuentas.controller.js:12`; `backend/src/controllers/evaluaciones.controller.js:37`.

El manejador solo reconoce AppError. JSON inválido y cuerpos excesivos traen errores operacionales de Express, pero se convierten en 500. Faltan validaciones comunes de payload: `objetivos:{}` no iterable, motivos numéricos que llegan a `.trim()`, nombres demasiado largos, IDs no íntegros y paginación negativa/no numérica. `parseInt('1basura',10)` acepta 1 y los filtros SQL reciben otros valores inválidos sin traducirlos.

**Reproducción ejecutada:** Express real + middleware real + supertest: cuerpo `'{'` con Content-Type JSON → **500**; cuerpo por encima del límite → **500**, en lugar de 400 y 413. El harness usó límite de 1 KB para no enviar 3 MB; el backend configura 3 MB y comparte el mismo tratamiento del error. Los otros casos son inferencias del código y los tipos PostgreSQL.

**Corrección propuesta:** esquemas de entrada con tipos estrictos, enteros completos, rangos de limit/offset y largos máximos; traducir errores de parsing/tamaño y SQLSTATE de datos a 4xx. Conservar el mensaje genérico para errores internos reales.

### B04 — Alta — Booleanos coercionados cambian el estado opuesto al solicitado, incluida la confirmación de cierre

**Ubicación:** `backend/src/controllers/cuentas.controller.js:27`; `backend/src/controllers/formatos.controller.js:80`; `backend/src/repositories/config.repo.js:176`; `backend/src/controllers/periodos.controller.js:17`.

`!!'false'` y `!!'0'` son true; `!!undefined` es false. Una petición de desactivación con string puede activar, omitir `activo` desactiva y `confirmar:'false'` confirma un cierre con pendientes. La aplicación de secciones tiene la misma coerción para `aplica`.

**Reproducción:** inferencia directa de esas expresiones; evaluar en Node `!!'false'` → true. No se cambió ningún estado real.

**Corrección propuesta:** exigir booleanos JSON literales. La confirmación destructiva del ciclo debe ser estrictamente `confirmar === true`; campo ausente no equivale a orden de desactivación.

### B05 — Media — PUT de formato puede fallar después de haber cambiado sus datos

**Ubicación:** `backend/src/controllers/formatos.controller.js:60`, `:64`; `backend/src/repositories/config.repo.js:117`, `:162`.

La actualización de nombre/descripción se confirma por separado; la matriz usa otra transacción. Si la matriz no suma 100, se responde error aunque los demás campos ya cambiaron. Una matriz vacía o de tipo incorrecto puede ignorarse y devolver éxito.

**Reproducción inferida:** PUT con `nombre:'Nuevo'` y matriz aplicada de peso 90. La primera escritura persiste; la segunda revierte por trigger; respuesta 422. Repetir con `matriz:[]` omite completamente el reemplazo.

**Corrección propuesta:** validar todo el contrato antes de escribir y ejecutar campos, matriz y bitácora en una sola transacción. Distinguir claramente ausencia de matriz de matriz inválida.

### B06 — Alta — Un formato activo sin matriz para el período impide activar el ciclo entero

**Ubicación:** `backend/src/services/periodos.service.js:156`, `:159`, `:168`; `backend/src/utils/periodo.util.js:87`; `db/schema.sql:560`.

Crear un formato no crea matriz, pero lo deja activo. Activar recorre todos los formatos activos y traduce secciones ausentes a pesos 0/0. Si existe un colaborador elegible con ese formato, el INSERT de su evaluación viola suma=100 y revierte toda la activación, incluidas las evaluaciones válidas. El aviso de no evaluables no contempla esta causa. Una matriz parcial que omite un número de período también puede guardarse.

**Reproducción inferida:** formato activo nuevo, colaborador con evaluador válido, sin filas vigentes para el período; activar. `configDesdeSecciones([])` produce `{objetivos:0,competencias:0}`; el CHECK rechaza el snapshot. La ausencia de filas no es detectada por el trigger de sumas, que agrupa solo los números existentes.

**Corrección propuesta:** verificar previamente la configuración de cada formato utilizado y devolver 422 con formato/período afectados, o excluir explícitamente según política. Exigir matriz completa para habilitar un formato. No ocultar la causa como 500.

### B07 — Media — Cambios de negocio y su bitácora se confirman por separado

**Ubicación:** `backend/src/repositories/config.repo.js:124`, `:145`; `backend/src/services/empresa.service.js:109`; `backend/src/services/usuarios.service.js:286`; `backend/src/services/periodos.service.js:118`.

Hay UPDATE/INSERT seguido de bitácora en otra operación, o bitácora tras finalizar la transacción del servicio. Si falla el segundo paso, el cliente recibe error pero el cambio ya ocurrió y queda sin evento. El append-only protege eventos existentes; no garantiza que el evento se cree.

**Reproducción inferida:** inyectar fallo de conexión únicamente al INSERT de bitácora después del cambio de nombre, estado de formato, marca, alta de período o edición de usuario. No se provocó un fallo real sobre datos del usuario.

**Corrección propuesta:** incluir estado y auditoría en una misma transacción con el mismo client. Mantener invalidaciones de sesión después del commit, como ya exige el diseño.

## 3. Fechas y esquema

### D01 — Media — Fecha de ingreso futura aceptada y usada como colaborador actual

**Ubicación:** `backend/src/utils/cargaColaboradores.util.js:145`, `:222`; `db/schema.sql:348`; `backend/src/services/periodos.service.js:205`.

Se valida existencia en calendario y año 1900–2100, pero no que la fecha de ingreso no supere hoy. Activar no filtra por fecha de ingreso.

**Reproducción ejecutada:** `interpretarFila({cedula:'ABCDE',fecha_ingreso:'2099-12-31'})` devolvió esa fecha y `errores:[]`. El alta y generación anticipada de evaluación se infieren del plan y del INSERT elegible.

**Corrección propuesta:** si el sistema solo admite personal incorporado, rechazar fechas futuras con hoy en la zona empresarial. Si admite altas programadas, conservar la fecha pero excluir a la persona de ciclos anteriores a su ingreso y comunicarlo explícitamente.

### D02 — Alta — El control de frecuencia permite mezclar cadencias dentro de un año futuro; además hay carrera de creación

**Ubicación:** `backend/src/services/empresa.service.js:203`, `:205`; `backend/src/services/periodos.service.js:96`, `:118`; `db/schema.sql:459`.

El cambio de frecuencia solo busca períodos del año **actual**. Se permiten períodos futuros. Sin períodos este año, se puede crear 2027-Q1, cambiar a mensual y crear 2027-M02: se superponen calendarios dentro del mismo año. La unicidad `(anio,numero_periodo)` no representa esos solapamientos. Además, `crear` lee empresa fuera de una transacción coordinada con `actualizarCiclo`, permitiendo insertar con una configuración leída antes del cambio.

**Reproducción inferida:** con cero períodos de 2026, crear 2027/1 trimestral; cambiar a mensual; crear 2027/2. Para la carrera: detener crear tras obtener empresa, cambiar frecuencia y continuar INSERT. No se ejecutaron cambios de configuración reales.

**Corrección propuesta:** representar y bloquear configuración por año, o comprobar la frecuencia de cualquier período ya existente del año objetivo. Coordinar creación y cambio de ciclo con el mismo bloqueo/transacción. Agregar garantía SQL que impida frecuencias distintas en un mismo año.

### D03 — Media — El filtro «hasta» de auditoría excluye casi todo el último día

**Ubicación:** `frontend/src/pages/Auditoria.jsx:35`, `:60`; `backend/src/repositories/bitacora.repo.js:17`.

La interfaz envía una fecha sin hora. El backend usa `creado_en <= $n`, que se interpreta como medianoche según la zona de sesión de PostgreSQL; no incluye la tarde del día elegido y puede desplazar el límite frente a la zona empresarial.

**Reproducción PostgreSQL ejecutada:** `SELECT ('2026-10-29 15:00:00-05'::timestamptz <= '2026-10-29'::timestamptz)` → **false**. Tampoco se valida `desde <= hasta`.

**Corrección propuesta:** interpretar días en America/Guayaquil y usar intervalo semiabierto: desde inicio del primer día hasta inicio del día siguiente al final. Validar formato y orden de fechas.

### D04 — Media — La base no asegura coherencia entre período y snapshot de evaluación

**Ubicación:** `db/schema.sql:447`, `:450`, `:478`, `:511`, `:560`.

La FK `periodo_id` garantiza existencia, pero no que `evaluaciones.anio/numero_periodo` coincidan con su período. `periodos_por_anio` no está restringido a las seis frecuencias ni relacionado con `frecuencia`. Los pesos de evaluación solo deben sumar 100: pueden ser −20/120 y contradecir los flags `usa_*`. Tampoco se exige que `lista` tenga puntaje o fecha_lista.

**Reproducción:** inferencia estructural, respaldada por consulta ejecutada de los CHECK existentes. Un escritor SQL o una futura ruta puede insertar snapshot 2028/7 apuntando a período 2026/1, o peso −20/120, sin violar las restricciones descritas. No se ejecutaron INSERT.

**Corrección propuesta:** constraints de rangos/flags y frecuencia, FK compuesta o trigger de coherencia para datos duplicados; minimizar duplicación cuando sea posible. Añadir invariantes de estado/resultado sin impedir borradores parciales.

### D05 — Baja — El generador de muestra produce fechas de fin distintas al calendario del período

**Ubicación:** `backend/src/services/datosMuestra.service.js:476`, `:478`, `:545`.

Se calcula fin como `inicio + anchoMes*30 - 5` y fecha_lista como inicio + 20–74 días, aunque existen utilidades de inicio/fin exactas. En frecuencia mensual, por ejemplo, enero termina artificialmente el 26 y la fecha de lista puede caer en marzo. Los datos de demostración incumplen las reglas temporales de los ciclos reales.

**Reproducción inferida:** frecuencia mensual, inicio 2026-01-01 → fecha_fin 2026-01-26; offset de cierre 74 → 2026-03-16. No se generaron datos de muestra.

**Corrección propuesta:** reutilizar fechaInicioPeriodo/fechaFinPeriodo y limitar fechas de ejemplo al intervalo de cada período. Usar la zona empresarial al seleccionar períodos históricos, no UTC cerca del cambio de año.

## 4. Frontend y conservación de cambios

### F01 — Alta — El debounce compartido descarta cambios de otra sección

**Ubicación:** `frontend/src/pages/FormularioEvaluacion.jsx:35`, `:37`, `:51`, `:280`.

Cada interacción cancela el único temporizador y reemplaza el payload, sin acumular lo pendiente. Editar objetivos y luego observaciones antes de 1,2 segundos guarda únicamente observaciones; la interfaz puede seguir mostrando el objetivo cambiado y «Todos los cambios guardados».

**Reproducción ejecutada:** se extrajo del archivo la función real `programarGuardado`, se evaluó con VM y temporizador/API simulados. Se programaron `{objetivos:[...]}` y después `{observaciones:'nota'}`. Al disparar el temporizador, el único body enviado fue **`{"observaciones":"nota"}`**. No es una prueba de navegador.

**Corrección propuesta:** mantener un acumulador de cambios por sección, fusionarlo al programar y vaciarlo solo tras confirmación; conservarlo para reintento si falla.

### F02 — Alta — Marcar lista cancela el último guardado y puede oficializar valores antiguos

**Ubicación:** `frontend/src/pages/FormularioEvaluacion.jsx:56`, `:57`, `:60`, `:302`.

El botón cancela el temporizador y llama a marcar-lista sin enviar ni esperar los cambios pendientes. No se deshabilita durante edición/guardado. Si la evaluación ya era completa, se oficializan valores anteriores; si el último cambio completaba un campo, el backend reporta un faltante que el usuario cree resuelto.

**Reproducción inferida:** evaluación completa y persistida; cambiar una competencia o el resultado y pulsar lista antes de 1,2 segundos. El PATCH se cancela, POST valida el contenido viejo y cargar lo vuelve a mostrar.

**Corrección propuesta:** ejecutar y esperar un flush del autosave antes de marcar lista; manejar fallos y bloquear doble envío. El cierre debe depender de la revisión de datos efectivamente guardados.

### F03 — Alta — Respuestas de autosave en vuelo pisan ediciones locales más recientes

**Ubicación:** `frontend/src/pages/FormularioEvaluacion.jsx:39`, `:42`; `backend/src/services/evaluaciones.service.js:223`.

La respuesta se fusiona sin revisión o número de secuencia y siempre incluye objetivos leídos del servidor. Una respuesta anterior puede sustituir objetivos editados mientras esperaba la red, incluso cuando el PATCH original era solo de observaciones. La etiqueta sincronizado tampoco considera si queda otro cambio pendiente.

**Reproducción inferida:** demorar respuesta A, editar objetivo B mientras A está en vuelo y permitir que A responda; `setEv({...prev,...r})` reemplaza `objetivos` con la versión de A. Dos PATCH de reemplazo completos también pueden aplicarse en orden distinto al pretendido si llegan fuera de orden.

**Corrección propuesta:** serializar guardados, asignar revisiones y fusionar respuestas solo si corresponden a la versión local vigente. En backend, considerar control optimista para rechazar reemplazos obsoletos entre pestañas o usuarios.

### F04 — Media — No se limpia el autosave ni se protege la carga al cambiar de evaluación

**Ubicación:** `frontend/src/pages/FormularioEvaluacion.jsx:25`, `:29`, `:35`.

El efecto de carga carece de cleanup y de protección contra respuestas obsoletas. Un temporizador conserva el id anterior, puede escribir después de salir y actualizar el estado de la siguiente evaluación si React reutiliza el componente. Una carga lenta de A también puede sobrescribir B.

**Reproducción inferida:** editar A y navegar a B antes de 1,2 segundos sin desmontar la ruta base; demorar GET A respecto de GET B. No se ejecutó con router/navegador.

**Corrección propuesta:** identificar cargas/guardados por id y revisión, cancelar o finalizar explícitamente pendientes al navegar y descartar respuestas de recursos anteriores. Resolver la política de salida con cambios pendientes para no perderlos silenciosamente.

### F05 — Media — Reportes históricos se seleccionan con la frecuencia vigente

**Ubicación:** `frontend/src/pages/Reportes.jsx:68`, `:94`, `:119`, `:136`, `:205`.

El selector anual de números usa la frecuencia actual, aunque el reporte pueda pertenecer a un año con otra cadencia. Tras pasar de mensual a trimestral, ya no ofrece meses 5–12 para consolidado. Tras el cambio inverso, presenta números imposibles o renombra Q2 como M02. El backend del consolidado sí resuelve su snapshot, pero el nombre de archivo generado por la interfaz y algunas etiquetas no.

**Reproducción inferida:** datos mensuales de 2025 y configuración trimestral actual; seleccionar 2025 en Reportes. No se ofrece M07. Los botones alternativos de PDF por evaluación atenúan el caso individual, pero no solucionan el consolidado.

**Corrección propuesta:** seleccionar períodos reales obtenidos de `/periodos`, usando id, año, número y frecuencia snapshot, con la misma etiqueta en pantalla y descarga.

### F06 — Media — Listas truncadas se presentan como completas y alteran métricas/búsquedas

**Ubicación:** `frontend/src/pages/Inicio.jsx:17`, `:27`; `frontend/src/pages/Reportes.jsx:45`; `frontend/src/pages/Colaboradores.jsx:171`; `frontend/src/pages/Usuarios.jsx:27`; `frontend/src/pages/Auditoria.jsx:23`.

Se piden los primeros 300 colaboradores/cuentas o 500 eventos y se filtran localmente sin paginación ni indicador de truncamiento. Al superar esos tamaños, Inicio cuenta como máximo 300, Reportes no encuentra a personas posteriores y los filtros de gestión omiten resultados. Auditoría puede ocultar eventos al navegar por su lista inicial.

**Reproducción inferida:** base con 301 colaboradores activos ordenados por nombre; el último no aparece en la búsqueda local de PDF y el total de Inicio es 300. No se añadieron colaboradores de prueba.

**Corrección propuesta:** paginar con total explícito y búsqueda/filtros en servidor; usar agregaciones dedicadas para KPI. No calcular el tamaño total de la organización a partir de una página.

## 5. Analítica y ciclo del modelo

### A01 — Alta — Un entrenamiento rechazado sustituye el artefacto del modelo activo

**Ubicación:** `analytics/app/modelo.py:76`, `:86`, `:109`; `frontend/src/pages/Dashboard.jsx:58`.

El archivo único se sobrescribe **antes** de comprobar accuracy. Si el nuevo entrenamiento no es apto, la versión antigua sigue activa en DB, pero clasificar carga el archivo nuevo y guarda resultados atribuidos al id antiguo. Dashboard clasifica inmediatamente sin comprobar `apto_para_produccion`.

**Reproducción ejecutada con mocks:** dataset de 100 registros, predicciones cruzadas deliberadamente incorrectas y escritura interceptada: **`apto_para_produccion=False`, `joblib.dump` invocado=True, desactivación de la versión anterior=False**. No se escribió ningún modelo real.

**Corrección propuesta:** artefactos inmutables por versión; registrar ubicación/huella y cargar exactamente la versión activa. Publicar el artefacto y activar solo después de validar calidad; el frontend debe respetar el resultado de aptitud.

### A02 — Alta — Activación de versiones no atómica y clasificaciones parcialmente persistidas

**Ubicación:** `analytics/app/modelo.py:89`, `:91`, `:138`; `analytics/app/db.py:29`.

Cada `db.ejecutar` abre/ confirma su propia transacción. Desactivar anterior e insertar nueva son operaciones separadas. Si falla el INSERT, queda sin activo; dos entrenamientos concurrentes pueden competir con el índice único después de haber reemplazado el mismo archivo. Clasificar confirma una fila por colaborador: un fallo intermedio deja solo parte de la cohorte actualizada sin identificar el lote incompleto.

**Reproducción inferida:** inyectar fallo en INSERT de modelo tras UPDATE, o en el tercer upsert de clasificación. No se indujeron fallos reales ni concurrencia sobre el entorno compartido.

**Corrección propuesta:** una transacción para el cambio de versión, bloqueo de entrenamiento y artefacto por id; clasificación con lote y publicación atómica, o estado de ejecución explícito que impida presentar lotes incompletos como una foto coherente.

### A03 — Media — Histórico insuficiente produce error de clasificación en vez de resultado vacío

**Ubicación:** `analytics/app/modelo.py:112`, `:113`; `analytics/app/features.py:94`; `analytics/app/main.py:44`.

Features devuelve correctamente un DataFrame vacío cuando nadie alcanza el mínimo, pero el llamador ejecuta `predict` sin comprobarlo. Esto puede ocurrir con un solo período o tras subir la exigencia por un cambio de frecuencia.

**Reproducción ejecutada:** serie de un punto → `{}` en features. RandomForest real sobre entrada de cero filas → **ValueError: Found array with 0 sample(s)**. El flujo completo con modelo activo se infiere de la llamada incondicional; el endpoint lo convierte en 409 con el texto de scikit-learn.

**Corrección propuesta:** devolver cero clasificados y motivo de insuficiencia sin llamar al modelo; definir cómo retirar/marcar clasificaciones antiguas que ya no sean aplicables. No confundir «sin datos suficientes» con ausencia del servicio o fallo del modelo.

### A04 — Media — Tendencias devuelve todas las clasificaciones históricas como si fueran personas distintas

**Ubicación:** `analytics/app/main.py:51`, `:58`; `frontend/src/pages/Dashboard.jsx:63`, `:94`; `db/schema.sql:756`.

La unicidad permite una clasificación por persona **y hasta_periodo**. La consulta de listado no selecciona la más reciente. Después de clasificar un período nuevo, quedan varias filas por cédula; los KPI cuentan varias veces, hay keys React repetidas y pulsar una fila histórica abre otro detalle, porque detalle elige por generado_en.

**Reproducción inferida:** dos filas de una cédula, hasta_periodo 2026-Q2 y Q3. GET tendencias devuelve ambas; Dashboard las cuenta como dos personas. No se escribieron clasificaciones.

**Corrección propuesta:** listado de última clasificación por persona con criterio cronológico explícito y estable; histórico en endpoint separado. Usar identificadores de clasificación al abrir detalle si se desea explorar el pasado.

### A05 — Media — Corregir una etiqueta no actualiza su atención ni la razón mostrada

**Ubicación:** `analytics/app/main.py:53`, `:118`; `analytics/app/modelo.py:129`; `frontend/src/pages/Dashboard.jsx:42`.

La lista usa `COALESCE(etiqueta_corregida, etiqueta_modelo)`, pero atención y razón siguen calculadas con la etiqueta del modelo. Corregir declive a estable puede seguir mostrando «tendencia declive» y monitoreo; corregir estable a declive puede mantener sin_alerta aunque los descensos ameriten otra atención. Reclasificar vuelve a derivar atención de la predicción, no de la corrección conservada.

**Reproducción inferida:** corregir una clasificación sin outlier, con etiqueta_modelo declive, atención monitoreo y razón «tendencia declive», a estable. Solo se actualizan tres columnas HITL, de modo que el resto no cambia.

**Corrección propuesta:** definir si atención describe modelo o criterio humano y mostrarlo explícitamente. Si debe reflejar etiqueta vigente, recalcular atención/razón/procedencia usando esa etiqueta y las features actuales en corrección y reclasificación.

### A06 — Media — Una corrección humana antigua etiqueta una serie diferente en futuros entrenamientos

**Ubicación:** `analytics/app/db.py:116`; `analytics/app/modelo.py:49`, `:51`.

Las correcciones se recuperan solo por cédula, descartando hasta_periodo y las features originales. Una corrección de declive a estable basada en 2025 se aplica al vector de la serie completa de 2026, aunque ahora exista un declive real. La traza de etiqueta humana no coincide con el ejemplo que la originó.

**Reproducción inferida:** corregir a estable en Q2, añadir dos períodos decrecientes y entrenar. `y.loc[cedula]` toma estable sin comprobar el período corregido. No se entrenó con datos reales.

**Corrección propuesta:** tratar cada corrección como etiqueta del vector/horizonte que el humano vio; reconstruir ese ejemplo de entrenamiento o invalidar su aplicación automática a horizontes distintos. Registrar versión de features y alcance de la corrección.

### A07 — Media — `k` negativo cambia la semántica del PDI y no tiene límite

**Ubicación:** `analytics/app/main.py:95`; `analytics/app/recomendador.py:47`; `backend/src/controllers/analitica.controller.js:47`.

El tipado int permite negativos y cero; el slice Python interpreta −1 como «todos menos el último». Un número enorme devuelve todo el catálogo en lugar de respetar un máximo de recomendaciones.

**Reproducción ejecutada:** catálogo sintético de cuatro intervenciones con cobertura; `k=-1` → **3**, `k=0` → **0**, `k=999` → **4**. Todas las lecturas fueron sustituidas por DataFrames en memoria.

**Corrección propuesta:** `Query(ge=1, le=<máximo de negocio>)` y la misma validación en el servicio puro. Validar/serializar query params en el proxy, en vez de interpolarlos directamente.

## 6. Mensajes de error y exposición técnica

### E01 — Baja — Una fuente ausente expone la ruta interna del servidor

**Ubicación:** `backend/src/services/sincronizacion.service.js:58`; `backend/src/middleware/error.js:37`.

El AppError 503 contiene `${ruta}`. El manejador devuelve íntegro el mensaje, incluyendo posibles rutas absolutas del host/contenedor. El filtrado de errores inesperados no protege mensajes AppError elaborados con datos internos.

**Reproducción inferida:** configurar fuente hacia archivo inexistente y sincronizar como admin. Respuesta incluye «Fuente corporativa no disponible en /ruta/interna/...». No se cambió la configuración real.

**Corrección propuesta:** devolver mensaje funcional e id de petición; registrar el diagnóstico de forma controlada fuera de la respuesta. Validar además que el documento de fuente sea lista de objetos antes de mapearlo y aplicar bajas implícitas.

### E02 — Baja — Se reenvían errores de scikit-learn y detalles de validación de FastAPI sin normalizar

**Ubicación:** `analytics/app/main.py:36`, `:44`, `:103`; `backend/src/controllers/analitica.controller.js:32`; `frontend/src/api.js:87`.

Los ValueError se transforman directamente en `str(e)` y el proxy los usa como `error`. Además, `data.detail` puede ser lista de objetos de validación FastAPI, mientras el cliente espera texto. Esto produce mensajes con forma interna o poco legibles; ciertas validaciones FastAPI incluyen el valor rechazado. No se observó filtración de credenciales.

**Reproducción mixta:** se ejecutó el ValueError de predicción vacía de A03, cuyo texto contiene la forma del array y el nombre de la clase. Flujo inferido: pedir PDI con `k=abc` o enviar corrección incompleta; FastAPI devuelve 422 estructurado y el proxy lo trata como mensaje.

**Corrección propuesta:** taxonomía de errores funcionales con código y mensaje estable, normalización de arrays de validación, y detalle por campo sanitizado. Mantener diagnósticos de librerías fuera de respuestas de negocio.

## Controles comprobados y decisiones que no se reportan como defectos

- **Series constantes y cohortes pequeñas:** se ejecutaron `[3,3]`, `[3,3,3]` y `[1,2,3]` con una sola persona en la cohorte. Features produjo valores finitos; constantes con pendiente/tau/varianza 0, p=1 y z=0. Aunque la desviación muestral unipersonal es NaN, el denominador alternativo evita propagarlo en esos casos. No se atribuye aquí un fallo inexistente de división por cero.
- **Un solo período:** su exclusión en features es correcta; el defecto está en el llamador que intenta predecir sobre cero filas (A03). `min_periodos=1` permitiría un acceso `serie[-2]` inválido, pero ningún llamador de producción revisado pasa ese valor: no se eleva a hallazgo explotable.
- **Frecuencias mixtas entre años:** `orden_cronologico` usa la frecuencia snapshot por fila y features usa posiciones ordenadas. No se confunde esa decisión estadística explícita con un bug de calendario. Sí debe evaluarse metodológicamente si mezclar intervalos muy distintos es adecuado: no se ejecutó una validación de calidad temporal del modelo.
- **Metas directas/indirectas válidas:** las comparaciones espejadas y límites de la escala están implementados; el problema encontrado es la entrada sin orden/finitud, no la inversión básica del sentido.
- **Competencias de 1 a 5:** el esquema y la interfaz usan esa escala para ítems; objetivos pueden puntuar 0. No se reporta como defecto que un ítem de competencia rechace cero. La base sí redondea a una decimal antes del CHECK: SELECT de 0,96 → 1,0 y 5,04 → 5,0; esto refuerza la necesidad de validar entradas antes de la coerción SQL (B03).
- **Puntaje parcial:** el motor puede mostrar un final con datos parciales como avance; la documentación y la interfaz lo identifican así. No se exige completitud en autosave; sí al marcar lista.
- **Fechas de período:** el camino de creación real deriva inicio/fin, valida año 2000–2100 y número según frecuencia. Existe CHECK fin ≥ inicio y el cálculo UTC de fechas sin hora evita el desplazamiento típico de zona. La ventana de activación usa hoy empresarial. **Activar un período futuro es una decisión explícita** de `ventanaActivacion`, por lo que no se presenta como violación por sí sola.
- **Estados protegidos:** evaluación lista no admite edición ordinaria y reabrir exige motivo y permiso. Unicidad de período activo y evaluación por persona/período existen en DB. El defecto B01 se refiere a pendientes de períodos cerrados, no a eliminar la reapertura autorizada de resultados sellados.
- **Histórico analítico:** las consultas interpretan `estado='lista'` como dato cerrado, incluso si el período sigue activo; es la semántica implementada/documentada. Si se requiere exclusivamente resultado oficial con sello de cierre, se debe acordar ese cambio de dominio antes de tratarlo como bug.
- **Escalas referenciales:** porcentajes de pago 105%/110% son deliberados y no entran al motor; no se confunden con ponderaciones inválidas.
- **Carga CSV:** ya hay límites de archivo/filas, normalización, validación de calendario, largos de columnas, plan previo y confirmación con huella. La auditoría no los sustituye por la afirmación genérica de que «todo depende del frontend»; D01 es un hueco específico del núcleo compartido con sincronización.
- **Errores inesperados:** el backend devuelve mensaje genérico y el log de producción limita códigos. E01 y E02 identifican excepciones concretas de mensajes elaborados o reenviados; no se afirma que se expongan todos los errores SQL.

## Prioridad y validación posterior propuesta

1. Proteger resultados: M01–M07, B01 y B04. Agregar validación previa común y restricciones SQL; comprobar que muestras inválidas no llegan a estado lista y que pesos válidos nunca generan más de 5.
2. Evitar pérdida de trabajo: F01–F04. Verificar con reloj controlado y red demorada la mezcla de secciones, cierre inmediato, respuestas fuera de orden y navegación entre ids; confirmar persistencia recargando la evaluación.
3. Asegurar modelo y configuración: A01–A02, B05–B07 y D02. Inyectar fallos entre pasos y ejecutar concurrencia en una base desechable, conservando una única versión/artefacto coherente y auditoría atómica.
4. Completar validación de entrada, consultas e interfaz: restantes hallazgos, con pruebas de contratos 4xx, paginación, días en zona empresarial y horizonte histórico de las correcciones humanas.

Los tests actuales aprobados prueban sus casos cubiertos; no contradicen estas reproducciones adicionales. Esta revisión no certifica ausencia de otros defectos. Las carreras, persistencia de entradas inválidas y flujos de navegador marcados como inferidos requieren verificación integral en una pila desechable antes de dar por validada una corrección.
