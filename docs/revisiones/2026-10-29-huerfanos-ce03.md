# Revisión independiente de seguridad e integridad: huérfanos CE-03

Fecha: **2026-10-29**. HEAD: **423b59cf24e6046c9659bfea913aae9b7581dc33**.

Alcance: cambios sin commitear contra ese HEAD, exclusivamente el ajuste CE-03 y las dependencias necesarias para verificarlo. Dashboard.jsx y package-lock.json se excluyeron expresamente. Los informes anteriores se consultaron como contexto, no como prueba de corrección. No se revisitan aquí CE-01, CE-02 o CE-04 salvo cuando son necesarios para analizar CE-03.

Foco solicitado, copiado literalmente:

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> SOLO el ajuste CE-03 (opcion a) sobre la tarea ya revisada en docs/revisiones/2026-10-29-correo-evaluador*.md: ocupar un correo al que apuntan evaluados huerfanos se rechaza. Ignorar Dashboard.jsx y package-lock.json.
> Archivos: backend/src/utils/evaluabilidad.util.js (mensajeEvaluadosHuerfanos), backend/src/services/asignaciones.service.js (evaluadosHuerfanosDe, rechazarSiHuerfanos), backend/src/services/usuarios.service.js (crear y actualizar), backend/src/utils/cargaColaboradores.util.js (rechazo en el bucle de validacion, evaluadorEnElArchivo), CLAUDE.md (regla y deuda planificada de la cedula del evaluador), y los tests: seguirCorreoEvaluador.test.js, cargaColaboradores.util.test.js y cargaColaboradores.service.test.js (casos CE-03), tests/e2e/evaluador.pg.mjs parte E.
> Revisar:
> - que los tres caminos (crear en Usuarios y Administradores, cambiar correo, alta o cambio de correo por CSV y sincronizacion) rechacen siempre que haya huerfanos, con la lista, y que ningun otro camino ocupe un correo (buscar en backend/src).
> - definicion de huerfano (sin dueno, mayusculas, la propia cuenta, cuentas inactivas, correos en el mismo archivo que cambian de dueno), la exencion en la replica (otro evaluador en una fila valida; repetir el mismo no exime) y la cascada en el bucle.
> - concurrencia: crear sin transaccion (justificacion de que no hay carrera practica) y actualizar bajo el bloqueo; que el 400 no deje nada escrito.
> - mensajes en espanol y sin datos de mas; detalle de la API.
> - si los tests prueban de verdad los tres caminos.

## Resultado

**2 hallazgos: 0 críticos, 1 alto, 0 medios y 1 bajo.** El rechazo funciona para huérfanos ya presentes en las operaciones habituales, pero la garantía no es completa: el alta manual permite una carrera y el generador de muestras omite el control.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| HC-01 | Alta | Un alta manual puede crear huérfanos entre la comprobación y la ocupación del correo | Intercalado ejecutado con servicios reales y almacenamiento simulado; viabilidad PostgreSQL inferida del código y esquema |
| HC-02 | Baja | Generar datos de muestra ocupa correos sin comprobar huérfanos | INSERT del servicio ejecutado con pool simulado; herencia de un huérfano preexistente inferida |

## HC-01 — El alta manual deja una carrera para crear y heredar huérfanos

