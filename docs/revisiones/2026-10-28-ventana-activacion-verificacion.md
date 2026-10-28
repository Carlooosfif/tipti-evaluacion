# Verificación independiente: ventana de activación, segunda ronda

Fecha: **2026-10-28**. HEAD completo: `eeacbbfce97cee275e3f1d4749e1ec4613973590`.

Alcance: cambios sin commitear contra ese HEAD, incluidos archivos nuevos. Segunda ronda limitada a las correcciones de VA-01 y VA-02 de `docs/revisiones/2026-10-28-ventana-activacion.md`, sus pruebas nuevas y la compatibilidad de empresa.repo. Se inventariaron los 21 archivos modificados/nuevos previos al informe mediante `git status --short` y `git diff HEAD`; los archivos nuevos se consultaron directamente. La lectura de los servicios, repositorio y pruebas se hizo sobre sus archivos completos, siguiendo db.tx, seccionesVigentes, encolar y el ejecutor e2e. No se repite la evaluación funcional completa de la ventana ni se aceptan las cifras de la bitácora como evidencia propia.

## Resultado

**1 hallazgo: 0 críticos, 0 altos, 1 medio y 0 bajos.** Las correcciones de producción de VA-01 y VA-02 resuelven los caminos identificados en la primera ronda según el código y las ejecuciones con dobles; la prueba e2e de VA-01 puede quedar esperando sin alcanzar la limpieza cuando aparece precisamente la regresión que intenta detectar. La concurrencia y el rollback efectivos en PostgreSQL no pudieron ejecutarse aquí.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| VAV-01 | Media | El plazo de la e2e concurrente no permite terminar ni limpiar ante bloqueo del pool | Ejecutado: fragmento real extraído del archivo, HTTP simulado sin respuesta y temporizador acelerado; consecuencias sobre Docker inferidas del ejecutor |

## VAV-01 — La prueba de bloqueo se bloquea después de vencer su plazo

**Severidad:** media.

**Ubicación:** `backend/tests/e2e/ventana.pg.mjs:143` y `backend/tests/e2e/ventana.pg.mjs:147`; relación con `backend/tests/e2e/rbac.e2e.mjs:129` y `backend/tests/e2e/rbac.e2e.mjs:158`.

**Condición y defecto:** si las 14 activaciones se quedan esperando por agotamiento del pool, Promise.race devuelve `plazo` a los 30 segundos. `ok(false, ...)` registra el fallo pero no lanza. A continuación se espera otro GET /periodos, que necesita el mismo pool bloqueado. El helper api usa fetch sin AbortSignal ni plazo propio. Promise.race tampoco cancela las activaciones originales. Por ello el plazo anunciado no acota esta prueba, ni hace que alcance su finally o el finally exterior que destruye la pila.

**Reproducción ejecutada:** desde `backend/`, enviar a `node` por stdin el siguiente JavaScript (`@' ... '@ | node` en PowerShell). Extrae el fragmento vigente, sin reescribirlo. Sustituye únicamente las peticiones por promesas pendientes y acelera el temporizador de 30 segundos a 1 ms; no usa red, PostgreSQL ni archivos temporales.

```js
const fs = require('fs');
const src = fs.readFileSync('tests/e2e/ventana.pg.mjs', 'utf8');
const start = src.indexOf('    const t0 = Date.now();');
const fragment = src.slice(start, src.indexOf('    // VA-02:', start));
const AF = Object.getPrototypeOf(async function () {}).constructor;
let finalizo = false, limpieza = false, peticiones = 0;
const fallos = [];
const comoAdmin = () => { peticiones++; return new Promise(() => {}); };
const ejecutar = new AF('comoAdmin', 'activoOriginal', 'ok', 'setTimeout', fragment);
(async () => {
  try {
    await ejecutar(comoAdmin, { id: 1 },
      cond => { if (!cond) fallos.push(1); }, cb => setTimeout(cb, 1));
    finalizo = true;
  } finally { limpieza = true; }
})();
setTimeout(() => console.log(JSON.stringify({
  peticiones, fallos: fallos.length, finalizo, limpieza
})), 100);
```

**Salida observada:** `{"peticiones":15,"fallos":1,"finalizo":false,"limpieza":false}`. Son las 14 activaciones y el GET posterior: venció el plazo, se anotó un fallo y la función siguió pendiente. El proceso de esta reproducción termina porque las promesas simuladas no mantienen sockets abiertos. Una primera extracción del fragmento falló con SyntaxError por el delimitador con tildes al pasar por PowerShell; se corrigió usando un delimitador ASCII y se obtuvo la salida anterior.

