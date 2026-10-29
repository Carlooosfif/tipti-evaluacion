# Revisión independiente de seguridad e integridad: correo-evaluador

Fecha: **2026-10-29**. HEAD: **423b59cf24e6046c9659bfea913aae9b7581dc33**.

Alcance: cambios sin commitear contra ese HEAD, incluidos los dos archivos nuevos de pruebas. Se excluyeron expresamente `frontend/src/pages/Dashboard.jsx` y `frontend/package-lock.json`. Se leyeron completos los demás archivos modificados y los nuevos; se siguieron las dependencias necesarias de permisos, transacciones, carga, sincronización, propagación, esquema y manejo de errores. No se utilizó una bitácora como prueba de corrección.

Foco solicitado, transcrito literalmente:

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> SOLO esta tarea (cambios sin commitear; ignorar frontend/src/pages/Dashboard.jsx y frontend/package-lock.json, de otra tarea): un cambio de correo de una cuenta arrastra a sus evaluados, y nuevo motivo de no evaluable "evaluador_no_valido".
> Archivos: backend/src/services/asignaciones.service.js (seguirCambioDeCorreo, listar con roles), backend/src/services/usuarios.service.js (llamada en actualizar), backend/src/utils/cargaColaboradores.util.js (evaluados_siguen en el plan) y backend/src/services/replica.service.js (paso 2b y su invariante), backend/src/utils/evaluabilidad.util.js, backend/src/repositories/colaboradores.repo.js (condicionEvaluadorValido, listarAsignables), backend/src/services/periodos.service.js (INSERT y aviso de no evaluables de activar), frontend/src/pages/Asignaciones.jsx y PanelAdmin.jsx, CLAUDE.md, y los tests: backend/tests/seguirCorreoEvaluador.test.js, evaluabilidad.util.test.js, cargaColaboradores.util.test.js y cargaColaboradores.service.test.js (casos nuevos), tests/e2e/evaluador.pg.mjs y su llamada en rbac.e2e.mjs.
> Revisar:
> - que TODO camino que cambia el correo de una cuenta existente arrastre a sus evaluados (buscar otros caminos en backend/src), dentro de la misma transaccion y despues de escribir el correo; y caminos que CREAN una cuenta con un correo al que apuntan punteros huerfanos.
> - seguirCambioDeCorreo: caso cuenta que no puede evaluar (puntero sin aplicarEvaluador), mayusculas, la propia cuenta, bitacora, propagacion al periodo activo, bloqueo FOR UPDATE y orden de bloqueos frente a activar() y a la carga CSV (interbloqueos).
> - la replica: que la lista evaluados_siguen del plan coincida con lo que se aplica (asignaciones explicitas del archivo, filas rechazadas, varias cuentas que cambian de correo en el mismo archivo, sincronizacion con bajas implicitas), y que la huella la fije.
> - evaluador_no_valido: que la funcion pura, la condicion SQL compartida, el INSERT de activar, el aviso de no evaluables y la pantalla de Asignaciones digan lo mismo (complementos exactos, NULLs, mayusculas, cuentas de sistema, uno mismo como evaluador); que nadie quede fuera de la generacion sin aparecer en el aviso.
> - cambios de comportamiento: el INSERT de activar ahora excluye evaluadores inactivos o sin permiso que antes generaban evaluacion; efecto en datos existentes.
> - si los tests prueban de verdad lo pedido: cambiar el correo de un evaluador -> sus evaluados lo siguen y el siguiente periodo los incluye; un correo_evaluador huerfano -> aparece como evaluador no valido.

## Resultado

