# Revisión independiente de seguridad e integridad: bajas-muestra

Fecha: **2026-10-29**.

HEAD: `3e8ea6a497aaed4591e8d8298aea749520655af5`.

Alcance: cambios sin commitear contra ese HEAD, incluidos los archivos nuevos, identificados con `git status --short`, `git diff HEAD` y `git rev-parse HEAD`. El dictamen se limita al ajuste solicitado y sus dependencias; no reabre la revisión general de carga CSV ni la de origen CSV. Se leyeron completos los seis archivos del foco, además del uso de H en `rbac.e2e.mjs`, y se siguieron los caminos de lectura, escritura, gestión de usuarios y generación de muestra. No se aceptaron las cifras de comentarios, bitácoras o revisiones anteriores como evidencia de ejecución.

## Foco que se pidió revisar

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> SOLO el ajuste "las bajas implicitas de la sincronizacion excluyen es_muestra = true" (no re-revisar el resto de la carga CSV ni el ajuste de origen csv, ya revisados en docs/revisiones/2026-10-29-origen-csv.md). Archivos: backend/src/utils/cargaColaboradores.util.js (filtro de bajas implicitas), backend/src/services/replica.service.js (leerContexto con es_muestra; WHERE de la baja implicita y comprobacion de rowCount), backend/src/services/sincronizacion.service.js (comentario), y los tests nuevos: cargaColaboradores.util.test.js (caso es_muestra en el bloque origen), cargaColaboradores.service.test.js (dos tests de datos de muestra y el doble de la base), tests/e2e/carga.pg.mjs parte H (comprobacion de datos de muestra alrededor de la sincronizacion real de rbac.e2e.mjs).
> Revisar:
> - que la regla este en el planificador y en la escritura, y que ambas coincidan (incluido un contexto sin es_muestra o con NULL).
> - que una baja EXPLICITA (activo_app false en la fuente) siga alcanzando a una fila de muestra, y si eso es coherente con la regla.
> - que pasa con una fila de muestra que la fuente SI trae y se acepta: si deberia dejar de ser es_muestra (como csv -> sincronizado), y efectos en "eliminar datos de muestra" u otros consumidores de es_muestra.
> - otros caminos que lean el contexto o escriban bajas (carga CSV, gestion de usuarios, datos de muestra) y si quedan coherentes.
> - concurrencia: es_muestra leido en el plan frente al escrito bajo el bloqueo EXCLUSIVE.
> - si los tests cubren de verdad "generar datos de muestra + sincronizar -> los de muestra siguen activos".

## Resultado

**0 críticas, 0 altas, 1 media y 0 bajas.** La exclusión protege la muestra ausente, pero también protege indefinidamente una fila que la fuente ya aceptó y convirtió en datos corporativos; falta resolver esa transición. Las pruebas unitarias pasan; PostgreSQL y la e2e no pudieron ejecutarse por falta de acceso a Docker.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| BM-01 | Media | Una muestra actualizada por la fuente sigue exenta de las bajas posteriores | Ejecutado: planificador y escritor reales con cliente simulado; inferido: persistencia y efecto en autorización real |

## BM-01 — Una muestra aceptada por la fuente conserva una excepción permanente

**Severidad:** media.

**Ubicación:** `backend/src/utils/cargaColaboradores.util.js:350`. Relacionado: adopción en `backend/src/utils/cargaColaboradores.util.js:319` y UPDATE en `backend/src/services/replica.service.js:116`.

**Defecto:** la sincronización acepta una fila cuya cédula coincide con una muestra, modifica sus datos personales, correo y eventualmente rol, pero nunca elimina `es_muestra`. Esas filas nacen con origen `sincronizado`, de modo que tampoco hay una transición de origen que distinga la muestra inicial de la persona corporativa aceptada. Si en el siguiente ciclo esa persona desaparece de la fuente, la nueva exclusión la mantiene activa. La condición sigue tratándola como alguien que nunca estuvo en la fuente, aunque ya fue aceptada por ella.

**Reproducción ejecutada:** desde la raíz, se canalizó un here-string de PowerShell a `node`, sin crear archivos ni conectar con una base. Se llamó a `planificar`, después a `aplicarPlan` con un cliente simulado que aplicaba `persona` y `activo` a la fila en memoria, y finalmente a `planificar` con fuente vacía. Se sustituyó únicamente la dependencia de asignaciones en `require.cache` por `{}`; este caso no tiene cambios de formato ni evaluador. Entrada:

```js
const original = {
  cedula: '4000000001', nombre_completo: 'Ejemplo',
  correo: 'ejemplo@tipti.market', activo_app: true,
  origen: 'sincronizado', es_muestra: true, rol: null
};
const entrada = { fila: 1, crudo: {
  cedula: original.cedula, nombre_completo: 'Persona corporativa',
  correo: 'real@tipti.market', activo: true
}};
const opciones = {
  origen: 'sincronizado', reactivar: false, bajasImplicitas: true
};
// Contexto: colaboradores=[original], formatos=[], enCurso=[],
// dominios=['tipti.market'], rolesQuePuedenEvaluar=['evaluador','administrador'].
```

