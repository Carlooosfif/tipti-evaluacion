# Revisión independiente de seguridad e integridad: fases-periodo

- **Fecha:** 2026-11-06.
- **HEAD:** `492791806122c66b01cc6bc858b6ab95dce11228`.
- **Alcance:** cambios sin commitear contra ese HEAD: 40 archivos modificados y 6 archivos nuevos, identificados con `git status --short` y `git diff HEAD`; el presente informe se añade después de ese inventario. Se revisaron los archivos completos, además de sus diferencias y las dependencias pertinentes. El JSON de demo se leyó y comparó íntegramente mediante código.
- **Foco solicitado (transcripción literal):**

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> Plan aprobado: docs/revisiones/2026-11-07-fases-periodo-plan.md (D1 a D11). Revisar contra el plan y contra CLAUDE.md:
> - db/schema.sql y db/migraciones/2026-11-07-fases-periodo.sql: CHECK, triggers de transición y de bloqueo (trg_periodo_transicion, trg_evaluacion_transicion, trg_detalle_objetivos_bloqueo), regla S1 de search_path y nombres calificados, igualdad entre esquema y migración, idempotencia, relleno de datos y qué ocurre sobre datos existentes (período activo, reabierta, sellada, objetivos incompletos, formatos sin objetivos), comportamiento con un runner que aplique db/migraciones en orden.
> - backend/src/services/evaluaciones.service.js: guardarParcial, guardarObjetivos, confirmarObjetivos, desbloquearObjetivos, marcarLista, reabrir, extenderPlazo. Autorización por fila, reglas de fase, plazo y confirmación, conservación de resultados, relación con H8 (corrección tras el cierre y sello), cualquier camino por el que se pueda escribir la definición de un objetivo confirmado o saltarse el plazo.
> - backend/src/services/periodos.service.js: activar (fase, reactivación, correo solo a evaluaciones nuevas, clave de idempotencia), iniciarEvaluacion (desglose, confirmar, correo), cerrar (fase, desglose), reabrir de período, ventana de activación.
> - Orden de bloqueos período -> colaboradores -> evaluaciones, lock_timeout, ninguna conexión adicional al pool con una transacción abierta (VA-01), posibles interbloqueos con el trigger de bloqueo (FOR SHARE sobre evaluaciones), con la réplica/CSV y con propagarReasignacion.
> - Plazo: uso de America/Guayaquil (config/zona.js, incluida instanteLocal), DATE devuelto por node-pg (fechaTexto), último día inclusive, días de 1 a 60, extensión solo hacia adelante, comportamiento del recordatorio con plazos cortos.
> - Outbox: repositories/outbox.repo.js (VIGENCIA, proximoIntento), utils/notificaciones.util.js (PERMISO_POR_TIPO, motivos, plantillas sin puntajes), controllers/notificaciones.controller.js (recordatorio por fase), claves de idempotencia, CHECK de tipo/cancelación/enviable, filas pendientes de una base existente, revalidación en el consumidor.
> - RBAC: config/permisos.js, routes/index.js, puede()/permitir(), aislamiento del evaluador en las rutas y filtros nuevos (incluido GET /evaluaciones?objetivos=), superadmin y lectura.
> - Frontend: frontend/src/pages/ObjetivosEvaluacion.jsx, DefinicionObjetivos.jsx, FormularioEvaluacion.jsx, PanelAdmin.jsx, PanelEvaluador.jsx, App.jsx, espejo evaluacionValidacion.js: que la interfaz coincida con el backend, autoguardado y carreras, avisos junto al botón, mensajes en español, lectura de plazo_vencido.
> - Seed y datos de muestra: db/seed/seed.py, backend/scripts/seed-demo.js, db/seed/demo.json, services/datosMuestra.service.js.
> - Otros consumidores de lo que cambió: reportes, analítica, asignaciones, usuarios, carga CSV, sincronización, tests/e2e.
> - Tests nuevos y modificados (backend/tests/fases.periodo.test.js, tests/e2e/fases.pg.mjs y los ajustados): si alguna aserción se debilitó respecto a la versión anterior o si un test no prueba lo que dice.
> Codex CLI no tiene Docker ni PostgreSQL en este entorno: indica qué hallazgos de base de datos quedan como inferencia.