**Impacto concreto:** una regresión de VA-01 deja la suite sin resultado final y evita su destrucción normal de la pila desechable. Puede consumir el tiempo límite del trabajo de CI y dejar contenedores/volúmenes hasta una limpieza externa o la siguiente ejecución. Esto último es inferido de los finally del ejecutor; no se reprodujo con Docker. No es un nuevo bloqueo demostrado en el código de producción corregido.

**Corrección propuesta:** tratar el vencimiento como aborto inmediato, cancelar las peticiones HTTP pendientes y poner plazos también al GET y a las operaciones de restauración. El finally de ventana intenta restaurar por la misma API: limitar esas llamadas para que no impidan llegar al finally exterior que destruye Docker. Limpiar el temporizador cuando gana el lote. Comprobar el camino de plazo vencido con peticiones deliberadamente retenidas y verificar terminación con error y destrucción de la pila.

## Lo comprobado sin hallazgos

- **VA-01, ejecutor de activación — lectura y pruebas ejecutadas:** activar utiliza exclusivamente el client de db.tx para consultar/bloquear el período, leer la empresa, actualizar, generar evaluaciones y auditar. Las dos dependencias que consultan datos durante ese flujo reciben el mismo client: `configRepo.seccionesVigentes(..., client)` y `outboxRepo.encolar(client, ...)`; sus implementaciones consultan con él. Los errores 404, cerrado, ventana vencida y conflicto de activo salen de la misma transacción. No se identificó una adquisición adicional de conexión en ningún camino de activar. La prueba nueva comprueba el argumento client y FOR SHARE; las suites de outbox ejercitan además el encolado. Su alcance es de dobles, no de un pool real saturado.

- **Orden de bloqueos — inferencia del SQL:** activar toma primero FOR UPDATE en config_periodo y luego FOR SHARE en config_empresa. actualizarCiclo toma FOR UPDATE en config_empresa; su consulta de config_periodo es un SELECT ordinario, sin bloqueo de filas. No hay una espera inversa sobre la fila del período que cierre un ciclo entre estas dos operaciones. El UPDATE de empresa espera al SHARE de una activación ya admitida; si la edición obtiene antes el bloqueo, la activación espera y lee la fila actualizada bajo el aislamiento predeterminado. No se ejecutaron estas intercalaciones en PostgreSQL ni se extiende esta conclusión a toda combinación de operaciones del sistema.

- **Bloqueo e inyección — ejecutado con empresa.repo real y ejecutor SQL simulado:** cuatro entradas (`'FOR SHARE; SELECT 1'`, `'FOR UPDATE --'`, `{}` y `'for share'`) se rechazaron antes de consultar. Los únicos sufijos admitidos de bloqueo son las cadenas exactas FOR SHARE y FOR UPDATE. Se observaron cuatro consultas en total: obtener por defecto, actualizar por defecto y las dos lecturas con bloqueo permitido. Los parámetros del UPDATE fueron `["Marca","admin@x"]`; no se interpolan sus valores. La propiedad bloqueo no procede del body HTTP en los llamadores revisados.

- **VA-02, límite transaccional — ejecutado adicionalmente:** se cargaron los módulos reales empresa.service, empresa.repo y config/db, reemplazando únicamente pg.Pool en require.cache por un doble que prohíbe pool.query y registra client.query. Ante error `audit_failure` en el INSERT se observó `BEGIN → SELECT empresa → UPDATE empresa → INSERT bitacora → ROLLBACK → RELEASE`. Con empresa ausente: **404**, `BEGIN → SELECT empresa → ROLLBACK → RELEASE`, sin UPDATE. Con frecuencia distinta y período existente: **409**, `BEGIN → SELECT empresa → SELECT config_periodo → ROLLBACK → RELEASE`, sin UPDATE. Es verificación del flujo real de db.tx; no acredita por sí sola reversión de filas en un motor SQL.

- **VA-02, anterior concurrente y ambos campos — inferencia:** la lectura bajo FOR UPDATE precede al UPDATE y a las dos entradas de bitácora dentro de la misma transacción. Dos ediciones no pueden leer simultáneamente el mismo anterior bajo ese bloqueo; la segunda espera a la primera. Si falla la segunda auditoría cuando se mandan ambos campos, el error se propaga a db.tx, que solicita rollback de toda la operación. El 409 usa la frecuencia de la fila bloqueada y el año de zona.hoy. No se encontró contradicción con las decisiones de trazabilidad y configuración vigente de CLAUDE.md.