- **Severidad:** alta.
- **Ubicación:** `backend/src/services/usuarios.service.js:147`, `backend/src/services/usuarios.service.js:153`, `backend/src/services/usuarios.service.js:164`; justificación incorrecta en `backend/src/services/asignaciones.service.js:196`.
- **Defecto:** `crear` comprueba el destino, lee al evaluador por correo y después inserta en autocommit. La lectura del evaluador no participa del bloqueo de `actualizar`/réplica. Un cambio de correo puede confirmarse antes del INSERT de ese colaborador; el seguimiento no ve una fila que aún no existe. El alta deja entonces un puntero huérfano nuevo. Esto refuta que los huérfanos solo puedan proceder de datos legados o SQL directo. Una segunda alta puede haber comprobado el correo liberado antes de que aparezca ese huérfano y ocuparlo después.
- **Reproducción ejecutada:** script Node por stdin desde la raíz, transcrito abajo. Ejecuta los servicios reales de usuarios, asignaciones y réplica; sustituye pool y repositorios por memoria con pausas deterministas. No ejecuta HTTP ni PostgreSQL.
- **Entrada e intercalado:** existe JEFE1 con `viejo@tipti.market`. A crea Ana con evaluador `viejo@tipti.market` y se pausa justo antes de insertar. B cambia JEFE1 a `nuevo@tipti.market` y termina el seguimiento (no hay Ana todavía). C inicia el alta de Nuevo con `viejo@tipti.market`, supera CE-03 porque aún no hay huérfanos y se pausa antes del INSERT. Se libera A: aparece Ana huérfana. Se libera C: Nuevo ocupa el correo y hereda a Ana.
- **Salida observada:** antes de ocupar, JEFE1 tiene `nuevo@tipti.market` y Ana apunta a `viejo@tipti.market` sin dueño. Al terminar, Nuevo tiene `viejo@tipti.market`, rol evaluador, y Ana conserva ese puntero. El script imprime **`Herencia: true`**; las tres llamadas terminan sin error.
- **Inferencia PostgreSQL:** las lecturas simples de `porCorreo` no retienen bloqueos hasta el INSERT posterior. El bloqueo EXCLUSIVE de B solo dura su transacción; A y C pueden insertar después del COMMIT. `correo_evaluador` es VARCHAR sin FK a un dueño; el índice único del correo no impide esta secuencia porque Ana y Nuevo tienen correos propios distintos. No se ha ejecutado esta carrera con conexiones PostgreSQL reales.
- **Impacto concreto:** CE-03 acepta una ocupación cuando ya existe un huérfano en el instante del INSERT. Al generar una evaluación futura para Ana con formato válido, el JOIN resolverá la identidad de Nuevo y le permitirá acceder a una evaluación que no le fue asignada expresamente. La generación y el acceso son consecuencias inferidas; no se ejecutaron en esta revisión. Se requieren operaciones administrativas concurrentes, no acceso anónimo.
- **Arquitectura:** contradice la regla nueva de `CLAUDE.md:226` y el supuesto usado para justificar el alta sin transacción. La deuda de identidad por contacto está descrita correctamente, pero esa descripción no elimina la carrera.
- **Corrección propuesta:** hacer el alta manual en una transacción que adopte el orden común períodos → colaboradores antes de validar destino y evaluador, y mantener ese bloqueo hasta el INSERT. Leer/validar al evaluador con ese mismo client; adaptar `repo.crear` para recibirlo, sin pedir conexiones adicionales al pool dentro de la transacción. Serializar solo la ocupación no basta: también hay que impedir el INSERT de un puntero validado contra un correo anterior. Auditar tras una escritura atómica y añadir una prueba de intercalado con PostgreSQL desechable.

### Script ejecutado para HC-01

En PowerShell, pasar este JavaScript mediante `@' ... '@ | node` desde la raíz. No crea archivos ni conexiones de base de datos.

```javascript
const path = require('path');
const root = path.resolve('backend/src');
const stub = (p, exports) => {
  const id = require.resolve(path.join(root, p));
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
const people = [{ cedula: 'JEFE1', correo: 'viejo@tipti.market',
  nombre_completo: 'Jefe', rol: 'evaluador', activo_app: true }];
const copy = x => x ? { ...x } : null;
const gates = {}, entered = {};
for (const n of ['Ana', 'Nuevo']) {
  gates[n] = {}; entered[n] = {};
  gates[n].wait = new Promise(r => gates[n].release = r);
  entered[n].wait = new Promise(r => entered[n].signal = r);
}
const client = { query: async (sql, p = []) => {
  if (/NOT EXISTS/.test(sql)) return { rows:
    people.some(c => c.correo.toLowerCase() === p[0].toLowerCase()) ? [] :
    people.filter(c => c.correo_evaluador?.toLowerCase() === p[0].toLowerCase()).map(copy) };
  if (/SELECT correo FROM/.test(sql) || /SELECT cedula, correo, nombre_completo/.test(sql))
    return { rows: people.filter(c => c.cedula === p[0]).map(copy) };
  if (/SELECT cedula FROM colaboradores/.test(sql)) return { rows:
    people.filter(c => c.correo_evaluador === p[0] && c.cedula !== p[1]).map(copy) };
  if (/^(SET|SELECT id|LOCK|INSERT INTO bitacora)/.test(sql.trim())) return { rows: [] };
  throw Error('SQL no simulado: ' + sql);
} };
stub('config/db.js', { query: client.query, tx: fn => fn(client) });
stub('config/env.js', { GOOGLE_ALLOWED_DOMAIN: 'tipti.market' });
stub('repositories/empresa.repo.js', {
  obtener: async () => ({ dominios_correo: ['tipti.market'] }) });
stub('services/sesion.service.js', { invalidar: () => {} });
stub('repositories/colaboradores.repo.js', {
  porCorreo: async correo => copy(people.find(c => c.correo.toLowerCase() === correo.toLowerCase())),
  porCedula: async cedula => copy(people.find(c => c.cedula === cedula)),
  actualizar: async (cedula, cambios) => {
    const c = people.find(c => c.cedula === cedula);
    Object.assign(c, cambios); return copy(c);
  },
  crear: async d => {
    entered[d.nombre_completo].signal(); await gates[d.nombre_completo].wait;
    const c = { cedula: d.nombre_completo, activo_app: true, ...d };
    people.push(c); return copy(c);
  }
});
const u = require(path.join(root, 'services/usuarios.service'));
const actor = { correo: 'admin@tipti.market' };
(async () => {
  const a = u.crear(u.POLITICAS.usuarios, { correo: 'ana@tipti.market',
    nombre_completo: 'Ana', rol: 'lectura', correo_evaluador: 'viejo@tipti.market' }, actor);
  await entered.Ana.wait;
  await u.actualizar(u.POLITICAS.usuarios, 'JEFE1', { correo: 'nuevo@tipti.market' }, actor);
  const b = u.crear(u.POLITICAS.usuarios, { correo: 'viejo@tipti.market',
    nombre_completo: 'Nuevo', rol: 'evaluador' }, actor);
  await entered.Nuevo.wait;
  gates.Ana.release(); await a;
  console.log('Antes de ocupar:', JSON.stringify(people));
  gates.Nuevo.release(); await b;
  console.log('Resultado:', JSON.stringify(people));
  console.log('Herencia:', people.find(c => c.cedula === 'Ana').correo_evaluador ===
    people.find(c => c.cedula === 'Nuevo').correo);
})().catch(e => { console.error(e); process.exitCode = 1; });
```