## Resultado

**4 hallazgos: 0 críticos, 0 altos, 4 medios y 0 bajos.** Hay un fallo reproducible de confirmación de objetivos y tres defectos inferidos en la integridad SQL y la reaplicación de migraciones; las pruebas unitarias aprobadas no los descartan.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| FP-01 | Media | Confirmar puede bloquear una versión anterior a la visible, pese a un error local | Ejecutado: funciones reales y espejo de validación en `node:vm`, API simulada; POST sin PUT |
| FP-02 | Media | Mover un objetivo desde una evaluación sin confirmar elude el bloqueo de la evaluación destino | Inferido: el trigger consulta únicamente `OLD.evaluacion_id` en UPDATE |
| FP-03 | Media | El CHECK admite un período cerrado con fase NULL | Inferido: la expresión produce NULL, aceptado por CHECK; el trigger no cubre INSERT |
| FP-04 | Media | Reaplicar la cadena de migraciones puede fallar antes de llegar a la nueva | Inferido: una migración anterior reinstala un CHECK que excluye `plazo_cambiado` |

## FP-01 — Confirmar puede bloquear una versión anterior a la visible

- **Severidad:** media.
- **Ubicación:** `frontend/src/pages/ObjetivosEvaluacion.jsx:146`; relacionado con `:94` y `:154`.
- **Reproducción ejecutada:** desde la raíz, PowerShell, con Node. Se extrajeron las funciones del archivo actual, sin reimplementarlas ni modificar el repositorio:

```powershell
@'
const fs=require('fs'),vm=require('vm');
const page=fs.readFileSync('frontend/src/pages/ObjetivosEvaluacion.jsx','utf8');
const validation=fs.readFileSync('frontend/src/evaluacionValidacion.js','utf8')
  .replace(/^export \{.*\};\s*$/m,'');
const calls=[],states={};
const c=vm.createContext({
  timer:{current:null},edicion:{current:0},
  enCurso:{current:Promise.resolve()},id:10,
  ev:{objetivos:[{id:1,objetivo:'',peso_objetivo:100,
    cumplimiento_minimo:80,cumplimiento_meta:100,cumplimiento_supera:120}]},
  clearTimeout,setTimeout,
  setErrorValidacion:x=>states.error=x,
  setEstadoGuardado:x=>states.guardado=x,
  setFaltantes:x=>states.faltantes=x,
  setConfirmando:x=>states.confirmando=x,
  api:async(url,opts)=>{calls.push({url,method:opts.method});},
  cargar:async()=>{states.recargado=true;},
  enviar:()=>{throw Error('PUT inesperado');}
});
vm.runInContext(validation,c);
for(const [name,end] of [
  ['programarGuardado','  const mutar ='],
  ['confirmar','  const desbloquear =']
]){
  vm.runInContext(page.slice(page.indexOf('  const '+name+' ='),page.indexOf(end))
    .replace('const '+name+' =','globalThis.'+name+' ='),c);
}
(async()=>{
  c.programarGuardado(c.ev.objetivos);
  await c.confirmar();
  console.log(JSON.stringify({states,calls}));
})();
'@ | node
```

Salida observada:

```json
{"states":{"error":"Objetivo 1, campo objetivo: Texto obligatorio o demasiado largo (máximo 200)","guardado":"error","faltantes":null,"confirmando":false,"recargado":true},"calls":[{"url":"/evaluaciones/10/objetivos/confirmar","method":"POST"}]}
```