**4 hallazgos: 0 críticos, 2 altos, 2 medios y 0 bajos.** El caso habitual funciona en las pruebas unitarias, pero quedan una herencia implícita de evaluados, efectos fuera de la huella y problemas de concurrencia; no recomiendo dar por satisfecha la integridad de la tarea.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| CE-01 | Media | Dos cambios concurrentes dejan punteros en el correo intermedio | Ejecutado con servicios reales y almacenamiento simulado; concurrencia PostgreSQL inferida |
| CE-02 | Alta | Seguir el correo puede reasignar evaluaciones que no están en el plan ni en su huella | Ejecutado con planificador, réplica y propagación reales; consultas respondidas en memoria |
| CE-03 | Alta | Un alta o un correo destino hereda punteros huérfanos sin asignación explícita | Ejecutado el plan del alta; generación y acceso inferidos del JOIN y la autorización por cédula |
| CE-04 | Media | El bloqueo de la cuenta antes de sus evaluados permite interbloqueos | Inferido del orden de sentencias; no ejecutado contra PostgreSQL |

## CE-01 — Dos cambios concurrentes dejan punteros en el correo intermedio

- **Severidad:** media.
- **Ubicación:** `backend/src/services/usuarios.service.js:241`; lectura causante en `backend/src/services/usuarios.service.js:185`.
- **Defecto:** `actual.correo` se lee antes de abrir la transacción. El UPDATE posterior serializa las escrituras de la cuenta, pero no vuelve a leer ese valor anterior. Que `seguirCambioDeCorreo` relea la cuenta y bloquee sus evaluados no actualiza el argumento `correoAnterior`.
- **Reproducción ejecutada:** script de la sección de validación, caso `R1`. Dos llamadas a `usuarios.actualizar` leen la cuenta con correo `a@tipti.market`; una escribe `b@tipti.market` y arrastra a Ana; la siguiente escribe `c@tipti.market`, pero busca evaluados de `a@tipti.market`. Ambas promesas resuelven.
- **Salida observada:** cuenta `JEFE1.correo = "c@tipti.market"`; `ANA01.correo_evaluador = "b@tipti.market"`.
- **Ejecución frente a inferencia:** se ejecutaron las dos llamadas reales con transacciones serializadas en memoria, forzando la intercalación de lecturas previas. No se ejecutaron dos conexiones PostgreSQL. Se deduce que el mismo orden es posible en la base: ambas lecturas previas terminan antes de que se confirme el primer UPDATE; el segundo UPDATE espera y después conserva el argumento obsoleto.
- **Impacto concreto:** el siguiente período excluye al evaluado como `evaluador_no_valido`; si otra cuenta recibe el correo intermedio, hereda ese puntero. Contradice la regla nueva de `CLAUDE.md:221` de que el cambio arrastre a los evaluados y nadie herede el correo viejo.
- **Corrección propuesta:** releer y bloquear la cuenta dentro de la transacción, antes de calcular y escribir los cambios, y usar el correo obtenido bajo ese bloqueo. Unificar el orden con los bloqueos descritos en CE-04; no añadir un bloqueo de período después de haber bloqueado colaboradores.

## CE-02 — Reasignaciones del período activo fuera del plan y de la huella