- **Compatibilidad — búsqueda y ejecución:** los llamadores existentes sin ejecutor de auth, usuarios, reportes, datosMuestra y empresa conservan la firma obtener(); marca y dominios conservan actualizar(cambios, usuario). Los parámetros nuevos están al final y sus valores predeterminados remiten a db. La ejecución directa del repositorio confirmó ambos valores predeterminados. Las 29 suites del backend pasan. No se afirma haber ejecutado cada endpoint contra una base real.

- **Pruebas unitarias nuevas — lectura:** los tres casos del bloque atomicidad comprueban argumentos del ejecutor/bloqueo, propagación del error y 404 antes del UPDATE. No prueban rollback SQL: db.tx ejecuta directamente el callback y empresaRepo está simulado. Además CLIENT.query delega en db.query, por lo que esas aserciones de bitácora no distinguen una llamada directa accidental a db.query de una llamada mediante CLIENT. La prueba unitaria de VA-01 también simula empresaRepo y devuelve cero formatos/evaluadores: comprueba el contrato con el repositorio, sin recorrer secciones/encolado reales. Son límites de cobertura; el código real se inspeccionó y el ensayo adicional de VA-02 prohíbe la vía pool.query.

- **Pruebas PostgreSQL nuevas — solo lectura:** las 14 llamadas exceden max=10 y exigen 200 en todas, pero no hay barrera que garantice saturación o una intercalación particular. El trigger e2e fuerza el fallo de la acción exacta y contrasta 500 con días todavía en 30; se elimina en un finally local y de nuevo en el exterior. Los dos cambios concurrentes contrastan dos eventos, encadenamiento de anterior/nuevo y valor final; no fuerzan que ambas lecturas compitan simultáneamente. Sin ejecutarlas no se dan por acreditados sus resultados.

- **Residuos — solo lectura:** en terminación ordinaria, el finally intenta quitar trigger y función, borrar el período insertado, devolver los días a 30 y restaurar el período original activo. Los fallos de restauración se silencian y no se verifica después el estado. No restaura exactamente todos los datos: quedan auditorías y efectos de los cierres/reaperturas (sellos/fechas), ya descritos en la primera ronda. No se cuentan otra vez como hallazgo; la pila completa es desechable y su ejecutor hace down -v salvo E2E_CONSERVAR=1. VAV-01 explica el camino nuevo que impide llegar a esa limpieza. Esta revisión no creó tablas, triggers ni datos.

## Validación realizada y límites

- Ejecutados `git status --short`, `git diff HEAD`, `git rev-parse HEAD`, búsquedas con rg, lectura con Get-Content en UTF-8 y consulta de líneas para las ubicaciones. HEAD permaneció igual. Se consultó CLAUDE.md y el informe anterior. No se hicieron commits ni modificaciones de código, configuración o datos.
- Desde backend: `npm test -- --runInBand --coverage=false`: **29/29 suites, 896/896 pruebas, 0 snapshots; 22,244 s; exit 0**. Se desactivó cobertura para evitar escribir archivos del repositorio. Las advertencias de consola de autenticación son salidas de pruebas que pasaron.
- Tres ensayos Node por stdin: **4/4 rechazos de bloqueo inválido y 4 consultas permitidas/default**; **3 escenarios de db.tx** (fallo de auditoría, 404 y 409); **1 reproducción del fallo de plazo** con el fragmento real de la e2e. Los dobles solo viven en memoria y desaparecen al terminar cada proceso; no hubo scripts temporales que borrar.
- `docker version`: cliente **29.8.0**, **exit 1**, acceso denegado al motor `docker_engine` (también a la configuración de Docker del usuario). No se ejecutó `npm run test:rbac` ni se accedió a la base de desarrollo.
- No se ejecutaron PostgreSQL, triggers, migraciones, bloqueo/serialización de filas, caída de conexiones ni concurrencia HTTP real. La verificación pendiente debe ejecutar las 14 activaciones, fallo del trigger y dos cambios concurrentes en la pila desechable; además, forzar el agotamiento para verificar el camino de limpieza de VAV-01. Las cifras de e2e de documentos previos no se atribuyen a esta revisión.
- No se ejecutaron build de frontend ni navegador: esta segunda ronda verifica las correcciones transaccionales y sus pruebas, sin cambios de interfaz respecto de la primera revisión.
