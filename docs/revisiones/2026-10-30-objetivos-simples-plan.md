# Plan: objetivos simplificados con precarga

Fecha: 2026-10-30. Estado: **PLAN, sin implementar**.

**Archivos que no se tocan** (otro agente trabaja en ellos): `Asignaciones.jsx`, `PanelAdmin.jsx`, `backend/scripts/seed-demo.js` y `db/seed/seed.py`. Lo que esos archivos necesiten queda listado en la sección 8.

## 1. Lo que hay hoy (con el lote 1)

- **Campos por objetivo:** el evaluador llena 9: objetivo, palanca, mínimo, meta, supera, unidad, sentido, peso y resultado (`FormularioEvaluacion.jsx`).
- **Validación:** `utils/evaluacionValidacion.util.js` y su espejo `frontend/src/evaluacionValidacion.js`. Exigen números finitos normalizados a 2 decimales, metas en orden estricto según el sentido (vacías solo en borrador), peso mayor que 0 y como máximo 100, y suma exacta en el momento de marcar lista.
- **Base:** `detalle_objetivos` tiene los CHECK del lote 1 (`lote1_metas`, `lote1_peso`, los de NaN y `lote1_textos`). Los umbrales son `NUMERIC(12,2)`.
- **`activar()`:** crea las evaluaciones nuevas (`nuevas`) y les copia el catálogo de competencias. Los objetivos nacen vacíos.

## 2. Qué llena el evaluador

En la tarjeta de cada objetivo quedan visibles **cinco campos**:

| Campo | Control |
|---|---|
| Nombre | Texto (obligatorio, como hoy) |
| «¿Más es mejor o menos es mejor?» | Dos botones: **Más es mejor** (`directa`) / **Menos es mejor** (`indirecta`) |
| Meta | Número |
| Peso (%) | Número |
| Resultado alcanzado | Número |

**«Más detalles»** (plegable, cerrado por defecto) contiene:
- palanca y unidad, ambas opcionales;
- los **umbrales calculados**, solo de lectura: «Mínimo: 80 · Supera: 120 (calculados a partir de la meta)»;
- el botón **«Ajustar manualmente»**. Al pulsarlo, mínimo y supera pasan a ser editables y el objetivo queda en modo `manual`. Con **«Volver al cálculo automático»** se vuelve a calcular.

El puntaje, el ponderado y el subtotal se siguen mostrando como hoy.

## 3. Cálculo de mínimo y supera

**Parámetros** (los configura el admin): `pct_minimo` (80 por defecto) y `pct_supera` (120 por defecto), en porcentaje, con `0 < pct_minimo < 100 < pct_supera ≤ 500`.

| Sentido | Mínimo | Supera | Ejemplo con meta 100 | Ejemplo con meta 40 min |
|---|---|---|---|---|
| **Más es mejor** (`directa`) | `meta × pct_minimo / 100` | `meta × pct_supera / 100` | 80 · 100 · 120 | — |
| **Menos es mejor** (`indirecta`) | `meta × 100 / pct_minimo` | `meta × 100 / pct_supera` | 125 · 100 · 83,33 | 50 · 40 · 33,33 |

**Por qué la regla inversa es el recíproco** (decisión O1):
- Con «menos es mejor», el cumplimiento habitual se mide como `meta / resultado`, igual que con «más es mejor» se mide `resultado / meta`.
- Con el recíproco, el 80% mínimo y el 120% de supera significan **el mismo grado de cumplimiento en los dos sentidos**: entregar en 50 minutos con meta 40 es cumplir el 80%.

  | Sentido | Umbral | Valor | Cumplimiento |
  |---|---|---|---|
  | Más es mejor | Mínimo | 80 | 80 / 100 = 80% |
  | Menos es mejor | Mínimo | 50 | 40 / 50 = 80% |
  | Menos es mejor | Supera | 33,33 | 40 / 33,33 = 120% |
- **Alternativa descartada:** el «espejo» (`meta × (2 − 0,80)` = 1,20 × meta y 0,80 × meta) es más simple de explicar, pero el 80% deja de significar lo mismo en ambos sentidos: con 48 minutos el cumplimiento sería el 83%.
- Si prefieres el espejo, solo cambia esta fórmula.