- **Escenario e impacto concreto:** cargar una definición válida ya guardada; vaciar el nombre de un objetivo, con el autoguardado anterior terminado; pulsar Confirmar. `programarGuardado` rechaza la entrada, deja `timer.current` en NULL y conserva la definición válida anterior en el servidor. `confirmar` solo valida lo visible cuando hay un temporizador pendiente: en este caso espera una promesa ya resuelta y manda el POST. Si la definición almacenada está completa, el backend confirma esa versión anterior y la recarga elimina la edición visible. El evaluador necesita que RRHH desbloquee una definición que acaba de confirmar sin corresponder a su pantalla.
- **Distinción de evidencia:** se ejecutaron la validación y el flujo del frontend con API simulada. La aceptación de la versión almacenada se deduce de `confirmarObjetivos`, que lee los detalles de la base y no recibe la definición visible. No se ejecutó un navegador ni PostgreSQL para esta reproducción.
- **Corrección propuesta:** validar siempre la definición actual al confirmar, comprobar que no haya errores ni cambios sin persistir y esperar el guardado de esa misma revisión antes del POST. Bloquear las ediciones durante guardar/confirmar/recargar, o verificar la revisión antes de confirmar, para no perder cambios hechos durante esa espera.

## FP-02 — El trigger comprueba el origen, pero no el destino de un objetivo movido

- **Severidad:** media.
- **Ubicación:** `db/schema.sql:848`; mismo defecto en `db/migraciones/2026-11-07-fases-periodo.sql:224`.
- **Evidencia inferida:** para INSERT se consulta `NEW.evaluacion_id`; para cualquier otro caso, incluido un UPDATE que cambia la evaluación, se consulta solo `OLD.evaluacion_id`. El retorno rápido no se toma al cambiar ese campo, pero tampoco se comprueba la confirmación del destino. La FK solo comprueba que exista.
- **Reproducción propuesta, NO ejecutada:** como `app_rw`, exclusivamente en una base desechable inicializada con el esquema actual:

```sql
BEGIN;
INSERT INTO public.formatos(codigo,nombre) VALUES ('REVFP','Revisión');
INSERT INTO public.colaboradores(cedula,nombre_completo,correo) VALUES
 ('FP_E','Evaluador','fpe@example.test'),
 ('FP_C1','Persona 1','fpc1@example.test'),
 ('FP_C2','Persona 2','fpc2@example.test');
INSERT INTO public.config_periodo
 (id,anio,numero_periodo,frecuencia,periodos_por_anio,fecha_inicio,fecha_fin)
 VALUES (-910000,2099,1,'anual',1,'2099-01-01','2099-12-31');
INSERT INTO public.evaluaciones
 (id,periodo_id,anio,numero_periodo,cedula,nombre_colaborador,formato_codigo,
  correo_evaluador_original,cedula_evaluador_original,
  correo_evaluador_actual,cedula_evaluador_actual,
  usa_objetivos,usa_competencias,peso_objetivos,peso_competencias)
 SELECT id,-910000,2099,1,cedula,'Persona','REVFP',
        'fpe@example.test','FP_E','fpe@example.test','FP_E',true,false,100,0
 FROM (VALUES (-910001,'FP_C1'),(-910002,'FP_C2')) AS v(id,cedula);
INSERT INTO public.detalle_objetivos
 (evaluacion_id,orden,objetivo,cumplimiento_minimo,cumplimiento_meta,
  cumplimiento_supera,peso_objetivo)
 VALUES (-910001,1,'Origen',80,100,120,100),
        (-910002,1,'Destino',80,100,120,100);
UPDATE public.evaluaciones
 SET objetivos_confirmados_en=now(),objetivos_confirmados_por='revision'
 WHERE id=-910002;
UPDATE public.detalle_objetivos
 SET evaluacion_id=-910002,orden=2 WHERE evaluacion_id=-910001;
SELECT count(*) AS objetivos, sum(peso_objetivo) AS peso
 FROM public.detalle_objetivos WHERE evaluacion_id=-910002;
ROLLBACK;
```

Resultado deducido: UPDATE aceptado; destino confirmado con **2 objetivos y peso 200**, sin desbloqueo. No es una salida observada en este entorno.

- **Impacto concreto:** un escritor con los permisos SQL ordinarios de `app_rw` puede introducir un objetivo en una definición confirmada, también en una evaluación histórica, sin pasar por el desbloqueo ni su auditoría. No se encontró una ruta HTTP actual que exponga el cambio de `evaluacion_id`; el defecto afecta la defensa estructural que D8 exige también frente a otros escritores.
- **Arquitectura:** contradice la garantía de `CLAUDE.md` de que los estados inválidos sean estructuralmente imposibles y de que la definición confirmada quede protegida por la base; no es la excepción prevista para reglas de plazo con reloj.
- **Corrección propuesta:** rechazar el cambio de `evaluacion_id` de un detalle existente, o comprobar y bloquear ambos padres en orden estable, rechazando el cambio si cualquiera está confirmado. Aplicar idéntica corrección en esquema y migración y probar el traslado hacia un destino confirmado.

