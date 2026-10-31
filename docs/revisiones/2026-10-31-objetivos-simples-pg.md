# Verificación manual PostgreSQL: objetivos simplificados

Fecha: **2026-10-31**. HEAD verificado: **`f6d9bda80babad6e7fa6d1621ca058e647a13fdf`**. Se ejecutó el código sin commit del árbol de trabajo, después de leer el plan `2026-10-30-objetivos-simples-plan.md` y las revisiones `2026-10-31-objetivos-simples.md` y `2026-10-31-objetivos-simples-2.md`.

**Resultado:** los siete grupos de escenarios pedidos se ejecutaron sobre PostgreSQL real. En los casos ensayados se conservaron históricos, defaults y marcas; la precarga y OS-01 produjeron los valores esperados; no hubo snapshots mezclados ni duplicados; los fallos inyectados revirtieron las escrituras. Dos precisiones: la equivalencia del esquema es de columnas/defaults/CHECK, con distinto orden físico de columnas; editar observaciones estando `lista` devuelve 409, por lo que se verificó su conservación antes de marcar lista y después de una reapertura real autorizada.

No se modificó código ni se hizo commit. Este informe es el único archivo creado en el repositorio por la verificación. No se utilizó `docker compose` ni se accedió a la base de desarrollo. **El contenedor propio fue eliminado al terminar y el puerto quedó libre.**

## 1. Entorno, privilegios y método

| Elemento | Valor observado |
|---|---|
| Imagen del PostgreSQL propio | `postgres:16-alpine` |
| Motor efectivo | **PostgreSQL 16.15**, x86_64-pc-linux-musl |
| Contenedor | `tipti-os-pg-20261031` |
| ID | `d06fa5ab6187f8b6d478b20fec6d25824d09e3d351ddeec3788823c80ac2cf14` |
| Puerto | **127.0.0.1:61680 → 5432/tcp**; seleccionado mediante un listener efímero libre y confirmado al publicar Docker |
| Puertos excluidos | No se usaron 5432, 4098, 4099, 55439 ni 55447 en el host |
| Almacenamiento | Único mount: **tmpfs** en `/var/lib/postgresql/data`; sin bind mounts ni volúmenes compartidos |
| Bases | `os_migrada`, `os_nueva`, `os_funcional`, todas dentro del contenedor propio |
| Rol funcional | `SELECT current_user,current_database()` devolvió **`app_rw`, `os_funcional`** |
| Superusuario | Preparación de esquemas, migración, seed, clonación de la base e instalación/eliminación de triggers de prueba; no ejecutó los servicios ni el PUT funcional |
| Aplicación | Módulos reales importados del checkout local; `config/db.js` y su pool PostgreSQL reales, sin mocks |
| PUT de porcentajes | HTTP real mediante Supertest sobre la aplicación Express real: `PUT /api/config-empresa/frecuencia`, JWT de la cuenta admin del seed, autenticación/RBAC y consulta de sesión reales |
| Correo | Se comprobó la outbox; no se inició su consumidor ni se enviaron mensajes |

Preparación:

1. Se pasó `git show f6d9bda:db/schema.sql` a `psql -X -v ON_ERROR_STOP=1` contra `os_migrada`.
2. Se cargó `db/seed/demo.json` mediante la función real **`sembrar_demo`** de `db/seed/seed.py`. Se usó un helper efímero `docker run --rm -i --network container:tipti-os-pg-20261031`, sin volúmenes, a partir de la imagen seed ya disponible. No se ejecutó su limpieza general ni el preentrenamiento analítico: no son necesarios para las pruebas de objetivos. El helper terminó y fue eliminado automáticamente.
3. Se crearon **35 evaluaciones y 105 objetivos** demo. La base contenía **11 colaboradores/cuentas** antes de añadir los casos controlados.
4. `os_nueva` recibió el `schema.sql` actual completo, también con `ON_ERROR_STOP=1`.
5. Después de probar la migración, se clonó `os_migrada` como `os_funcional`. Las inserciones de fixtures y todas las operaciones funcionales posteriores se realizaron como **app_rw**.

