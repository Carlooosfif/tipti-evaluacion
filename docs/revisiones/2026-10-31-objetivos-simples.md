# Revisión independiente: objetivos-simples

Fecha: 2026-10-31. HEAD: `f6d9bda80babad6e7fa6d1621ca058e647a13fdf`.

Alcance: cambios sin commitear contra ese HEAD, incluidos los archivos nuevos. Revisión de seguridad e integridad mediante lectura completa de los archivos afectados, sus dependencias relevantes y ejecuciones locales. No se corrigió código ni se accedió a la base de desarrollo.

## Foco que se pidió revisar

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> Tarea: objetivos simplificados con precarga (docs/revisiones/2026-10-30-objetivos-simples-plan.md, O1-O6 aprobados; fase A y fase B juntas, sin commit). Revisar:
> - backend/src/utils/umbrales.util.js y su espejo frontend/src/umbrales.js: formula (directa porcentaje, indirecta reciproco), aritmetica exacta y redondeo, meta <= 0, colapso por redondeo, desbordamiento, y que lo calculado cumpla siempre los CHECK del lote 1 (lote1_metas) y la validacion; paridad
> - evaluacionValidacion (backend y espejo): umbrales_modo, que en auto se ignoren minimo y supera del cliente
> - evaluaciones.service guardarParcial: recalculo en auto con los porcentajes GUARDADOS en la evaluacion, 400 con campo cuando no se puede, persistencia de umbrales_modo, que manual conserve lo enviado
> - periodos.service activar y precargarObjetivos: orden de bloqueos (lock_timeout, bloquearSujetos, config_periodo FOR UPDATE, config_empresa FOR SHARE), copia de porcentajes a cada evaluacion nueva, eleccion de la evaluacion anterior (orden cronologico con frecuencias mixtas, cualquier estado), campos copiados (nunca resultado, puntaje ni comentario), recalculo de auto con los porcentajes nuevos y paso a manual si no se puede, solo evaluaciones nuevas, conteos y bitacora objetivos_precargados
> - empresa.service actualizarCiclo (pct_minimo_meta, pct_supera_meta): validacion, bitacora editar_porcentajes_umbrales, exposicion en GET /config-empresa
> - db/schema.sql y db/migraciones/2026-10-30-objetivos-simples.sql: columnas, DEFAULT, CHECK, idempotencia, que no cambie datos existentes; evaluaciones.repo (pct y umbrales_modo en las lecturas)
> - frontend/src/pages/FormularioEvaluacion.jsx: cinco campos, Mas detalles, Ajustar manualmente / Volver al calculo automatico, modo explicito al cargar y conservado tras el autoguardado, meta 0 o negativa, alta de objetivo, y su interaccion con la validacion y el payload
> - tests nuevos (umbrales.util.test.js, formularioObjetivos.test.js, objetivosSimples.test.js): si comprueban lo que dicen

## Resultado

**4 hallazgos: 0 críticos, 1 alto, 1 medio y 2 bajos.** El flujo automático no está listo: pierde sus puntajes al recalcular y no permite marcar como lista una evaluación completa que contenga objetivos automáticos.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| OS-01 | Alta | La validación borra los umbrales almacenados de los objetivos automáticos | Ejecutado: servicio real con base simulada con lectura posterior a la inserción; UPDATE con puntajes NULL y cierre 422 |
| OS-02 | Media | En automático se rechazan valores del cliente que debían ignorarse | Ejecutado: validadores reales de ambas capas y guardarParcial; 400 por mínimo/supera irrelevantes |
| OS-03 | Baja | La precarga convierte un borrador automático sin meta en manual | Ejecutado: función real de precarga, extraída sin modificarla, con client simulado |
| OS-04 | Baja | Falta el aviso para revisar metas y pesos precargados | Inferido por lectura completa del render y búsqueda ejecutada sin coincidencias; sin prueba de navegador |

## OS-01 — Alta — La validación borra los umbrales almacenados de los objetivos automáticos

**Ubicación:** `backend/src/utils/evaluacionValidacion.util.js:55`; espejo `frontend/src/evaluacionValidacion.js:55`. Consumidores afectados: `backend/src/services/evaluaciones.service.js:85`, `:88` y `:286`; respuesta integrada en `frontend/src/pages/FormularioEvaluacion.jsx:88`.