- **Severidad:** alta.
- **Ubicación:** `backend/src/services/replica.service.js:155`, `backend/src/utils/cargaColaboradores.util.js:476` y `backend/src/services/asignaciones.service.js:165`.
- **Defecto:** `evaluados_siguen` fija solamente cédulas de colaboradores. El seguimiento llama a `aplicarEvaluador`, que también ejecuta `propagarReasignacion`. Si una evaluación activa tiene una cédula de evaluador distinta, la cambia. El invariante nuevo compara únicamente `seguidos`; no comprueba ni fija las evaluaciones afectadas. Tampoco acumula sus cambios en `evaluacionesActualizadas`.
- **Entrada reproducida:** Ana tiene el puntero futuro a `JEFE1`, pero una evaluación activa de `JEFE2`. Es un estado permitido por el producto: cerrar un período con `JEFE2`, asignar `JEFE1` cuando no hay período activo y reabrir el anterior conserva la evaluación de `JEFE2` y el puntero futuro a `JEFE1`. Esta secuencia se deduce de los servicios de asignación y reapertura; no se ejecutó completa. Además, la divergencia puede proceder de datos anteriores a las correcciones de propagación. Se carga únicamente `JEFE1 -> b@tipti.market`.
- **Reproducción ejecutada:** script de validación, caso `R2`. Se compara el plan sin evaluación activa con otro contexto que sí contiene la evaluación 77 de Ana a cargo de `JEFE2`, y se aplica el segundo plan con los núcleos reales.
- **Salida observada:** `mismaHuella: true`; plan con `evaluaciones_reasignadas: []` y `evaluados_siguen: ["ANA01"]`; la evaluación 77 acaba con `cedula_evaluador_actual: "JEFE1"`; se inserta **1 historial de reasignación**, pero el resultado devuelve `evaluacionesActualizadas: 0`.
- **Ejecución frente a inferencia:** la decisión, las llamadas y la propagación se ejecutaron con respuestas SQL simuladas. No se verificó el COMMIT de PostgreSQL. La consulta real de propagación selecciona por diferencia de cédula, que es exactamente el caso simulado.
- **Impacto concreto:** una confirmación con la misma huella puede entregar una evaluación activa a otra persona sin que la vista previa advierta la reasignación ni cambie la huella al cambiar esas evaluaciones. La auditoría individual sí registra la reasignación, pero el resumen CSV/sincronización informa cero. La afirmación de que el seguimiento «aquí no mueve nada» no es una precondición garantizada por el esquema.
- **Corrección propuesta:** si se mantiene la propagación exigida por el diseño, incluir en el plan y en la huella las evaluaciones movidas por cada seguimiento, con período y evaluador anterior; comprobarlas al aplicar y sumar sus cantidades. Alternativamente, decidir explícitamente que el mero cambio de contacto nunca reasigne la identidad del período activo y adaptar el núcleo sin contradecir la arquitectura. No basta con comparar la lista de colaboradores.

## CE-03 — Altas y correos destino heredan evaluados huérfanos

- **Severidad:** alta.
- **Ubicación:** `backend/src/services/replica.service.js:153`; caminos relacionados: `backend/src/services/usuarios.service.js:142`, `backend/src/services/usuarios.service.js:160`, `backend/src/utils/cargaColaboradores.util.js:476` y `backend/src/services/periodos.service.js:190`.
- **Defecto:** la protección sigue punteros del correo anterior, pero no revisa punteros ya existentes al correo destino. Las altas se saltan expresamente en 2b. Crear una cuenta solo comprueba que no exista otro propietario del correo. Un `correo_evaluador` huérfano pasa de inválido a válido al aparecer cualquier cuenta evaluadora activa con ese correo, aunque nadie haya asignado sus evaluados a esa persona.
- **Reproducción ejecutada:** script de validación, caso `R3`: `ANA01.correo_evaluador = libre@tipti.market`, sin propietario; alta CSV `NUEVO;Nueva cuenta;libre@tipti.market;evaluador`. El plan devuelve `nuevos: 1`, `rechazados: 0`, `reasignaciones: 0`, `evaluados_siguen_correo: 0`, `con_avisos: 0`; la fila tiene `avisos: []` y `evaluados_siguen: []`.
- **Reproducción de integración propuesta, no ejecutada:** en una base desechable crear ese puntero huérfano; crear la cuenta por CSV o `POST /usuarios`; activar un período nuevo dentro de plazo. Consultar `evaluaciones.cedula_evaluador_actual` de Ana y su visibilidad con la sesión de `NUEVO`. Repetir cambiando el correo de una cuenta existente a `libre@tipti.market`.
- **Ejecución frente a inferencia:** se comprobó ejecutando que el plan acepta el alta sin informar a Ana. Se deduce del INSERT de activación que resolverá `ev.cedula = NUEVO` y generará la evaluación para esa identidad; el filtro del evaluador por cédula le da acceso. No se ejecutaron el alta en PostgreSQL, la activación ni el login de esa cuenta.
- **Impacto concreto:** evaluación y datos personales de desempeño asignados por reutilizar un correo, sin una decisión explícita sobre el colaborador afectado. La propia tarea contempla huérfanos legados, por lo que no puede asumirse que el arreglo de cambios futuros los haya eliminado. Este es un hueco heredado que el cambio no resuelve, dentro del foco expresamente solicitado; no se afirma que el INSERT de cuentas se haya introducido en este diff.
- **Corrección propuesta:** tratar también la ocupación de un correo destino con huérfanos: detectarlos, mostrarlos en el plan/huella y exigir una asignación explícita o rechazar la ocupación hasta resolverlos, dentro de la misma transacción y política de bloqueo. Aplicar la regla a altas manuales, CSV, sincronización y cambios de correo. A largo plazo, almacenar la cédula del evaluador en la asignación futura evita esta herencia por contacto.