Los scripts de comprobación se mantuvieron fuera del repositorio, en `%TEMP%/tipti-os-pg-20261031`. No sustituyeron funciones de la aplicación: ejecutaron servicios, consultas y restricciones reales. Los únicos mecanismos artificiales fueron triggers SQL de barrera/fallo instalados exclusivamente en la base desechable. Las esperas se comprobaron consultando `pg_stat_activity` y `pg_blocking_pids`; no se dedujo concurrencia solo de lanzar promesas.

## 2. Tabla de escenarios

**Conforme** significa que el resultado observado coincide con la expectativa del escenario, no una certificación sobre todas las entradas o intercalaciones posibles.

| Escenario | Resultado esperado | Observado | Veredicto |
|---|---|---|---|
| 1. Primera migración sobre HEAD + demo | Objetivos históricos manuales; snapshots 80/120; marcas FALSE | **105/105 manuales**, **35/35 snapshots 80/120**, **35/35 FALSE** | Conforme |
| 1. Umbrales/resultados/puntajes históricos | MD5 idénticos antes y después | Ambos MD5 se conservaron tras **las dos aplicaciones**, con 105 objetivos y 35 evaluaciones | Conforme |
| 1. Reaplicar tras marcar un histórico TRUE | La migración no reinicia la marca | app_rw marcó evaluación **id=1**; tras reaplicar quedó **1 TRUE y 34 FALSE**, sin error | Conforme |
| 2. Columnas, tipos, nulabilidad, defaults y CHECK | Equivalencia semántica con esquema nuevo | **72 columnas y 30 CHECK** comparados; **0 diferencias** en esos atributos | Conforme |
| 2. `pg_dump --schema-only` | Mismas definiciones de las tres tablas | Líneas normalizadas/ordenadas iguales; difiere el **orden físico de columnas** por `ADD COLUMN` | Conforme en el alcance solicitado; no igualdad literal |
| 3. Activación real 2026-Q4 | Nuevas evaluaciones y precarga solo donde hay fuente | **13 evaluaciones, 26 objetivos, 10 marcas TRUE**, 3 FALSE y 2 notificaciones encoladas | Conforme |
| 3. Anterior más reciente con frecuencias mixtas | Elegir julio Q3 sobre mayo M05, aunque 3 < 5; admitir estado reabierta | OSAUTO recibió los **3 objetivos de Q3 reabierta**; no recibió el objetivo señuelo de M05 | Conforme |
| 3. Automáticos con porcentajes nuevos | Recalcular con snapshot **90/110**, no conservar 80/120 del origen | Directa **90/100/110**; indirecta **44,44/40/36,36** | Conforme |
| 3. Manuales y campos copiados | Conservar nombre, orden, palanca, unidad, sentido, meta y peso; manual sin recalcular | **26/26 pares** con campos iguales; **22/22 manuales** con modo y umbrales idénticos | Conforme |
| 3. No copiar información de calificación | Resultado, puntaje, ponderado y comentario NULL | **0/26 objetivos** con cualquiera de esos cuatro campos informado | Conforme |
| 3. Sin historia o anterior vacía | No buscar una evaluación más vieja con objetivos | OSNONE y OSEMPTY: **0 objetivos y marca FALSE** cada uno; OSEMPTY sí tenía un objetivo más viejo | Conforme |
| 3. Borrador auto sin meta, OS-03 | Conservar auto y los tres umbrales NULL | OSNULL: **1 objetivo auto**, mínima/meta/supera NULL, marca TRUE | Conforme |
| 3. Recalcular colapsa por redondeo | Conservar umbrales anteriores y pasar a manual | OSFALL: **0,01/0,02/0,04**, modo **manual**; marca TRUE | Conforme |
| 3. No sujeto de evaluación | No generar evaluación, aun con formato/evaluador válidos | OSNOSUB, con `no_sujeto_evaluacion=TRUE`: **0 evaluaciones** | Conforme |
| 3. Bitácora de activación | Registrar cifras de precarga | **1 evento** inicial: generadas 13, objetivos precargados 26, evaluaciones precargadas 10 | Conforme |
| 3. Reactivación | No duplicar ni volver a precargar | Respuesta **0 generadas / 0 objetivos / 0 evaluaciones precargadas**; persistidos siguen **13 / 26 / 10** | Conforme |
| 4. Parcial automático y lectura real | Persistir umbrales aunque todavía no haya resultado | **90/100/110** y **44,44/40/36,36**; puntajes NULL durante borrador | Conforme |
| 4. Completar y marcar lista, OS-01 | Conservar umbrales y obtener puntaje | Evaluación **id=45** quedó `lista`, objetivos **3,00**, competencias **3,00**, final **3,00** | Conforme |
| 4. Solo observaciones antes de lista | No borrar umbrales ni recalcular con porcentajes actuales | Se conservaron los umbrales snapshot **90/110** y final **3**, con empresa ya en **95/105** | Conforme |
| 4. Solo observaciones estando lista | Respetar bloqueo del estado | **409**, «La evaluación está en estado 'lista' y no admite edición» | Conforme al ciclo de estados |
| 4. Reabrir y editar solo observaciones | Conservación también después de marcar lista y reabrir | Reapertura real con motivo; observación persistida; umbrales intactos, final **3,00** | Conforme |
| 5. `pct_minimo_meta` 0 y 100 | Rechazo en empresa y evaluación | **4 rechazos SQLSTATE 23514** en sus CHECK respectivos | Conforme |
| 5. `pct_supera_meta` 100 y 501 | Rechazo en empresa y evaluación | **4 rechazos SQLSTATE 23514** en sus CHECK respectivos | Conforme |
| 5. `umbrales_modo='invalido'` | Rechazo SQL | **23514**, `detalle_objetivos_umbrales_modo_check` | Conforme |
| 5. Límites válidos adicionales | Aceptar mínimo 0,01/99,99 y supera 100,01/500 | **8 UPDATE aceptados** en total, en transacciones revertidas | Conforme |
| 6. PUT obtiene bloqueo antes que activar | Activación espera y copia el nuevo par completo | PUT **200**; **13/13 snapshots 70/130**; espera real de activación en `FOR SHARE` | Conforme |
| 6. Activar obtiene snapshot antes que PUT | PUT espera; evaluación conserva par anterior | **13/13 snapshots 70/130**; PUT **200** deja empresa en **85/115** | Conforme |
| 6. Dos activaciones del mismo período | Serialización sin duplicados | Una generó **13/26/10** y la otra **0/0/0**; **0 grupos duplicados** | Conforme |
| 6. Dos activaciones de distintos períodos | Solo un período activo | Primera exitosa; segunda **409**, «Ya existe otro período activo»; segundo período con **0 escrituras** | Conforme |
| 6. Contención superior a lock_timeout | Respuesta recuperable, sin cambios parciales | Dos activaciones devolvieron **409** en **5.003 ms** conjuntos; período siguió vacío en configuración | Conforme |
| 7. Fallo a mitad de precarga | Rollback completo | Se observaban **13 evaluaciones y 1 objetivo** dentro de la transacción; tras P0001 quedaron **0/0/0/0/0** | Conforme |
| 7. Fallo después de marca, outbox y bitácora | Rollback de escrituras ya efectuadas | Antes del fallo: **13 evaluaciones, 26 objetivos, 10 TRUE, 1 evento y 2 outbox**; después todos **0** | Conforme |
| 7. Reintento sin inyección | La base sigue utilizable | **13 evaluaciones, 26 objetivos, 10 TRUE, 1 evento y 2 outbox** confirmados | Conforme |