**Reglas para que lo calculado cumpla siempre las invariantes del lote 1:**
1. **Redondeo:** cada umbral se normaliza con la misma `decimal(…, 2)` del lote 1, mitades alejándose de cero, antes de guardarse o compararse.
2. **Solo con meta mayor que 0.**
   - Con meta 0 o negativa no hay cálculo automático: los porcentajes de 0 dan 0 (sin orden estricto) y, con negativos, invierten el orden.
   - Ese objetivo **exige el ajuste manual**. La interfaz lo dice («Con meta 0 o negativa, define el mínimo y el supera a mano») y abre los campos.
   - Es el caso típico de «cero incidentes», que es de «menos es mejor».
3. **Orden estricto después de redondear.** Si al redondear dos umbrales coinciden (metas muy pequeñas, por ejemplo 0,01), se trata igual que la meta 0: manual obligatorio, nunca un valor inventado.
4. **Rango:** si un umbral calculado se sale de `NUMERIC(12,2)` (por ejemplo, meta 9 000 000 000 × 120%), se rechaza con 400 y se indica ajustar a mano.
5. **En borrador**, sin meta, mínimo y supera quedan vacíos, como hoy. **Al marcar lista** se exigen los tres valores, igual que hoy.

**Una sola implementación**, pura: `backend/src/utils/umbrales.util.js` (`calcularUmbrales(meta, sentido, pcts)` devuelve `{ minimo, supera }` o `{ manual: motivo }`), con su espejo `frontend/src/umbrales.js` y un test de paridad, como `evaluacionValidacion`. El backend **recalcula siempre**: en modo automático ignora el mínimo y el supera que envíe el cliente.

## 4. Esquema y migración `db/migraciones/2026-10-30-objetivos-simples.sql`

| Tabla | Columna | Tipo y regla | Para qué |
|---|---|---|---|
| `config_empresa` | `pct_minimo_meta` | `NUMERIC(5,2) NOT NULL DEFAULT 80`, CHECK `> 0 AND < 100` | Configuración vigente (admin) |
| `config_empresa` | `pct_supera_meta` | `NUMERIC(5,2) NOT NULL DEFAULT 120`, CHECK `> 100 AND <= 500` | Ídem |
| `evaluaciones` | `pct_minimo_meta`, `pct_supera_meta` | Iguales, `NOT NULL DEFAULT` 80/120 | **Copia en la evaluación** de los porcentajes al crearla (decisión O3), con el mismo patrón que los pesos de sección: un cambio del admin a mitad de período no mueve los umbrales de las evaluaciones ya creadas |
| `detalle_objetivos` | `umbrales_modo` | `TEXT NOT NULL DEFAULT 'manual'`, CHECK `IN ('auto','manual')` | Si mínimo y supera se calculan o los fijó el evaluador |

- **Existentes:** todos los objetivos quedan en `manual` (por el DEFAULT) y **conservan sus umbrales guardados**. Ningún histórico se recalcula. Solo se recalcula si el evaluador pulsa «Volver al cálculo automático» en una evaluación editable.
- **Las evaluaciones existentes** reciben 80/120 por el DEFAULT. Solo se usan si alguien pasa uno de sus objetivos a automático.
- **Idempotente:** `ADD COLUMN IF NOT EXISTS` y CHECK con nombre (añadidos solo si no existen). No toca datos.
- **Los CHECK del lote 1 no cambian:** lo calculado los cumple por construcción (sección 3).

## 5. Cambios en el backend

- **`evaluacionValidacion.util.js` y su espejo:**
  - aceptan `umbrales_modo` (por defecto `auto` en objetivos nuevos);
  - en `auto` sustituyen mínimo y supera por lo calculado;
  - con meta menor o igual a 0 en `auto`, error de campo «define el mínimo y el supera a mano».
- **`evaluaciones.service::guardarParcial`:**
  - pasa a la validación los porcentajes **guardados en la evaluación**;
  - persiste `umbrales_modo`;
  - el motor calcula el puntaje con los umbrales resultantes, sin cambios.
