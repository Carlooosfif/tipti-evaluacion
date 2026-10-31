# Segunda revisión independiente: objetivos-simples

Fecha: 2026-10-31.

HEAD completo: `f6d9bda80babad6e7fa6d1621ca058e647a13fdf`.

Alcance: cambios sin commitear contra ese HEAD, incluidos los archivos nuevos. Segunda pasada limitada a las correcciones OS-01, OS-02, OS-03 y OS-04 del informe anterior y sus dependencias. La lectura del resto de archivos tocados aporta contexto, no constituye una nueva auditoría integral de la tarea original.

## Foco que se pidió revisar

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> Segunda pasada: verificar SOLO las correcciones de OS-01, OS-02, OS-03 y OS-04 de docs/revisiones/2026-10-31-objetivos-simples.md.
> - OS-01 y OS-02: evaluacionValidacion (backend y espejo frontend): que en la ENTRADA automatica el minimo y el supera del cliente se ignoren sin validarse, y que las filas ALMACENADAS conserven y validen sus umbrales; recorrido guardarParcial -> recalcularYPersistir -> marcarLista con objetivos automaticos, y una edicion solo de observaciones; interaccion con el payload del frontend (programarGuardado llama objetivo(o, true))
> - OS-03: precargarObjetivos con meta NULL en automatico
> - OS-04: columna evaluaciones.objetivos_precargados (schema y migracion idempotente), marca en la precarga, lectura en evaluaciones.repo y aviso en FormularioEvaluacion.jsx
> - tests nuevos de esas correcciones en tests/objetivosSimples.test.js y tests/formularioObjetivos.test.js: si comprueban lo que dicen

## Resultado

**0 hallazgos: 0 críticos, 0 altos, 0 medios y 0 bajos.** No se reprodujeron los defectos OS-01 a OS-04 con el código actual; las correcciones quedan respaldadas por lectura y ejecución local, con las limitaciones de PostgreSQL y navegador descritas abajo.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| — | — | Sin hallazgos en esta segunda pasada | Ejecuciones locales y revisión estática detalladas a continuación |

No hay apartados de defectos porque no se identificaron hallazgos nuevos ni pendientes reproducidos dentro del foco.

## Lo comprobado sin hallazgos

### OS-01: conservación de umbrales almacenados y recálculo

**Ubicación:** `backend/src/utils/evaluacionValidacion.util.js:52` y `frontend/src/evaluacionValidacion.js:52`; consumidores `backend/src/services/evaluaciones.service.js` y `frontend/src/pages/FormularioEvaluacion.jsx:72`.

**Lectura:** `ignorarUmbrales` exige modo automático **y** `!almacenado`. Con `almacenado=true`, mínimo y supera pasan por `numero`, se convierten desde NUMERIC textual y participan en la validación de orden. Tanto el recálculo como la comprobación de completitud de `marcarLista` invocan esa variante. No se recalculan los umbrales con la configuración vigente al editar solo observaciones.

**Ejecutado:** los dos tests del bloque OS-01 de `backend/tests/objetivosSimples.test.js:94` pasaron. El doble de base ahora conserva los INSERT, devuelve sus valores numéricos como texto en las lecturas posteriores y aplica los UPDATE de puntaje. El servicio, validador y motor son reales. Para meta/resultado 100 y snapshot 90/110 se comprueban mínimo 90, supera 110, puntaje 3, subtotal 3 y respuesta con umbrales numéricos; el UPDATE posterior lleva 3 y `marcarLista` devuelve `lista`. El segundo caso guarda inicialmente un objetivo automático y luego envía solo observaciones: los umbrales y el puntaje permanecen, y el subtotal devuelto es 3.

El doble no aplica todas las sentencias ni simula restricciones, bloqueo, commit o rollback de PostgreSQL; tampoco actualiza el estado del objeto EV al marcar lista. Esto limita lo acreditado al recorrido JavaScript y parámetros emitidos. El test de observaciones acredita la conservación del cálculo, no una lectura posterior de la observación persistida.

**Interacción con el formulario, ejecutada adicionalmente:** se extrajo por delimitadores el cuerpo real de `programarGuardado` y se evaluó junto al módulo real de validación frontend en `vm`, con temporizador y API en memoria. Entrada: objetivo automático con valores textuales `90.00 / 100.00 / 110.00`, peso y resultado `100.00`. Al ejecutar el callback pendiente, la salida observada fue `programarGuardado real: PATCH con 90/100/110 numericos, modo auto`. Se exigieron mínimo 90 y supera 110 con `assert.strictEqual`. La llamada `objetivo(o, true)` conserva y normaliza estos valores; no vuelve a borrarlos.

### OS-02: entrada automática ignora campos no autoritativos

**Ubicación:** `backend/src/utils/evaluacionValidacion.util.js:52` y espejo frontend en la misma línea.

**Lectura:** el operador condicional sustituye mínimo/supera por NULL antes de invocar su validación numérica en la entrada automática. Meta, resultado, peso, sentido y modo continúan validándose. En manual y en filas almacenadas se valida el contenido y el orden de los umbrales.