En las filas de rollback, **0/0/0/0/0** corresponde a evaluaciones / objetivos / marcas TRUE / eventos `activar_periodo` / outbox **del período probado**, no al contenido histórico completo de la base.

## 3. Migración y comparación del esquema

Se aplicó el archivo actual `db/migraciones/2026-10-30-objetivos-simples.sql` dos veces mediante el cliente PostgreSQL real. Entre aplicaciones se marcó TRUE una evaluación usando una conexión app_rw independiente. No se eliminó ni recreó la columna para simular idempotencia.

| Medición | Antes | Después de aplicación 1 | Después de aplicación 2 |
|---|---|---|---|
| Objetivos históricos | 105 | 105 | 105 |
| Evaluaciones históricas | 35 | 35 | 35 |
| MD5 de objetivos | `c25f656ae9954652a2a19e8c61ccd950` | Igual | Igual |
| MD5 de puntajes agregados | `af3d57053676bab52f3b4ffcc651ff0a` | Igual | Igual |
| Objetivos manuales | Columna ausente | 105 | 105 |
| Evaluaciones con 80/120 | Columnas ausentes | 35 | 35 |
| Marca TRUE / FALSE | Columna ausente | 0 / 35 | **1 / 34**, tras marcar id=1 |

Definición exacta de las sumas de control ejecutadas; el orden por id evita depender del orden físico de lectura:

```sql
SELECT md5(string_agg(
  concat_ws('|', id, evaluacion_id, orden,
    cumplimiento_minimo, cumplimiento_meta, cumplimiento_supera,
    resultado_alcanzado, puntaje, puntaje_ponderado),
  E'\n' ORDER BY id))
FROM detalle_objetivos;

SELECT md5(string_agg(
  concat_ws('|', id, puntaje_objetivos, puntaje_competencias,
    puntaje_final, puntaje_al_cierre),
  E'\n' ORDER BY id))
FROM evaluaciones;
```

Estos hashes cubren los umbrales, resultados y puntajes indicados, además de sus identificadores; no se presentan como un hash de todas las columnas de todas las tablas.

Para cada base se ejecutó:

```text
docker exec tipti-os-pg-20261031 pg_dump -U postgres -d <base>
  --schema-only --no-owner --no-privileges
  -t public.config_empresa -t public.evaluaciones -t public.detalle_objetivos
```

Los dumps se compararon retirando comentarios/cabeceras `restrict` variables, espacios exteriores y líneas vacías, y ordenando las líneas. Además, para evitar depender exclusivamente de esa normalización textual se compararon catálogos por nombre de tabla/columna/restricción:

- `information_schema.columns`: nombre, tipo SQL/UDT, nulabilidad, default, precisión/escala y longitud máxima.
- `pg_constraint` y `pg_get_constraintdef`: nombre y definición de cada CHECK.

| Tabla | Columnas iguales | CHECK iguales |
|---|---:|---:|
| config_empresa | 13 / 13 | 6 / 6 |
| evaluaciones | 43 / 43 | 13 / 13 |
| detalle_objetivos | 16 / 16 | 11 / 11 |
| **Total** | **72 / 72** | **30 / 30** |

**Diferencia constatada:** en la base migrada, las columnas nuevas están al final por `ADD COLUMN`; el esquema nuevo las declara en posiciones intermedias. No son dumps literalmente idénticos ni una promesa de igual orden en `SELECT *`/COPY sin lista de columnas. Para las propiedades solicitadas —columnas, defaults y CHECK— sí se observó equivalencia. La lectura de NUMERIC real devolvió textos como `90.00`, sin sustituirlos por números en un doble de base.

## 4. Activación, fuente de la precarga y marca

Se conservaron los datos demo y se añadieron seis personas controladas, con formato ED-1A2, evaluador real activo y correo propio de prueba:

| Caso | Historia preparada | Expectativa específica |
|---|---|---|
| OSAUTO | Un objetivo señuelo en **2026-M05**; tres objetivos en **2026-Q3**, evaluación **reabierta** | Q3 es posterior a M05 en calendario aunque su número sea menor; copiar sus dos auto y un manual |
| OSNONE | Sin evaluación previa | Nace vacía, marca FALSE |
| OSEMPTY | Objetivo en M05 y evaluación Q3 más reciente **sin objetivos** | No saltar Q3 para rescatar M05; nace vacía |
| OSNULL | Q3 con objetivo auto, meta/mínimo/supera NULL | Copia como auto sin meta, marca TRUE porque hubo copia |
| OSFALL | Q3 auto con snapshot 50/200 y umbrales 0,01/0,02/0,04 | Al recalcular con 90/110 colapsaría el orden; conservar números y pasar a manual |
| OSNOSUB | Sin historia, `no_sujeto_evaluacion=TRUE`, formato/evaluador válidos | Nunca recibe evaluación |

