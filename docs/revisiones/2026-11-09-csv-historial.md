# Segunda revisión independiente de seguridad e integridad: csv-historial

Fecha: **2026-11-09**. HEAD completo: **9917d91b10c8e581c7607afeab73d12401c1f393**.

Alcance: **cambios sin commitear contra ese HEAD**, incluidos los archivos nuevos. Inventario mediante `git status --short`, `git diff HEAD`, `git diff HEAD --stat`, `git diff HEAD --numstat` y `git ls-files --others --exclude-standard`: 22 archivos modificados y 16 nuevos antes de crear este informe. Se leyeron los archivos afectados y sus dependencias pertinentes; las conclusiones de esta segunda pasada se restringen a las correcciones solicitadas. No se toma el informe anterior ni los comentarios como evidencia de ejecución.

## Foco solicitado (copia literal)

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> Segunda pasada: verificar SOLO las correcciones de los hallazgos del informe docs/revisiones/2026-11-08-csv-historial.md (cambios sin commitear, misma tarea).
> - CH-01: en db/schema.sql y db/migraciones/2026-11-09-historial-importado.sql, fn_historial_importado_valido y fn_evaluacion_sin_historial toman pg_advisory_xact_lock(173027, hashtext(cedula)) y rechazan con 0A000 fuera de READ COMMITTED. Verificar si esto cierra la carrera descrita (visibilidad en READ COMMITTED tras esperar el bloqueo dentro de una función plpgsql volátil), si se mantiene S1, si introduce riesgos de interbloqueo o de agotar la tabla de bloqueos en activar() (INSERT ... SELECT de cientos de filas), si algún camino existente escribe evaluaciones (cedula, periodo_id, anio, numero_periodo) con otro aislamiento, y si la nueva sonda de backend/tests/e2e/historial.pg.mjs (dos conexiones) prueba lo que dice.
> - CH-03: validación del id de lote en backend/src/services/cargaHistorial.service.js::eliminarLote y su test en backend/tests/cargaHistorial.service.test.js.
> - CH-04: patrón de pestañas en frontend/src/pages/Colaboradores.jsx::TarjetaCarga (tabIndex itinerante, flechas/Inicio/Fin, paneles montados con hidden) y si mantener montado CargaHistorial cambia algún comportamiento.
> - CH-02 NO se corrigió en esta tarea (queda para decisión): verificar únicamente si alguna corrección anterior lo agrava.

## Resultado

**1 hallazgo: 0 críticos, 0 altos, 0 medios y 1 bajo.** Las correcciones de producción examinadas no muestran una nueva vulneración de integridad; queda un falso positivo posible en la sonda que debería acreditar CH-01, cuya comprobación contra PostgreSQL real no pudo ejecutarse en este entorno.

CH-02 continúa pendiente del informe anterior, por decisión de alcance; no se vuelve a contar como hallazgo de esta pasada.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| CH2-01 | Baja | La sonda puede aprobar sin que la segunda conexión haya esperado el bloqueo | Ejecutado: sus tres aserciones pasan en una simulación donde la escritura empieza después del COMMIT y no existen bloqueos. Inferido: una demora de planificación o transporte permite ese mismo orden en PostgreSQL |

## CH2-01 — La sonda no acredita el solapamiento ni la causa de la espera

- **Severidad:** baja.
- **Ubicación:** `backend/tests/e2e/historial.pg.mjs:145`, especialmente `:147`–`:151`.
- **Defecto:** `otro.query(...)` inicia una petición asíncrona; esperar 700 ms y comprobar `!terminado` solo acredita que su promesa no terminó. No acredita que el servidor haya comenzado el UPDATE, ni que esté esperando el consultivo de la sesión A. Si B empieza después del COMMIT de A, el antiguo trigger sin serialización también ve el historial y devuelve 23514. La consulta final sin coincidencias también pasa en ese escenario secuencial. Por tanto, las tres aserciones pueden aprobar sin ejercitar la carrera que se pretende prevenir.
- **Reproducción ejecutada:** desde la raíz, `@' ... '@ | node` con el siguiente contenido. Extrae y ejecuta el bloque original de la sonda, sin modificar el repositorio. Sustituye exclusivamente las conexiones y los datos auxiliares por simulaciones; **no ejecuta PostgreSQL**. La demora de 900 ms hace que el UPDATE simulado comience después del COMMIT realizado tras 700 ms.

