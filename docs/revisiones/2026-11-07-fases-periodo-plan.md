# Plan: fases del período y reapertura con plazo

Fecha: 2026-11-07. Estado: **PLAN, sin implementar**. Base: `main` en `4927918`.

**No se toca:** `docker-compose*`, `.github`, scripts de despliegue ni `docs/despliegue.md` (los lleva Codex en paralelo, rama `feat/despliegue`, hoy sin commits propios). La sección 12 lista lo que ese trabajo debe saber.

## 1. Lo que necesito de ti

Las decisiones están en la sección 13. Las que cambian más el resultado son:

- **D1:** qué pasa con los objetivos sin confirmar cuando RRHH inicia la evaluación con `confirmar: true`.
- **D5:** qué pasa con una evaluación reabierta cuyo plazo vence sin que nadie actúe. **Tiene una consecuencia no evidente:** si el período se cierra así, esa evaluación no recibe sello.
- **D6:** cómo se migra un período ya activo.

## 2. Lo que hay hoy

- **`activar()`** genera las evaluaciones, precarga objetivos, encola un `lanzamiento` por evaluador y deja el período `activo`. Se puede repetir dentro de la ventana para quien se incorporó después.
- **`guardarParcial()`** recibe objetivos completos y los reemplaza con `DELETE` + `INSERT`. Definición y resultados van en el mismo PATCH.
- **`FormularioEvaluacion.jsx`** edita a la vez la definición y el resultado de cada objetivo.
- **`reabrir()`** pasa de `lista` a `reabierta`, sin plazo y sin avisar al evaluador.
- **La outbox** ya tiene `proximo_intento` y revalida `VIGENCIA` al enviar. No hay ningún planificador en el sistema.

## 3. Modelo de estados

### 3.1 Período: columna nueva `fase`, sin tocar `estado`

`config_periodo.fase` es un enum nuevo, `fase_periodo` (`definicion_objetivos`, `evaluacion`), NULLABLE.

| `estado` | `fase` | Significado |
|---|---|---|
| `configuracion` | NULL | Creado, sin evaluaciones |
| `activo` | `definicion_objetivos` | Los evaluadores arman y confirman objetivos |
| `activo` | `evaluacion` | Resultados y competencias |
| `cerrado` | `evaluacion` | Cerrado |

- **Por qué una columna y no más valores de `estado`:** `activo` lo consultan el índice `ux_periodo_activo`, `propagarReasignacion`, `VIGENCIA`, `cerrar` y `reabrir`, además de la interfaz y los tests, y en todos significa «el período en curso». Eso sigue siendo cierto en las dos fases.
- **CHECK `config_periodo_fase_check`:** solo admite las cuatro combinaciones de la tabla.
- **Trigger `trg_periodo_transicion`** (BEFORE UPDATE), que impide cualquier otro salto:

  ```
  configuracion/NULL ─activar─▶ activo/definicion ─iniciar─▶ activo/evaluacion ⇄ cerrado/evaluacion
  ```

### 3.2 Evaluación: columnas nuevas

| Columna | Tipo | Regla |
|---|---|---|
| `objetivos_confirmados_en` | `TIMESTAMPTZ` | NULL = sin confirmar |
| `objetivos_confirmados_por` | `VARCHAR(160)` | Correo del actor, o `'migracion'` |
| `plazo_edicion_hasta` | `DATE` | Último día editable, inclusive, en America/Guayaquil. **Es el snapshot del plazo:** cambiar la configuración no lo mueve |

CHECK nuevos en `evaluaciones`:

| Restricción | Regla |
|---|---|
| `evaluaciones_confirmacion_check` | Las dos columnas de confirmación van juntas |
| `evaluaciones_confirmacion_aplica_check` | `objetivos_confirmados_en IS NULL OR usa_objetivos` |
| `evaluaciones_lista_confirmada_check` | `estado <> 'lista' OR NOT usa_objetivos OR objetivos_confirmados_en IS NOT NULL` |
| `evaluaciones_plazo_check` | `(estado = 'reabierta') = (plazo_edicion_hasta IS NOT NULL)` |