Antes de activar se cambió la empresa de 80/120 a **90/110 mediante el PUT real**. Se creó 2026-Q4 mediante `periodos.service.crear` y se activó mediante `periodos.service.activar`. El período estaba en su ventana de activación con los **60 días del seed demo**. No se alteró el reloj del servicio.

El total esperado de sujetos fue **13**: ocho sujetos elegibles de la demo —incluido su evaluador, que también puede ser evaluado— y cinco casos controlados elegibles. El sexto caso controlado es OSNOSUB y queda fuera. Una primera aserción del harness esperaba 12 porque no había contado al evaluador; se corrigió el conteo del harness y se repitió desde una clonación limpia. No se cambió la lógica de aplicación para obtener estas cifras.

Resultado persistido inicial:

```json
{
  "estado": "activo",
  "evaluaciones": 13,
  "objetivos": 26,
  "marcas": 10,
  "bitacoras": 1,
  "outbox": 2
}
```

Los **26 objetivos** se descomponen en 21 de los siete empleados demo, tres de OSAUTO, uno de OSNULL y uno de OSFALL. Las tres evaluaciones sin copia —evaluador demo, OSNONE y OSEMPTY— quedaron con FALSE. No basta con que exista una evaluación anterior para marcar TRUE: se comprobó la existencia de objetivos realmente insertados.

Valores de OSAUTO después de precargar, antes de introducir resultados:

| Orden | Nombre | Modo | Sentido | Mínimo | Meta | Supera | Peso |
|---:|---|---|---|---:|---:|---:|---:|
| 1 | OS-auto-directa | auto | directa | 90,00 | 100,00 | 110,00 | 40,00 |
| 2 | OS-auto-indirecta | auto | indirecta | 44,44 | 40,00 | 36,36 | 30,00 |
| 3 | OS-manual | manual | directa | 70,00 | 100,00 | 150,00 | 30,00 |

Se compararon por SQL los 26 pares origen/destino unidos por orden, seleccionando la evaluación previa mediante el calendario de cada período. **26/26** conservaron nombre, palanca, unidad, sentido, meta y peso; **22/22 fuentes manuales** conservaron modo, mínimo y supera. Los otros cuatro orígenes eran auto: dos recalculados, un borrador NULL y un caso de colapso que pasó a manual. Se verificaron además los valores esperados concretos de la tabla, no solamente la igualdad contra otra consulta de selección.

Los objetivos de origen tenían comentarios de control y los dos auto completos de OSAUTO tenían resultado/puntaje/ponderado informados. En las **26 copias**, los cuatro campos quedaron NULL. La consulta que buscaba cualquier copia con resultado, puntaje, ponderado o comentario devolvió **0**.

La bitácora `activar_periodo` registró:

```json
{
  "periodo": "2026-Q4",
  "evaluaciones_generadas": 13,
  "objetivos_precargados": 26,
  "evaluaciones_precargadas": 10,
  "notificaciones_encoladas": 2
}
```

Al reactivar, los conteos físicos siguieron siendo **13 evaluaciones y 26 objetivos**, con diez marcas TRUE. Hubo un segundo evento de activación con cero nuevas copias, como corresponde a una segunda petición; la outbox siguió en dos filas del período, sin duplicación.

## 5. OS-01 ejecutado contra filas reales

La evaluación controlada fue **id=45**, creada en Q4 para OSAUTO. Los servicios usados fueron `guardarParcial`, `marcarLista` y `reabrir`; las lecturas se hicieron con `evaluaciones.repo.detalles` y `porId`, además de consultas app_rw de comprobación.

