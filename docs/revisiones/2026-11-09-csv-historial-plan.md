# Plan: carga CSV en dos pestañas (Personal e Historial) y el historial importado en la analítica

Fecha: 2026-11-09. Estado: **APROBADO (D1-D11 como se recomiendan), con el cambio de alcance de abajo**. Base: `main` en `9917d91`. Plazo: integrar el **jueves 12**.

## 0. Cambio de alcance aprobado (prevalece sobre el resto del documento)

- **El sistema queda solo trimestral.** `PUT /config-empresa/frecuencia` responde 400 a cualquier frecuencia distinta de `'trimestral'`, y la interfaz no la ofrece (ya no la ofrecía). **No se borra** el soporte interno: `periodos_por_anio`, la analítica adaptativa y su test de no-regresión se quedan. Es una decisión en `CLAUDE.md`, alineada con el anteproyecto.
- **Historial sin columna `frecuencia`.** Una fila es `(cedula, anio, trimestre 1-4)` y se guarda como trimestral: columnas `frecuencia = 'trimestral'` y `periodos_por_anio = 4`, fijadas por CHECK y leídas por la analítica fila a fila.
  - **D1 pasa a ser igualdad de `(anio, trimestre)`**, frente a lo importado y frente a las evaluaciones reales de períodos trimestrales. Las columnas `fecha_inicio` y `fecha_fin` de la sección 5.1 sobran.
  - **D7 deja de aplicar.** El «período futuro» se sigue comprobando con `fechaFinPeriodo(anio, trimestre, 4)`.
- **D8:** las 7 personas de la demo existen en la instalación publicada, así que **el CSV demo debe cargarse sin rechazos** sobre una base con el perfil demo.
- **D9:** la rama existe (worktree `..\tipti-ia`); se acepta el reparto de la sección 13. Integra primero quien termine antes y el otro hace rebase.
- **D10:** sin reentrenar; tras importar, se reclasifica.
- **Hallazgo al implementar:** `seed.py` sí cambia. Vacía las tablas en orden, y con historial cargado el `DELETE FROM colaboradores` chocaría con la FK. Se añaden las dos tablas nuevas a su lista, delante de `colaboradores`.

**No se toca:** `docker-compose*`, `deploy/` ni `docs/despliegue.md`. La sección 13 dice qué archivos de `analytics/` y del Dashboard toca este trabajo, para coordinarlo con `feat/ia-recomendaciones`.

## 1. Lo que necesito de ti

Las decisiones están en la sección 15. Las que más cambian el resultado son:

- **D1:** qué cuenta como «el mismo período» cuando las frecuencias no coinciden.
- **D2:** qué hace `activar` con una persona que ya tiene historial importado de ese período. **Consecuencia no evidente:** sin esta regla, activar un período pasado choca con el trigger y falla entero.
- **D6:** si borrar un lote es un borrado físico (con las filas completas en bitácora) o una anulación.
- **D9:** la rama `feat/ia-recomendaciones` **no existe** ni en local ni en `origin` (comprobado el 2026-11-08). Necesito que confirmes qué archivos toca el otro agente, o que acepte la lista de la sección 13.

## 2. Lo que hay hoy

- **`PanelAdmin.jsx`** tiene la tarjeta «Base maestra corporativa» (líneas 247-264), que llama a `POST /sincronizacion`.
- **`Colaboradores.jsx`** tiene una tarjeta `CargaCsv` (vista previa, huella, confirmación) y un botón «Descargar plantilla». La plantilla actual (`cargaColaboradores.service::plantilla`) trae **los encabezados y una fila de ejemplo**.
- **La analítica** lee solo `evaluaciones` con `estado = 'lista'` (`db.py::historico_evaluaciones`) y ordena con `periodo.orden_cronologico`. El detalle (`main.py::tendencia_detalle`) ordena la serie por `anio, numero_periodo` en SQL.
- **`analytics_ro`** recibe `SELECT ON ALL TABLES` al final de `schema.sql`. Una tabla creada por migración necesita su propio `GRANT`.
- **La imagen del backend** solo copia `src/`: `backend/scripts/` y `db/seed/` no están en el contenedor.

## 3. Quitar la tarjeta «Base maestra corporativa»