**Por qué el plazo no se impone con un CHECK:** un CHECK no puede depender del reloj. Ver D8.

**Triggers nuevos:**

- **`trg_evaluacion_transicion`:** solo admite `en_progreso → lista`, `lista → reabierta` y `reabierta → lista`. Para pasar a `lista` exige que el período esté en fase `evaluacion`.
- **`trg_detalle_objetivos_bloqueo`:** con la evaluación confirmada rechaza `INSERT`, `DELETE` y cualquier `UPDATE` de una columna de definición: `objetivo`, `palanca`, `cumplimiento_minimo`, `cumplimiento_meta`, `cumplimiento_supera`, `unidad`, `sentido`, `peso_objetivo`, `umbrales_modo`, `orden`. Permite `resultado_alcanzado`, `puntaje`, `puntaje_ponderado` y `comentario`.

Todas las funciones siguen la regla S1: nombres calificados y `SET search_path = pg_catalog, public, pg_temp`.

### 3.3 Configuración

`config_empresa.dias_plazo_reapertura`: `SMALLINT NOT NULL DEFAULT 3`, CHECK `BETWEEN 1 AND 60`. Se edita por `PUT /config-empresa/frecuencia` (`ciclo.configurar`, bitácora) y se añade a `CAMPOS_PUBLICOS`, como `dias_activacion_periodo`.

## 4. Flujo

| Paso | Quién | Qué hace | Correo |
|---|---|---|---|
| Abrir definición | RRHH | `activar`: genera evaluaciones con la precarga actual, fase `definicion_objetivos` | `lanzamiento` |
| Armar objetivos | Evaluador | Pantalla nueva, con guardado parcial | — |
| Confirmar | Evaluador | Valida y bloquea los objetivos de ese evaluado | — |
| Desbloquear | Admin | Motivo ≥ 10 caracteres y bitácora | `objetivos_desbloqueados` (D7) |
| Iniciar evaluación | RRHH | 409 con desglose; procede con `confirmar: true` | `inicio_evaluacion` |
| Evaluar | Evaluador | Formulario: solo resultados, competencias y observaciones | — |
| Marcar lista | Evaluador | Como hoy; además exige objetivos confirmados | `evaluacion_lista` |
| Reabrir o extender | Admin | Fija `plazo_edicion_hasta` | `reapertura_evaluacion` + `plazo_por_vencer` programado |

**Qué permite cada fase** (lo impone el backend, y vale también para el admin):

| Operación | Definición | Evaluación |
|---|---|---|
| Guardar y confirmar objetivos | Sí, si no están confirmados | Sí, si no están confirmados (D1) |
| Guardar resultados | 409 | Solo con objetivos confirmados |
| Competencias y observaciones | 409 (D9) | Sí |
| Marcar lista | 409 | Sí, con objetivos confirmados (422 si no, con el faltante) |
| Cerrar período | 409 (D2) | Como hoy |

Los formatos sin objetivos (`usa_objetivos = false`) no tienen nada que confirmar y no cuentan en el desglose.

## 5. Ventana de activación, precarga y período ya activo

| Tema | Qué pasa |
|---|---|
| **Ventana de activación** | Sigue aplicando **solo a `activar`**, sin cambios: abrir la definición debe ocurrir hasta inicio + `dias_activacion_periodo`, y reactivar para incorporados tardíos también. **`iniciar-evaluacion` no la mira:** no genera evaluaciones. Reabrir un período tampoco, como hoy |
| **Incorporados tardíos** | Reactivar dentro de la ventana sigue generando evaluaciones aunque el período ya esté en fase `evaluacion`. **No cambia la fase.** Esas evaluaciones nacen sin confirmar: el evaluador las confirma en la pantalla nueva antes de ingresar resultados. Esto es posible porque la confirmación es por evaluación, no por fase |
| **Precarga** | **No cambia:** mismo momento (`activar`), misma elección de la evaluación anterior, mismos campos, nunca resultados. Los objetivos precargados **nacen sin confirmar**, aunque los de origen lo estuvieran. El aviso «Precargado…» pasa a la pantalla nueva |
| **Período ya activo (migración)** | Ver sección 9 y D6 |
| **Período reabierto** | Vuelve a `activo/evaluacion`; la fase no retrocede |