1. **Guardar borrador:** tres objetivos, dos automáticos y uno manual, todavía sin resultado. El primero incluyó mínimo `"IGNORAR"` y supera `true` en el payload para verificar que el backend no usa esos campos en automático. La escritura se aceptó; lectura real: 90/100/110 y 44,44/40/36,36, modo auto. Los puntajes permanecieron NULL, correctamente por falta de resultados/competencias.
2. **Cambiar empresa:** PUT real de **90/110 a 95/105**, después de que la evaluación ya existiera. El snapshot de la evaluación siguió siendo **90/110**.
3. **Completar:** resultado igual a meta en los tres objetivos; se calificaron los **24 ítems** de competencia del catálogo de esa evaluación con 3. El guardado calculó objetivos 3, competencias 3 y final 3.
4. **Solo observaciones antes de lista:** guardado exitoso, sin modificar umbrales ni puntaje.
5. **Marcar lista:** retorno `{estado:'lista', puntaje_objetivos:3, puntaje_competencias:3, puntaje_final:3}`. La relectura de PostgreSQL confirmó **3.00/3.00/3.00**, porcentajes **90.00/110.00** y marca de precarga TRUE.
6. **Solo observaciones estando lista:** se intentó y devolvió **409**. No se omitió el control de estado ni se forzó un UPDATE SQL para aparentar éxito.
7. **Reabrir con admin y motivo, y editar solo observaciones:** ambas operaciones reales fueron exitosas. Quedó `reabierta`, observación **«OS-01 después de reapertura»**, final **3.00** y los umbrales de la tabla anterior intactos, pese a que la empresa ya tenía 95/105.

Última lectura de los objetivos:

| Orden | Modo | Mínimo / Meta / Supera | Puntaje | Ponderado |
|---:|---|---|---:|---:|
| 1 | auto | 90,00 / 100,00 / 110,00 | 3,0 | 1,2000 |
| 2 | auto | 44,44 / 40,00 / 36,36 | 3,0 | 0,9000 |
| 3 | manual | 70,00 / 100,00 / 150,00 | 3,0 | 0,9000 |

El recorrido no reprodujo la pérdida de umbrales/puntajes de OS-01. Esta evidencia cubre servicio, repositorio y PostgreSQL; no prueba el render ni el autoguardado de React en un navegador.

## 6. CHECK ejecutados como app_rw

Cada prueba utilizó **BEGIN → UPDATE real → ROLLBACK** en una conexión app_rw. No se dependió del validador HTTP para acreditar las restricciones SQL.

| Tabla | Columna | Valores rechazados | SQLSTATE y constraint |
|---|---|---|---|
| config_empresa | pct_minimo_meta | 0 y 100 | `23514`, `config_empresa_pct_minimo_meta_check` |
| evaluaciones | pct_minimo_meta | 0 y 100 | `23514`, `evaluaciones_pct_minimo_meta_check` |
| config_empresa | pct_supera_meta | 100 y 501 | `23514`, `config_empresa_pct_supera_meta_check` |
| evaluaciones | pct_supera_meta | 100 y 501 | `23514`, `evaluaciones_pct_supera_meta_check` |
| detalle_objetivos | umbrales_modo | `'invalido'` | `23514`, `detalle_objetivos_umbrales_modo_check` |

Total: **9 rechazos efectivos**. Como controles positivos se ejecutaron **8 UPDATE válidos**: mínimo 0,01 y 99,99, supera 100,01 y 500, en ambas tablas porcentuales. Todos se aceptaron y luego se revirtieron. Las precargas automáticas y el guardado OS-01 también atravesaron los CHECK existentes del lote 1 sin violarlos.

## 7. Concurrencia: intercalaciones y esperas observadas

Se instalaron triggers de prueba que esperan una barrera advisory **(173026,990)**, independiente del bloqueo de sujetos de la aplicación **(173026,1)**. La conexión que retuvo/liberó la barrera también fue app_rw. Los triggers no cambiaron porcentajes ni resultados: solo detuvieron una sentencia para observar la otra sesión y luego dejarla continuar. Se eliminaron después de cada escenario.

### 7.1 PUT primero, activación después