- **`periodos.service::activar()`:**
  1. Copia `pct_minimo_meta` y `pct_supera_meta` vigentes en cada evaluación nueva. Ya lee `config_empresa` con `FOR SHARE` dentro de su transacción.
  2. **Precarga:** para las evaluaciones creadas en esta activación (`nuevas`, igual que el catálogo de competencias) con `usa_objetivos`, busca la **evaluación anterior de la misma cédula**.
     - **Cuál es la anterior:** la más reciente de un período anterior, por orden cronológico con la frecuencia guardada en cada período (`anio + (numero_periodo − 1) / periodos_por_anio`), en cualquier estado (decisión O4).
     - **Qué copia:** nombre, sentido, meta, peso, palanca, unidad y `umbrales_modo`, en el mismo orden.
     - **Mínimo y supera:** en `auto` se **recalculan** con los porcentajes de la evaluación nueva; en `manual` se copian tal cual.
     - **Qué nunca copia:** resultado, puntaje, ponderado ni comentario.
     - Se hace en JavaScript con `umbrales.util`, para no duplicar la fórmula en SQL, con `INSERT` en lote y el `client` de la transacción (regla VA-01).
     - Sin evaluación anterior, o si la anterior no tiene objetivos, la nueva nace vacía, como hoy.
     - **Reactivar no toca las evaluaciones en curso:** solo se precargan las `nuevas`.
     - Se cuenta en la respuesta y en la bitácora de `activar_periodo` (`objetivos_precargados`).
- **`empresa.service::actualizarCiclo`** (`PUT /config-empresa/frecuencia`, permiso `ciclo.configurar`, que es del admin): acepta `pct_minimo_meta` y `pct_supera_meta`, valida `0 < mínimo < 100 < supera ≤ 500` y lo deja en bitácora. Ruta y permiso no cambian; la matriz RBAC no cambia.
- **`GET /config-empresa` (público)** no los expone. Los recibe el formulario por la evaluación (copia guardada en ella) y el panel del admin por su lectura autenticada.

## 6. Cambios en el frontend

- **`FormularioEvaluacion.jsx`:**
  - la tarjeta de cinco campos y «Más detalles» (sección 2);
  - el cálculo en vivo con `frontend/src/umbrales.js` (lo autoritativo es el backend);
  - «Ajustar manualmente» y «Volver al cálculo automático»;
  - el aviso de meta 0 o negativa junto al campo;
  - «Agregar objetivo» crea el objetivo en `auto`;
  - las evaluaciones precargadas se ven igual, ya llenas salvo el resultado, con un aviso: «Precargado desde tu evaluación anterior: revisa metas y pesos».
- **Panel del admin (porcentajes):** está en `PanelAdmin.jsx`, que **no se toca**. La API queda lista y el cambio de interfaz se lista en la sección 8.

## 7. Dónde encaja la sugerencia de meta por IA (preparado, no implementado)

- **Contrato:** `GET /api/evaluaciones/:id/sugerencias-meta` (permiso `evaluaciones.editar`, mismo filtrado por evaluador) devolvería, por objetivo, `{ orden, meta_sugerida, fundamento }`.
- **Dónde se calcularía:** en el microservicio analítico, con una ruta nueva `/sugerencia-meta/{cedula}`. Tiene el historial de resultados frente a meta del mismo objetivo de esa persona (`detalle_objetivos` de sus evaluaciones cerradas, unidas por el nombre normalizado del objetivo) y su tendencia (`clasificaciones_tendencia`).
- **En la interfaz:** junto al campo meta, un enlace «Sugerencia: 105 (ver por qué)». Solo propone; **nunca cambia la meta sola** (el módulo analítico no decide).
- **En la precarga:** si la sugerencia existe, se mostraría junto a la meta copiada, no en su lugar.
- **En este plan:** nada de lo anterior se construye. Solo se deja el hueco en la tarjeta del objetivo, sin contenido, y se documenta el contrato.

## 8. Pendientes para el agente de Asignaciones, PanelAdmin y seed

| Archivo | Cambio | ¿Bloquea? |
|---|---|---|
| `PanelAdmin.jsx` | Dos campos en la configuración del ciclo: «Mínimo (% de la meta)» y «Supera (% de la meta)», enviados a `PUT /config-empresa/frecuencia` | No: rigen los 80/120 por defecto |
| `seed-demo.js` / `seed.py` | Ninguno obligatorio: por los DEFAULT, los objetivos sembrados quedan en `manual` (sus metas vienen del catálogo, no del 80/120) y las evaluaciones con 80/120. Opcional: generar la demo en `auto`, para que la precarga de 2026-Q4 recalcule | No |

