# Diagnóstico: selectores de competencias vacíos en evaluaciones con puntaje

Fecha: 2026-10-30. Estado: **DIAGNÓSTICO, sin corregir.**

## Síntoma
En la evaluación de Andrés Cevallos Vega, 2026-Q2, ED-1A2 (id 22, estado `lista`), la pestaña Competencias muestra «—» en los 24 selectores, aunque el puntaje de competencias es 3,79.

## Causa raíz
**Una comparación de tipos en el selector:** la API devuelve el puntaje de cada ítem como **texto con un decimal** (`"4.0"`), y el `<select>` compara ese texto con las opciones `"1"`…`"5"`, que no tienen decimal. No hay ninguna opción `"4.0"`, así que el selector controlado de React no encuentra coincidencia y muestra la primera opción, «—».

| Capa | Qué hay | Evidencia (ejecutada) |
|---|---|---|
| Base | `detalle_competencias.puntaje` es `numeric(3,1)`. La evaluación 22 tiene 24 ítems: 3 con 5,0, 14 con 4,0, 6 con 3,0 y 1 con 2,0 | `pg_typeof` y `format_type` en la base de desarrollo |
| API | `evaluacionesRepo.detalles(22)` devuelve `{"puntaje":"5.0"}` con `typeof` **`string`**. El driver `pg` entrega los `NUMERIC` como texto y no hay ningún `setTypeParser` en el backend | Ejecutado dentro del contenedor del backend |
| Texto de PostgreSQL | `(4::numeric(3,1))::text` = `"4.0"` | SQL |
| Selector | `FormularioEvaluacion.jsx:314`: `value={it.puntaje ?? ''}` frente a `<option value={n}>` con `n` de 1 a 5, que React convierte en `"1"`…`"5"` | Lectura del código |

Los datos están bien. El puntaje de la sección (3,79) se calcula con los valores reales; solo se ve mal el selector.

## Lo que NO es la causa
- **El lote 1 no lo introdujo.** El diff de `807df58` no toca el selector ni el tipo de la columna. El selector es así desde el primer commit (`87c4492`, 2026-07-27), y la columna es `NUMERIC(3,1)` desde entonces. El lote 1 añadió dos CHECK (`lote1_textos`, `lote1_finito`) a la tabla, sin cambiar su tipo.
- **El seed enlaza bien los ítems.** Los 528 ítems de la base coinciden con el catálogo de su formato en competencia, orden y descripción: 0 sin pareja. La pestaña agrupa y muestra las descripciones correctamente; lo único que falla es el valor del selector.

## Alcance

| Caso | ¿Se ve el bug? | Por qué |
|---|---|---|
| **Cerradas o `lista`** (2025-Q4 y 2026-Q2: 14 evaluaciones, 336 ítems con puntaje) | **Sí**, todos los selectores en «—» | Los valores llegan como `"4.0"` |
| **Nuevas** (2026-Q4, activado: 8 evaluaciones `en_progreso`, 192 ítems sin puntaje) | No, de momento | `null` muestra «—», que es lo correcto |
| **En curso, mientras se edita** | No | Al elegir, el estado local guarda un `Number` (4) y coincide con la opción. La respuesta del autoguardado no devuelve las competencias, así que no lo pisa |
| **En curso, al recargar o volver a abrir** | **Sí** | Lo guardado (4 → `4.0` en la base) vuelve como `"4.0"` y el selector aparece vacío. Inferido de la tabla anterior; no se escribió en la base de desarrollo para no alterar tus pruebas en curso |

**Consecuencias prácticas:**
- **Para el evaluador:** tras recargar, ve sus calificaciones como vacías y puede creer que no se guardaron.
- **No se pierden datos:** si cambia un ítem, el frontend reenvía todo el arreglo, y la línea 50 convierte cada `"4.0"` con `Number()`, así que los demás conservan su valor. Marcar lista valida con lo que hay en la base.
- **Hay riesgo de recalificar por error:** el evaluador puede volver a calificar creyendo que el campo está vacío.

**Otros campos `NUMERIC` en la misma pantalla** (pesos, metas, resultados y puntajes de objetivos) llegan también como texto (`"40.00"`, `"5.0"`), pero se muestran en `<input type="number">` o como texto, donde `"5.0"` se ve bien. No encontré otro `<select>` con valores numéricos.

## Corrección propuesta (no aplicada)

| Opción | Cambio | Pros | Contras |
|---|---|---|---|
| **A (recomendada)** | En el selector, normalizar el valor: `value={it.puntaje == null ? '' : String(Number(it.puntaje))}` | Mínima y local; no cambia la API | Solo arregla este selector |
| B | Que el repositorio devuelva números en `detalles` (`puntaje::float` o conversión en JS) | La API queda coherente para cualquier consumidor | Cambia el contrato de la respuesta: revisar frontend, PDF y tests que esperan texto |
| C | `pg.types.setTypeParser(1700, parseFloat)` global | Todos los `NUMERIC` pasan a ser números | Cambio transversal (puntajes, pesos, metas de `NUMERIC(12,2)`): demasiado alcance para este bug, y roza la política decimal del lote 1 |

**Test propuesto:** un test del componente o de una función pura (`valorSelector`) que reciba `"4.0"`, `4`, `"4"` y `null` y devuelva `"4"`, `"4"`, `"4"` y `""`. El frontend no tiene arnés de tests: la función iría en un módulo puro con test en el backend, como `competencias.js`, o se añade un arnés mínimo. Además, verificarlo a mano en la evaluación 22 y en una de 2026-Q4 tras calificar y recargar.