**Defecto:** `objetivo()` pone mínimo y supera en NULL para cualquier objetivo automático, también con `almacenado=true`. `guardarParcial()` calcula e inserta correctamente los umbrales, pero inmediatamente `recalcularYPersistir()` vuelve a validar las filas almacenadas, borra esos umbrales en memoria y recalcula puntajes NULL. `marcarLista()` usa el mismo validador y considera incompleto cualquier objetivo automático, aunque en la base estén presentes los tres umbrales y el resultado.

**Reproducción ejecutada:** desde `backend/`, enviar este JavaScript por la entrada estándar a `node` (`@' … '@ | node` en PowerShell). Solo la base se sustituye en memoria; el servicio, la autorización por capacidad, la validación y el motor son reales. No se abre conexión PostgreSQL.

```js
process.env.NODE_ENV = 'test';
const dbPath = require.resolve('./src/config/db');
const ev = {
  id: 10, periodo_id: 7, estado: 'en_progreso',
  cedula_evaluador_actual: 'E1', cerrada_en: null,
  usa_objetivos: true, usa_competencias: false,
  peso_objetivos: 100, peso_competencias: 0,
  pct_minimo_meta: '90.00', pct_supera_meta: '110.00'
};
let rows = [];
const updates = [];
const client = { query: async (sql, p = []) => {
  if (sql.includes('SELECT periodo_id FROM evaluaciones'))
    return { rows: [{ periodo_id: 7 }] };
  if (sql.includes('SELECT estado FROM config_periodo'))
    return { rows: [{ estado: 'activo' }] };
  if (sql.includes('SELECT * FROM evaluaciones')) return { rows: [ev] };
  if (sql.includes('DELETE FROM detalle_objetivos')) rows = [];
  if (sql.includes('INSERT INTO detalle_objetivos')) rows.push({
    orden: p[1], objetivo: p[2], sentido: p[8],
    cumplimiento_minimo: p[4], cumplimiento_meta: p[5],
    cumplimiento_supera: p[6], peso_objetivo: p[9],
    resultado_alcanzado: p[10], puntaje: p[11],
    puntaje_ponderado: p[12], umbrales_modo: p[14]
  });
  if (sql.includes('SELECT * FROM detalle_objetivos'))
    return { rows: structuredClone(rows) };
  if (sql.includes('UPDATE detalle_objetivos SET puntaje=')) updates.push(p);
  return { rows: [], rowCount: 0 };
} };
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: { tx: async f => f(client) }
};
const svc = require('./src/services/evaluaciones.service');
const user = { rol: 'evaluador', cedula: 'E1', correo: 'eva@x' };
const obj = {
  objetivo: 'Ventas', sentido: 'directa', peso_objetivo: 100,
  cumplimiento_meta: 100, resultado_alcanzado: 100, umbrales_modo: 'auto'
};
(async () => {
  const r = await svc.guardarParcial(10, { objetivos: [obj] }, user);
  console.log('persistido inicialmente', JSON.stringify(rows));
  console.log('UPDATE posterior', JSON.stringify(updates));
  console.log('respuesta', JSON.stringify(r));
  try { await svc.marcarLista(10, user); }
  catch (e) { console.log('marcarLista', e.status, JSON.stringify(e.detalle)); }
})().catch(e => { console.error(e); process.exitCode = 1; });
```

**Salida observada relevante:**

```text
persistido inicialmente: minimo=90, meta=100, supera=110,
                        resultado=100, puntaje=3, ponderado=3, modo=auto
UPDATE posterior [[10,null,null,1]]
respuesta: puntaje_objetivos=null, puntaje_final=null;
           objetivos[0]: minimo=null, supera=null, puntaje=null, modo=auto
marcarLista 422 ["objetivos sin resultado alcanzado (o con metas incompletas)"]
```

La primera línea y la descripción de la respuesta están abreviadas; los valores proceden de los JSON impresos. El simulador registra el UPDATE sin aplicarlo: la prueba establece inequívocamente los parámetros que el servicio envía, no un resultado de persistencia en PostgreSQL real. Incluso su lectura posterior conserva los umbrales completos, y aun así `marcarLista` falla.

**Impacto concreto:** los objetivos nuevos nacen en automático y, por ello, el camino principal de la tarea no produce puntaje ni puede completarse. Editar solo observaciones o competencias también ejecuta ese recálculo y afecta a los objetivos automáticos ya guardados. Por lectura del frontend, la respuesta del PATCH reemplaza los umbrales mostrados por NULL y el usuario ve guiones; pasar después a manual tampoco recupera los umbrales. Esto último se infiere de la integración, no de una sesión de navegador.