**Ejecutado:** pasan los siete casos del bloque OS-02: cinco valores ignorados (`basura`, `1e20`, `true`, `-5`, `NaN`), rechazo en manual y conservación/rechazo por orden de una fila almacenada.

**Comprobación independiente adicional:** JavaScript por stdin a `node`, sin archivos temporales, cargó el validador backend por `require` y el espejo frontend por `vm` retirando únicamente su exportación. Para ambos sentidos y los valores `['basura', 1e20, true, -5, NaN, {}, [], null]` en mínimo/supera, se exigió que ambos módulos devolvieran NULL. Se probaron además filas automáticas almacenadas con 90/100/110 en directa y 110/100/90 en indirecta: normalización frontend con `objetivo(row,true)`, serialización/deserialización JSON y entrada backend con `validarParcial`. Los números conservados por frontend fueron ignorados en backend. Se exigió también rechazo de texto inválido y de mínimo igual a meta en filas almacenadas de ambos módulos.

Salida observada, con todas las aserciones satisfechas:

```json
{"entradasIgnoradas":32,"recorridosFrontendJSONBackend":2,"rechazosAlmacenados":8}
```

NaN es aquí una entrada JavaScript, no un número transportable por JSON. Los casos de texto, booleano, objeto, lista y fuera de rango sí representan valores JSON posibles. La prueba independiente cubre explícitamente el espejo frontend; los tests nuevos del bloque OS-02 ejercitan directamente solo el backend.

### OS-03: precarga con meta NULL

**Ubicación:** `backend/src/services/periodos.service.js:91` y `backend/tests/objetivosSimples.test.js:225`.

**Lectura:** el condicional conserva NULL antes de `Number`; el cálculo de umbrales devuelve mínimo/supera NULL y no solicita modo manual. El campo seleccionado directamente de PostgreSQL existe aunque sea NULL; no se depende de que `undefined` represente una columna SQL vacía.

**Ejecutado:** el test OS-03 invoca `periodos.activar` real con consulta de precarga simulada y meta/mínimo/supera NULL. Verifica los cinco parámetros consecutivos del INSERT: `[null, null, null, '60.00', 'auto']`. El caso pasa. Acredita que el borrador automático sigue automático y sin umbrales; no ejecuta el SELECT LATERAL ni el INSERT sobre PostgreSQL.

### OS-04: marca persistida y aviso de precarga

**Ubicaciones:** `db/schema.sql:546`, `db/migraciones/2026-10-30-objetivos-simples.sql:30`, `backend/src/services/periodos.service.js:106`, `backend/src/repositories/evaluaciones.repo.js:76` y `frontend/src/pages/FormularioEvaluacion.jsx:237`.

**Inferido por lectura:** esquema y migración definen `objetivos_precargados BOOLEAN NOT NULL DEFAULT FALSE`. La migración incluye la columna en `ALTER TABLE public.evaluaciones ADD COLUMN IF NOT EXISTS`, dentro de BEGIN/COMMIT. Sobre una base donde la columna aún no exista, las filas anteriores reciben FALSE; al reaplicar el archivo con la columna ya creada no se reescribe esa columna ni se reinician marcas TRUE. No hay UPDATE de históricos en la migración. Esta idempotencia se deduce del DDL; no se aplicó dos veces sobre una base real.

La precarga añade al Set únicamente las evaluaciones para las que acaba de emitir un INSERT de objetivo; después marca exactamente esos IDs con TRUE usando el mismo client transaccional. Sin objetivos copiados no marca ninguna. Una reactivación sin IDs nuevos retorna antes de precargar. `porId` selecciona la marca; el controlador de detalle devuelve `...ev` después de comprobar acceso al recurso. En el formulario, el aviso literal «Precargado desde tu evaluación anterior: revisa metas y pesos.» está condicionado por la marca, edición habilitada y al menos un objetivo, dentro de la pestaña de objetivos. El PATCH no elimina la marca del estado frontend porque integra su respuesta sobre `prev`.

**Ejecutado con base simulada:** pasan los dos tests OS-04 del servicio. Con evaluaciones nuevas 101/102 y objetivos anteriores solo para 101, la marca lleva `[[101]]`; con filas de precarga vacías no hay UPDATE de la marca. También pasa el caso de reactivación sin evaluaciones nuevas.

**Test de pantalla:** el test de `backend/tests/formularioObjetivos.test.js:83` pasó, pero verifica cadenas y una expresión regular en el archivo fuente. No monta React ni comprueba la visibilidad en el DOM, ni prueba realmente los casos positivos/negativos de render. El cableado completo del indicador y su condición se revisaron leyendo código; no se presenta este test como evidencia de navegador.

### Arquitectura e integridad dentro del foco

No se identificó contradicción de estas cuatro correcciones con las decisiones bloqueadas de `CLAUDE.md`. Por lectura, se mantienen porcentajes snapshot para el guardado automático, validación completa de filas persistidas, control de autoría/estado y la misma transacción para precarga y marca. Los nuevos campos consultados no amplían el acceso a evaluaciones ajenas: el controlador conserva el control por capacidad/cédula. Esta valoración no sustituye pruebas de concurrencia ni auditoría completa de permisos.