Salida observada (las aserciones de `node:assert/strict` terminaron con salida 0):

```json
{"caso":"muestra aceptada y luego ausente","accion":"modificacion","estado":{"cedula":"4000000001","nombre_completo":"Persona corporativa","correo":"real@tipti.market","activo_app":true,"origen":"sincronizado","es_muestra":true,"rol":null},"bajas_siguiente":0,"update_es_muestra":false}
```

Para reproducir el núcleo del defecto basta ejecutar, con esas constantes y contexto: `const p = planificar([entrada], contexto, opciones)`, fusionar `p.filas[0].aplicar.persona` sobre `original` y volver a planificar con `[]`. La inspección del escritor confirma que su UPDATE tampoco escribe la bandera. No se presenta esta simulación como ejecución SQL.

**Impacto concreto:** un registro ya actualizado con información corporativa permanece activo cuando el mecanismo normal de bajas por ausencia debería retirarlo. Si tiene rol de acceso, sigue siendo elegible para autenticación/autorización mientras no llegue una baja explícita o intervenga el administrador; este efecto de acceso se deduce del código de consulta de `activo_app`, no se probó mediante HTTP. El problema requiere coincidencia de cédula con una muestra y posterior aceptación de la fila. No afecta a todas las muestras ausentes ni equivale a crear usuarios arbitrariamente. La ruta de generación está deshabilitada en producción, lo que limita la exposición, pero no elimina la inconsistencia en entornos con muestra y fuente juntas.

**Corrección propuesta:** al aceptar una fila de la fuente que era muestra, decidir y aplicar explícitamente su conversión a dato real (`es_muestra=false`), incluso si no cambia otro campo. Incorporar el cambio al plan, acción, huella y auditoría y ejecutarlo bajo el bloqueo existente. No convertir filas rechazadas ni muestras ausentes; no quitar marcas de evaluaciones históricas. Alternativamente, si se decide que la muestra debe permanecer siempre sintética, rechazar la coincidencia con datos corporativos en vez de sobrescribirla conservando una excepción de muestra. Añadir el caso de dos sincronizaciones: aceptación y posterior ausencia.

**Arquitectura:** no se identificó una contradicción directa con una decisión bloqueada de arquitectura de `CLAUDE.md`. Sí queda incoherente la autoridad de la fuente hacia adelante descrita allí y en el servicio: se adoptan sus datos presentes, pero se ignora su posterior ausencia. La política específica de adopción de muestras no está documentada; la corrección requiere hacerla explícita.

## Lo comprobado sin hallazgos

### Protección en decisión y escritura

**Ejecutado:** la matriz independiente del planificador produjo:

| `es_muestra` del contexto | Bajas implícitas con fuente vacía |
|---|---:|
| `true` | 0 |
| `false` | 1 |
| `null` | 1 |
| `undefined` / propiedad no disponible | 1 |

**Lectura:** `leerContexto` selecciona `es_muestra` explícitamente (`replica.service.js:74`); el escritor usa `AND NOT es_muestra` y exige exactamente `rowCount === 1` (`:152-153`). En datos válidos de PostgreSQL, booleanos true/false, los dos predicados coinciden. El test nuevo que pasa una muestra en un plan inconsistente obtiene `rowCount: 0`, lanza error y comprueba conservación de actividad tras el rollback simulado; pasó en esta revisión.

**Diferencia de contrato, no defecto alcanzable demostrado:** `null !== true` en JavaScript permite planificar una baja, mientras `NOT NULL` en SQL produce valor desconocido y no selecciona la fila. El doble de base usa `if (c?.es_muestra)` y por tanto trata NULL/ausencia como false: no reproduce la lógica ternaria de SQL. Sin embargo, `db/schema.sql:354` declara `BOOLEAN NOT NULL DEFAULT FALSE`, y el lector real trae la columna; no se encontró un productor real de contexto incompleto en esta ruta. Si se elimina la propiedad solo del contexto simulado, el resultado SQL depende del booleano real de la fila. No se clasifica esta discrepancia como avería de producción sin una ruta que la alcance. Conviene validar el contrato o alinear explícitamente la semántica si se pretende admitir NULL; no cambiar el esquema para permitirlo.

### Baja explícita y otros caminos

**Ejecutado:** sobre la misma muestra, `activo:false` produce `accion:"baja"` y `aplicar.activo:false`. El test del bloque origen también lo comprueba. Es coherente con el foco: la excepción es por ausencia, no una inmunidad frente a una orden explícita.