## 9. Tests

| Tipo | Qué cubre |
|---|---|
| Unitario `umbrales.util.test.js` | Fórmula de los dos sentidos con los ejemplos de la sección 3. Meta 0, negativa y muy pequeña (manual obligatorio). Desbordamiento. Redondeo con mitades. **Propiedad:** con 2 000 metas y porcentajes aleatorios válidos, todo resultado automático cumple el orden estricto y es finito, o pide manual |
| Paridad | `umbrales.js` del frontend contra `umbrales.util.js` |
| `evaluacionValidacion` | Modo `auto` ignora el mínimo y el supera del cliente; `manual` los conserva; meta ≤ 0 en `auto` da 400 con el campo |
| `guardarParcial` | Usa los porcentajes guardados en la evaluación, no los vigentes. Un objetivo existente (`manual`) conserva sus umbrales al editar otro campo |
| `activar()` (base simulada) | Copia los porcentajes. Precarga desde la evaluación anterior correcta (orden cronológico, frecuencias mixtas) y en el mismo orden. Nunca resultado, puntaje ni comentario. `auto` se recalcula con los porcentajes nuevos y `manual` se copia. Sin anterior, vacía. Reactivar no toca las evaluaciones en curso |
| `actualizarCiclo` | Límites de los porcentajes y bitácora |
| e2e sobre PostgreSQL real | Migración dos veces (columnas, DEFAULT, CHECK, objetivos existentes en `manual` con los umbrales intactos). Activar un período con precarga real y los CHECK del lote 1 cumplidos. Guardar en `auto` y en `manual` |
| Build | Frontend |

## 10. Verificación manual en PostgreSQL (te la pediré al final)

1. **Migración:** dos veces sobre una base creada con el `schema.sql` de `43a9b48` y una vez sobre la nueva. Columnas, DEFAULT, CHECK; todos los objetivos existentes quedan en `manual` y sus umbrales no cambian (suma de control antes y después).
2. **CHECK:** fallan un porcentaje mínimo de 0 o 100, un supera de 100 o 501, y un `umbrales_modo` fuera de la lista. Lo calculado nunca viola `lote1_metas`, tampoco en los casos límite de la sección 3.
3. **Precarga:** activar con varias personas, una sin evaluación anterior y otra con historia de frecuencias mixtas.
   - Se copian exactamente los campos previstos.
   - Ningún resultado ni puntaje.
   - Reactivar no duplica.
4. **Concurrencia:** activar mientras el admin cambia los porcentajes. La evaluación usa un juego coherente (el `FOR SHARE` sobre la configuración).
5. **Histórico:** ninguna evaluación cerrada cambia de umbrales ni de puntaje tras la migración.

## 11. Decisiones que necesito antes de implementar

| # | Decisión | Recomendación |
|---|---|---|
| O1 | Fórmula de «menos es mejor» | **Recíproco** (`meta × 100 / pct`): el mismo % significa el mismo cumplimiento en los dos sentidos. Alternativa: espejo |
| O2 | Meta 0, negativa o tan pequeña que el redondeo rompe el orden | **Ajuste manual obligatorio**, con el aviso en el campo |
| O3 | Porcentajes vigentes o guardados en la evaluación | **Guardados en la evaluación al crearla** (como los pesos de sección) |
| O4 | Cuál es «la evaluación anterior» | **La más reciente de un período anterior, en cualquier estado**, por orden cronológico con la frecuencia de cada período |
| O5 | Objetivos existentes | **`manual`, con sus umbrales intactos**; se pasan a automático solo a mano |
| O6 | Porcentajes en el panel del admin | **Después, por el otro agente** (sección 8); mientras tanto, por la API |

**Cierre de la tarea:**
- Revisión con Codex según `CLAUDE.md`.
- Verificación manual en PostgreSQL, porque cambia el esquema, hay migración y cambia `activar()`.
- Avisaré de que hay que reconstruir con `-v`, o aplicar la migración, porque cambia `schema.sql`.
- Sin commit hasta tu aprobación.
