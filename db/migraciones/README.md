# Migraciones

`2026-11-09-ia-recomendaciones.sql` añade el bloque independiente de catálogo
semántico, fórmula fija v1, análisis/recomendaciones, decisiones/plan y eventos
HITL. Amplía versiones RF con ruta/huella de artefacto y corrige permisos de
escritura humana. Idempotente, sin borrar datos ni exigir `down -v`; equivalente
al bloque IA de `schema.sql`. Un RF legado sin artefacto verificable requiere
regeneración técnica dirigida antes de analizar. Revisión 2026-11-09: añade
`clasificaciones_tendencia.vigente` (CH-02; al crearla marca el horizonte más
reciente de cada persona y el próximo análisis lo recalcula), restringe el
INSERT de `analytics_ro` a sus columnas de salida y exige por triggers que el
plan solo contenga aprobaciones vigentes. Ver `docs/analitica-cursos.md`
y el informe de pruebas en `docs/revisiones/2026-11-09-ia-recomendaciones-resultado.md`.

Cambios de esquema para **bases que ya existen**, sin borrarlas (`down -v`).

- **`schema.sql` sigue siendo el estado completo** y es lo único que necesita
  una base nueva: el contenedor `db` lo aplica al inicializar el volumen, y la
  pila e2e también. Toda migración se refleja antes en `schema.sql`.
- Nombre: `AAAA-MM-DD-descripcion.sql`. El orden alfabético es el orden de
  aplicación.
- Cada archivo es **idempotente** (`IF NOT EXISTS`, `CREATE OR REPLACE`,
  `DROP ... IF EXISTS`) y va en una transacción: aplicarlo dos veces, o sobre
  una base creada con el `schema.sql` que ya lo incluye, no cambia nada.
- Se aplican a mano, como superusuario. Aún no hay registro de cuáles se
  aplicaron ni un runner automático.

## Aplicar una migración (desarrollo, Docker Compose)

```powershell
docker compose cp db/migraciones/2026-10-27-sesion-generacion.sql db:/tmp/migracion.sql
docker compose exec db psql -v ON_ERROR_STOP=1 -U postgres -d tipti_eval -f /tmp/migracion.sql
```

(Se copia el archivo al contenedor en vez de redirigirlo con `Get-Content |`:
Windows PowerShell 5.1 recodifica lo que entrega a un programa externo y
estropearía las tildes.)

Después, reiniciar el backend si el código nuevo depende del cambio:
`docker compose build backend; docker compose up -d backend` (sin
`--profile dev`, que relanzaría el seed y borraría los datos).

## Registro

`2026-10-30-no-sujeto-evaluacion.sql` añade la marca administrativa
`colaboradores.no_sujeto_evaluacion` (`NOT NULL DEFAULT FALSE`), de forma
transaccional e idempotente. Conserva todos los datos y no marca personas ni
reasigna evaluadores existentes. Aplicar antes de desplegar el backend nuevo.
No requiere borrar el volumen. La demo añade al gerente desde su seed; esta
migración no instala datos de demo en bases existentes.

| Archivo | Qué hace |
|---|---|
| `2026-10-27-sesion-generacion.sql` | Generación de sesión por cuenta y trigger que la incrementa (revocación de JWT, H1/H2 de la revisión 2026-10-21), con nombres calificados y `search_path` fijo (S1 de la revisión 2026-10-28). Invalida todas las sesiones abiertas una vez. |
| `2026-10-28-revocar-temporary.sql` | Quita `TEMPORARY` sobre la base a `PUBLIC`, `app_rw` y `analytics_ro` (S1 de la revisión 2026-10-28). |
| `2026-10-28-outbox-destinatario.sql` | Outbox: cédula del destinatario, contexto, estado `cancelado` con motivo (H3 de la revisión 2026-10-21). Cancela las pendientes de «evaluación lista» y las sin cuenta. **Aplicar con el backend detenido.** |
| `2026-10-29-catalogo-competencias.sql` | Catálogo de competencias: nombre único por formato (sin distinguir mayúsculas ni espacios) y nombres e ítems no vacíos. **Falla, sin cambiar nada,** si ya hay duplicados o vacíos, y dice cuáles. |
| `2026-10-29-dias-activacion-periodo.sql` | `config_empresa.dias_activacion_periodo` (30 por defecto, 0 a 366): hasta cuántos días después de su inicio se puede activar un período. No toca los períodos existentes. |
| `2026-10-29-origen-csv.sql` | Valor `'csv'` al final de `origen_colaborador` (altas de la carga CSV, a las que no alcanzan las bajas implícitas de la sincronización). No reetiqueta filas. |
| `2026-10-29-outbox-destinatario-no-permitido.sql` | Añade el motivo de cancelación `destinatario_no_permitido` al CHECK de la outbox (fuera de producción, destinatario fuera de `SMTP_DESTINATARIOS_PERMITIDOS`). Reemplaza la restricción en una transacción; la lista solo crece. |
| `2026-10-29-codigos-acceso.sql` | Tabla `codigos_acceso` (login por código de correo, `AUTH_MODE=correo`): hash del código, vencimiento de 10 min, 5 intentos, un vigente por cuenta. Permisos de `app_rw`; `analytics_ro` sin acceso. No toca datos. |