## Validación realizada y límites

### Inventario y lectura

Se ejecutaron `git status --short`, `git rev-parse HEAD`, `git diff HEAD --stat` y `git diff HEAD`. Antes de crear este informe había **11 archivos modificados y 8 nuevos**. Se leyeron completos, en bloques cuando fue necesario evitar truncado:

```text
backend/src/controllers/empresa.controller.js
backend/src/repositories/evaluaciones.repo.js
backend/src/services/empresa.service.js
backend/src/services/evaluaciones.service.js
backend/src/services/periodos.service.js
backend/src/utils/evaluacionValidacion.util.js
backend/tests/dominios.test.js
db/migraciones/README.md
db/schema.sql
frontend/src/evaluacionValidacion.js
frontend/src/pages/FormularioEvaluacion.jsx
backend/src/utils/umbrales.util.js                          (nuevo)
backend/tests/formularioObjetivos.test.js                   (nuevo)
backend/tests/objetivosSimples.test.js                      (nuevo)
backend/tests/umbrales.util.test.js                         (nuevo)
db/migraciones/2026-10-30-objetivos-simples.sql               (nuevo)
docs/revisiones/2026-10-30-objetivos-simples-plan.md           (nuevo)
docs/revisiones/2026-10-31-objetivos-simples.md                (nuevo)
frontend/src/umbrales.js                                    (nuevo)
```

Se consultaron además `CLAUDE.md`, motor de cálculo, controlador de evaluaciones, repositorio de empresa y wrapper transaccional. Se cargó la guía `postman:api-engineer`; no se inicializaron artefactos ni se publicaron cambios en Postman. No se tomaron los resultados del informe anterior como ejecuciones de esta revisión.

### Ejecuciones

| Comando o comprobación | Resultado observado |
|---|---|
| `npm test -- --runInBand --coverage=false`, desde `backend/` | Código 0; **49/49 suites, 1535/1535 pruebas, 0 snapshots**, 35.993 s informados por Jest. Incluye los dos archivos de tests del foco. Se desactivó cobertura para evitar escribir sus artefactos en el repositorio. |
| `npm run build -- --outDir C:/Users/Carlos/AppData/Local/Temp/tipti-review-build`, desde `frontend/` | Código 1: esbuild no puede leer `../../..` por `Access is denied` y no resuelve `frontend/vite.config.js`. Falló al cargar configuración, sin producir el build. El destino externo evitaba modificar `frontend/dist`. No se acredita compilación correcta ni se atribuye este error ambiental a las correcciones. |
| JavaScript por stdin a `node`, validadores reales backend/frontend | 32 entradas automáticas ignoradas, 2 recorridos frontend → JSON → backend, 8 rechazos de filas almacenadas; todas las aserciones satisfechas. |
| JavaScript por stdin a `node`, extracción del `programarGuardado` real | El callback de autoguardado emitió PATCH con umbrales numéricos 90/100/110 y modo automático; aserciones satisfechas. Temporizador/API/estado simulados. |
| `Get-Command docker,psql -ErrorAction SilentlyContinue` | Docker encontrado; psql no aparece en PATH. El comando compuesto devolvió 1 por esa ausencia; el script Node precedente imprimió sus resultados sin errores. |
| `docker version --format '{{.Server.Version}}'` | Código 1: acceso denegado a configuración Docker y al pipe `docker_engine`. No se creó una pila. |
| `rg -n` sobre condiciones, marca y pruebas OS | Confirma las ubicaciones consignadas; la búsqueda no se usó como sustituto de la lectura completa. |

### Límites y conservación del repositorio

No se ejecutaron migraciones en PostgreSQL, ni se verificaron defaults/idempotencia con datos reales, restricciones SQL, rollback o bloqueos concurrentes. Para completar esa evidencia se requiere una base desechable con el esquema previo: aplicar la migración dos veces, comprobar FALSE en históricos y conservación de TRUE en la segunda aplicación, y activar/leer una evaluación precargada. El motor Docker no fue accesible. No se ejecutó `npm run test:rbac`, ni se tocó la base de desarrollo.

No hubo navegador, montaje React ni e2e HTTP del formulario. La extracción de funciones permite comprobar el código JavaScript real con colaboradores simulados, pero no prueba el ciclo de vida de React ni la interacción visual. Los tests de pantalla son estáticos; las pruebas nuevas del servicio son de lógica con base simulada. No se amplió esta segunda pasada a defectos fuera de OS-01 a OS-04.

Todos los scripts adicionales corrieron en memoria por stdin; no se crearon scripts, tablas ni bases temporales. El build falló antes de generar su destino temporal. Solo se escribió este informe; no se corrigió código, no se añadieron pruebas, no se cambiaron configuración o datos, ni se hicieron commits. El cambio de esquema revisado requiere aplicar la migración en bases existentes; esta revisión no la aplicó.