## FP-03 — Se admite cerrado/NULL pese al CHECK de fases

- **Severidad:** media.
- **Ubicación:** `db/schema.sql:502`; también `db/migraciones/2026-11-07-fases-periodo.sql:127`.
- **Reproducción propuesta, NO ejecutada:** en una base desechable, como `app_rw`:

```sql
BEGIN;
INSERT INTO public.config_periodo
 (anio,numero_periodo,frecuencia,periodos_por_anio,
  fecha_inicio,fecha_fin,estado,fase)
 VALUES (2098,1,'anual',1,'2098-01-01','2098-12-31','cerrado',NULL)
 RETURNING id,estado,fase;
ROLLBACK;
```

Resultado deducido: INSERT aceptado, `estado=cerrado`, `fase=NULL`. Para ese registro las tres alternativas del CHECK dan `false OR false OR NULL`, es decir NULL, que PostgreSQL acepta. `trg_periodo_transicion` solo actúa en UPDATE.

- **Impacto concreto:** la base permite una quinta combinación que el plan §3.1 excluye expresamente. Un importador o escritor SQL puede crear un histórico sin fase y el servicio de reapertura no puede devolverlo al ciclo normal: conserva NULL y el trigger rechaza el salto a activo. No se identificó una petición HTTP actual que produzca esa combinación.
- **Arquitectura:** incumple «Estados inválidos estructuralmente imposibles» de `CLAUDE.md` y la afirmación del plan de que el CHECK solo admite las cuatro combinaciones enumeradas.
- **Corrección propuesta:** usar `fase IS NOT DISTINCT FROM 'evaluacion'::public.fase_periodo` para el caso cerrado, exigir explícitamente `fase IS NOT NULL`, o envolver el predicado completo con `IS TRUE`. Corregir ambos SQL y probar por INSERT todas las combinaciones estado/fase, incluido NULL.

## FP-04 — La cadena de migraciones no es reaplicable con cancelaciones nuevas

- **Severidad:** media.
- **Ubicación:** `db/migraciones/2026-11-07-fases-periodo.sql:246` (ampliación); dependencia incompatible en `db/migraciones/2026-10-29-outbox-destinatario-no-permitido.sql:21`.
- **Reproducción propuesta, NO ejecutada:** inicializar una base desechable con el esquema actual e insertar una cancelación representativa del nuevo consumidor:

```sql
INSERT INTO public.notificaciones_outbox
 (clave_idempotencia,tipo,para,asunto,cuerpo,estado,motivo_cancelacion)
 VALUES ('revision-fp04','plazo_por_vencer','revision@example.test',
         'Prueba','Prueba','cancelado','plazo_cambiado');
```

Ejecutar sobre esa misma base un runner que recorra **todos** los `.sql` por nombre, con `psql -v ON_ERROR_STOP=1 -f <archivo>` y detenga el proceso al primer error. No ejecutar sobre desarrollo.