| `2026-10-29-lote1-integridad.sql` | LOTE 1: rangos y finitud de pesos/puntajes/metas/resultados, textos, orden de metas, estado lista y coherencia período/snapshot. Amplía contribuciones a cuatro decimales. Transaccional e idempotente; **aborta con lista completa si encuentra violaciones**, sin sanear ni recalcular históricos. Probar primero en PostgreSQL desechable, nunca en la base compartida sin decisión explícita. |


## LOTE 1: diagnóstico y decisión antes de migrar (R4)

No aplicar esta migración a una base real sin diagnóstico previo, respaldo y una decisión
registrada por cada clase de violación. Ejecutar primero esta consulta de **solo lectura**
en una copia representativa; utiliza los mismos predicados del preflight. No corrige datos.
Una fila puede aparecer varias veces si incumple varias reglas. La lista vacía no sustituye
el preflight con bloqueo que vuelve a ejecutar la migración al aplicarla.

```sql
SELECT tabla, id, regla
FROM (
SELECT 'config_periodo' AS tabla, id, 'lote1_cadencia' AS regla FROM public.config_periodo WHERE NOT (periodos_por_anio = CASE frecuencia WHEN 'anual' THEN 1 WHEN 'semestral' THEN 2 WHEN 'cuatrimestral' THEN 3 WHEN 'trimestral' THEN 4 WHEN 'bimensual' THEN 6 WHEN 'mensual' THEN 12 END)
UNION ALL
SELECT 'evaluaciones' AS tabla, id, 'lote1_pesos' AS regla FROM public.evaluaciones WHERE NOT (peso_objetivos BETWEEN 0 AND 100 AND peso_competencias BETWEEN 0 AND 100 AND peso_objetivos + peso_competencias = 100 AND usa_objetivos = (peso_objetivos > 0) AND usa_competencias = (peso_competencias > 0))
UNION ALL
SELECT 'evaluaciones' AS tabla, id, 'lote1_puntaje_objetivos' AS regla FROM public.evaluaciones WHERE NOT ((puntaje_objetivos IS NULL OR (puntaje_objetivos BETWEEN 0 AND 5 AND (puntaje_objetivos IS NULL OR puntaje_objetivos <> 'NaN'::numeric))))
UNION ALL
SELECT 'evaluaciones' AS tabla, id, 'lote1_puntaje_competencias' AS regla FROM public.evaluaciones WHERE NOT ((puntaje_competencias IS NULL OR (puntaje_competencias BETWEEN 0 AND 5 AND (puntaje_competencias IS NULL OR puntaje_competencias <> 'NaN'::numeric))))
UNION ALL
SELECT 'evaluaciones' AS tabla, id, 'lote1_puntaje_final' AS regla FROM public.evaluaciones WHERE NOT ((puntaje_final IS NULL OR (puntaje_final BETWEEN 0 AND 5 AND (puntaje_final IS NULL OR puntaje_final <> 'NaN'::numeric))))
UNION ALL
SELECT 'evaluaciones' AS tabla, id, 'lote1_puntaje_al_cierre' AS regla FROM public.evaluaciones WHERE NOT ((puntaje_al_cierre IS NULL OR (puntaje_al_cierre BETWEEN 0 AND 5 AND (puntaje_al_cierre IS NULL OR puntaje_al_cierre <> 'NaN'::numeric))))
UNION ALL
SELECT 'evaluaciones' AS tabla, id, 'lote1_lista' AS regla FROM public.evaluaciones WHERE NOT (estado <> 'lista' OR (puntaje_final IS NOT NULL AND fecha_lista IS NOT NULL AND (NOT usa_objetivos OR puntaje_objetivos IS NOT NULL) AND (NOT usa_competencias OR puntaje_competencias IS NOT NULL)))
UNION ALL
SELECT 'evaluaciones' AS tabla, id, 'lote1_textos' AS regla FROM public.evaluaciones WHERE NOT ((observaciones IS NULL OR char_length(observaciones) <= 5000) AND (ultima_correccion_motivo IS NULL OR char_length(ultima_correccion_motivo) <= 1000))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_peso' AS regla FROM public.detalle_objetivos WHERE NOT (peso_objetivo > 0 AND peso_objetivo <= 100)
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_cumplimiento_minimo' AS regla FROM public.detalle_objetivos WHERE NOT ((cumplimiento_minimo IS NULL OR cumplimiento_minimo <> 'NaN'::numeric))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_cumplimiento_meta' AS regla FROM public.detalle_objetivos WHERE NOT ((cumplimiento_meta IS NULL OR cumplimiento_meta <> 'NaN'::numeric))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_cumplimiento_supera' AS regla FROM public.detalle_objetivos WHERE NOT ((cumplimiento_supera IS NULL OR cumplimiento_supera <> 'NaN'::numeric))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_resultado_alcanzado' AS regla FROM public.detalle_objetivos WHERE NOT ((resultado_alcanzado IS NULL OR resultado_alcanzado <> 'NaN'::numeric))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_puntaje' AS regla FROM public.detalle_objetivos WHERE NOT ((puntaje IS NULL OR (puntaje BETWEEN 0 AND 5 AND (puntaje IS NULL OR puntaje <> 'NaN'::numeric))))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_puntaje_ponderado' AS regla FROM public.detalle_objetivos WHERE NOT ((puntaje_ponderado IS NULL OR (puntaje_ponderado BETWEEN 0 AND 5 AND (puntaje_ponderado IS NULL OR puntaje_ponderado <> 'NaN'::numeric))))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_textos' AS regla FROM public.detalle_objetivos WHERE NOT (char_length(btrim(objetivo, chr(9) || chr(10) || chr(11) || chr(12) || chr(13) || chr(32) || chr(160) || chr(5760) || chr(8192) || chr(8193) || chr(8194) || chr(8195) || chr(8196) || chr(8197) || chr(8198) || chr(8199) || chr(8200) || chr(8201) || chr(8202) || chr(8232) || chr(8233) || chr(8239) || chr(8287) || chr(12288) || chr(65279))) > 0 AND (comentario IS NULL OR char_length(comentario) <= 2000))
UNION ALL
SELECT 'detalle_objetivos' AS tabla, id, 'lote1_metas' AS regla FROM public.detalle_objetivos WHERE NOT ((cumplimiento_minimo IS NULL OR cumplimiento_meta IS NULL OR (sentido = 'directa' AND cumplimiento_minimo < cumplimiento_meta) OR (sentido = 'indirecta' AND cumplimiento_minimo > cumplimiento_meta)) AND (cumplimiento_meta IS NULL OR cumplimiento_supera IS NULL OR (sentido = 'directa' AND cumplimiento_meta < cumplimiento_supera) OR (sentido = 'indirecta' AND cumplimiento_meta > cumplimiento_supera)) AND (cumplimiento_minimo IS NULL OR cumplimiento_supera IS NULL OR (sentido = 'directa' AND cumplimiento_minimo < cumplimiento_supera) OR (sentido = 'indirecta' AND cumplimiento_minimo > cumplimiento_supera)))
UNION ALL
SELECT 'detalle_competencias' AS tabla, id, 'lote1_textos' AS regla FROM public.detalle_competencias WHERE NOT (comentario IS NULL OR char_length(comentario) <= 2000)
UNION ALL
SELECT 'detalle_competencias' AS tabla, id, 'lote1_finito' AS regla FROM public.detalle_competencias WHERE NOT ((puntaje IS NULL OR puntaje <> 'NaN'::numeric))
UNION ALL
SELECT 'evaluaciones', e.id, 'lote1_periodo_snapshot' FROM public.evaluaciones e JOIN public.config_periodo p ON p.id=e.periodo_id WHERE (e.anio,e.numero_periodo) IS DISTINCT FROM (p.anio,p.numero_periodo)
) AS diagnostico
ORDER BY tabla, id, regla;
```