**Lectura:** `adaptarFuente` convierte `activo_app:false` en `activo:false`; la rama explícita (`cargaColaboradores.util.js:312`) no consulta `es_muestra` y la escritura ordinaria tampoco la filtra. La carga CSV declara `bajasImplicitas:false` y puede desactivar explícitamente una muestra o reactivarla; la gestión de usuarios usa el estado solicitado sin esa excepción. El generador inserta `es_muestra=TRUE` y recibe el origen predeterminado `sincronizado`, precisamente el caso que corrige este ajuste. No se detectó una incoherencia adicional en estos caminos atribuible al filtro nuevo.

**Búsqueda de consumidores:** las búsquedas con `rg` en servicios, repositorios, rutas, scripts y esquema, y la búsqueda ampliada con `--hidden`, no localizaron una operación implementada de «eliminar datos de muestra» que borre colaboradores por esta bandera. Por tanto no se afirma pérdida de datos real ejecutada por ese mecanismo. Mantener la bandera tras la adopción deja la fila seleccionable por una futura limpieza basada en ella, pero ese riesgo futuro no se contabiliza como otro hallazgo. `evaluaciones.es_muestra`, `formatos.es_muestra` y `config_periodo.es_muestra` son marcas de entidades distintas: convertir un colaborador no debe reinterpretar esos snapshots.

### Concurrencia y cobertura real de las pruebas

**Ejecutado por Jest:** los tests de servicio verifican el orden de bloqueo, lectura y aplicación; el caso nuevo mantiene activas dos muestras ausentes y desactiva una fila ordinaria ausente. Otro caso fuerza una muestra dentro del plan y verifica rechazo por `rowCount` y rollback. Usan base simulada; no llaman al generador de muestra.

**Inferido del código, sin prueba de bloqueo real:** sincronización y confirmación CSV toman el EXCLUSIVE antes de `leerContexto`, dentro del mismo `db.tx`. No hay una segunda conexión para decidir o aplicar. El bloqueo de tabla impide que otro escritor cambie `es_muestra` entre la lectura y el UPDATE; un cambio anterior al bloqueo se lee después de obtenerlo. Si la comprobación de `rowCount` falla, la excepción llega al rollback de `db.tx`. Los errores de bloqueo conocidos se traducen a 409. Esto no sustituye una carrera ejecutada en PostgreSQL.

**Lectura de e2e, no ejecución:** `rbac.e2e.mjs` llama por HTTP a `/datos-muestra/generar` al preparar su base desechable. H guarda las cédulas de muestra activas antes de la sincronización real, exige conjunto no vacío y, después, verifica que todas sigan activas y que ninguna aparezca en bajas implícitas. Sí comprueba la secuencia generador real + sincronización real cuando se ejecuta esa suite. La fotografía se toma después de otras pruebas, que ya desactivan explícitamente alguna muestra; su garantía es sobre las activas en ese instante, no sobre todas las originalmente generadas. No cubre la adopción BM-01, ni NULL, ni una modificación concurrente específica de la bandera.

## Validación realizada y límites

| Comando / comprobación ejecutada | Resultado observado |
|---|---|
| `git status --short`, `git diff HEAD`, `git diff HEAD --stat`, `git rev-parse HEAD` | Inventario inicial: 19 archivos rastreados modificados y 17 entradas no rastreadas, una de ellas el directorio de fixtures; HEAD consignado arriba |
| `Get-Content -Encoding utf8` y búsquedas `rg` | Lectura de los archivos del foco y dependencias; localización de productores, consumidores y líneas citadas |
| `npm test -- --runInBand --coverage=false`, desde `backend/` | Salida 0; **34/34 suites, 1037/1037 pruebas**, 0 snapshots; 22,866 s |
| Here-string PowerShell canalizado a `node`, desde la raíz | Salida 0; adopción + ausencia, baja explícita y cuatro valores de bandera; salida reproducida arriba |
| `docker version` | Cliente disponible; acceso denegado al pipe `docker_engine` y a la configuración Docker; servidor inaccesible |

Se desactivó coverage para no generar informes dentro del repositorio. El cliente simulado de la reproducción registra el SQL y actualiza únicamente una fila en memoria; no verifica restricciones, triggers, revocación real ni bloqueos de PostgreSQL. No se ejecutó `npm run test:rbac` porque Docker no era accesible; no se levantó ni destruyó ninguna pila. No se consultó ni alteró la base de desarrollo.

No se ejecutó build de frontend ni verificación en navegador: el ajuste del foco es de backend. No se revalidaron migraciones ni el resto de la carga CSV u origen CSV, excluidos expresamente del dictamen. El inventario completo tiene más archivos modificados que los seis del foco; no se ofrece una certificación global de todos esos cambios. Algunos volcados amplios de diff/lecturas se truncaron y se completó por tramos la lectura del foco.

No se crearon archivos, tablas ni bases temporales propios de la revisión: el script independiente se ejecutó por entrada estándar. Los tests de sincronización eliminan sus directorios temporales mediante `afterAll`; la ejecución terminó normalmente. No se modificó código, configuración, fixtures ni bitácora ni se hicieron commits. El único archivo escrito por esta revisión es este informe.
