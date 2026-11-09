# Verificación manual PostgreSQL: historial importado

Fecha: **2026-11-09**. Base: `main`, HEAD `9917d91b10c8e581c7607afeab73d12401c1f393`, con los cambios locales sin commit. Se leyeron el plan aprobado (incluida su sección 0), las revisiones `2026-11-08-csv-historial.md` y `2026-11-09-csv-historial.md`, y la entrada correspondiente de `docs/bitacora-tecnica.md`. **No se ejecutó la sonda `historial.pg.mjs` ni se repitió CH-01.**

## Entorno y método

- PostgreSQL **16.15**, imagen local `postgres:16-alpine`, contenedor propio `tipti-historial-manual-20261109`. Publicación exclusiva `127.0.0.1:58826`; puerto asignado mediante un listener de loopback con puerto 0 y liberado antes de arrancar Docker. Ninguno de los puertos excluidos se utilizó en el host.
- `--tmpfs /var/lib/postgresql/data:rw`, sin volúmenes ni bind mounts en el contenedor PostgreSQL. `docker inspect` confirmó `Tmpfs={"/var/lib/postgresql/data":"rw"}`, `PortBindings={"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"58826"}]}` y `Mounts=[]`.
- Base `historial_manual`: `git show HEAD:db/schema.sql`, seguida del perfil demo mediante `sembrar_demo` del `seed.py` de HEAD y `demo.json`. Se omitió el entrenamiento posterior: no es necesario para estos escenarios. Otra base, `historial_nuevo`, recibió el `db/schema.sql` del árbol de trabajo, para comparar catálogos.
- Propietario `postgres` solamente para preparar esquemas, cargar el fixture demo, aplicar migraciones e inspeccionar catálogos. Las operaciones de negocio SQL se ejecutaron desde **psql con `SET ROLE app_rw`**, verificando `current_user=app_rw`; las peticiones HTTP usaron el pool real conectado con las credenciales de `app_rw`.
- HTTP: aplicación Express real importada de `backend/src/index.js`, escuchando en otro puerto efímero de `127.0.0.1`, `NODE_ENV=test`, SMTP vacío, JWT firmado localmente para la cuenta administradora demo con su generación vigente. No se simularon repositorios, SQL, transacciones ni respuestas. No se leyó la configuración de conexión de los `.env` para conectarse a otras bases.
- Scripts y salidas auxiliares fuera del repositorio, en `%TEMP%/historial-pg-manual-20261109/`: `migration.cjs`, `results.json`, `manual.sql`, `psql.txt`, `http.cjs`, `http-results.json`, `activation.cjs`, `activation.json`, `s1.sql` y `s1.txt`.

## Escenarios y resultados observados

«Conforme» se refiere al esperado indicado en cada fila, no a una aprobación general de la funcionalidad.