Para contextualizar los objetivos señalados (estado y sello de su evaluación):

```sql
SELECT o.id AS objetivo_id, o.evaluacion_id, e.estado, e.cerrada_en,
       o.objetivo, o.peso_objetivo, o.cumplimiento_minimo,
       o.cumplimiento_meta, o.cumplimiento_supera, o.resultado_alcanzado
FROM public.detalle_objetivos AS o
JOIN public.evaluaciones AS e ON e.id = o.evaluacion_id
ORDER BY o.evaluacion_id, o.orden;

SELECT id, estado, cerrada_en, puntaje_objetivos, puntaje_competencias,
       puntaje_final, puntaje_al_cierre, fecha_lista
FROM public.evaluaciones
WHERE puntaje_objetivos NOT BETWEEN 0 AND 5
   OR puntaje_competencias NOT BETWEEN 0 AND 5
   OR puntaje_final NOT BETWEEN 0 AND 5
   OR puntaje_al_cierre NOT BETWEEN 0 AND 5
   OR (estado = 'lista' AND (puntaje_final IS NULL OR fecha_lista IS NULL));
```

| Clase de dato | Decisión necesaria antes de aplicar |
|---|---|
| Objetivo vacío o peso cero/negativo en borrador sin sello | RRHH/evaluador decide completar o descartar la fila. Si se descarta, hacerlo con respaldo y bitácora que conserve identificador y contenido anterior. No ejecutar DELETE masivo automático |
| Pesos positivos cuya suma o flags/snapshot son incorrectos | Confirmar el formato y la distribución aprobados para ese período; corregir mediante operación auditada. No repartir ni renormalizar pesos automáticamente |
| Metas iguales/invertidas, NaN u otro dato crudo inválido | Confirmar el dato de origen y el sentido con su responsable; conservar antes/después en bitácora. No sustituir por cero ni inventar umbrales |
| Resultado o puntaje fuera de [0,5], incluida la regresión 5,01 | Si no está sellado, RRHH valida el recálculo y su traza. Si está sellado, decisión expresa de RRHH y procedimiento H8 de corrección; conservar el sello y el resultado oficial original. Si el oficial original viola la nueva restricción, detener la migración y acordar expresamente cómo conservar ese legado antes de modificarlo: el esquema propuesto no permite ese valor y no lo sanea |
| Lista sin fecha/puntajes o con detalles incompletos | Reconstruir desde evidencia verificable o reabrir con motivo y completar. No inventar fecha_lista ni convertir NULL en un puntaje ficticio |
| Cadencia o período/snapshot discordantes | Determinar el período correcto desde la evidencia histórica; corregir la relación duplicada con traza y revisar consumidores. No copiar la frecuencia vigente a históricos |
| Observaciones, comentarios o motivos demasiado largos | El responsable decide una versión resumida; conservar el original en la evidencia auditada. No truncar silenciosamente |