En 2027-Q1 se pausó el UPDATE de empresa después de obtener su bloqueo de fila, con nuevo par **70/130**. La activación comenzó mientras ese UPDATE seguía sin confirmar.

`pg_stat_activity` mostró al PUT esperando la barrera advisory y a la activación esperando **`transactionid`**, bloqueada en:

```sql
SELECT * FROM config_empresa LIMIT 1 FOR SHARE;
```

Tras liberar la barrera, el PUT devolvió **200** —101 ms en esta ejecución— y la activación generó trece evaluaciones. La agrupación de snapshots devolvió **una sola fila: 70.00 / 130.00 / n=13**. No apareció ningún 95/130 ni 70/105 ni otro par mezclado.

### 7.2 Activación primero, PUT después

En 2027-Q2 se pausó la precarga en su INSERT de objetivos, después de haber leído el snapshot **70/130** con `FOR SHARE`. Se lanzó el PUT para cambiar empresa a **85/115**.

La sesión del PUT esperó **`transactionid`** en:

```sql
SELECT * FROM config_empresa LIMIT 1 FOR UPDATE;
```

Después de liberar la barrera, activación y PUT terminaron correctamente; el PUT devolvió **200**, 86 ms en esta ejecución. Las **13 evaluaciones conservaron 70/130**, mientras la empresa terminó en **85/115**. Por tanto, el cambio posterior no reescribió sus snapshots.

Las cuatro modificaciones de porcentajes de la corrida —80/120→90/110, →95/105, →70/130 y →85/115— dejaron **cuatro eventos reales `editar_porcentajes_umbrales`**, con los pares anterior/nuevo correspondientes.

### 7.3 Dos activaciones del mismo período

En 2027-Q3 se pausó la primera dentro de la precarga y se inició la segunda. La segunda sesión se observó esperando el bloqueo de sujetos de la aplicación:

```sql
SELECT pg_advisory_xact_lock(173026, 1);
```

Tras liberar la primera: resultados **13/26/10** y **0/0/0** —evaluaciones nuevas / objetivos copiados / evaluaciones precargadas—. Persistencia: **13 evaluaciones, 26 objetivos, diez TRUE, dos eventos de activación y dos outbox**. Consulta `GROUP BY cedula HAVING count(*)>1` en el período: **0 filas**. Un solo grupo snapshot **85/115, n=13**.

### 7.4 Dos activaciones de períodos distintos

Se repitió con primera activación de 2027-Q4 y segunda de 2028-Q1. La primera terminó correctamente; al continuar, la segunda encontró otro período activo y devolvió **409**, «Ya existe otro período activo». El período 2028-Q1 siguió en **configuración**, con **0 evaluaciones, 0 objetivos, 0 marcas, 0 eventos de activación y 0 outbox**.

### 7.5 Timeout de contención

Como caso adicional se retuvo el bloqueo de sujetos **(173026,1)** desde una conexión app_rw externa y se lanzaron dos activaciones de 2028-Q2. Ambas llegaron al `lock_timeout='5s'` del servicio y devolvieron **409**, «Hay otra operación en curso; intenta de nuevo». El tiempo conjunto medido fue **5.003 ms**.

El período quedó vacío en configuración. Tras liberar el bloqueo, un reintento generó **13 evaluaciones y 26 objetivos**, con diez marcas. **No se observó ningún deadlock SQLSTATE 40P01** en las intercalaciones ensayadas. Esto no demuestra ausencia de deadlocks en toda posible carga concurrente.

## 8. Rollback de precarga y de escrituras posteriores

Se usó 2028-Q1, después de cerrar el período anterior mediante el servicio real y confirmar sus pendientes. La foto inicial del período objetivo fue:

```json
{"estado":"configuracion","evaluaciones":0,"objetivos":0,"marcas":0,"bitacoras":0,"outbox":0}
```

### Fallo intermedio

Un trigger **BEFORE INSERT** sobre `detalle_objetivos`, limitado al período objetivo, lanzó una excepción al llegar al segundo objetivo. El mensaje incluyó conteos consultados **dentro de esa misma transacción**:

```text
SQLSTATE P0001
OS_FAULT_MID evaluations=13 objectives=1
```

Esto acredita que ya se habían insertado las trece evaluaciones y un objetivo cuando falló. Después del rechazo del servicio, una consulta desde otra conexión app_rw observó exactamente la foto inicial: **configuración y cinco conteos en cero**. No quedaron evaluaciones huérfanas, objetivos parciales, marcas ni eventos/avisos del intento.

### Fallo después de escribir marca, outbox y bitácora

Para no confundir «todavía no se había escrito» con «se revirtió», se instaló un segundo trigger **AFTER INSERT** sobre `bitacora`, limitado al evento `activar_periodo` de 2028-Q1. Lanzó:

```text
SQLSTATE P0001
OS_FAULT_END evaluations=13 objectives=26 marks=10 audit_inside=1 outbox=2
```

Antes de fallar ya existían, dentro de la transacción, **13 evaluaciones, 26 objetivos, diez marcas TRUE, el evento de activación insertado y dos filas outbox**. La consulta externa posterior volvió a dar **0/0/0/0/0**, con el período en configuración. Así se comprobó rollback de las marcas y de la bitácora efectivamente escritas, además de las evaluaciones/objetivos.

Se retiró el trigger y se reintentó la activación: se confirmaron **13 evaluaciones, 26 objetivos, diez marcas TRUE, un evento y dos outbox**. Las secuencias SERIAL pueden consumir identificadores en los intentos revertidos; no se exige que los IDs queden consecutivos para considerar correcto el rollback de datos.

## 9. Identificación del código y limpieza

Huellas SHA-256 del código ejecutado, para distinguir esta verificación del estado anterior a las correcciones OS:

| Archivo | SHA-256 |
|---|---|
| `db/schema.sql` | `0ebb66604a56824760a377a16383380c8105c48c048f2f66d39e1c15bef84d5c` |
| `db/migraciones/2026-10-30-objetivos-simples.sql` | `12934ca5a539a7c28f9ce89f0f39f3ef888010caf2d32510454942de8f4868b5` |
| `backend/src/services/periodos.service.js` | `8923253cf93838abab50dfccc43289fa0bbf73be1c38c74adee63ad0635f88b6` |
| `backend/src/services/evaluaciones.service.js` | `067f83944189f0c686cba0ccc5b2b41562c688b91594a9a70f0f8ed4bf946b98` |

Los harness y sus resultados JSON/dumps se conservaron fuera del checkout en `%TEMP%/tipti-os-pg-20261031` (`migracion.cjs`, `funcional.cjs`, `migracion-resultados.json`, `funcional-resultados.json`, las dos firmas de catálogo y los dos dumps). La corrida final terminó con **`completed=true`** y todas sus aserciones satisfechas. Hubo un error inicial del harness al acceder a una propiedad y el ajuste de conteo explicado arriba; se corrigieron únicamente los scripts temporales y se repitió la base funcional desde su plantilla para obtener la evidencia final aquí consignada.

Al finalizar se ejecutó **`docker rm -f tipti-os-pg-20261031`**. La consulta `docker ps -a --filter name=tipti-os-pg-20261031` devolvió **cero nombres**. Un listener nuevo pudo enlazar **127.0.0.1:61680**, con salida **`PUERTO_61680_LIBRE`**. Al usar tmpfs, no quedaron volúmenes de datos de esta prueba. No se eliminaron ni reiniciaron contenedores de desarrollo.

El diff de los trece archivos previamente modificados siguió en **410 inserciones y 72 eliminaciones** antes de escribir este informe; se mantuvieron los archivos nuevos previos de la tarea. No se ejecutaron suites generales ni build porque esta tarea era la verificación PostgreSQL de ese cambio; no se presentan resultados de revisiones anteriores como ejecuciones propias. Tampoco hubo prueba de navegador, envío de correo ni entrenamiento analítico. La evidencia funcional de este documento procede de PostgreSQL real y los servicios actuales, no de los dobles de las dos revisiones anteriores.