```javascript
const fs = require('fs');
const AsyncFunction = Object.getPrototypeOf(async function() {}).constructor;
const file = fs.readFileSync('backend/tests/e2e/historial.pg.mjs', 'utf8');
const start = file.indexOf('    const otro = new Client');
const end = file.indexOf('    ok(await (async () => {', start);
const body = file.slice(start, end);
let committed = false, executionAfterCommit = false;
const checks = [];
const su = { query: async (sql) => {
  if (sql === 'COMMIT') committed = true;
  return { rows: [] };
} };
class Client {
  async connect() {} async end() {}
  query(sql) {
    if (sql.startsWith('UPDATE evaluaciones')) {
      return new Promise((resolve, reject) => setTimeout(() => {
        executionAfterCommit = committed;
        reject(Object.assign(new Error('resultado importado'), { code: '23514' }));
      }, 900));
    }
    return Promise.resolve({ rows: [] });
  }
}
(async () => {
  await new AsyncFunction('Client', 'host', 'su', 'insertar', 'Z', 'P',
    'ok', 'uno', 'lote', body)(Client, 'simulado', su,
    () => 'INSERT simulado', { cedula: 'Z' },
    { evaluacion: 1, anio: 2025, numero_periodo: 3 },
    (cond, text) => checks.push({ ok: cond, text }), async () => ({ n: 0 }), 1);
  console.log(JSON.stringify({ assertions: checks.map(x => x.ok),
    executionAfterCommit, advisoryLocksImplemented: false }));
})();
```

Salida observada, código de salida 0:

```json
{"assertions":[true,true,true],"executionAfterCommit":true,"advisoryLocksImplemented":false}
```

- **Qué demuestra y qué no:** demuestra que las aserciones originales aceptan una ejecución secuencial sin ningún bloqueo. La respuesta 23514 y el conteo se suministran explícitamente en la simulación: no prueban el motor ni reproducen una corrupción real. La posibilidad de ese orden por demora de B se deduce del protocolo del test; no se observó una corrida PostgreSQL que diera el falso positivo.
- **Impacto concreto:** la evidencia automatizada puede declarar cerrada la carrera aunque se elimine o se rompa la serialización, si B no alcanza el trigger antes del COMMIT. El problema está en la capacidad de detección del test, no demuestra que la corrección SQL actual falle.
- **Corrección propuesta:** obtener el PID de B y, antes de confirmar A, esperar con un plazo acotado hasta observar desde A `pg_blocking_pids(pid_b)` conteniendo su propio PID y el bloqueo consultivo esperado en `pg_locks` (clase 173027, clave correspondiente, `granted = false`). Fallar si B termina prematuramente o vence el plazo. Después confirmar A y exigir 23514 y ausencia de coincidencias. Aplicar la misma barrera al sentido inverso; probar también INSERT de evaluación y los aislamientos rechazados. Una pausa fija no sustituye esa barrera.

## Lo comprobado sin hallazgos

### CH-01: corrección SQL y arquitectura