Estas decisiones requieren aprobación operativa, no están autorizadas por la ejecución del
LOTE 1. Volver a ejecutar el diagnóstico después de resolverlas. Aplicar luego el archivo
con `ON_ERROR_STOP=1`, en una ventana sin escritores y siguiendo las instrucciones generales.
Si falla, conservar la lista completa, hacer ROLLBACK si la sesión sigue abierta y resolver
las causas antes de reintentar. No desactivar constraints ni usar NOT VALID para eludirlas.
| `2026-11-09-historial-importado.sql` | Historial importado: tablas `historial_lotes` e `historial_importado` (resultados de trimestres anteriores por CSV, solo trimestral por CHECK, puntajes en [0,5] con 2 decimales, un resultado por cédula y trimestre), trigger que impide modificar una fila e importar para una cuenta de sistema, un no sujeto o un trimestre con evaluación real, y trigger que impide una evaluación en un trimestre ya importado. Borrado solo por el camino auditado: una fila solo con su lote completo (constraint trigger diferido) y el lote solo con su evento `eliminar_lote_historial` en la misma transacción. `app_rw` sin UPDATE; `analytics_ro` solo SELECT, más USAGE/SELECT de las dos secuencias, como en `schema.sql`. No toca datos ni exige detener el backend. |
| `2026-11-07-fases-periodo.sql` | Fases del período (`config_periodo.fase`), confirmación de objetivos, plazo de reapertura (`evaluaciones.plazo_edicion_hasta`, `config_empresa.dias_plazo_reapertura`), tres triggers de transición y bloqueo, y tipos y motivo nuevos en los CHECK de la outbox. **Aplicar con el backend detenido.** Período activo o cerrado: fase `evaluacion`. Se confirman por `'migracion'` las evaluaciones `lista`, selladas o con objetivos completos; las demás quedan sin confirmar (`NOTICE` con la lista del período activo). Las `reabierta` reciben hoy + 3 **sin correo**: para avisar con la fecha, «Extender plazo». No toca umbrales, puntajes, resultados ni sellos. El relleno solo corre si la columna `fase` no existía: reaplicarla no reconfirma lo desbloqueado. |
| `2026-10-30-objetivos-simples.sql` | Umbrales calculados desde la meta: `config_empresa.pct_minimo_meta`/`pct_supera_meta` (80/120), su copia en `evaluaciones` y `detalle_objetivos.umbrales_modo` (`auto`/`manual`) y `evaluaciones.objetivos_precargados`. Los objetivos existentes quedan `manual` con sus umbrales intactos; no toca puntajes. |