- Se quitan el bloque de `PanelAdmin.jsx` y la mención del comentario de cabecera.
- **Se conservan** la ruta `POST /sincronizacion`, el permiso `sincronizacion.ejecutar`, el servicio y sus tests. `docs/matriz-rbac.md` no cambia por esto.
- **`CLAUDE.md`:** una nota en «Estado actual»: «RF-03 (sincronización) sigue en el backend y en sus tests, **sin interfaz** desde 2026-11-09; la base se carga por CSV. Se invoca con `POST /api/sincronizacion` (admin).»

## 4. Pestaña «Personal»

- Es el flujo actual de `CargaCsv`, sin cambios de reglas.
- **«Descargar plantilla» pasa a dar solo los encabezados** (`CLAVES`, la misma lista que valida `mapearCabecera`), sin la fila de ejemplo. UTF-8 con BOM y `;`, como hoy. Se ajusta el test de la plantilla.
- El texto de la pestaña aclara que aquí van **datos de personas, no resultados**.

## 5. Historial: modelo de datos

### 5.1 Tablas nuevas

**`historial_lotes`:** un lote por confirmación.

| Columna | Tipo | Regla |
|---|---|---|
| `id` | `SERIAL PK` | |
| `archivo` | `VARCHAR(200) NOT NULL` | Nombre saneado, como en la carga de personal |
| `sha256` | `CHAR(64) NOT NULL` | CHECK hexadecimal |
| `filas` | `INT NOT NULL` | CHECK `> 0` |
| `cargado_por` | `VARCHAR(160) NOT NULL` | Correo del actor, como la bitácora |
| `cargado_en` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

**`historial_importado`:** una fila por (persona, período).

| Columna | Tipo | Regla |
|---|---|---|
| `id` | `SERIAL PK` | |
| `lote_id` | `INT NOT NULL` FK `historial_lotes` | `ON DELETE RESTRICT`: el lote se borra borrando antes sus filas, en la misma transacción |
| `cedula` | `VARCHAR(15) NOT NULL` FK `colaboradores` | `ON DELETE RESTRICT` |
| `anio` | `INT NOT NULL` | CHECK `BETWEEN 2000 AND 2100` |
| `numero_periodo` | `INT NOT NULL` | CHECK `BETWEEN 1 AND periodos_por_anio` |
| `frecuencia` | `frecuencia_evaluacion NOT NULL` | **Snapshot por fila** |
| `periodos_por_anio` | `SMALLINT NOT NULL` | Mismo CHECK que `lote1_cadencia` |
| `fecha_inicio`, `fecha_fin` | `DATE NOT NULL` | Las deriva el backend con `fechaInicioPeriodo` y `fechaFinPeriodo`; un CHECK exige que coincidan con `make_date(...)`. Hacen falta para comprobar solapes (D1) |
| `puntaje_objetivos`, `puntaje_competencias` | `NUMERIC(4,2)` | NULL permitido (D3). CHECK `[0,5]` y no `NaN`, como `lote1_puntaje_*` |
| `puntaje_final` | `NUMERIC(4,2) NOT NULL` | CHECK `[0,5]` y no `NaN` |
| `importado_en` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

- `UNIQUE (cedula, anio, numero_periodo, frecuencia)`.
- Índice `(cedula, fecha_inicio, fecha_fin)` para el solape.
- **No se crea ninguna fila en `evaluaciones`.** Lo importado no tiene formato, evaluador, objetivos ni sello, y no debe parecer que los tuvo.

### 5.2 Triggers (regla S1: nombres con esquema y `SET search_path = pg_catalog, public, pg_temp`)

| Trigger | Qué impide |
|---|---|
| `trg_historial_importado_valido` (BEFORE INSERT OR UPDATE en `historial_importado`) | Un solape de fechas con otra fila importada **o con una evaluación** de la misma cédula (D1). Que la cédula sea una cuenta de sistema o `no_sujeto_evaluacion` |
| `trg_historial_importado_inmutable` (BEFORE UPDATE) | Cualquier UPDATE. Un dato importado se corrige borrando el lote y cargándolo otra vez |
| `trg_evaluacion_sin_historial` (BEFORE INSERT, y BEFORE UPDATE OF `cedula`, `periodo_id` en `evaluaciones`) | Una evaluación cuyo período se solapa con historial importado de esa persona |