## 6. Backend

### 6.1 Rutas

| Ruta | Permiso | Qué hace |
|---|---|---|
| `POST /periodos/:id/activar` | `periodos.gestionar` (igual) | Misma ruta. Abre la definición; `fase = COALESCE(fase, 'definicion_objetivos')` |
| `POST /periodos/:id/iniciar-evaluacion` | `periodos.gestionar` | **Nueva.** `{ confirmar }`, con el patrón de `cerrar` |
| `PUT /evaluaciones/:id/objetivos` | `evaluaciones.editar` | **Nueva.** Guarda la definición (reemplazo) |
| `POST /evaluaciones/:id/objetivos/confirmar` | `evaluaciones.editar` | **Nueva** |
| `POST /evaluaciones/:id/objetivos/desbloquear` | `objetivos.desbloquear` (permiso nuevo, solo admin) | **Nueva.** `{ motivo }` |
| `PATCH /evaluaciones/:id` | `evaluaciones.editar` (igual) | **Cambia:** `objetivos` admite solo `{ orden, resultado_alcanzado, comentario }`; cualquier otro campo da 400 |
| `POST /evaluaciones/:id/reabrir` | `evaluaciones.reabrir` (igual) | **Cambia:** acepta `dias_plazo` opcional |
| `POST /evaluaciones/:id/extender-plazo` | `evaluaciones.reabrir` | **Nueva.** `{ motivo, dias_plazo }` |

Los servicios preguntan con `puede(user, …)` y `exigirAutoridad`, como hoy. Se regenera `docs/matriz-rbac.md`.

### 6.2 `iniciarEvaluacion`, en `periodos.service.js`

- 404 si no existe. 409 si no está `activo/definicion_objetivos`.
- Sin `confirmar: true` y con objetivos pendientes, 409 con:

  ```json
  { "requiere_confirmacion": true, "etiqueta": "2026-Q4",
    "total": 7, "confirmadas": 5, "sin_confirmar": 2,
    "por_evaluador": [{ "cedula": "…", "nombre": "…", "sin_confirmar": 2 }] }
  ```

- Encola un `inicio_evaluacion` por evaluador, en la misma transacción (clave `inicio_evaluacion:<periodo>:<cedula>`).
- Bitácora `iniciar_evaluacion`, con los conteos y `confirmado`.

### 6.3 Objetivos, en `evaluaciones.service.js`

- **`guardarObjetivos`:** se reubica aquí el tramo de umbrales automáticos y la inserción de `guardarParcial`.
  - 409 si ya están confirmados.
  - **Conserva el resultado y el comentario** de las filas que sobreviven, emparejadas por `id` (la lectura de detalles pasa a devolverlo). Un `id` desconocido da 409 («recarga»). Sin esto, desbloquear en plena evaluación borraría los resultados.
  - En una evaluación sellada, cada guardado pasa por `registrarCorreccion` (H8).
- **`confirmarObjetivos`:** exige al menos un objetivo, los tres umbrales y pesos que sumen 100. Si falta algo, 422 con la lista, usando una función `faltantesObjetivos()` extraída de `marcarLista`.
  - Bitácora `confirmar_objetivos` con **la lista completa de objetivos**. Entre dos confirmaciones, RRHH puede comparar el antes y el después.
- **`desbloquearObjetivos`:** motivo de 10 a 1000 caracteres. 409 si no están confirmados o si está en `lista` (primero se reabre). Bitácora `desbloquear_objetivos`.
- **`guardarParcial`:** ya no borra ni inserta objetivos; hace `UPDATE` por `orden` de los dos campos admitidos. Un `orden` inexistente da 400.
- **`cargarEvaluacion`:** devuelve también `periodo_fase`, leída con el `FOR SHARE` que ya toma.