| Escenario | Esperado | Observado | Veredicto |
|---|---|---|---|
| Migración sobre HEAD con demo, primera aplicación | Finaliza y conserva los datos existentes | Aplicación completa sin error. **19/19 tablas preexistentes** conservaron conteo y MD5 del contenido completo ordenado. Entre ellas: **11 colaboradores, 35 evaluaciones, 105 detalles de objetivos, 336 detalles de competencias, 5 períodos y 1 evento de bitácora**. Las dos tablas nuevas quedaron vacías. | Conforme: no cambió ningún dato preexistente medido. |
| Misma migración, segunda aplicación | Idempotencia | Segunda aplicación sin error; **21/21 tablas** con los mismos conteos y hashes que después de la primera; las **147 entradas de catálogo** comparadas también permanecieron iguales. | Conforme en este estado demo. |
| Esquema migrado frente a `schema.sql` nuevo: tablas tocadas y funciones | Mismas definiciones y privilegios de tablas | **147/147 entradas iguales, 0 diferencias**: columnas de `historial_lotes`, `historial_importado` y `evaluaciones`; constraints; índices; triggers no internos; las dos funciones completas; concesiones de tabla. | Conforme para estos objetos. |
| Equivalencia adicional de privilegios de las secuencias nuevas | Mismos permisos efectivos | `app_rw` tiene USAGE/SELECT y no UPDATE en ambas bases. Para `analytics_ro`, **las 2 secuencias** tienen USAGE/SELECT en la base nueva y ninguno de esos permisos en la migrada: **4 diferencias de permisos efectivos**. | **No hay equivalencia completa** de privilegios asociados. No impide SELECT de las tablas del historial. |
| SQL: cédula inexistente `NO_EXISTE`, 2019-Q2 | Rechazo por FK | **23503**, `historial_importado_cedula_fkey`; ninguna fila insertada. | Conforme. |
| SQL: cuenta de sistema `MADMIN0001`, 2019-Q2 | Rechazo por trigger | **23514**, «es una cuenta de sistema»; ninguna fila insertada. | Conforme. |
| SQL: `0912355732`, 2025-Q3, con evaluación real demo | Rechazo por trigger | **23514**, «ya tiene una evaluación en el sistema»; ninguna fila insertada. | Conforme. |
| SQL: repetir `0912355732`, 2019-Q1 | Rechazo por UNIQUE | Primera fila insertada; segunda rechazada con **23505**, `historial_importado_periodo_unico`. | Conforme. |
| SQL: puntaje final `5.01`, 2019-Q2 | Rechazo fuera de [0,5] | **23514**, `historial_importado_puntajes_check`; ninguna fila insertada. | Conforme para el valor ensayado. |
| SQL: trimestre no terminado, 2100-Q4 | Comprobar si también es imposible por SQL; el plan §5.2 reserva esta regla al backend | **INSERT 0 1**; SELECT dentro de la transacción devolvió **1** fila futura. Se revirtió. | **Permitido por SQL**, coherente con la excepción explícita del plan; no es una garantía estructural. |
| Backend: mismo trimestre 2100-Q4 | Rechazarlo en el plan de importación | Vista previa HTTP **200**, **0 válidas, 1 rechazada**, `aplicable=false`; motivo: termina el **31/12/2100**, solo se importan períodos terminados. | Conforme en vista previa; no se intentó confirmar este archivo. |
| SQL: frecuencia mensual, 12 períodos/año | CHECK solo trimestral/4 | **23514**, `historial_importado_trimestral_check`; ninguna fila insertada. | Conforme. |
| SQL: UPDATE del historial como `app_rw` | No se puede modificar | **42501**, permiso denegado antes de modificar la fila. | Conforme por privilegios. No se atribuye este rechazo al trigger de inmutabilidad. |
| SQL: DELETE directo de una fila, fuera del servicio de borrado | Comprobar si solo se admite borrar un lote auditado | **DELETE 1**; quedaron **1 lote, 0 filas y 0 eventos `eliminar_lote_historial`**. Se revirtió. | **El borrado auditado no está impuesto por la base**: `app_rw` puede borrar hijos directamente. |
| SQL: DELETE directo del lote con hijos | FK RESTRICT | **23503**, `historial_importado_lote_id_fkey`. | Conforme: protege padre con hijos; no impide borrar primero los hijos. |
| Activación HTTP de trimestre con historial de una persona | Excluirla e informarla sin abortar la generación | Fixture 2024-Q2: importación válida de **1** fila para `0912355732`; activación **200**, **7 evaluaciones generadas**, **0** para esa cédula, `con_historial_importado.total=1` con cédula/nombre/área correctos; `no_evaluables.total=0`, **2 notificaciones encoladas**. | Conforme: exclusión y aviso observados contra PostgreSQL. |
| Importar demo por HTTP | Lote completo válido | Vista previa **28 válidas, 0 rechazadas, 7 personas**; confirmación **200**, lote **2**, **28 filas**. | Conforme; preparación para el borrado. |
| Borrar lote 2 por HTTP y contrastar bitácora con las filas originales | Borrado completo, motivo, metadatos y todas las filas/puntajes preservados | **200**, `filas_eliminadas=28`; después **0 filas y 0 lotes**. Evento con actor administrador, motivo, archivo, SHA-256, autor/fecha de carga y **28/28 filas**. Coincidencia exacta en cédula, etiqueta de trimestre y los **3 puntajes**, incluidos los NULL. | Conforme en filas y valores contrastados. |
| Campo explícito de frecuencia en la bitácora de borrado | Plan §7.3 pide cédula, período, frecuencia y tres puntajes | **0/28 filas** del evento tienen clave `frecuencia`; sí tienen `periodo` en forma `2024-Q3`, etc. Tampoco hay frecuencia global en el detalle. | **Cumplimiento parcial del plan**: el trimestre queda identificado, pero falta el campo explícito solicitado. |
| Volver a importar el mismo archivo después del borrado | Sin duplicados residuales | Nueva vista previa **28 válidas, 0 rechazadas**; confirmación **200**, lote **3**, **28 filas**. | Conforme. |
| PUT de frecuencia no trimestral | 400 sin persistir cambios | **6/6 respuestas 400** para `anual`, `semestral`, `cuatrimestral`, `bimensual`, `mensual` e `inexistente`. Antes/después: contenido y conteo idénticos en **21/21 tablas** y `last_value` idéntico en **21/21 secuencias**. | Conforme: sin cambios persistentes observados, incluida bitácora. |
| S1: crear temporales como `app_rw` | Privilegio TEMP revocado | `CREATE TEMP TABLE colaboradores(...)` rechazado con **42501**. | Conforme: no puede preparar por sí mismo esta interposición. |
| S1: objetos temporales preexistentes y `search_path` hostil | Los dos triggers siguen leyendo objetos reales | Con **4 tablas**, **1 tipo** y **3 funciones señuelo** temporales, un INSERT válido pasó y **3 operaciones inválidas** fueron rechazadas por las reglas reales con **23514**. Ninguna función señuelo produjo su excepción de interposición. | Conforme en los casos reproducidos; detalle abajo. |