- **«Período futuro» no va en un trigger:** depende del reloj. Lo impone el backend con `zona.hoy()`, como el plazo de reapertura (D4).
- **Cuenta de sistema y no sujeto:** el trigger lo comprueba **al insertar**. Si después la persona pasa a no sujeto, su historial se queda (ver los límites, sección 16).

## 6. Reglas de una fila de historial

Rechazo **por fila**, con fila, columna, valor y motivo, como `planificar()` de la carga de personal. Nunca un 500 por un dato.

| Regla | Columna | Motivo mostrado |
|---|---|---|
| Cédula vacía o inexistente en `colaboradores` | `cedula` | «No existe en la base maestra: cárgala antes en la pestaña Personal» |
| Cuenta de sistema (`administrador`, `superadministrador`) | `cedula` | «Es una cuenta de sistema, no un sujeto de evaluación» |
| `no_sujeto_evaluacion = true` | `cedula` | «Está marcada como no sujeta a evaluación» |
| `anio` no entero o fuera de 2000-2100 | `anio` | |
| `frecuencia` fuera del enum | `frecuencia` | Lista de valores válidos |
| `numero_periodo` fuera de 1..`periodos_por_anio` | `numero_periodo` | «Para frecuencia X va de 1 a N» |
| Puntaje no numérico, fuera de [0,5] o con más de 2 decimales | `puntaje_*` | Acepta `3.75` y `3,75` (Excel en español). **No redondea:** con 3 decimales, rechaza |
| `puntaje_final` vacío | `puntaje_final` | |
| Período no terminado: `fecha_fin >= hoy` en Guayaquil | `numero_periodo` | «El período X termina el DD/MM/AAAA: solo se importan períodos terminados» (D4) |
| Solape con una evaluación real de esa persona | `numero_periodo` | «Ya tiene una evaluación en el sistema para 2025-Q3» |
| Solape con historial ya importado | `numero_periodo` | «Ya hay un resultado importado para 2025-Q1 (lote N)» |
| Duplicado o solape **dentro del mismo archivo** | `numero_periodo` | «Repite el período de la fila N». Se rechazan **las dos filas**: no se puede saber cuál es la buena |

Avisos que **no** rechazan:

- Persona inactiva (`activo_app = false`): se importa, pero la analítica no la muestra.
- `puntaje_objetivos` y `puntaje_competencias` vacíos los dos.

Columnas: `cedula;anio;numero_periodo;frecuencia;puntaje_objetivos;puntaje_competencias;puntaje_final`. Una sola definición (`COLUMNAS_HISTORIAL` en `utils/cargaHistorial.util.js`) produce la plantilla y valida la cabecera, con alias (`identificacion`, `periodo`, `año`, …) y el mismo `mapearCabecera`. Lectura con `utils/csv.util.js`: mismos límites de 1 MB y 5 000 filas.

**Todo o nada** (D5): si alguna fila se rechaza, la confirmación no se habilita.

## 7. Backend

### 7.1 Permisos nuevos (`config/permisos.js`)

| Permiso | Roles | Descripción |
|---|---|---|
| `historial.cargar` | `ADMIN` | Cargar resultados de períodos anteriores desde un CSV y consultar los lotes |
| `historial.eliminar` | `ADMIN` | Borrar un lote de historial importado, con motivo |

Sin superadmin, por la separación de funciones: son resultados de desempeño. Se regenera `docs/matriz-rbac.md`.

### 7.2 Rutas

| Ruta | Permiso | Qué hace |
|---|---|---|
| `GET /colaboradores/historial/plantilla` | `historial.cargar` | Solo encabezados, desde `COLUMNAS_HISTORIAL` |
| `GET /colaboradores/historial/demo` | `historial.cargar` | Sirve `backend/src/recursos/demo-historial.csv` (D8) |
| `POST /colaboradores/historial/vista-previa` | `historial.cargar` | Plan y huella; no escribe |
| `POST /colaboradores/historial/confirmar?huella=` | `historial.cargar` | Recalcula bajo bloqueo; 409 si la huella no coincide |
| `GET /colaboradores/historial/lotes` | `historial.cargar` | Lotes con conteo de filas, personas y rango de períodos |
| `DELETE /colaboradores/historial/lotes/:id` | `historial.eliminar` | `{ motivo }` de 10 a 1000 caracteres |

Mismo `cuerpoCsv` que la carga de personal (archivo en bruto).

### 7.3 Archivos