### 6.4 Plazo de reapertura

Función pura nueva en `periodo.util.js`, junto a `ventanaActivacion`:

```js
plazoEdicion({ estado, plazo_edicion_hasta }, hoy) // → { vigente, hasta }
```

- **`hoy` sale siempre de `zona.hoy()`.** `hasta = sumarDias(zona.hoy(), dias)`.
- **Dónde se comprueba:** en `guardarParcial`, `guardarObjetivos`, `confirmarObjetivos` y `marcarLista`, después del `FOR UPDATE` de la evaluación, de modo que una extensión concurrente se serializa con la edición. Vencido da 409: «El plazo para editar esta evaluación venció el DD/MM/AAAA; pide al administrador que lo extienda.»
- **`reabrir`:** `dias_plazo` entero de 1 a 60; sin él, `dias_plazo_reapertura` leído con el `client` de la transacción (regla VA-01). Vale igual para una evaluación sellada (H8).
- **`extenderPlazo`:** solo en `reabierta`, motivo ≥ 10, y la fecha nueva debe ser **posterior** a la actual (no sirve para acortar). También funciona si ya venció. Bitácora `extender_plazo` con fecha anterior, fecha nueva y motivo.
- **`marcarLista`:** pone `plazo_edicion_hasta = NULL`.
- **`cerrar`:** su desglose añade `reabiertas_plazo_vencido`.
- **Lectura:** `GET /evaluaciones` y `GET /evaluaciones/:id` añaden `periodo_fase`, `objetivos_confirmados_en`, `plazo_edicion_hasta` y `plazo_vencido`, calculado en el backend. La interfaz no duplica la regla.
- **`GET /periodos`:** añade `fase` y `objetivos_sin_confirmar`.

### 6.5 Correos (outbox)

| Tipo | Permiso (`PERMISO_POR_TIPO`) | Contexto | `VIGENCIA`: sale si… | Si ya no aplica |
|---|---|---|---|---|
| `lanzamiento` (se reutiliza) | `evaluaciones.editar` | `periodo_id` | Como hoy | `sin_asignaciones` |
| `inicio_evaluacion` | `evaluaciones.editar` | `periodo_id` | Período `activo/evaluacion` y el evaluador tiene evaluaciones `en_progreso` o `reabierta` | `sin_asignaciones` |
| `objetivos_desbloqueados` (D7) | `evaluaciones.editar` | `evaluacion_id` | Sigue sin confirmar y es su evaluador actual | `sin_pendientes` |
| `reapertura_evaluacion` | `evaluaciones.editar` | `evaluacion_id`, `plazo` | `reabierta`, mismo `plazo_edicion_hasta` y es su evaluador actual | `plazo_cambiado` (nuevo) |
| `plazo_por_vencer` | `evaluaciones.editar` | `evaluacion_id`, `plazo` | Lo anterior y además hoy (Guayaquil) ≤ `plazo` | `plazo_cambiado` |

- **El recordatorio no necesita planificador.** Se encola en la misma transacción que la reapertura, con `proximo_intento` = día anterior al vencimiento a las 08:00 de Guayaquil. `outbox.encolar` gana el parámetro opcional `proximoIntento`. Si ese momento ya pasó, no se encola. Extender deja obsoleto el recordatorio anterior: al llegar su hora, `VIGENCIA` lo cancela con `plazo_cambiado`.
- **`lanzamiento` se reutiliza** para la apertura, en vez de crear un tipo:
  - Lleva `mensaje_lanzamiento` y texto nuevo sobre definir objetivos.
  - Así las filas pendientes de una base existente siguen siendo válidas.
  - **Destinatarios:** solo evaluadores con evaluaciones **creadas en esa llamada**. Clave `lanzamiento:<periodo>:<cedula>` la primera vez y, en una reactivación, con el id de su primera evaluación nueva. Hoy la clave fija hace que un evaluador con un incorporado tardío no reciba ningún aviso.