- **Resultado deducido:** al llegar a `2026-10-29-outbox-destinatario-no-permitido.sql`, su DROP/ADD intenta reinstalar una lista sin `plazo_cambiado`. La fila existente viola el CHECK y falla con `23514`; no se llega a la migración de noviembre que vuelve a ampliarlo. La transacción de octubre revierte, pero el despliegue se interrumpe. Incluso reaplicar solo ese archivo ya no cumple la promesa del README de no cambiar nada sobre el esquema nuevo.
- **Condición e impacto:** afecta a runners sin registro de versiones que reaplican la carpeta, o a una reaplicación manual de esa migración antigua después de usar el consumidor nuevo. **No afecta** a un runner que registre y ejecute solamente migraciones pendientes, ni a la primera actualización desde HEAD ejecutando una sola vez la nueva migración. El repositorio documenta que todavía no tiene runner ni registro; no se afirma que exista un despliegue ejecutado con este fallo.
- **Pruebas relacionadas:** `backend/tests/destinatariosPermitidos.test.js:175` cambia la igualdad de la migración antigua por una comprobación de subconjunto. Sirve para comprobar que la lista más reciente incluye la antigua, pero deja de verificar la reaplicación de esta última. `fases.pg.mjs` aplica repetidamente solo la migración nueva, no la cadena completa con datos del nuevo consumidor.
- **Corrección propuesta:** hacer que las migraciones que reemplazan listas no reduzcan una restricción ya ampliada, o establecer y probar un runner con registro de versiones que solo aplique pendientes. Incorporar una prueba de reaplicación ordenada con una cancelación `plazo_cambiado`. La migración nueva aislada sí evita repetir su relleno; ese mecanismo no resuelve esta incompatibilidad anterior.

## Lo comprobado sin hallazgos

Las garantías siguientes tienen el alcance de la evidencia indicada; ninguna sustituye las pruebas SQL pendientes.