- **`utils/cargaHistorial.util.js`** (puro): `COLUMNAS_HISTORIAL`, `planificarHistorial(entradas, contexto, hoy)` y `huellaDelPlan`. El contexto trae las personas, las evaluaciones existentes (cédula, fechas y etiqueta) y el historial existente.
- **`services/cargaHistorial.service.js`:** el mismo patrón de dos pasos que `cargaColaboradores.service.js`:
  - La vista previa usa `REPEATABLE READ, READ ONLY`.
  - La confirmación, en una sola transacción, hace el bloqueo, recalcula, compara la huella, inserta el lote y las filas, y escribe la bitácora.
  - Se reutilizan `leerCsv`, `campoCsv` y `nombreSeguro`; no se copian.
- **`eliminarLote`:** en una transacción, bloquea con el mismo orden y lee las filas del lote.
  - Escribe la bitácora `eliminar_lote_historial`, con motivo y **todas las filas** (cédula, período, frecuencia y los tres puntajes).
  - Después borra las filas y el lote.
  - 404 si el lote no existe.
- **Bitácora `cargar_historial_csv`:** `lote_id`, archivo, sha256, codificación, resumen y las filas (cédula, período, puntaje final).

### 7.4 Bloqueos

Mismo orden que `activar` y que la carga de personal, con `lock_timeout` de 5 s y 409 «Hay otra operación en curso…» (`replica.traducirBloqueo`):

- **Confirmar y eliminar:** `config_periodo` FOR SHARE, luego `replica.bloquearColaboradores` (EXCLUSIVE).
- **Por qué `colaboradores` y no solo la tabla nueva:** serializa con `activar`, con el marcado de no sujeto y con la carga de personal, que son los que cambian las condiciones que valida el plan.
- Todo con el `client` de la transacción (VA-01).

### 7.5 `activar` (D2)

- El `INSERT … SELECT` de `periodos.service.js::activar()` excluye a quien tenga historial importado que se solape con el período.
- La respuesta suma `con_historial_importado: { total, personas: [...] }` y PanelAdmin lo muestra en el resumen.
- **No es un motivo de `motivoNoEvaluable`:** no es una carencia de la persona sino de ese período, y Asignaciones no debe mostrarlo.

## 8. Analítica

### 8.1 Qué cambia

- **`db.py::historico_evaluaciones`:** `UNION ALL` de `evaluaciones` (`importado = false`) con `historial_importado` (`importado = true`, `corregida_tras_cierre = false`, `nivel` = el actual de `colaboradores`, porque no hay snapshot).
  - Mismo filtro `c.activo_app`.
  - El orden lo sigue poniendo `periodo.orden_cronologico` con el `periodos_por_anio` **de cada fila**.
- **`main.py::tendencia_detalle`:** la serie hace la misma unión.
  - Cada punto lleva `importado`.
  - La respuesta añade `periodos_importados` (cuántos puntos de la serie son importados) y `serie_cambio` (true si el largo de la serie ya no coincide con el `n_periodos` con que se clasificó, por ejemplo tras borrar un lote).
  - **Corrige de paso un orden latente:** la serie se ordenaba en SQL por `anio, numero_periodo`, que es incorrecto con frecuencias mixtas en el mismo año (2024-M03 quedaría después de 2024-Q2). Pasa a ordenarse con `orden_cronologico`. Hoy no se dispara porque nunca hubo dos frecuencias en un año; el historial importado lo hace posible.
- **`periodo.py` no cambia.** El test de no-regresión (`test_trimestral_mismo_orden_que_la_formula_vieja`) y `test_trimestral_no_cambia_el_valor_historico` no se tocan.
- **No es una feature del modelo:** `FEATURE_COLS` no cambia. Lo importado entra en la serie igual que una evaluación real, como las corregidas tras el cierre (H8): viaja marcado, se informa y no se excluye.
- **El PDI no cambia:** lo importado no trae competencias por ítem, y `brechas_por_competencia` sigue leyendo solo `evaluaciones`.

### 8.2 Mínimos por cadencia (D7)

`min_periodos(frecuencia_vigente)` cuenta puntos, sin mirar su frecuencia. Con historial importado semestral y un ciclo vigente trimestral, dos semestres ya bastan para el mínimo trimestral de 2. **Se mantiene así**, sin ponderar por duración: es lo que ya pasa hoy si la empresa cambia de frecuencia.