## CE-04 — Interbloqueos por bloquear primero la cuenta y después sus evaluados

- **Severidad:** media.
- **Ubicación:** `backend/src/services/asignaciones.service.js:160`; UPDATE previo en `backend/src/services/usuarios.service.js:235`.
- **Defecto:** `ORDER BY cedula FOR UPDATE` solo ordena los evaluados. El llamador ya bloqueó la cuenta modificada; dos cuentas que se evalúan mutuamente adquieren primero filas distintas y después intentan adquirir la fila que retiene la otra transacción. La asignación mutua está permitida: la única prohibición es evaluarse uno mismo.
- **Reproducción inferida, no ejecutada:** preparar en una base desechable `J1(correo=a, correo_evaluador=b)` y `J2(correo=b, correo_evaluador=a)`, ambas activas con rol evaluador. Intercalar los UPDATE y las consultas del seguimiento en dos conexiones:

  ```sql
  -- Conexión T1
  BEGIN;
  UPDATE colaboradores SET correo = 'a.nuevo@tipti.market' WHERE cedula = 'J1';
  -- Conexión T2
  BEGIN;
  UPDATE colaboradores SET correo = 'b.nuevo@tipti.market' WHERE cedula = 'J2';
  -- T1: espera la fila J2 retenida por T2
  SELECT cedula FROM colaboradores
    WHERE lower(correo_evaluador) = lower('a@tipti.market') AND cedula <> 'J1'
    ORDER BY cedula FOR UPDATE;
  -- T2: pide la fila J1 retenida por T1; cierra el ciclo
  SELECT cedula FROM colaboradores
    WHERE lower(correo_evaluador) = lower('b@tipti.market') AND cedula <> 'J2'
    ORDER BY cedula FOR UPDATE;
  -- ROLLBACK en ambas conexiones al terminar la comprobación.
  ```

- **Salida observada:** ninguna; no se dispuso de PostgreSQL. **Resultado deducido:** ciclo T1→T2→T1 y aborto de una transacción por detección de interbloqueo (`40P01`). El servicio de usuarios no traduce ese SQLSTATE a conflicto ni reintenta; el manejador general lo convierte en 500. No se presenta ese 500 como observado.
- **Impacto concreto:** una edición válida de correo falla y se revierte durante ediciones concurrentes, aunque cada lista de evaluados esté ordenada. El FOR UPDATE nuevo introduce este segundo conjunto de filas bloqueadas en el camino de gestión de usuarios.
- **Corrección propuesta:** establecer una política común antes del primer UPDATE que ordene o serialice el conjunto completo de cuentas y evaluados. Debe respetar el orden período → colaboradores → evaluaciones que ya usa la réplica. Añadir traducción/reintento acotado de conflictos y una prueba real con dos conexiones; ordenar solo los seguidores no corrige el ciclo.

## Lo comprobado sin hallazgos

Estas comprobaciones no invalidan los cuatro casos anteriores y se limitan a las condiciones indicadas:

- **Camino habitual y transacción:** por lectura de `usuarios.actualizar`, se escribe el correo y luego se llama a seguimiento con el mismo client. Ambos tipos de política lo comparten. `replica.aplicarPlan` hace la escritura de personas antes de 2b; CSV y sincronización comparten ese ejecutor. La búsqueda de escrituras de correo en `backend/src` no encontró otro actualizador de cuentas existentes: el repositorio dinámico lo usa usuarios y la réplica genera su UPDATE; OAuth escribe `google_sub`, no correo. Datos de muestra constituye otro INSERT, no otro actualizador.
- **Seguimiento sin permiso, mayúsculas y propia cuenta:** las pruebas de `seguirCorreoEvaluador.test.js`, ejecutadas en la suite, cubren dos seguidores con mayúsculas distintas; cuenta inactiva y rol lectura siguen por UPDATE directo sin llamar a propagación; exclusión de la cuenta propia; ausencia de seguidores; y ausencia de cambio real. El SQL efectivamente compara `lower` y excluye la cédula propia. La rama sin permiso deja un evento agregado con cantidad y vía; no deja eventos individuales de `asignar_evaluador`, diferencia explícita de auditoría.
- **Snapshot de contacto:** leyendo `propagarReasignacion`, cuando la evaluación ya tiene la misma cédula no se selecciona para UPDATE, de modo que el cambio de contacto conserva el correo histórico. No se deduce identidad del correo anterior. El caso habitual CSV de la suite conserva la cédula de la evaluación activa. CE-02 es el caso distinto, con cédulas que ya divergían.
- **Asignaciones explícitas y filas rechazadas:** las pruebas ejecutadas del plan incluyen que una asignación explícita válida gana al seguimiento, mientras una fila rechazada no elimina a su colaborador de la lista de seguidores. La prueba de servicio ejecutada verifica el primer caso aplicándolo; otra fuerza una lista de seguidores divergente y comprueba reversión del almacenamiento simulado.
- **Huella del conjunto de seguidores:** la prueba ejecutada agrega un segundo seguidor y comprueba que cambia la huella. `huellaDelPlan` serializa el plan completo, incluido `evaluados_siguen`. Esto fija las cédulas, no los efectos de CE-02 ni los huérfanos destino de CE-03.
- **Varios cambios y bajas implícitas, lectura:** los correos destino que ya pertenecen a otras cédulas se rechazan, incluso si esas cuentas también cambian en el archivo; por ello no se aceptan intercambios o cadenas que reutilicen correos locales en una pasada. Las bajas implícitas se calculan antes de validar dependencias, se aplican después de 2b, y el conjunto de seguidores incluye también colaboradores inactivos o que vayan a darse de baja. No se ejecutó una prueba nueva que combine todos estos casos.
- **Regla SQL de evaluador válido, lectura:** INSERT, aviso y listado usan el mismo generador: correo sin distinguir mayúsculas, cuenta activa, rol derivado de `evaluaciones.editar` y cédula distinta. Para un sujeto activo con formato vigente y valores ordinarios o NULL, `JOIN` acepta exactamente cuando `EXISTS` es verdadero; el aviso usa `NOT EXISTS`, evitando la trampa de negar directamente una expresión NULL. Rol NULL no satisface `ANY`; no se pierde un huérfano por esa razón. Administrador puede evaluar; superadministrador y lectura no. Las cuentas de sistema se excluyen del aviso y listado con `SUJETO_EVALUACION`. El INSERT sigue dependiendo de que esas cuentas no tengan formato, como exige la arquitectura; no incorpora ese predicado de sujeto.
- **Función pura y frontend:** la suite ejecutada comprueba las cuatro carencias y precedencia, además de fallo cerrado cuando `evaluador_valido` no es `true`. Por lectura, `carencia` de Asignaciones tiene la misma precedencia, el filtro nuevo es literal y el banner cuenta sin duplicar personas; PanelAdmin incorpora el cuarto motivo. La función pura consume un booleano: su test con `false` no demuestra por sí mismo que PostgreSQL clasifique huérfanos, inactivos, roles y autoevaluación correctamente. La equivalencia anterior es análisis de código, no ejecución SQL ni prueba visual. No se afirma equivalencia para cadenas vacías arbitrarias insertadas directamente en la base: JS usa falsedad y SQL distingue NULL de cadena vacía.
- **Cambio de comportamiento sobre datos existentes:** por lectura, las nuevas generaciones excluyen a quienes apuntan a cuentas inactivas, sin permiso o a sí mismos y ahora los nombran como `evaluador_no_valido`, si tienen formato vigente. No hay migración ni DELETE de evaluaciones ya creadas: `ON CONFLICT DO NOTHING` no las corrige ni retira. Por tanto un aviso al reactivar puede incluir un colaborador que ya tiene evaluación de una activación anterior; no prueba que esa evaluación se haya borrado. No se midieron cantidades en la base de desarrollo.