**Corrección propuesta:** distinguir normalización del payload y validación de filas persistidas. Ignorar los umbrales del cliente únicamente en el camino de entrada automático; conservar o recalcular con el snapshot de porcentajes los valores necesarios para puntuar y verificar completitud. Cubrir guardar → leer filas insertadas → recalcular → marcar lista, así como un PATCH de observaciones sobre una evaluación con objetivos automáticos.

**Por qué pasan los tests nuevos:** en `backend/tests/objetivosSimples.test.js:32`, la lectura de detalle devuelve siempre `rows: []`; los tests comprueban la inserción inicial y nunca el objetivo que el servicio acaba de insertar, su respuesta recalculada ni `marcarLista()`. Es un límite comprobado leyendo el test completo, consistente con que la suite pase y esta reproducción falle funcionalmente.

## OS-02 — Media — En automático se validan valores del cliente que debían ignorarse

**Ubicación:** `backend/src/utils/evaluacionValidacion.util.js:47`; espejo `frontend/src/evaluacionValidacion.js:47`.

**Defecto:** el bucle llama a `numero()` para mínimo y supera antes de descartarlos en modo automático. Así, valores no numéricos o fuera de rango producen 400, aunque esos campos no intervienen en el cálculo autoritativo.

**Reproducción ejecutada:** desde `backend/`, `node` por entrada estándar con el siguiente script. También se probó `guardarParcial()` con el simulador de OS-01, mínimo `"ignorar"` y `1e20`.

```js
const v = require('./src/utils/evaluacionValidacion.util');
const obj = {
  objetivo: 'Ventas', sentido: 'directa', peso_objetivo: 100,
  cumplimiento_meta: 100, umbrales_modo: 'auto'
};
for (const campo of ['cumplimiento_minimo', 'cumplimiento_supera']) {
  try { v.objetivo({ ...obj, [campo]: 'basura' }); }
  catch (e) { console.log(e.status, JSON.stringify(e.detalle)); }
}
```

**Salida observada:** 400 con `{"objetivo":1,"campo":"cumplimiento_minimo"}` o `cumplimiento_supera`, respectivamente. El servicio también devolvió 400 para ambos mínimos ensayados. Se ejecutó el espejo real del frontend en `vm` y devolvió el mismo 400 con supera `"basura"`.

**Impacto concreto:** un payload con meta, modo y peso válidos se rechaza por campos que el contrato exige ignorar. Afecta a clientes que envíen valores residuales o representaciones de campos vacíos junto con el modo automático; no se comprobó que la interfaz actual genere esas entradas. No permite manipular los umbrales persistidos: es un defecto de contrato y disponibilidad de guardado.

**Corrección propuesta:** en el camino de entrada automático, omitir la validación numérica de mínimo y supera y sustituirlos antes de recorrer los campos numéricos. Mantener la validación completa en manual y la de filas almacenadas, evitando reintroducir OS-01. Probar tipos y valores fuera de rango ignorados, además de los números finitos hoy cubiertos.

## OS-03 — Baja — La precarga convierte un borrador automático sin meta en manual

**Ubicación:** `backend/src/services/periodos.service.js:90`.

**Defecto:** `Number(o.cumplimiento_meta)` convierte NULL en 0. La utilidad diferencia correctamente meta ausente de meta cero, pero la precarga destruye esa diferencia: un borrador automático válido sin meta pasa a manual por `meta_no_positiva`. Es alcanzable porque se elige la evaluación anterior en cualquier estado y se permite guardar borradores automáticos sin meta.

**Reproducción ejecutada:** función real extraída del archivo, sin reescribir su cuerpo, con filas simuladas. Desde `backend/`, enviar a `node`:

```js
const fs = require('fs'), vm = require('vm');
const source = fs.readFileSync('./src/services/periodos.service.js', 'utf8');
const start = source.indexOf('async function precargarObjetivos(');
const end = source.indexOf('\nfunction rechazarSiVencida', start);
const calc = require('./src/utils/umbrales.util').calcularUmbrales;
const c = vm.createContext({ calcularUmbrales: calc });
vm.runInContext(source.slice(start, end) + ';globalThis.run=precargarObjetivos', c);
const o = {
  evaluacion_id: 101, pct_minimo_meta: '90.00', pct_supera_meta: '110.00',
  orden: 1, objetivo: 'Borrador', sentido: 'directa', peso_objetivo: '100.00',
  cumplimiento_minimo: null, cumplimiento_meta: null,
  cumplimiento_supera: null, umbrales_modo: 'auto'
};
const client = { query: async (sql, p) => {
  if (sql.includes('JOIN LATERAL')) return { rows: [o] };
  console.log('precarga', JSON.stringify(p));
  return { rows: [] };
} };
c.run(client, [101]).then(r => console.log('conteos', JSON.stringify(r)));
console.log('calculo null real', JSON.stringify(calc(null, 'directa',
  { pctMinimo: 90, pctSupera: 110 })));
```

**Salida observada:**

```text
calculo null real {"minimo":null,"supera":null}
precarga [101,1,"Borrador",null,null,"directa",null,null,null,"100.00","manual"]
conteos {"evaluaciones":1,"objetivos":1}
```

**Impacto concreto:** al completar la meta en el nuevo período, el objetivo conserva el modo manual y no calcula sus umbrales hasta que el usuario solicita volver al automático. Ese efecto de interfaz se infiere de `aplicarUmbrales()`, que devuelve sin cambios los objetivos manuales; el INSERT con modo alterado sí se ejecutó contra el simulador.

**Corrección propuesta:** conservar NULL al convertir los NUMERIC de PostgreSQL (`o.cumplimiento_meta == null ? null : Number(o.cumplimiento_meta)`). Añadir el caso de precarga de un borrador automático sin meta y exigir modo automático con umbrales vacíos.

## OS-04 — Baja — Falta el aviso para revisar metas y pesos precargados

**Ubicación:** `frontend/src/pages/FormularioEvaluacion.jsx:225` (introducción a objetivos y tarjetas siguientes).

**Defecto:** la sección 6 del plan exige el aviso «Precargado desde tu evaluación anterior: revisa metas y pesos». El componente muestra la misma introducción genérica para todos los objetivos, sin información sobre la precarga. La API tampoco proporciona al formulario un indicador de origen que pueda utilizar para distinguirlos.

**Reproducción estática:** se ejecutó `rg -n "precargad|evaluaci.n anterior" frontend/src/pages/FormularioEvaluacion.jsx`: **0 coincidencias**. La lectura completa del componente, sus condiciones de render y el repositorio de detalle confirma que no hay otro aviso equivalente. Para reproducir visualmente, activar un período con objetivos anteriores y abrir la nueva evaluación. Esa navegación **no se ejecutó**; la ausencia del aviso se infiere del código.

**Impacto concreto:** las metas y pesos del período anterior se presentan sin la advertencia aprobada de revisarlos para el período nuevo. La falta no altera por sí sola los números ni demuestra que un usuario vaya a aceptarlos incorrectamente, pero elimina la indicación prevista para evitar reutilización inadvertida de metas antiguas.

**Corrección propuesta:** devolver un indicador persistido de precarga y mostrar el aviso al cargar esos objetivos. Si se decide utilizar una advertencia general para todos los objetivos, acordar y reflejar esa alternativa en el plan. Cubrir el render para una evaluación precargada y otra creada sin anterior.

## Lo comprobado sin hallazgos

Las siguientes comprobaciones tienen el alcance indicado; no neutralizan OS-01.