### 8.3 Tests de analítica

- Archivo nuevo, `analytics/tests/test_historial_importado.py`, de funciones puras: la unión ordena bien con frecuencias mixtas.
- Una serie real más una importada da los mismos features que si todo fuera real.
- Las filas reales conservan exactamente su orden relativo con y sin importados (no-regresión).
- Un ejemplo con M03 y Q2 en el mismo año.

## 9. Frontend

- **`Colaboradores.jsx`:** la tarjeta «Cargar desde CSV» pasa a tener dos pestañas (`role="tablist"`).
  - **Personal:** `CargaCsv` tal como está.
  - **Historial:** componente nuevo, `frontend/src/components/CargaHistorial.jsx`, con:
    - «Descargar plantilla» y «Descargar CSV demo».
    - La vista previa con filtro (Válidas, Rechazadas, Con avisos) y la tabla fila, cédula, nombre, período y detalle.
    - «Confirmar carga (N filas)», deshabilitado si hay rechazos.
    - La lista de lotes con «Borrar lote…» y un diálogo de motivo.
    - Los avisos junto al botón (`role="alert"`, la regla de pantallas largas).
- **`Dashboard.jsx`:** solo la tarjeta «Serie de desempeño».
  - Los puntos importados se dibujan huecos, con una leyenda.
  - La línea dice: «N de M períodos son historial importado».
  - Si `serie_cambio`, añade: «la serie cambió desde la última clasificación; reclasifica».
  - Para no pisar al otro agente, esto va en un componente nuevo, `frontend/src/components/SerieDesempeno.jsx`. En `Dashboard.jsx` solo cambian el `import` y las líneas 128-147 (del gráfico a los features), que pasan a ser `<SerieDesempeno sel={sel} />`. Los botones de corrección HITL (148-157) y el PDI no se tocan.
- **`PanelAdmin.jsx`:** se quita la tarjeta (sección 3) y se añade `con_historial_importado` al resumen de `activar`.

## 10. Seed demo

- **`seed-demo.js`** genera de forma determinista `backend/src/recursos/demo-historial.csv`: 2024-Q3 a 2025-Q2 para los 7 empleados, 28 filas, UTF-8 con BOM y `;`.
- **Coherencia:** cada empleado gana `historia: [4 puntajes]`.
  - La comprobación existente pasa a exigir que **la serie de 9 puntos** (4 importados y 5 reales) dé la misma `etiqueta_debil` prevista que la de 5 (por ejemplo, mejora sostenida de 1,6 a 2,2 y después la serie actual). Si no, el script falla.
  - `puntaje_objetivos` y `puntaje_competencias` se derivan con los pesos del formato de ese trimestre (`pesosDe`), de modo que `puntaje_final` es exactamente su ponderación con el motor.
  - En los formatos sin competencias en ese trimestre, `puntaje_competencias` queda vacío.
- **`npm run seed:demo`** escribe los tres archivos, y `tests/seedDemo.test.js` exige que coincidan.
- **`seed.py` y `demo.json` no cambian:** la demo arranca sin historial importado, para mostrar la carga en vivo. **Consecuencia:** en la demo, «Reentrenar y clasificar» falla en el paso de entrenar (7 personas, menos de 100), y por eso el efecto se ve llamando solo a `POST /analitica/clasificar` (D10).

## 11. Migración `db/migraciones/2026-11-09-historial-importado.sql`

- Transaccional e idempotente: `CREATE TABLE IF NOT EXISTS`, constraints y triggers con `DROP … IF EXISTS` + `CREATE`, y funciones `CREATE OR REPLACE`.
- **`GRANT` explícitos:** `SELECT, INSERT, DELETE` a `app_rw` (sin `UPDATE`, que el trigger prohíbe igualmente), `SELECT` a `analytics_ro` y las secuencias.
- **No hace falta detener el backend:** solo añade tablas y un trigger en `evaluaciones` que ninguna fila existente puede violar, porque no hay historial.
- Se registra en `db/migraciones/README.md`. **`schema.sql` cambia:** una base de desarrollo necesita `-v` o la migración.

## 12. Tests de backend