- **Claves de reapertura:** incluyen la marca de tiempo de la operación (mismo criterio que `lista:`). Si no, reabrir dos veces con la misma fecha no volvería a avisar.
- **`recordatorio` manual:**
  - En definición cuenta objetivos sin confirmar y usa texto propio.
  - En evaluación, deja fuera las reabiertas vencidas: el evaluador no puede hacer nada con ellas.
  - Su `VIGENCIA` sigue la misma regla.
- **Sin destinatario válido:** si el evaluador está inactivo o sin permiso, `reabrir` y `extender` no fallan; responden `evaluador_notificado: false` y la interfaz lo muestra.
- **Plantillas:** sin puntajes, como las demás. Con nombre del evaluado, período, fecha límite y enlace.
- **Esquema:** se amplían el CHECK de `tipo`, `notificaciones_outbox_cancelacion_check` (`plazo_cambiado`) y `notificaciones_outbox_enviable_check` (`evaluacion_id` para los tres tipos por evaluación). `MOTIVOS_CANCELACION` y `TIPOS` van a la par.

### 6.6 Bloqueos y transacciones

Todo con `lock_timeout` de 5 s y 409 «Hay otra operación en curso», y todo con el `client` de la transacción: ninguna operación pide otra conexión al pool.

| Operación | Orden |
|---|---|
| `activar` | Consultivo de sujetos (como hoy, primero de todos) → `config_periodo` FOR UPDATE → `config_empresa` FOR SHARE → evaluaciones. **Sin cambios** |
| `iniciarEvaluacion` | `config_periodo` FOR UPDATE → `colaboradores` ROW SHARE → lectura de evaluaciones → UPDATE de fase → outbox |
| `guardarParcial`, `guardarObjetivos`, `confirmarObjetivos` | `config_periodo` FOR SHARE → evaluación FOR UPDATE |
| `marcarLista`, `reabrir`, `extenderPlazo`, `desbloquearObjetivos` | `config_periodo` FOR SHARE → `colaboradores` ROW SHARE → evaluación FOR UPDATE → outbox |

- **El desglose de `iniciarEvaluacion` es exacto:** su FOR UPDATE excluye el FOR SHARE de quien confirma. Nadie puede confirmar a mitad del conteo, y un guardado posterior ya ve la fase nueva.
- **`reabrir` hoy no toma `colaboradores`,** porque no escribía en la outbox. Al encolar lo necesita (ver el comentario de `cargarEvaluacion`).

## 7. Frontend

- **Pantalla nueva `ObjetivosEvaluacion.jsx`** (`/evaluaciones/:id/objetivos`):
  - Recibe del formulario las tarjetas de objetivo: nombre, sentido, meta, peso, «Más detalles», umbrales, agregar y quitar. Se extrae un componente en lugar de copiarlo.
  - Autoguardado, como hoy.
  - Botón «Confirmar objetivos», con los faltantes **junto al botón** (`role="alert"`, regla de pantallas largas).
  - Admin: «Desbloquear», con motivo.
- **Lista `/objetivos`** (`DefinicionObjetivos.jsx`), en el menú para `ADMIN` y `EVALUADOR`: evaluados del período activo con `usa_objetivos`, estado confirmado o sin confirmar, y progreso. Se filtra en el backend por `GET /evaluaciones`, con un filtro nuevo `objetivos=sin_confirmar|confirmados`.
- **`FormularioEvaluacion.jsx`:**
  - Objetivos de solo lectura; solo se escriben el resultado y el comentario.
  - En definición, todo deshabilitado, con un enlace a la pantalla nueva.
  - Sin confirmar en evaluación, el mismo enlace.
  - Fecha límite visible; vencida, aviso y campos bloqueados.
  - Reabrir pide los días, con el valor por defecto; se añade «Extender plazo».
