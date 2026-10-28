# Verificación independiente PostgreSQL — catálogo de competencias

Commit: **`4c0f704d935e88638800e46d99c2f130ffb40565`** (`4c0f704`).
Fecha: 2026-10-28.
Esquema anterior: `git show 6cff1bb:db/schema.sql`.

## Alcance y entorno

Verificación limitada a los cuatro puntos solicitados; no es una revisión completa del commit. Se creó el worktree temporal mediante `git worktree add ../revision-4c0f704 4c0f704`. Las lecturas de código y las reproducciones se hicieron allí, con HEAD separado y sin cambios de archivos. No se utilizó el código de la copia principal para ejecutar la aplicación.

Motor ejecutado: **PostgreSQL 16.15**, imagen `postgres:16-alpine`, contenedor desechable `revision-competencias-4c0f704`, puerto local `4199`. Se crearon cinco bases aisladas con datos exclusivamente sintéticos. El esquema y las migraciones se ejecutaron como `postgres`; las restricciones y la activación del servicio se probaron como **`app_rw`**, comprobado mediante `SELECT current_user`.

Los scripts independientes se ejecutaron con Node por entrada estándar, usando `pg` y `assert/strict`. Se reutilizaron las dependencias instaladas de la copia principal mediante `NODE_PATH`; el servicio importado y sus repositorios procedían del worktree. No se simuló la base, la transacción ni la generación del detalle. No se ejecutó la suite E2E del repositorio ni se sustituyen aquí estas reproducciones por sus resultados históricos.

## Veredictos

| Punto | Veredicto | Evidencia ejecutada |
|---|---|---|
| 1. Blancos y duplicados | **Conforme** | 57 rechazos correctos como `app_rw` en esquema nuevo y otros 57 en esquema migrado; se comprobaron SQLSTATE y nombre de la restricción. |
| 2. Migración desde esquema anterior | **Conforme** | Actualización real desde `6cff1bb`, definiciones iguales al esquema nuevo, reaplicación con volcado idéntico y tres fallos por datos inválidos sin cambios persistidos. |
| 3. Activar período nuevo | **Conforme** | Dos evaluaciones nuevas; cada una recibió exactamente las dos competencias y sus cinco ítems, comparados por nombre, orden y descripción. |
| 4. Reactivar después de ampliar catálogo | **Conforme** | Cero evaluaciones generadas; todas las columnas de evaluaciones y detalle quedaron iguales, incluido un puntaje previamente guardado. |

**Hallazgos:** ninguno en los escenarios ejecutados. No corresponde asignar severidad ni proponer una corrección de código para estos cuatro puntos.

## 1. CHECK e índice único

Referencias del commit: `db/schema.sql:231` (función de recorte), `db/schema.sql:243` (CHECK de nombre), `db/schema.sql:247` (índice único) y `db/schema.sql:255` (CHECK de ítem).

Se preparó el formato `REV`, competencias `Alfa` y `Beta`, e ítems válidos. Cada intento fallido usó un orden libre, de modo que no pudiera confundirse un rechazo por orden con el índice del nombre. Se ejecutaron en conexiones como `app_rw`:

```sql
INSERT INTO catalogo_competencias(formato_id, orden, competencia)
VALUES (1, 900, $1);
INSERT INTO catalogo_competencia_items(competencia_id, orden, descripcion)
VALUES (1, 900, $1);
```

Se probaron **26 valores de blancos**: espacio, tabulación, CRLF, tabulación vertical, salto de página, CR, NBSP (`U+00A0`), `U+1680`, cada carácter entre `U+2000` y `U+200A`, `U+2028`, `U+2029`, `U+202F`, `U+205F`, `U+3000`, `U+FEFF` y la mezcla `espacio + TAB + NBSP + LF`.

**Resultado ejecutado:** los 52 intentos por base fueron rechazados con `23514`; los nombres señalaron `catalogo_competencias_nombre_no_vacio` y los ítems `catalogo_competencia_items_no_vacio`.

Contra `Alfa` existente se intentaron además `ALFA`, ` alfa `, `TAB + ALFA + TAB`, `NBSP + alfa + NBSP` y `espacio + TAB + AlFa + NBSP`, con orden `901`. **Los cinco fueron rechazados con `23505`, índice `ux_catalogo_competencias_nombre`.** Se repitió la matriz completa en `competencias_nueva` y `competencias_migrada`: **114 rechazos verificados** en total.

Alcance de la unicidad comprobada: nombre de competencia dentro del mismo formato, ignorando mayúsculas y blancos de los extremos. No se afirma que el índice elimine blancos interiores ni que prohíba descripciones de ítems iguales; esa no es su definición.

## 2. Migración real, idempotencia y fallo atómico

Referencias: `db/migraciones/2026-10-29-catalogo-competencias.sql:28` (BEGIN), `:30` (función), `:65` (diagnóstico y excepción), `:70` (recreación de restricciones), `:77` (índice) y `:80` (COMMIT).

### Base válida anterior

En `competencias_migrada` se ejecutó **el esquema completo obtenido de `6cff1bb`**, no una imitación basada en quitar restricciones al esquema actual. Se insertaron dos competencias y cinco ítems válidos y se aplicó la migración del commit revisado.

Comprobaciones ejecutadas:

- Las filas de competencias conservaron todos sus valores.
- `pg_get_constraintdef`, `pg_indexes.indexdef` y `pg_get_functiondef` devolvieron las mismas definiciones para los dos CHECK, el índice y `recortar_blancos(text)` que en la base creada directamente desde el `schema.sql` de `4c0f704`.
- Se tomó un volcado completo después de la primera aplicación y otro después de la segunda: **idénticos**. Se usó `pg_dump --no-owner --no-privileges`, normalizando únicamente las líneas `\restrict` y `\unrestrict`, cuyos identificadores aleatorios no representan cambios de base.
- En esta base migrada se ejecutaron también los 57 rechazos del punto 1.

La igualdad de definiciones anterior se limita a los objetos de esta migración, no supone que todos los demás cambios entre ambos commits estén contenidos en ella.

### Datos inválidos: tres bases anteriores independientes

Cada base se creó de nuevo desde `6cff1bb`, con un formato y una competencia válidos. Se insertó por parámetros uno de estos defectos, se tomó el volcado completo, se ejecutó la migración y, después de su excepción, se hizo `ROLLBACK` en la misma conexión antes de comparar otro volcado:

| Base | Defecto insertado | Resultado ejecutado |
|---|---|---|
| `competencias_badnombre` | Nombre `TAB + NBSP` | `P0001`; identifica formato `REV`, orden `90`, «sin nombre»; volcado idéntico. |
| `competencias_baditem` | Descripción `TAB + NBSP` | `P0001`; identifica `Alfa`, ítem `90`, «vacío»; volcado idéntico. |
| `competencias_baddup` | Nombre `TAB + ALFA + NBSP`, existiendo `Alfa` | `P0001`; identifica competencia repetida, dos apariciones y órdenes `1, 90`; volcado idéntico. |

Los tres mensajes indicaron que no se había cambiado nada. La comparación del volcado verificó que no persistieron cambios de datos, secuencias ni DDL, incluida la función que se crea antes del diagnóstico. El `ROLLBACK` es necesario para salir de la transacción abortada cuando el ejecutor conserva abierta la conexión; no se interpretó una transacción abortada como un COMMIT exitoso.

## 3. Activación: detalle completo

Referencias: `backend/src/services/periodos.service.js:109`, `:134`, `:138`, `:189` y `:197`.

En `competencias_nueva` se configuró un período anual de 2026 inicialmente en `configuracion`, formato `REV` con competencias al 100 %, evaluador `EV` y dos colaboradores elegibles `A` y `B`. El catálogo contenía:

```text
Alfa: (1, A1), (2, A2)
Beta: (1, B1), (2, B2), (3, B3)
```

Se invocó directamente el **servicio real** `periodos.service.activar(1, 'revision@example.test')` conectado como `app_rw`.

**Resultado ejecutado:** `generadas=2`; evaluaciones de A y B con `usa_competencias=true`. Para cada evaluación se comparó mediante `assert.deepEqual` la consulta de `(competencia, orden_item, descripcion)` con la consulta del catálogo, ordenadas por competencia y orden. Las dos comparaciones dieron igualdad exacta: **cinco ítems por evaluación, diez filas en total**, sin pérdida ni duplicación.

Por lectura, el `RETURNING id` alimenta el arreglo `nuevas`; la inserción del detalle se limita a esos identificadores y a `usa_competencias`. Esta explicación de código concuerda con la ejecución anterior; no reemplaza la comparación de filas.

## 4. Reactivación: evaluaciones en curso intactas

En el mismo período ya activo se guardó `puntaje=4` en una fila de detalle y se tomó una instantánea de **todas las columnas** de `evaluaciones` y `detalle_competencias`, ordenadas por ID. Después se añadió `Gamma` al catálogo con dos ítems `G1` y `G2`; se usó el ID real devuelto por `INSERT ... RETURNING id`.

Se repitió `periodos.service.activar(1, 'revision@example.test')` como `app_rw`.

**Resultado ejecutado:** `generadas=0`; ambas instantáneas posteriores fueron exactamente iguales a las anteriores. El catálogo pasó de cinco a siete ítems, pero el detalle conservó **diez filas**, sin `Gamma`, y el puntaje guardado permaneció en `4`. También quedaron iguales todas las columnas de las dos evaluaciones.

La reactivación registra su propia auditoría; la igualdad comprobada corresponde a evaluaciones y detalle, no a toda la base.

## Incidencias del arnés y limpieza

Durante la preparación hubo dos errores del script independiente, corregidos antes de los resultados finales: la tubería de PowerShell convirtió un NBSP literal, por lo que se repitieron los casos enviando `\u00a0` desde JavaScript como parámetro y comprobando sus puntos de código; después, un ID supuesto falló porque los INSERT rechazados habían avanzado la secuencia. Se repitió la incorporación de Gamma usando `RETURNING id` (ID real `35`). Ninguno de estos errores se atribuye al producto; no se contabilizaron como reproducciones satisfactorias.

El contenedor con `--rm` se detuvo y se eliminó con sus bases. El worktree estaba limpio al terminar y se retiró con **`git worktree remove ../revision-4c0f704`**. `git worktree list` confirmó que solo permanecía la copia principal. No se enviaron correos reales, no se modificó código y no se hizo commit. El único archivo añadido al repositorio por esta verificación es este informe.