| Aspecto | Evidencia y resultado |
|---|---|
| Pruebas del backend | **Ejecutado:** `npm test -- --runInBand`, desde `backend/`: **50/50 suites, 1685/1685 tests**, 0 snapshots, 40,609 s; salida final aprobada. Incluye fases, validación, RBAC, outbox, H8 y seed. La mayoría de pruebas de servicios simulan PostgreSQL. |
| Fase y confirmación en la API | **Ejecutado mediante tests:** resultados/competencias/observaciones en definición dan 409; objetivos sin confirmar rechazan resultados; lista exige confirmación y completitud; cerrar en definición rechaza incluso `confirmar:true`; repetir iniciar rechaza. **Lectura:** competencias y observaciones sí se permiten en evaluación con objetivos aún pendientes, conforme a la matriz del plan y a la interfaz. |
| Autorización por fila y rutas nuevas | **Lectura y tests ejecutados:** PUT/confirmar emplean `exigirAutoridad`; el filtro nuevo se añade a las condiciones existentes y no elimina la restricción por cédula. Rutas nuevas declaran `permitir`; desbloquear/extender quedan reservados a admin. Superadmin carece de acceso operativo; lectura conserva consulta y no recibe permisos de escritura. Matriz generada consistente según las pruebas. No se ejecutó la matriz HTTP sobre PostgreSQL. |
| Resultados y H8 | **Lectura y tests ejecutados:** el PATCH limita campos de objetivos y no hace DELETE/INSERT; guardar definición actualiza por id las filas supervivientes y no escribe resultado/comentario. Ambas formas de guardado llaman a `registrarCorreccion` si existe sello. Cerrar conserva el sello original mediante `cerrada_en IS NULL`. La persistencia real de resultados tras redefinir solo está cubierta por el e2e no ejecutado; los tests unitarios verifican SQL y mocks. |
| Plazo y calendario | **Tests ejecutados:** último día inclusive; vencido rechaza también a admin; límites 1/60 y rechazo 0/61; extensión posterior a la fecha actual; `Date` local de node-pg; cambio de día Guayaquil frente a UTC; 08:00 local = 13:00 UTC. **Lectura:** `fechaTexto` usa getters locales para DATE; las lecturas HTTP proyectan el plazo como texto y calculan `plazo_vencido` en backend. El recordatorio solo se encola si su instante es futuro; con un día después de las 08:00 se omite. No se simuló el reloj del consumidor con PostgreSQL real. |
| Activación e idempotencia de negocio | **Lectura y tests ejecutados:** fase con COALESCE, solo ids nuevos para notificar y precargar, clave adicional por primera evaluación nueva en reactivaciones, sin avisos si no hay nuevas. Iniciar no consulta la ventana; activar sí. El snapshot de frecuencia sigue nombrando los períodos. |
| Outbox | **Lectura y tests ejecutados:** tipos y permisos alineados; `proximoIntento` se entrega al INSERT; reclamar exige que llegue su hora; consumidor resuelve cuenta vigente y permiso antes de SMTP, fuera de transacción. Las plantillas nuevas no añaden puntajes. Las consultas nuevas revalidan identidad del evaluador y fecha del plazo; el recordatorio manual distingue fases y excluye reabiertas vencidas. La ampliación nueva de CHECK mantiene válidos los tipos/contextos antiguos; los cuerpos ya almacenados no se reescriben. Véase FP-04 para reaplicar la cadena. |
| S1 y paridad SQL | **Ejecutado:** extracción y comparación de los cuerpos completos de `fn_periodo_transicion`, `fn_evaluacion_transicion` y `fn_detalle_objetivos_bloqueo`: **3/3 idénticos** entre esquema y migración. **Lectura:** los tres fijan `SET search_path = pg_catalog, public, pg_temp`, nombran tablas con `public` y el enum con esquema. No se ejecutó una sonda de interposición de objetos. La igualdad textual no elimina FP-02/FP-03. |
| Relleno e idempotencia de la migración nueva | **Inferencia por lectura:** transacción; relleno previo a CHECK/triggers; activo/cerrado pasan a evaluación; listas/selladas con objetivos se confirman; completas se reconocen por existencia, metas no nulas y suma 100; incompletas quedan pendientes; formatos sin objetivos no se confirman; reabiertas reciben hoy Guayaquil +3. No escribe resultados, puntajes ni sellos. Si existe `fase`, omite relleno y nueva auditoría, por lo que no reconfirma lo desbloqueado al repetirla. Las listas/selladas son la excepción explícita a exigir completitud en la migración, según D6. No se ejecutó este relleno. |
| VA-01 y orden de bloqueos de los caminos nuevos | **Lectura y tests de secuencia ejecutados:** configuración y outbox usan el client recibido; no se encontró una segunda conexión al pool dentro de estas transacciones. `cargarEvaluacion` bloquea período y luego evaluación; antes de outbox añade colaboradores. `iniciarEvaluacion` bloquea período antes de colaboradores. Réplica/CSV bloquean períodos antes de colaboradores y propagación. Los servicios de evaluación y el inicio traducen 40P01/55P03 a 409. No se demuestra ausencia de interbloqueos con mocks. |
| Demo y seed | **Ejecutado, sin escribir:** lectura completa de `demo.json`, reconstrucción en memoria y comparación exacta con `serializar(construirDemo())`: iguales. **5 períodos, 35 evaluaciones, 105 objetivos, 336 ítems de competencias**. Al eliminar únicamente los nuevos campos `fase` y `objetivos_confirmados_*`, todo el JSON es idéntico al de HEAD: no cambian puntajes ni historia previa. **Lectura:** seed.py y datosMuestra insertan en_progreso, detalles y finalmente lista/confirmación; el seed desactiva y repone el trigger de objetivos dentro de su transacción de limpieza. No se ejecutaron seeds ni limpiezas. |
| Otros consumidores | **Lectura y tests existentes:** reportes conservan campos H8; analítica sigue filtrando lista y transportando la marca de corrección; asignaciones, usuarios, CSV y sincronización siguen usando la propagación centralizada. La columna estado no cambia de significado ni enum, por lo que no necesitan interpretar la nueva fase para propagar asignaciones del período activo. Sin ejecución de FastAPI ni exportación real sobre base migrada. |

### Lectura crítica de las pruebas

- Los cambios de tests que pasan definición a PUT y resultados a PATCH responden al nuevo contrato; no se identificó una pérdida adicional de aserciones sustantivas que justifique otro hallazgo. El uso de `params.slice(0,3)` en H8 conserva los argumentos anteriores y omite el nuevo plazo, probado aparte.
- El test unitario de «conservar resultado/comentario» inspecciona las columnas del UPDATE y usa filas simuladas; no prueba el estado SQL final. El e2e nuevo sí compara esos valores tras HTTP, pero no se ejecutó aquí.
- El apartado D de `fases.pg.mjs` retiene un FOR UPDATE con SQL y comprueba que un PUT espere: **no ejecuta simultáneamente iniciar y confirmar**, aunque su título lo sugiera. Tampoco acredita las carreras extender/guardar, CSV/iniciar ni marcar/reabrir del plan §11.
- En `lote1.pg.cjs` se desactivan los triggers de transición para preparar escenarios SQL antiguos y permanecen así durante ese script. Sus resultados no podrían contarse como validación de los triggers nuevos; `fases.pg.mjs` los prueba por separado.
- El e2e de navegador usa API simulada; su confirmación valida suma de pesos, pero no completitud de metas como el backend. No sustituye una confirmación real ni cubre FP-01.