- **`PanelAdmin.jsx`:**
  - La fase, en la tabla de períodos.
  - «Activar» pasa a llamarse «Abrir definición de objetivos»; se añade «Iniciar evaluación», con el diálogo de confirmación que muestra el desglose por evaluador, como `cerrarPeriodo`.
  - Campo «Días de plazo de reapertura» en la configuración del ciclo.
- **`PanelEvaluador.jsx`:** marca de fase y de plazo vencido.
- **Espejo:** `plazoEdicion` no se duplica (lo calcula el backend). `etiquetaDesdeSnapshot` no cambia.

## 8. Seed y datos de muestra

- **`seed-demo.js`, `demo.json`, `seed.py`:** períodos cerrados con `fase = 'evaluacion'` y evaluaciones con `objetivos_confirmados_*`.
- **Orden de inserción, en `seed.py` y `datosMuestra.service`:** el trigger rechaza insertar objetivos en una evaluación confirmada, y el CHECK impide `lista` sin confirmar. Por eso cada evaluación nace `en_progreso`, recibe sus detalles y luego un `UPDATE` la deja `lista` y confirmada.
- **`seed.py`** desactiva también `trg_detalle_objetivos_bloqueo` durante su `DELETE FROM`, como ya hace con la bitácora.
- **Sigue sin período activo.** Activar 2026-Q4 en la demo recorre ya las dos fases.

## 9. Migración `db/migraciones/2026-11-07-fases-periodo.sql`

Transaccional e idempotente. **Aplicar con el backend detenido**, porque amplía los CHECK de la outbox y el código viejo reemplaza objetivos con `DELETE` + `INSERT`.

| Dato existente | Queda así |
|---|---|
| Período `configuracion` | `fase` NULL |
| Período `cerrado` | `fase = 'evaluacion'` |
| **Período `activo`** | **`fase = 'evaluacion'`**: los evaluadores ya están trabajando en él (D6) |
| Evaluación `lista`, o sellada, con `usa_objetivos` | Confirmada por `'migracion'`, con `objetivos_confirmados_en = COALESCE(fecha_lista, now())` |
| Evaluación `en_progreso` o `reabierta` con objetivos **completos** | Confirmada por `'migracion'` |
| Evaluación `en_progreso` o `reabierta` con objetivos **incompletos o sin ellos** | **Sin confirmar**. Su evaluador debe completarla en la pantalla nueva |
| Evaluación `reabierta` | `plazo_edicion_hasta` = hoy en Guayaquil + 3 |

- **No se tocan** umbrales, puntajes, sellos, `cerrada_en`, resultados ni la bitácora previa.
- **Queda una fila en bitácora** (`migrar_fases_periodo`) con los conteos.
- **Los `NOTICE`** listan qué evaluaciones del período activo quedaron sin confirmar y cuáles reabiertas recibieron plazo. La migración **no envía correos**: para avisar con la fecha, el admin usa «Extender plazo».
- **Orden interno:** primero los datos; después los CHECK y los triggers. Así los datos existentes no chocan con las reglas nuevas.

## 10. Tests