## Validación realizada y límites

### Comandos, alcance y resultados

- `git status --short`, `git rev-parse HEAD`, `git diff HEAD --stat` y `git diff HEAD -- . ':!frontend/src/pages/Dashboard.jsx' ':!frontend/package-lock.json'`, además de diffs individuales para evitar truncamientos de salida. Inventario inicial: **18 archivos modificados y 2 nuevos**; de los modificados, **2 excluidos** por petición. Los nuevos son `backend/tests/seguirCorreoEvaluador.test.js` y `backend/tests/e2e/evaluador.pg.mjs`, leídos aparte porque el diff no los incluye.
- Lecturas completas con `Get-Content -Encoding utf8` y búsquedas con `rg`, incluidas las tres adaptaciones de mocks en `catalogoCompetencias.test.js`, `outbox.test.js` y `periodos.ventana.test.js`. Las búsquedas incluyeron escrituras/INSERT de colaboradores, llamadas a seguimiento, roles y FK del esquema. No se ejecutaron fuentes corporativas ni generación de datos de muestra.
- Desde `backend/`: **`npm test -- --coverage=false --runInBand --cache=false`**, salida 0: **36/36 suites, 1117/1117 tests, 0 snapshots**, 23,924 segundos según Jest. Se desactivaron cobertura y caché para no crear artefactos del repositorio. Los logs de rechazos de configuración/OAuth pertenecen a pruebas negativas; no fueron fallos de la suite. Las pruebas de transporte hacen simulaciones; no se solicitó enviar mensajes a terceros.
- **Script Node por stdin**, desde la raíz, reproducido abajo: salida 0, **3 casos** (`R1`, `R2`, `R3`). No creó archivos, tablas ni conexiones de base. Usa servicios reales con sustitución de repositorio/pool en memoria; no constituye una prueba PostgreSQL.
- `docker version --format '{{.Server.Version}}'`: no obtuvo versión del servidor; devolvió denegación de acceso a la configuración y al pipe `docker_engine`. **No se ejecutó `npm run test:rbac` ni se levantó/destruyó una pila**; tampoco se consultó ni modificó la base de desarrollo.
- Se intentó preparar `npm run build -- --outDir <directorio temporal único>` con limpieza posterior para respetar la prohibición de artefactos en el repositorio. **La revisión automática de aprobación rechazó el comando completo (`blocked by policy`) antes de crear el proceso.** No llegó a ejecutarse el build ni a crearse ese directorio; no se intentó eludir la restricción. No hay resultado de compilación que declarar.
- Las advertencias Git sobre no poder leer el ignore global no impidieron obtener el HEAD ni el diff del repositorio. No se cambió configuración para silenciarlas.

### Script ejecutado para R1, R2 y R3

Ejecutar desde la raíz en PowerShell. El código entre las delimitaciones se pasó literalmente a `node` por stdin. No usa archivos temporales ni servicios externos. El simulador responde a consultas identificadas; ejecuta la lógica real de usuarios, asignaciones, réplica, plan y propagación, pero **no implementa bloqueos/FK/aislamiento de PostgreSQL**.