## Detalles para reproducir y límites de la evidencia

### Migración y comparación

Se aplicó dos veces el archivo completo `db/migraciones/2026-11-09-historial-importado.sql`, incluidos sus `BEGIN`/`COMMIT`, mediante una conexión de propietario a la base desechable. Antes y después se enumeraron todas las tablas de `public` y se calculó:

```sql
SELECT count(*)::int,
       md5(coalesce(string_agg(row_to_json(x)::text, E'\n'
                              ORDER BY row_to_json(x)::text), ''))
FROM public.<tabla> x;
```

Se compararon catálogos reales, no solamente el texto SQL: `information_schema.columns`, `pg_constraint` con `pg_get_constraintdef`, `pg_indexes`, `pg_trigger` con `pg_get_triggerdef`, `pg_proc` con `pg_get_functiondef` e `information_schema.role_table_grants`. La comparación de permisos de secuencias se hizo después, mediante `has_sequence_privilege` para USAGE, SELECT y UPDATE, con ambos roles y ambas secuencias. Por eso la igualdad de 147 entradas de tablas/funciones **no acredita equivalencia completa**: queda la diferencia adicional de las secuencias.

Ejemplos de hashes conservados: `colaboradores=7325248ebf22112241e7ca0c96b333db`, `evaluaciones=d8f5d2072973e5fae904b07a3d3e5c6d`, `detalle_objetivos=7b289fd2c7c65ba00460cc3a4b4b112b`, `detalle_competencias=f79d127069d9d97984f181edcc406beb` y `bitacora=6a53f1d0da2a2610df1c931a30d2ba93`.

El perfil demo se cargó sin modelo ni clasificaciones: **0 modelos y 0 clasificaciones**. No se verificó analítica ni el CH-02 pendiente. Las dos aplicaciones de la migración se hicieron antes de importar historial; no se ensayaron esquemas parcialmente aplicados o alterados manualmente.

### SQL directo y garantías de borrado

El patrón de psql fue `SET ROLE app_rw`, `BEGIN`, sentencia bajo prueba y `ROLLBACK`, con `VERBOSITY verbose` para obtener el SQLSTATE. Se creó un lote auxiliar y una fila válida 2019-Q1 para probar el duplicado y los borrados. Ambos se retiraron al finalizar esta tanda.

Ejemplos concretos:

```sql
INSERT INTO public.historial_importado
  (lote_id, cedula, anio, numero_periodo, puntaje_final)
VALUES (:lote, 'NO_EXISTE', 2019, 2, 3);

-- Aceptado por SQL; se revirtió después del SELECT de comprobación:
INSERT INTO public.historial_importado
  (lote_id, cedula, anio, numero_periodo, puntaje_final)
VALUES (:lote, '0912355732', 2100, 4, 3);

-- También aceptado por SQL, sin pasar por eliminarLote:
DELETE FROM public.historial_importado WHERE lote_id = :lote;
```

La bitácora completa en el camino HTTP no evita el DELETE directo sin bitácora. Son dos resultados diferentes y ambos se observaron. No se corrigieron privilegios ni triggers.

### Activación: fixture y reloj

Con el perfil demo original, el intento inicial de crear 2025-Q2 usando un reloj de negocio fijado a `2025-07-01` devolvió **409**: la ventana de 60 días terminaba el **31/05/2025**. Ese intento no acreditaba la exclusión.