| Tipo | Qué cubre |
|---|---|
| `periodo.util` | `plazoEdicion`: hoy, ayer y mañana. Cambio de día a las 19:00 de Guayaquil con el servidor en UTC |
| `periodos.fases.test.js` | Activar abre definición. Reactivar no cambia la fase. `iniciar-evaluacion`: 409 con desglose, `confirmar: true`, repetirla da 409. Cerrar en definición da 409. La ventana no afecta a iniciar |
| `objetivos.bloqueo.test.js` | Confirmar: faltantes y éxito. PATCH con un campo de definición da 400. `PUT` confirmado da 409. Resultados en definición dan 409. Desbloquear: permiso, motivo con 9 y con 10 caracteres, bitácora. Los resultados sobreviven a desbloquear. Sellada: marca de corrección |
| `reapertura.plazo.test.js` | Por defecto y personalizado, límites 0, 1, 60 y 61. Vencido da 409 también al admin, también en `marcarLista`. Extender: motivo, fecha no posterior da 409. La nueva fecha desbloquea |
| `outbox` | Los tipos nuevos, `VIGENCIA`, `plazo_cambiado`, programación y no programación del recordatorio, claves. El recordatorio tras una extensión se cancela. Paridad de `TIPOS` y motivos con el esquema |
| RBAC y matriz | Rutas nuevas por rol; `lectura` y superadmin, 403. Evaluador ajeno, 403 |
| Frontend | Espejos de código y build |
| Ajuste de tests existentes | Hay 84 referencias en 14 archivos que activan y luego editan. Pasan por un helper que confirma e inicia. **No se debilita ninguna aserción** |
| e2e sobre PostgreSQL (`*.pg.*`, `test:rbac`) | Ciclo completo y migración |

## 11. Verificación manual en PostgreSQL (te la pediré al final)

Cambia `schema.sql`, hay migración, triggers y transacciones, y Codex CLI no tiene PostgreSQL.

1. **Migración:** dos veces sobre una base con el esquema de `4927918` y una con el nuevo. Con un período activo, una `reabierta`, una incompleta y una sellada. Suma de control de umbrales, puntajes y sellos antes y después.
2. **Estados imposibles desde `psql`, como `app_rw`:** saltos de período y de evaluación, `lista` sin confirmar, `reabierta` sin plazo, editar una meta confirmada, borrar o insertar objetivos confirmados.
3. **S1:** no se puede interponer un objeto en `pg_temp` que altere los triggers nuevos.
4. **Concurrencia:** `iniciar-evaluacion` contra confirmar; `extender` contra guardar; `marcar lista` contra `reabrir`; CSV contra `iniciar-evaluacion`. Sin deadlocks ni agotar el pool, y con un desglose coherente.
5. **Reloj:** recordatorio programado en el futuro que no se reclama antes de tiempo; con una fecha manipulada, sale o se cancela según corresponda.
6. **Histórico:** ninguna evaluación cerrada cambia de puntaje; el `cerrar` y el reabrir de un período siguen sellando igual.

## 12. Lo que debe saber el trabajo de despliegue

- Hay una migración nueva. Si el despliegue aplica `db/migraciones/`, entra sola por orden alfabético, pero **exige el backend detenido**.
- Si afecta a `docs/despliegue.md`, lo actualiza Codex; aquí solo se registra en `db/migraciones/README.md`.
- `docker-compose.e2e.yml` no debería necesitar cambios.
- `schema.sql`, `seed.py` y `demo.json` cambian: una base de desarrollo debe reconstruirse con `-v` o aplicar la migración.

## 13. Decisiones que necesito antes de implementar