- **Fórmulas y aritmética:** lectura completa de ambas utilidades y ejecución de sus tests. Directa usa porcentajes e indirecta recíprocos. Tras normalizar meta y porcentajes a centésimas, las multiplicaciones/divisiones y el redondeo se hacen con BigInt. En el rango admitido por la API, las centésimas caben exactamente en enteros seguros de JavaScript. Se comprueban rango y orden estricto después de redondear. Los casos 0, negativos, colapso y desbordamiento devuelven solicitud de manual; NULL devuelve umbrales vacíos.
- **Paridad y extremos adicionales, ejecutados:** matriz independiente de 104 combinaciones: metas `[null,-10,0,.01,.02,.04,.25,19.999,40,100,8000000000,9000000000,9999999999.99]`, ambos sentidos y porcentajes `(0.01,100.01)`, `(80,120)`, `(99.99,500)`, `(50,150)`. Resultado: 39 retornos automáticos (incluidos borradores), 65 manuales, 0 divergencias entre módulos reales. Los 39 automáticos fueron aceptados por el validador con modo manual para comprobar los números producidos sin que se borrasen. Esto y los tests respaldan los casos ensayados; la garantía universal sobre `lote1_metas` se deduce de las comparaciones del código, no de haber recorrido todas las entradas ni ejecutado el CHECK en PostgreSQL.
- **Snapshot y escritura inicial, ejecutados con base simulada:** los tests de guardar usan 90/110 guardados en la evaluación y verifican la inserción de 90/110 para meta 100 directa; el modo se inserta explícitamente. Manual conserva 70/100/150. Meta 0 o negativa en auto devuelve 400 con índice/campo antes del DELETE. Modo desconocido devuelve 400. OS-01 afecta al recálculo posterior, no a esas inserciones iniciales.
- **Activación, evidencia estática y simulada:** orden `SET LOCAL lock_timeout` → `bloquearSujetos` → período FOR UPDATE → empresa FOR SHARE, usando el mismo client. Copia de porcentajes coherente en los parámetros del INSERT. Precarga restringida a IDs retornados como nuevos y `usa_objetivos`; sin IDs no consulta ni inserta. Copia únicamente los campos previstos, conserva orden y recalcula automáticos con los porcentajes nuevos; no incluye resultado, puntajes, ponderado ni comentario en el INSERT. Conteos y `objetivos_precargados` constan en respuesta y bitácora, comprobados por los tests.
- **Elección de anterior, inferida del SQL:** misma cédula, período estrictamente anterior por `anio + (numero_periodo - 1)::numeric / periodos_por_anio`, orden descendente y desempate por ID; no filtra estado. El LATERAL selecciona la evaluación antes del JOIN a objetivos, por lo que una anterior sin objetivos no hace buscar una más vieja. Los tests verifican texto SQL y proporcionan filas prefabricadas: no ejecutan una historia real con frecuencias mixtas.
- **Configuración de empresa, ejecutada con base simulada:** aceptación de 85 y `"115.5"`, rechazo de nueve entradas inválidas y bitácora `editar_porcentajes_umbrales` con antes/después. Por lectura, UPDATE y auditoría comparten transacción con FOR UPDATE. GET público incluye ambos porcentajes por proyección explícita, sin exponer correos exactos ni `actualizado_por`; el test de dominios comprueba esa proyección. **Diferencia documental:** la sección 5 del plan dice que el GET público no los expone, mientras la implementación sí los expone y ajusta el test. Se registra la diferencia, sin atribuir a estos porcentajes sensibilidad ni inventar una fuga de identidad; no contradice una decisión bloqueada de CLAUDE.md.
- **Esquema y migración, inferido por lectura completa:** cuatro columnas porcentuales NUMERIC(5,2), NOT NULL, DEFAULT 80/120 y CHECK de rangos; modo TEXT NOT NULL DEFAULT manual y CHECK auto/manual, coincidentes entre esquema y migración. La migración es transaccional, usa ADD COLUMN IF NOT EXISTS y guardas para CHECK con nombre. No contiene UPDATE/DELETE ni recalcula umbrales/puntajes existentes; las nuevas columnas reciben defaults. Su idempotencia efectiva, conservación de datos y ejecución sobre una base previa quedan pendientes de PostgreSQL real.
- **Lecturas y permisos, inferidos por lectura:** `evaluaciones.repo.porId` devuelve los porcentajes y `detalles` devuelve el modo; se conserva el filtrado por evaluador. La ruta de configuración mantiene `ciclo.configurar` y el servicio de guardado conserva sus controles de autoría/estado. No se encontró una contradicción adicional con las decisiones de arquitectura bloqueadas de CLAUDE.md.
- **Formulario, lectura y funciones ejecutadas por tests:** cinco campos principales; palanca, unidad y umbrales dentro de Más detalles. Alta explícita en auto; `conModo` conserva modos explícitos; meta/sentido recalculan, manual no cambia umbrales; meta cero/negativa cambia a manual con campos vacíos y aviso que abre los detalles. Hay controles para cambiar modo. El modo explícito de la respuesta se conserva tras autoguardado, pero los valores recibidos sufren OS-01. Los tests de pantalla buscan cadenas/expresiones en el código y ejecutan auxiliares extraídas: no montan React, no disparan el debounce ni prueban el recorrido HTTP/DOM completo. La ausencia del aviso de precarga se documenta en OS-04.