| Archivo | Qué cubre |
|---|---|
| `cargaHistorial.util.test.js` | Cada regla de la sección 6 con su columna y motivo. Decimales con coma, 3 decimales, límites 0 y 5. Solape entre frecuencias. Duplicado en el archivo (las dos filas). El último día del período es «hoy», y hoy cambia a las 19:00 de Guayaquil con el servidor en UTC. La huella cambia si cambia el contexto |
| `cargaHistorial.service.test.js` | Vista previa sin escrituras. Confirmar: 409 por huella, todo o nada, bitácora. Eliminar: motivo de 9 y 10 caracteres, 404, bitácora con todas las filas |
| `cargaHistorial.rutas.test.js` | Plantilla solo con encabezados, igual a `COLUMNAS_HISTORIAL`. Descarga del demo |
| RBAC y matriz | Rutas nuevas por rol: evaluador, lectura y superadmin dan 403. Matriz regenerada |
| `periodos` | `activar` excluye a quien tiene historial solapado y lo informa |
| Plantilla de personal | Solo encabezados |
| `seedDemo.test.js` | El CSV demo coincide. La serie de 9 puntos da la etiqueta prevista. Los puntajes son los del motor |
| Paridad de esquema | Tablas, CHECK y `GRANT` de la migración iguales a `schema.sql` |
| `test:rbac` (e2e) | Las rutas nuevas sobre PostgreSQL real |

## 13. Coordinación con `feat/ia-recomendaciones`

La rama no existe aún (D9). Propuesta de reparto:

| Archivo | Este trabajo | El otro agente |
|---|---|---|
| `analytics/app/db.py` | **Solo** el cuerpo de `historico_evaluaciones` | Lo demás (por ejemplo, consultas de cursos o del catálogo) |
| `analytics/app/main.py` | **Solo** el cuerpo de `tendencia_detalle` | Endpoints nuevos y `/correccion` |
| `analytics/app/modelo.py`, `features.py`, `recomendador.py`, `preentreno.py` | **No los toco** | Libres |
| `analytics/app/periodo.py` | No lo toco | No debería tocarlo (tiene el test de no-regresión) |
| `analytics/tests/test_historial_importado.py` | Nuevo, mío | — |
| `frontend/src/pages/Dashboard.jsx` | `import` y las líneas 128-147, que pasan a `<SerieDesempeno />` | Los botones HITL, el PDI y la recomendación de cursos |
| `frontend/src/components/SerieDesempeno.jsx` | Nuevo, mío | — |
| `db/schema.sql` | Las tablas nuevas, al final de la sección de datos, antes de los `GRANT` | Si añade tablas, en otro bloque |

- **Riesgo real:** si el otro agente cambia el contrato de `/tendencias/:cedula` o el vector de features, nuestras dos versiones de `tendencia_detalle` chocan. Propongo que **integre primero quien termine antes**, y que el segundo rebasee. Yo rebaseo sobre la suya si está en `main` el miércoles 11.
- **Migraciones:** fechas distintas en el nombre, así que no chocan. Si los dos tocamos `schema.sql` en bloques separados, el merge es textual y limpio.

## 14. Verificación manual en PostgreSQL (te la pediré al final)

Codex CLI no tiene PostgreSQL, y esto cambia el esquema, añade triggers y transacciones.

1. **Migración:** dos veces sobre la base de `9917d91` y una vez sobre la nueva. `\dp` de las tablas nuevas para `app_rw` y `analytics_ro`.
2. **Estados imposibles desde `psql` como `app_rw`:**
   - Insertar un solape entre frecuencias (2025-S1 contra 2025-Q2 importado).
   - Insertar una evaluación que se solapa con historial.
   - Un `UPDATE` de una fila importada.
   - Una cuenta de sistema o un no sujeto.
   - Un puntaje de 5,01 y `NaN`.
3. **S1:** interponer `pg_temp.colaboradores` u otros objetos no altera los triggers nuevos.
4. **Concurrencia:** confirmar historial a la vez que `activar` del mismo período y a la vez que el marcado de no sujeto. Sin deadlocks, y el que pierde recibe 409 o el plan recalculado.
5. **Analítica:** con el CSV demo cargado, `POST /analitica/clasificar` da series de 9 puntos con la etiqueta prevista. Borrar el lote deja `serie_cambio = true` hasta reclasificar.

## 15. Decisiones que necesito antes de implementar