| # | Decisión | Recomendación | Consecuencia |
|---|---|---|---|
| **D1** | Objetivos sin confirmar al iniciar con `confirmar: true` | **Siguen sin confirmar.** El evaluador los confirma en la pantalla nueva y hasta entonces no puede guardar resultados ni marcar lista | La alternativa, confirmarlos automáticamente, bloquearía objetivos vacíos o con pesos que no suman 100, y nadie los habría revisado |
| **D2** | ¿Se puede cerrar en definición? ¿Se puede volver de evaluación a definición? | **No a las dos.** Para cerrar, primero se inicia la evaluación. Un inicio por error se corrige desbloqueando evaluación por evaluación | Un inicio equivocado ya envió correos. Sin fecha mínima para iniciar: lo decide RRHH |
| **D3** | Cómo se cuenta el plazo y qué significa «el admin puede cambiarlo» | **Días calendario, último día inclusive. Las dos cosas:** valor por defecto en la configuración (3) y `dias_plazo` en cada reapertura (1 a 60) | Reabrir un viernes con 3 días vence el lunes. No hay calendario de feriados en el sistema |
| **D4** | Cuándo sale el recordatorio | **Uno, el día anterior al vencimiento a las 08:00.** Con plazo de 1 día no hay recordatorio si ya pasaron las 08:00 | Más avisos serían configuración adicional |
| **D5** | Plazo vencido sin que nadie actúe | **Se queda en `reabierta`, bloqueada para todos, también para el admin, hasta que se extienda.** Nunca vuelve sola a `lista`. `cerrar` la muestra en su desglose | **Si estaba sin sellar y se cierra el período así, no recibe sello** y deja de ser un resultado oficial, aunque antes estuviera `lista`. Hoy ya ocurre con cualquier reabierta, pero ahora será más probable. La alternativa, volver a `lista` sola, haría oficiales ediciones a medias, y exigiría un planificador |
| **D6** | Migración de un período ya activo | **Pasa a `evaluacion`.** Se confirman solo los objetivos completos; los incompletos quedan pendientes. Las reabiertas reciben hoy + 3, sin correo | Quien tenga objetivos incompletos no podrá guardar resultados hasta confirmarlos. Alternativa descartada: volver a `definicion`, que bloquearía a todos los que ya están evaluando |
| **D7** | Correo al evaluador al desbloquear (no lo pediste) | **Sí.** Si no, no se entera de que debe volver a confirmar | Un tipo más en la outbox |
| **D8** | Dónde se impone cada bloqueo | **Objetivos confirmados: backend y trigger. Plazo y fase al guardar: backend** (con `zona.hoy()`, bajo `FOR UPDATE`) | El trigger cubre también caminos futuros, pero obliga a `guardarParcial` a dejar el `DELETE` + `INSERT` y a los seeds a insertar en dos pasos. Para el plazo, un trigger duplicaría la zona en SQL; `psql` directo queda fuera, como en la revocación de sesiones |
| **D9** | Competencias y observaciones durante la definición | **Bloqueadas (409).** Evaluar empieza cuando RRHH lo inicia | Un evaluador con solo formatos de competencias recibe el correo de apertura, pero no tiene nada que hacer hasta que RRHH inicie la evaluación |
| **D10** | Motivo de cada acción | **≥ 10 caracteres para desbloquear y para extender.** La reapertura conserva su regla actual (no vacío, máximo 1000) | Subirla a 10 sería coherente, pero no lo pediste y cambia un comportamiento existente |
| **D11** | Quién puede confirmar | **El evaluador asignado o el admin** (`evaluaciones.editarCualquiera`), como el resto de la edición; queda quién fue | Si prefieres que solo confirme el evaluador, es una condición en el servicio. RRHH quedaría sin salida ante un evaluador ausente, salvo reasignando |

## 14. Límites asumidos

- **Reasignar no avisa al nuevo evaluador,** tampoco hoy, en ningún caso. Si se reasigna una evaluación reabierta, los correos pendientes del anterior se cancelan por `VIGENCIA`. Para avisar al nuevo con la fecha, el admin usa «Extender plazo». No se amplía `propagarReasignacion` en esta tarea.
- **El plazo no protege de un cambio directo en `psql`,** igual que el resto de las reglas de negocio con reloj.
- **El correo puede salir tarde** si el SMTP está caído. `plazo_por_vencer` se cancela si el plazo ya pasó, pero con un retraso corto podría llegar el mismo último día.
- **`analytics` no cambia:** sigue leyendo `estado = 'lista'`.

## 15. Cierre de la tarea

- `npm test`, `npm run build`, `npm run docs:rbac`, `npm run seed:demo` y `npm run test:rbac`.
- `CLAUDE.md` (reglas nuevas), `db/migraciones/README.md` y `docs/bitacora-tecnica.md`.
- Revisión con `scripts/revisar-con-codex.ps1`, hasta 2 rondas.
- Te pediré la verificación manual de la sección 11.
- **Avisaré de reconstruir con `-v` o aplicar la migración,** porque cambian `schema.sql` y `seed.py`.
- Sin commit hasta tu aprobación.