## HC-02 — El generador de muestras omite CE-03

- **Severidad:** baja, por estar limitado a instalaciones fuera de producción y a correos generados, no arbitrarios.
- **Ubicación:** `backend/src/services/datosMuestra.service.js:391`; ruta en `backend/src/routes/index.js:155`.
- **Defecto:** la búsqueda de productores encontró un tercer INSERT de colaboradores, además de usuarios y réplica. `cargarConfiguracionTipti` inserta 292 personas sin consultar huérfanos ni pasar por el nuevo control. Solo comprueba que no exista el formato `ED-1A2`. Esa ausencia no garantiza que no haya colaboradores previos con punteros a esos correos. Es una omisión preexistente que el ajuste CE-03 no cubre; no se atribuye la introducción de ese INSERT al diff.
- **Reproducción:** en una base desechable fuera de producción, sin `ED-1A2`, conservar un colaborador con `correo_evaluador` igual al correo generado para uno de los evaluadores de muestra; ejecutar `POST /api/datos-muestra/generar` con el rol autorizado. El generador no consulta ese puntero y ocupa el correo. La coincidencia depende de los datos aleatorios; el script siguiente fija la semilla solo en su proceso para producir un caso reproducible.
- **Ejecución observada:** se ejecutó el servicio real dos veces contra un pool simulado, con la misma semilla. La segunda ejecución emitió 292 INSERT de colaboradores, incluido `{cedula:"1710001600",correo:"luis.vega274@tipti.market",rol:"evaluador"}`, sin ejecutar ninguna consulta de huérfanos. Hubo 365 consultas en esa ejecución. El objeto de huérfano del script documenta la entrada que colisionaría: no se cargó en PostgreSQL ni se probó el endpoint HTTP. La herencia de una fila real preexistente es inferida del INSERT sin control y de la resolución por correo.
- **Impacto concreto:** en desarrollo o demostración con datos previos, un evaluador de muestra puede adquirir evaluados existentes sin rechazo ni decisión expresa. No afecta a la ruta de producción, que no se monta.
- **Arquitectura:** la afirmación universal de `CLAUDE.md:226` no se cumple en este productor. No hay una excepción documentada para datos de muestra en esa regla.
- **Corrección propuesta:** validar también las ocupaciones del generador, con la misma coordinación transaccional, o limitar explícitamente la carga de personas de muestra a una base sin colaboradores operativos. Evitar escrituras parciales si uno de los correos no es utilizable.

Script ejecutado mediante stdin, desde la raíz; no escribe archivos:

```javascript
const path = require('path'); const root = path.resolve('backend/src');
const stub = (p, exports) => {
  const id = require.resolve(path.join(root, p));
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
let inserted = [], queries = 0;
stub('config/db.js', { query: async (sql, p = []) => {
  queries++;
  if (/INSERT INTO colaboradores/.test(sql))
    inserted.push({ cedula: p[0], correo: p[2], rol: p[11] });
  return { rows: /RETURNING id/.test(sql) ? [{ id: 1 }] : [] };
} });
stub('repositories/config.repo.js', Object.fromEntries(
  ['crearFormato', 'reemplazarPonderaciones', 'reemplazarCompetencias'].map(n => [n, async () => {}])));
stub('repositories/empresa.repo.js', { obtener: async () => ({ frecuencia_evaluacion: 'trimestral' }) });
stub('services/motor.service.js', {});
const svc = require(path.join(root, 'services/datosMuestra.service'));
const random = Math.random; let seed;
const reset = () => { seed = 12345; Math.random = () => {
  seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646;
}; };
(async () => {
  reset(); await svc.generar('admin@tipti.market');
  const target = inserted.find(c => c.rol === 'evaluador').correo;
  inserted = []; queries = 0;
  const orphan = { cedula: 'HUERF01', correo_evaluador: target };
  reset(); await svc.generar('admin@tipti.market');
  console.log(JSON.stringify({ huerfano: orphan,
    cuentaInsertada: inserted.find(c => c.correo === target),
    insertados: inserted.length, consultas: queries, validacionHuerfanos: false }));
})().catch(e => { console.error(e); process.exitCode = 1; })
  .finally(() => { Math.random = random; });
```

El campo `validacionHuerfanos:false` es una anotación del script; la evidencia de ausencia del control es la lectura del servicio, no ese booleano constante.

## Lo comprobado sin hallazgos

- **Alta y cambio manual frente a huérfanos ya existentes:** los cuatro casos parametrizados de `seguirCorreoEvaluador.test.js` ejecutados cubren crear y actualizar en Usuarios y Administradores. Comprueban 400, lista con cédula y nombre y ausencia de llamada a crear/actualizar. El cambio comprueba el destino después del LOCK y antes de formato, evaluador y actualización de persona. La creación consulta antes de pedir la cédula sintética o insertar. Esto demuestra orden con mocks; no prueba exclusión concurrente ni rollback PostgreSQL.
- **Definición de huérfano:** lectura de `evaluadosHuerfanosDe`: usa `lower` en ambos correos, parámetros SQL y `trim` del destino; `NOT EXISTS` no filtra por rol o actividad del dueño. Una cuenta inactiva o sin rol sigue siendo dueña de su correo. Los evaluados inactivos también bloquean; no hay exclusión de la propia cédula que permita ocupar su correo evaluador huérfano. La consulta solo selecciona cédula y nombre. Estos detalles del SQL se verificaron por lectura, no ejecutando el predicado en PostgreSQL.
- **Réplica y cascada:** se ejecutaron los tests CE-03 del planificador y del servicio compartido. El plan rechaza un alta CSV, un cambio de correo con opciones de sincronización y repetir el mismo evaluador. Exime otro evaluador y vuelve a incluir al huérfano si se rechaza su fila. Además, un script propio ejecutó diez casos: alta CSV con mayúsculas, alta con origen sincronizado, cambio CSV, evaluado inactivo, propia cuenta, dueño inactivo, exención válida, repetición del mismo, cascada por dependencia inexistente en una tercera fila y cambio de dueño en el mismo archivo. Los diez dieron el resultado esperado. El último se rechaza por colisión con el dueño local, aunque ese dueño también cambie de correo en el archivo.
- **Rechazo y aplicación compartida:** el test CE-03 de servicio ejecutado confirma CSV y comprueba que no se crea la fila rechazada; ejecuta también sincronización con una fuente temporal que repite el correo huérfano y verifica que la nueva cuenta no aparece. Los registros previos permanecen en memoria. Por lectura, ambos caminos recalculan el plan bajo el mismo bloqueo antes de `aplicarPlan`; las filas rechazadas no tienen `aplicar` y no entran en su primera pasada. El resto de filas válidas y la bitácora sí pueden escribirse: «fila rechazada» no implica rollback de toda la sincronización.
- **Mensajes y API:** `mensajeEvaluadosHuerfanos` es compartido, está en español, incluye la indicación de reasignar y limita la lista textual a diez cédulas. Se comprobó ejecutando el caso de doce: aparecen CED0 a CED9 y «y 2 más», no CED10. El error manual añade `detalle.evaluados_huerfanos` completo con solo cédula y nombre; `errorHandler` lo devuelve como `{error,detalle}` con 400. No expone google_sub, generación de sesión, notas ni puntuaciones. CSV/sincronización incluyen cédulas en el motivo, sin nombres adicionales del huérfano. No se detectó interpolación de datos de entrada en SQL en este ajuste.
- **Bloqueo de actualización:** por lectura del servicio y los tests de orden ejecutados, se toman períodos FOR SHARE y tabla EXCLUSIVE, se relee el correo y se comprueba el destino antes de escribir. `db.tx` implementa ROLLBACK al lanzar un error. La garantía de no escribir al rechazar un destino ya huérfano está respaldada por ese orden; no se afirma una prueba de atomicidad contra PostgreSQL.
- **Arquitectura documentada:** la deuda de guardar cédula distingue correctamente el contacto en colaboradores de la identidad ya guardada en evaluaciones/historial. No se cambió esquema ni se reescribieron snapshots mediante CE-03. Los incumplimientos de la regla nueva se concretan en HC-01 y HC-02.