## Validación realizada y límites

**Inventario inicial ejecutado:** `git status --short`, `git rev-parse HEAD`, `git diff HEAD --stat` y `git diff HEAD`, con lecturas posteriores por archivo para evitar depender de salidas truncadas. Había 11 archivos modificados y 7 nuevos, antes de crear este informe. Se leyeron completos:

```text
backend/src/controllers/empresa.controller.js
backend/src/repositories/evaluaciones.repo.js
backend/src/services/empresa.service.js
backend/src/services/evaluaciones.service.js
backend/src/services/periodos.service.js
backend/src/utils/evaluacionValidacion.util.js
backend/tests/dominios.test.js
db/migraciones/README.md
db/schema.sql
frontend/src/evaluacionValidacion.js
frontend/src/pages/FormularioEvaluacion.jsx
backend/src/utils/umbrales.util.js                         (nuevo)
backend/tests/formularioObjetivos.test.js                  (nuevo)
backend/tests/objetivosSimples.test.js                     (nuevo)
backend/tests/umbrales.util.test.js                        (nuevo)
db/migraciones/2026-10-30-objetivos-simples.sql              (nuevo)
docs/revisiones/2026-10-30-objetivos-simples-plan.md          (nuevo)
frontend/src/umbrales.js                                   (nuevo)
```

Se consultaron además CLAUDE.md, motor.service, empresa.repo, configuración de entorno y declaraciones de rutas/permisos relevantes. Se aplicó la guía `postman:api-engineer` para delimitar contrato y evidencia; no se inicializó ni modificó ningún workspace de Postman.

**Comandos de validación ejecutados y resultados:**

| Comando / ejecución | Resultado |
|---|---|
| `npm test -- --runInBand`, desde backend | 49/49 suites; 1522/1522 tests; 0 snapshots; código 0; 38.939 s informados por Jest. Incluye los tres tests nuevos y el test de dominios modificado. El script npm activa cobertura por defecto. |
| `npm run build`, desde frontend | Código 1: esbuild no pudo leer `../../..` por Access is denied y no resolvió `frontend/vite.config.js`. No se acredita un build correcto ni se atribuye el fallo al código de esta tarea. |
| JavaScript por stdin a `node`, simulador OS-01 y variaciones OS-02 | Inserción con 90/100/110 y puntaje 3, UPDATE con NULL, respuesta con umbrales/puntajes NULL, cierre 422 y dos mínimos inválidos rechazados con 400. |
| JavaScript por stdin a `node`, extracción de `precargarObjetivos` | Un borrador auto con meta NULL se inserta manual; conteos 1 evaluación / 1 objetivo. |
| JavaScript por stdin a `node`, módulos reales en `vm` | Matriz adicional 104 casos, 0 divergencias; 39 retornos auto aceptados numéricamente y 65 solicitudes de manual. Validadores backend/frontend reproducen OS-01 y OS-02. |
| `Get-Command docker,psql -ErrorAction SilentlyContinue` | Docker presente; psql no encontrado en PATH. |
| `docker version --format '{{.Server.Version}}'` | Acceso denegado a configuración Docker y al pipe docker_engine; sin acceso al motor. No se creó ninguna pila. |

**Límites:** no se ejecutaron migraciones ni CHECK sobre PostgreSQL real, activación con historia real de frecuencias mixtas, carreras de activación/configuración o rollback real por error de auditoría. No se ejecutó `npm run test:rbac`: no se alteraron permisos/rutas y el motor Docker resultó inaccesible. No se hizo prueba manual de navegador ni montaje del formulario. Los simuladores verifican JavaScript y sentencias/parámetros emitidos; no sustituyen las garantías transaccionales, de bloqueo y de restricciones del motor. Los tests nuevos no aportan la e2e PostgreSQL incluida en el plan. Antes de desplegar, aplicar y verificar la migración en una base desechable: dos aplicaciones sobre el esquema previo y sobre el nuevo, defaults/CHECK y comparación de datos históricos antes/después. El cambio de schema requiere migración para bases existentes.

Todos los scripts de reproducción se ejecutaron en memoria por stdin; no se crearon scripts, bases ni tablas temporales que requirieran limpieza. No se hicieron commits, correcciones ni cambios de configuración o de datos de desarrollo. Este informe es el único archivo de contenido escrito deliberadamente por la revisión; `npm test` ejecutó su generación automática de cobertura.