```powershell
@'
const path = require('path');
const root = path.resolve('backend/src');
const stub = (p, exports) => {const id = require.resolve(path.join(root,p)); require.cache[id]={id,filename:id,loaded:true,exports};};
let people, evaluations, audit;
const clone = x => JSON.parse(JSON.stringify(x));
const person=(cedula,correo,extra={})=>({cedula,correo,nombre_completo:cedula,rol:null,activo_app:true,origen:'csv',correo_evaluador:null,formato_codigo:'F1',...extra});
const reset=()=>{people=[person('JEFE1','a@tipti.market',{rol:'evaluador'}),person('JEFE2','otro@tipti.market',{rol:'evaluador'}),person('ANA01','ana@tipti.market',{correo_evaluador:'a@tipti.market'})]; evaluations=[]; audit=[];};
const client={query:async(sql,p=[])=>{
 if(/SELECT cedula, correo, nombre_completo, rol, activo_app/.test(sql)) return {rows:people.filter(c=>c.cedula===p[0]).map(clone)};
 if(/WHERE lower\(correo_evaluador\)/.test(sql)) return {rows:people.filter(c=>c.cedula!==p[1] && c.correo_evaluador?.toLowerCase()===p[0].toLowerCase()).map(c=>({cedula:c.cedula}))};
 if(/SELECT \* FROM colaboradores/.test(sql)) return {rows:people.filter(c=>c.cedula===p[0]).map(clone)};
 if(/FROM colaboradores WHERE lower\(correo\)/.test(sql)) return {rows:people.filter(c=>c.correo.toLowerCase()===p[0].toLowerCase() && c.activo_app).map(clone)};
 if(/UPDATE colaboradores SET correo_evaluador/.test(sql)){Object.assign(people.find(c=>c.cedula===p[0]),{correo_evaluador:p[1],jefe_reporte:p[2]});return {rows:[]};}
 if(/UPDATE colaboradores SET/.test(sql)) {const cols=[...sql.matchAll(/(\w+) = \$(\d+)/g)];const c=people.find(c=>c.cedula===p[0]);for(const [,k,n] of cols)c[k]=p[+n-1];return {rows:[clone(c)],rowCount:1};}
 if(/WITH previas/.test(sql)){const affected=evaluations.filter(e=>e.cedula===p[0]&&e.cedula_evaluador_actual!==p[3]);const rows=affected.map(e=>({id:e.id,correo_anterior:e.correo_evaluador_actual,cedula_anterior:e.cedula_evaluador_actual}));for(const e of affected) Object.assign(e,{cedula_evaluador_actual:p[3],correo_evaluador_actual:p[1]});return {rows};}
 if(/INSERT INTO (bitacora|historial_reasignacion)/.test(sql)){audit.push({sql,p});return {rows:[]};}
 throw Error('SQL no simulado: '+sql);
}};
let queue=Promise.resolve();
const db={query:client.query,tx:fn=>{const r=queue.then(()=>fn(client));queue=r.catch(()=>{});return r;}};
stub('config/db.js',db);
stub('repositories/empresa.repo.js',{obtener:async()=>({dominios_correo:['tipti.market']})});
stub('services/sesion.service.js',{invalidar:()=>{}});
stub('config/env.js',{GOOGLE_ALLOWED_DOMAIN:'tipti.market'});
const repo=require(path.join(root,'repositories/colaboradores.repo'));
repo.porCedula=async c=>clone(people.find(p=>p.cedula===c));
repo.porCorreo=async correo=>clone(people.find(c=>c.correo.toLowerCase()===correo.toLowerCase())||null);
const usuarios=require(path.join(root,'services/usuarios.service'));
const replica=require(path.join(root,'services/replica.service'));
const {planificar,huellaDelPlan}=require(path.join(root,'utils/cargaColaboradores.util'));
const actor={correo:'admin@tipti.market',rol:'administrador'};
(async()=>{
 reset();
 await Promise.all(['b@tipti.market','c@tipti.market'].map(correo=>usuarios.actualizar(usuarios.POLITICAS.usuarios,'JEFE1',{correo},actor)));
 console.log('R1',JSON.stringify(people.map(({cedula,correo,correo_evaluador})=>({cedula,correo,correo_evaluador}))));
 reset();
 const entradas=[{fila:2,crudo:{cedula:'JEFE1',correo:'b@tipti.market'}}];
 const ctx={colaboradores:clone(people),formatos:[{codigo:'F1',activo:true}],dominios:['tipti.market'],rolesQuePuedenEvaluar:['administrador','evaluador'],enCurso:[]};
 const p1=planificar(entradas,ctx,{origen:'csv'});
 evaluations=[{id:77,periodo_id:9,cedula:'ANA01',cedula_evaluador_actual:'JEFE2',correo_evaluador_actual:'otro@tipti.market',estado:'en_progreso'}];
 const p2=planificar(entradas,{...ctx,enCurso:clone(evaluations)},{origen:'csv'});
 console.log('R2 antes',JSON.stringify({mismaHuella:huellaDelPlan(p1,'x')===huellaDelPlan(p2,'x'),aplicar:p2.filas[0].aplicar}));
 const r=await replica.aplicarPlan(client,p2,{usuario:actor.correo,motivo:'CSV'});
 console.log('R2 despues',JSON.stringify({evaluacionesActualizadas:r.evaluacionesActualizadas,evaluations,historial:audit.filter(a=>/historial_reasignacion/.test(a.sql)).length}));
 reset();people[2].correo_evaluador='libre@tipti.market';
 const alta=[{fila:2,crudo:{cedula:'NUEVO',nombre_completo:'Nueva cuenta',correo:'libre@tipti.market',rol:'evaluador'}}];
 const p3=planificar(alta,{...ctx,colaboradores:clone(people)},{origen:'csv'});
 console.log('R3',JSON.stringify({resumen:p3.resumen,fila:p3.filas[0]}));
})().catch(e=>{console.error(e);process.exitCode=1});
'@ | node
```