## Validación realizada y límites

- Se ejecutaron `git status --short`, `git rev-parse HEAD`, `git diff HEAD --stat`, diffs por archivo y un diff general excluyendo Dashboard/package-lock y archivos ya consultados. Se leyeron completos los archivos del foco CE-03, incluidos los dos tests nuevos que no aparecen en `git diff HEAD`, y las dependencias de escritura y manejo de errores. Se usaron `Get-Content -Encoding UTF8`, lecturas por fragmentos para recuperar salidas truncadas y búsquedas `rg` de INSERT/UPDATE, llamadas y correos en `backend/src`. No se encontró AGENTS.md con la búsqueda realizada.
- Inventario inicial: **19 modificados y 4 nuevos**. Durante la revisión apareció además `backend/tests/e2e/outbox.pg.mjs` modificado por trabajo ajeno; se inspeccionó su diff, que adapta la preparación de la prueba al rechazo CE-03. Esta revisión no hizo esa modificación. Los dos informes anteriores nuevos se trataron como contexto. La auditoría sustantiva se limita al ajuste solicitado, no certifica todos los cambios de otras tareas presentes en el árbol.
- Desde `backend/`: **`npm test -- --coverage=false --runInBand --cache=false`**, salida **0**, **36/36 suites y 1133/1133 tests**, **0 snapshots**, **23,975 s** según Jest. Se desactivaron cobertura y caché para evitar artefactos. Los mensajes de configuración insegura y rechazos OAuth corresponden a casos negativos que pasaron.
- Scripts por stdin: **1 intercalado de HC-01**, **2 ejecuciones con semilla de HC-02** y **10 comprobaciones independientes del planificador**. El primer intento de una undécima comprobación, sobre el límite del mensaje, falló porque el pipe PowerShell convirtió la tilde del literal a `?`; se repitió ese caso con `\u00e1` y pasó. No se atribuye ese fallo al producto. Los scripts no crearon archivos, tablas ni bases.
- `docker version --format '{{.Server.Version}}'`: salida **1**, acceso denegado a la configuración y al pipe `docker_engine`. No se ejecutó `npm run test:rbac`, no se levantó ni destruyó ninguna pila y no se accedió a la base de desarrollo.
- **Cobertura real de los tests:** los tests de usuarios sustituyen repositorio/pool, incluido el resultado de la consulta de huérfanos. No prueban su SQL. El `db.tx` de esos casos solo invoca el callback, por lo que no acredita rollback. Los tests del servicio CSV/sincronización sí simulan copia de trabajo y confirmación/reversión, sin aislamiento, índices o FK reales. La prueba denominada cascada CE-03 trae una fecha ya inválida; por sí sola no acredita cascada por rechazo posterior de dependencias; el script independiente sí ejerció una dependencia ausente que rechaza tres filas en iteraciones sucesivas.
- **E2E parte E, inspeccionado pero no ejecutado:** prueba alta de Usuarios y Administradores y cambio de correo en Usuarios con 400/lista; consulta que no se haya creado cuenta y que el correo no cambie. Para CSV solo hace vista previa y verifica fila rechazada; no confirma ese CSV. No contiene cambio de correo en Administradores, cambio CSV ni sincronización CE-03. Los tests unitarios/de servicio amplían parte de esa matriz, pero no hay evidencia ejecutada aquí de los tres caminos sobre PostgreSQL ni de concurrencia real.
- No se ejecutó build frontend porque el foco es exclusivamente backend/documentación CE-03. No se comprobó el renderizado de los mensajes ni la operación en navegador. No se enviaron correos, no se hicieron commits y no se modificaron código, configuración o datos. La única escritura deliberada de la revisión en el repositorio es este informe; no quedan temporales propios por eliminar.