| # | Decisión | Recomendación | Consecuencia |
|---|---|---|---|
| **D1** | Qué es «el mismo período» con frecuencias distintas | **Solape de fechas**, no igualdad de `(anio, numero_periodo, frecuencia)`. 2025-S1 importado choca con 2025-Q2 real | Con igualdad exacta se podría importar 2025-S1 a alguien que ya tiene 2025-Q1 y Q2 reales, y la serie contaría ese semestre dos veces. La `UNIQUE` pedida se conserva igualmente |
| **D2** | `activar` con historial solapado | **Excluye a esa persona e informa** `con_historial_importado` | Sin esto, activar un período pasado (posible con `dias_activacion_periodo` de hasta 366) choca con el trigger y falla para todos. Alternativa: rechazar la importación de cualquier período que tenga `config_periodo`; es más rígida y deja sin salida a quien se evaluó fuera del sistema |
| **D3** | Puntajes parciales | **`puntaje_final` obligatorio; objetivos y competencias opcionales.** Sin comprobar que el final sea su ponderación | No conocemos los pesos históricos de cada persona. Exigir la coherencia rechazaría historiales reales redondeados en otro sistema |
| **D4** | «Período futuro» | **Se rechaza todo período que no haya terminado** (`fecha_fin >= hoy`, Guayaquil). También el período en curso | El trimestre actual no se puede importar ni siquiera el último día; un día después, sí |
| **D5** | Filas rechazadas al confirmar | **Todo o nada:** con un rechazo, no se confirma | La carga de personal aplica las válidas. Para resultados prefiero no dejar series a medias: un lote = un archivo completo, y se borra completo |
| **D6** | Borrar un lote | **Borrado físico, con todas las filas en la bitácora** (que es append-only) | Coherente con «la trazabilidad, no la irreversibilidad». La alternativa, anular, deja filas muertas que la `UNIQUE` y el trigger tendrían que ignorar con índices parciales |
| **D7** | Mínimo por cadencia con historial de otra frecuencia | **Cuenta puntos, como hoy** | Dos semestres importados alcanzan el mínimo trimestral. Ponderar por duración sería otra decisión sobre la analítica |
| **D8** | CSV demo en producción | **Disponible siempre**, como ejemplo. En producción todas sus filas se rechazan (cédulas inexistentes) | Vive en `backend/src/recursos/` porque la imagen solo copia `src/`. Alternativa: montar la ruta solo fuera de producción, como los datos de muestra |
| **D9** | Reparto con el otro agente | **La tabla de la sección 13** | Confírmame la lista de archivos de esa rama |
| **D10** | Ver el efecto en la demo | **Documentarlo** (`POST /analitica/clasificar`, sin entrenar) y no tocar el botón | «Reentrenar y clasificar» falla al entrenar en la demo (menos de 100 personas). Un botón «Solo reclasificar» tocaría la zona del Dashboard que es del otro agente; si quieres, lo pido allí |
| **D11** | Persona inactiva | **Se importa, con aviso** | La analítica la filtra igual (`activo_app`); si se reactiva, su historia ya está |

## 16. Límites asumidos

- **No hay snapshot de nivel ni de formato en lo importado:** el Z-score usa el nivel actual de la persona.
- **Si una persona pasa a no sujeto o a cuenta de sistema después de importar, su historial se queda**, igual que sus evaluaciones reales.
- **Las clasificaciones guardadas no se recalculan solas** al cargar o borrar un lote. La interfaz lo avisa (`serie_cambio`); reclasificar es una acción del admin.
- **`colaboradores` con historial no se puede borrar** (`RESTRICT`), igual que con evaluaciones.

## 17. Calendario y cierre

| Día | Trabajo |
|---|---|
| Lun 9 | Tu aprobación y las decisiones |
| Mar 10 | Esquema, migración, util, servicio, rutas, permisos y tests de backend |
| Mié 11 | Analítica, frontend, `seed:demo`. `npm test`, `npm run build`, `docs:rbac`, `test:rbac`. Revisión con Codex (hasta 2 rondas) |
| Jue 12 | Tu verificación manual en PostgreSQL (sección 14), correcciones, `CLAUDE.md`, `db/migraciones/README.md`, `docs/bitacora-tecnica.md`, e integración tras tu aprobación |

- Avisaré de reconstruir con `-v` o aplicar la migración, porque cambia `schema.sql`. **`seed.py` no cambia.**
- Sin commit hasta tu aprobación.