Para alcanzar la rama solicitada sin desactivar restricciones, se ajustó **solo la configuración de la base desechable**, como `app_rw`, a `dias_activacion_periodo=366` (valor permitido por el CHECK). En el proceso de prueba se sustituyó temporalmente `zona.hoy()` por `2024-07-01`: 2024-Q2 ya había terminado y seguía dentro de la ventana configurada. No se cambió código en disco ni el reloj de PostgreSQL/Windows.

Se importó por HTTP una fila `0912355732;2024;2;3;;3`, se creó el período por HTTP y se activó por HTTP. La consulta independiente `count(*) FILTER (WHERE cedula='0912355732')` en sus evaluaciones dio **0**, frente a **7 evaluaciones totales**. La respuesta usó la clave real `con_historial_importado.colaboradores`, no `personas`. No se presupuso que la población elegible se limitara a los siete empleados sin rol.

### Borrado HTTP

Se leyó el lote antes del DELETE, ordenando por cédula/año/número; después se compararon las 28 entradas del evento con las filas anteriores. El SHA-256 del CSV fue `a4718f12dae5e9684774e1627ae889268dcee8314d483225fdbe7c051539aafa`. El motivo fue `Verificacion manual del lote completo`; actor y `cargado_por`, `admin@tipti-evaluacion.com`.

La comprobación acredita todas las filas y sus tres puntajes, no una copia literal de todas las columnas físicas: el evento no conserva `id` ni `importado_en` de cada resultado, y representa año/número mediante la etiqueta. La omisión explícita de `frecuencia` se distingue arriba porque el plan sí la enumera. El sistema solo trimestral permite interpretar la etiqueta Q, pero eso no añade la clave ausente al JSON.

### S1: interposición efectiva

Además del rechazo de TEMP como `app_rw`, se preparó una sesión adversaria dentro de una transacción: el propietario creó objetos temporales y dio SELECT a `app_rw`; después se ejecutó `SET LOCAL ROLE app_rw` y `SET LOCAL search_path=pg_temp,public,pg_catalog`. No se concedió TEMP a la aplicación ni se cambió ninguna función productiva.

Objetos señuelo:

- `pg_temp.colaboradores`: las 11 cédulas reales con rol NULL y `no_sujeto_evaluacion=false`, para intentar ocultar las cuentas de sistema.
- `pg_temp.evaluaciones` y `pg_temp.historial_importado`: vacías, para intentar ocultar resultados existentes.
- `pg_temp.config_periodo`: copia de los 6 períodos entonces existentes con `periodos_por_anio=12`, para intentar evitar las coincidencias trimestrales.
- Tipo `pg_temp.rol_acceso` y funciones `pg_temp.current_setting(text)`, `pg_temp.hashtext(text)` y `pg_temp.pg_advisory_xact_lock(integer,integer)`. Cada función lanzaba una excepción identificable `INTERPOSICION ...` si se ejecutaba.

Una consulta sin calificar confirmó que la sesión veía **11 colaboradores, 0 evaluaciones y 0 resultados importados** de las tablas temporales. Bajo ese entorno:

1. Insertar historial válido 2018-Q1 funcionó; se revirtió al savepoint.
2. Insertar historial de `MADMIN0001` devolvió **23514**, cuenta de sistema.
3. Insertar historial de `0912355732` en 2025-Q3 devolvió **23514**, evaluación real existente.
4. Cambiar la cédula de una evaluación de 2024-Q2 a `0912355732` devolvió **23514**, historial importado existente.

`pg_proc` confirmó para **2/2 funciones** `proconfig={"search_path=pg_catalog, public, pg_temp"}` y `prosecdef=false`. Todo el fixture temporal terminó con ROLLBACK. No se observó alteración de comportamiento por interposición; no es una prueba exhaustiva de cualquier objeto o sobrecarga posible.

## Cierre

El contenedor se eliminó con `docker rm -f tipti-historial-manual-20261109`; la consulta posterior `docker ps -a --filter name=tipti-historial-manual-20261109 --format '{{.Names}}'` devolvió **0 contenedores**. Los datos estaban en tmpfs. El servidor HTTP de prueba y los pools se cerraron.

No se modificó código, configuración del repositorio ni commits. El único archivo incorporado al árbol de trabajo por esta verificación es este informe. Quedan documentados tres límites observados: futuro permitido por SQL según el alcance aprobado; DELETE directo sin auditoría con los privilegios actuales; y diferencias respecto del plan/esquema nuevo en frecuencia explícita de la bitácora y permisos de las secuencias. No se repitió concurrencia CH-01 ni se evaluó CH-02.