## Validación realizada y límites

### Comandos ejecutados

1. `git status --short`, `git rev-parse HEAD`, `git diff HEAD`, `git diff HEAD --stat`, `git diff HEAD --numstat` y diffs dirigidos de tests/seeds. Lectura UTF-8 con `Get-Content`, búsquedas con `rg` y lectura completa por Node del JSON. Git mostró advertencias de acceso denegado a `C:\Users\Carlos/.config/git/ignore`; las consultas del repositorio devolvieron sus resultados.
2. `npm test -- --runInBand`, en `backend/`: **1685 aprobadas de 1685, 50 suites de 50**. Ejecuta el script autorizado `jest --coverage`; no se añadieron pruebas al repositorio.
3. `npm run build`, en `frontend/`: **falló (código 1)** antes de compilar la aplicación. Esbuild informó `Cannot read directory "../../..": Access is denied` y `Could not resolve ...\frontend\vite.config.js`. Es un límite observado del acceso a directorios del entorno, no evidencia de un error JSX. No se puede afirmar que el build pase.
4. Dos sondas Node/VM del flujo de confirmación; la segunda utilizó el **espejo real del frontend** y es la transcrita en FP-01. Resultado: validación local fallida y aun así **1 POST, 0 PUT**, seguido de recarga simulada.
5. Sonda Node de solo lectura: JSON demo idéntico al generador completo y a HEAD retirando exclusivamente los campos añadidos; conteos **5/35/105/336**. Comparación de los tres cuerpos de triggers: **3 coincidencias de 3**.
6. `Get-Command docker,psql -ErrorAction SilentlyContinue`: se encontró el ejecutable Docker; no `psql`. No se invocó Docker ni se supuso disponible un daemon por existir el ejecutable.

No se ejecutaron `npm run docs:rbac` ni `npm run seed:demo` porque escriben otros archivos; sus verificaciones de consistencia se ejecutaron mediante los tests y reconstrucción en memoria. No se ejecutó `npm run test:rbac`, ninguno de los scripts PostgreSQL, el navegador e2e, SMTP externo, carga CSV real, sincronización real ni el seed. No se cambió configuración ni se conectó a la base de desarrollo. Las sondas propias se pasaron por stdin, sin archivos temporales que eliminar. El único archivo de trabajo creado por la revisión es este informe, aparte de los artefactos de cobertura del comando de pruebas expresamente permitido.

### Límites y comprobaciones pendientes de base de datos

**FP-02, FP-03 y FP-04 son inferencias, no reproducciones ejecutadas.** Sus scripts deben verificarse en PostgreSQL desechable. También queda pendiente aplicar la migración dos veces sobre el esquema de HEAD y sobre el nuevo, con datos representativos y checksums; probar S1 como app_rw; y ejecutar las carreras reales del plan, incluida la interacción del FOR SHARE del trigger con escritores de detalles y propagación.

La secuencia de bloqueos leída es coherente para los caminos nuevos; no permite prometer ausencia de deadlocks o agotamiento del pool. `cerrar` y `reabrir` de período mantienen la ausencia previa de `SET LOCAL lock_timeout` y de traducción propia de errores de bloqueo, a diferencia de los caminos nuevos: la frase general de §6.6 del plan no debe tomarse como una garantía comprobada para ellos. No se atribuye esa condición previa a una regresión introducida por este diff.

El funcionamiento de D1–D11 está representado en código y pruebas unitarias en los aspectos descritos, con las excepciones de integridad señaladas. El build bloqueado y la falta de ejecución PostgreSQL impiden dar por completada la validación de despliegue. Los cambios revisados incluyen `db/schema.sql` y `db/seed/seed.py`; esta revisión **no los aplicó** a ninguna base.