Salida relevante observada:

```text
R1 JEFE1.correo=c@tipti.market; ANA01.correo_evaluador=b@tipti.market
R2 antes mismaHuella=true; evaluaciones_reasignadas=[]; evaluados_siguen=[ANA01]
R2 despues evaluacionesActualizadas=0; evaluación 77: JEFE2 -> JEFE1; historial=1
R3 nuevos=1; rechazados=0; reasignaciones=0; evaluados_siguen_correo=0; con_avisos=0; avisos=[]
```

La salida anterior está abreviada para lectura; los valores proceden del JSON impreso, no de una ejecución de SQL.

### Cobertura real de los tests y trabajo no ejecutado

`seguirCorreoEvaluador.test.js` comprueba llamadas, escritura en memoria y orden, pero su prueba llamada «se revierte» usa un `db.tx` que únicamente invoca el callback: demuestra rechazo de la promesa, no rollback PostgreSQL. `cargaColaboradores.service.test.js` sí tiene copia de trabajo/commit/rollback simulados, sin locks ni FK reales. Los tres tests de activación adaptados sustituyen `condicionEvaluadorValido` por `TRUE`; su éxito no valida el predicado SQL nuevo.

El e2e nuevo está importado y llamado desde `rbac.e2e.mjs`. Por lectura de `evaluador.pg.mjs:69`, **no crea el siguiente período**: vuelve a activar el mismo `periodo.id` que estaba activo. Demuestra, si se ejecuta con éxito, la generación faltante dentro del período actual; no demuestra literalmente la secuencia «siguiente período» solicitada. La sección del huérfano sí está diseñada para verificar ausencia de evaluación, presencia en el aviso, bitácora y booleano del endpoint de Asignaciones, pero no renderiza la pantalla. **Ninguna de esas comprobaciones e2e se ejecutó en esta revisión.**

Quedan sin ejecutar las reproducciones PostgreSQL de CE-01 a CE-04, las carreras de seguimiento con activación/asignación/CSV, una matriz SQL de roles/NULLs/correos y la comprobación en navegador. La réplica ya toma períodos FOR SHARE antes del bloqueo EXCLUSIVE de colaboradores y limita esperas a 5 s; eso es evidencia de orden en ese camino, no una prueba de ausencia universal de interbloqueos en usuarios. No se afirma que se haya observado un interbloqueo con activar o con CSV.

No se crearon scripts, datos, tablas ni bases temporales propios; el script por stdin no deja estado persistente. Las pruebas existentes que usan temporales incluyen su limpieza. La única escritura deliberada de esta revisión en el repositorio es este informe; no se corrigió código, no se añadieron pruebas, no se modificó configuración ni se hizo commit.