**Inspección y contraste documental, no ejecución PostgreSQL:** las dos funciones son PL/pgSQL y no declaran `STABLE` ni `IMMUTABLE`: son `VOLATILE` por defecto. El `PERFORM pg_advisory_xact_lock(...)` termina antes de la consulta que comprueba la otra tabla. En READ COMMITTED, esa consulta interna toma una instantánea nueva, posterior a la espera. No está limitada a la instantánea del INSERT/UPDATE exterior. Por eso el segundo escritor debe ver al ganador confirmado y rechazarlo; si el primero revierte, puede continuar. La justificación depende de las sentencias internas separadas, no de que mágicamente se renueve la instantánea de toda la sentencia exterior. Véase [volatilidad y visibilidad de funciones en PostgreSQL](https://www.postgresql.org/docs/17/xfunc-volatility.html).

Ambas funciones verifican `transaction_isolation` antes del consultivo y rechazan con 0A000 salvo `read committed`. El UPDATE del historial sigue rechazándose antes, con 23514: no introduce un camino de escritura en otro aislamiento. El trigger de evaluación cubre INSERT y UPDATE de las cuatro columnas de identidad indicadas. Se conserva el criterio trimestral de ambas consultas.

**S1, inspección y tests ejecutados:** `current_setting`, `pg_advisory_xact_lock` y `hashtext` están calificados con `pg_catalog`; las tablas y el enum con `public`; ambas funciones fijan `search_path = pg_catalog, public, pg_temp`. No se añadió `SECURITY DEFINER`. Los tests de `historialImportado.test.js`, incluidos en los 1816 aprobados, comparan las dos definiciones completas entre esquema y migración y pasan. No se detecta una contradicción nueva con las decisiones bloqueadas de `CLAUDE.md`. No se ejecutó una interposición real de objetos temporales ni se consultó `pg_proc`.

**Escritores y aislamiento, inspección:** `backend/src/config/db.js::tx` abre con `BEGIN`; no fija otro aislamiento. Los INSERT de evaluaciones están en `periodos.service.js::activar` y `datosMuestra.service.js`, además de `db/seed/seed.py` para el seed. No encontré un cambio de aislamiento en esos escritores. Psycopg2 usa el predeterminado del servidor; el seed no lo cambia. Las dos vistas previas CSV sí fijan REPEATABLE READ, pero son READ ONLY y no insertan evaluaciones. Las reasignaciones actualizan columnas del evaluador, no las cuatro columnas que disparan el nuevo trigger. Tampoco los cambios de estado, sello o puntajes disparan ese trigger por sí solos. Esto presupone el aislamiento predeterminado READ COMMITTED: no se verificaron opciones externas del servidor o del usuario SQL.

### CH-01: bloqueos, lotes y límites de capacidad

**Inspección:** `activar`, confirmar historial, borrar historial y marcar no sujeto comparten primero `(173026, 1)`; las activaciones y confirmaciones de la API no compiten entre sí por múltiples consultivos de persona porque ya están serializadas. La carga de personal toma períodos FOR SHARE y colaboradores EXCLUSIVE; no escribe la identidad de evaluaciones ni toma los nuevos consultivos. No encontré un ciclo nuevo entre esos caminos normales. `activar` y el servicio de historial acotan esperas con `lock_timeout = 5s` y traducen 40P01/55P03 a 409.

**Riesgo deducido y delimitado:** la solución no hace imposible todo interbloqueo para escritores SQL que omitan el protocolo del servicio. Dos transacciones que escriban personas A/B y B/A retienen el primer consultivo hasta terminar y pueden formar un ciclo al pedir el segundo. También puede cruzarse un escritor directo que ya retenga un consultivo con los bloqueos de período/FK de una activación. PostgreSQL debe abortar una transacción, conservando la integridad; no se ejecutó este escenario ni se atribuye una pérdida de datos. Para admitir escritores masivos externos, deben tomar el protocolo común antes de escribir o adquirir todas sus claves en un orden global consistente. El hash puede causar contención entre cédulas distintas por colisión, pero no permite que una misma cédula evite la exclusión. Véase [bloqueos explícitos e interbloqueos](https://www.postgresql.org/docs/17/explicit-locking.html).

**Capacidad deducida, sin prueba de carga:** se retiene un consultivo por hash distinto de cédula hasta el fin de la transacción, incluso en intentos descartados por `ON CONFLICT DO NOTHING`, porque el trigger es BEFORE INSERT. Repetir cédula en varios trimestres no crea una clave distinta. Una activación de unas 292 personas añade unas 292 claves; **64 no es un máximo rígido por transacción**. La reserva es compartida y depende de `max_locks_per_transaction` y `max_connections`; los consultivos comparten memoria con los bloqueos ordinarios. Cientos de claves no demuestran por sí solos agotamiento, pero tampoco son gratuitas: con muchos más sujetos o presión concurrente podría agotarse la reserva y abortar la operación. No se midieron configuración, ocupación o umbral real. [Documentación de la reserva compartida](https://www.postgresql.org/docs/17/explicit-locking.html#ADVISORY-LOCKS).

**Cobertura de la sonda, inspección:** usa dos conexiones reales y el rol `app_rw`; confirma el historial y espera 23514 al cambiar la cédula de una evaluación existente. Ese UPDATE alcanza el trigger nuevo, de modo que es una operación pertinente. Su rollback conserva la evaluación original y el `finally` retira el historial añadido para Z. Solo comprueba este sentido de la carrera; el ensayo de aislamiento adicional solo cubre insertar historial en REPEATABLE READ, como superusuario. No cubre el sentido inverso, INSERT de evaluación concurrente, SERIALIZABLE, READ UNCOMMITTED, capacidad masiva o interbloqueos. CH2-01 impide considerar probada la espera solo por esas aserciones.

### CH-03: identificador de lote

**Ejecutado con el servicio real y base simulada en Jest:** pasan los casos nuevos de `backend/tests/cargaHistorial.service.test.js`: `2147483648`, `9007199254740992`, `01`, `+1`, `1.0` y ` 1` dan 400 sin abrir transacción. El máximo `2147483647` alcanza la consulta y produce 404 en la base simulada. También pasan `0`, `1x`, motivos de 9/10 caracteres y borrado válido. La lectura del servicio confirma comprobación de entero seguro y tope INTEGER antes de `db.tx`. Esto cierra el desbordamiento de CH-03; no se afirma haber probado una respuesta HTTP con PostgreSQL real para esos límites.

### CH-04: teclado, paneles y permanencia del componente

**Ejecutado en memoria:** se extrajo del archivo real el cuerpo de `TarjetaCarga` anterior al JSX y se invocó `teclado` con `useState`/`useRef` simulados y espías de foco, sin React DOM. Secuencia: izquierda desde Personal → Historial; derecha → Personal; End → Historial; Home → Personal; dos derechas → Historial → Personal; Tab conserva Personal. Los seis eventos de navegación llaman `preventDefault`; Tab no lo llama. Se comprobaron así las decisiones del manejador, no el comportamiento nativo del navegador.

**Inspección:** solo la pestaña seleccionada tiene `tabIndex=0`; la otra, -1. Flechas, Home y End cambian selección y llaman `focus()` mediante la referencia del botón. Ambos paneles siempre existen, tienen `aria-labelledby`, sus pestañas apuntan a ellos mediante `aria-controls` y el inactivo usa `hidden`. No encontré CSS que anule ese atributo. Los botones nativos conservan Enter/Espacio y el panel visible permite foco con `tabIndex=0`. El defecto concreto de CH-04 queda corregido por lectura y por la ejecución parcial del manejador; falta navegador/lector de pantalla.

**Cambios de comportamiento deducidos:** `CargaHistorial` ahora se monta al abrir Colaboradores aunque Personal sea la pestaña visible. Su efecto inicial hace GET de lotes en ese momento; alternar pestañas ya no repite ese GET. Conserva archivo, previa, filtros, mensajes y motivo de borrado; una petición en curso sigue completándose oculta. Montarlo no importa, borra ni reclasifica automáticamente: esas acciones siguen en manejadores explícitos. La lista puede quedar antigua si cambia desde otra sesión; alternar ya no la refresca, y hace falta recargar la página o completar una operación local que invoque `cargarLotes`. Una previa conservada puede quedar antigua tras modificar Personal, pero confirmar recalcula el contexto y la huella y devuelve 409 si cambió el plan. No se encontró por ello una vía nueva de escritura inválida. No se ejecutaron dos pestañas del navegador ni dos operaciones frontend simultáneas.

### CH-02: únicamente ausencia de agravamiento por las correcciones

**Inspección:** no cambian por estas correcciones la clave de upsert `(cedula, hasta_periodo)`, el listado de clasificaciones ni la lógica de reclasificación después de cargar/borrar. El montaje de `CargaHistorial` solo consulta lotes: no añade una llamada a clasificar. Mantener una operación explícita en curso al ocultar su panel no añade otra operación al volver a mostrarlo. No encontré que CH-01, CH-03 o CH-04 agraven el defecto anterior. **CH-02 sigue abierto**; esto no valida tendencias después del borrado ni resuelve su vigencia.

## Validación realizada y límites

| Comando o verificación | Resultado observado |
|---|---|
| `git status --short`, `git rev-parse HEAD`, `git diff HEAD`, `git diff HEAD --stat/--numstat`, diffs por archivo y `git ls-files --others --exclude-standard` | HEAD e inventario indicados arriba; avisos de acceso al ignore global de Git, sin impedir inventariar los archivos mostrados |
| Lecturas completas mediante `Get-Content -Encoding utf8`, en tramos para archivos largos; búsquedas `rg` de aislamiento, escritores, consultivos y estilos | Inspección de los archivos nuevos y modificados, informe previo, plan y dependencias de transacciones, réplica, repositorios y clasificación; no es ejecución funcional |
| Desde `backend/`: `npm test -- --runInBand --coverage=false` | **54/54 suites, 1816/1816 pruebas, 0 snapshots, 36,783 s, salida 0**. Cobertura desactivada para evitar escribir artefactos en el repositorio; no son pruebas e2e de PostgreSQL |
| Desde `frontend/`: `npm run build -- --outDir "$env:TEMP/csv-historial-review-build-20261109" --emptyOutDir` | **Salida 1**, dos errores de esbuild al cargar configuración: `Cannot read directory "../../..": Access is denied` y `Could not resolve ... frontend\\vite.config.js`. No se llegó a compilar la aplicación; no se atribuye este fallo al cambio revisado |
| `docker version` | Cliente 29.8.0 disponible, daemon inaccesible: `permission denied ... npipe:////./pipe/docker_engine`; también acceso denegado a la configuración Docker del usuario |
| Sonda Node en memoria de CH2-01 | **3/3 aserciones aceptadas** con ejecución después del COMMIT y sin implementación de consultivos; simulación, salida 0 |
| Manejador de teclado extraído y ejecutado en Node | **7 eventos**, seis cambios de selección/foco y seis `preventDefault`; Tab no interceptado, salida 0 |
| `Test-Path -LiteralPath "$env:TEMP/csv-historial-review-build-20261109"` | `False`: el build fallido no creó el directorio de salida |

No se ejecutó `npm run test:rbac` porque el daemon Docker no era accesible. No se levantaron contenedores ni se conectó a la base de desarrollo. Quedan sin ejecución PostgreSQL: carrera con barrera real y en ambos sentidos, aislamientos, carga de cientos de filas, presión de memoria de bloqueos, interbloqueos, permisos efectivos e idempotencia de migración. Tampoco se ejecutaron pruebas Python, clasificación con scikit-learn, React DOM, navegador o lector de pantalla. No se extrapolan los 1816 tests a esas garantías.

No se modificó código, configuración, datos ni commits. No se crearon scripts o tablas temporales propios; las sondas se pasaron a Node por entrada estándar. El único archivo del repositorio escrito por esta revisión es **`docs/revisiones/2026-11-09-csv-historial.md`**.
