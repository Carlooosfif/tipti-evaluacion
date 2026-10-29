# Revisión independiente: muestra-adoptada-bm01, segunda pasada

Fecha: 2026-10-29. HEAD completo: `f6f565bfe92cf3e9514e73b2f1708feac4dcf89c`.

Alcance: cambios sin commitear contra ese HEAD, limitado a la corrección de BM-R01. Al inicio había seis archivos modificados y dos nuevos. Se leyeron completos los seis archivos de código/pruebas y los dos informes nuevos; los informes previos se usaron como contexto, no como evidencia de ejecución de esta revisión.

## Foco solicitado (literal)

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> Segunda pasada: verificar SOLO la correccion de BM-R01 de docs/revisiones/2026-10-29-muestra-adoptada-bm01.md.
> - sincronizacion.service.js: la lista completa dejan_de_ser_muestra en el detalle de la bitacora y en la respuesta; si cubre toda adopcion aplicada (y solo las aplicadas) con independencia del recorte de eventos a 50
> - cargaColaboradores.service.test.js: el test BM-R01 (mas de 50 eventos, adopcion fuera de los 50) y la ampliacion del test BM-01; si comprueban lo que dicen
> - e2e carga.pg.mjs: la comprobacion de la cedula en bitacora.detalle.dejan_de_ser_muestra

## Resultado

**0 hallazgos: 0 críticos, 0 altos, 0 medios y 0 bajos.** BM-R01 está corregido en el alcance examinado: la identidad de las adopciones se conserva en una lista independiente del recorte de eventos. Se verificó con ejecución del servicio y SQL simulado; no se acredita persistencia sobre PostgreSQL real.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| — | — | No se encontraron defectos en la corrección de BM-R01 | Ejecución independiente, suite backend y lectura detalladas abajo |

No corresponde un apartado individual por hallazgo porque no hay hallazgos.

## Lo comprobado sin hallazgos

- **Lista completa en detalle y respuesta — ejecutado.** En `backend/src/services/sincronizacion.service.js:108` se filtran las filas del plan por `aplicar.deja_de_ser_muestra`; la lista se serializa en el INSERT de bitácora (`:111`) y se devuelve (`:113`). Una ejecución independiente con 58 personas produjo 55 eventos, 50 eventos enviados a bitácora, 54 adopciones en ambas listas y 2 rechazos. Cinco adopciones quedaron fuera de los 50 eventos, pero dentro de ambas listas. Se contrastaron las listas completas contra las cédulas de los UPDATE reales construidos con `es_muestra = FALSE`; coincidieron exactamente.
- **Solo adopciones aplicables — ejecución e inferencia delimitadas.** La misma ejecución excluyó un colaborador normal modificado, otro normal sin cambios y dos muestras rechazadas: una por formato inexistente y otra por correo inválido. Por lectura de `cargaColaboradores.util.js`, una fila rechazada carece de `aplicar`; una aceptada con transición incorpora un cambio, por lo que no queda como `sin_cambios`. `replica.service.js` escribe esas filas antes del INSERT de auditoría. `config/db.js` espera el COMMIT antes de devolver el resultado y revierte al fallar: se infiere que una operación abortada no publica una respuesta exitosa ni una bitácora confirmada. No se ejecutaron fallos de COMMIT en PostgreSQL.
- **Prueba BM-R01 — ejecutada y leída.** `backend/tests/cargaColaboradores.service.test.js:446` crea 51 personas con cambio de área y coloca después la muestra adoptada: son 52 eventos. Exige más de 50 en la respuesta, exactamente 50 en el detalle, ausencia de la cédula adoptada entre esos eventos y presencia exacta en `detalle.dejan_de_ser_muestra`. El escenario y sus aserciones sí reproducen el defecto anterior. No comprueba por sí sola la lista de respuesta en ese escenario grande ni varias adopciones; estas condiciones se cubrieron con el script independiente de esta revisión.
- **Ampliación BM-01 — ejecutada y leída.** En `backend/tests/cargaColaboradores.service.test.js:425` se exige la lista exacta de una cédula tanto en detalle (`:436`) como en respuesta (`:437`), además del estado adoptado, evento y contadores. La segunda sincronización omite a esa persona y comprueba su baja. Se ejecuta el servicio y la escritura real de la aplicación con una base simulada en memoria; no es una prueba PostgreSQL. El intérprete del UPDATE reconoce el literal `FALSE` y el estado solo se confirma si termina el callback transaccional.
- **Aserción e2e — inferido por lectura, sintaxis ejecutada.** `backend/tests/e2e/carga.pg.mjs:320` lee `detalle` de la última bitácora de acción `sincronizar`; `:324` exige `bit?.dejan_de_ser_muestra?.includes(previo.muestraEnFuente)`. Por tanto comprueba la identidad en el detalle consultado, además del contador. El esquema declara `detalle JSONB` (`db/schema.sql:621`), compatible con el objeto que entrega `pg`. La preparación inserta esa cédula con `es_muestra=TRUE`. Esta aserción cubre pertenencia, no igualdad exhaustiva de listas ni una baja posterior real. No se ejecutó el e2e.
- **Arquitectura — inferido por lectura.** No se encontró contradicción con las decisiones de `CLAUDE.md` dentro de BM-R01: se añade información al INSERT existente de bitácora, dentro de la misma transacción; no se modifica ni elimina auditoría previa. El controlador de sincronización devuelve el resultado completo sin descartar la lista nueva. No se reabrieron los demás asuntos de la primera pasada ni los del informe de auditoría general.

### Comprobación independiente reproducible

Ejecutado por entrada estándar a `node` desde `backend/` (PowerShell: `@' ... '@ | node`). Servicio, planificador y escritor de réplica reales; se sustituyeron únicamente base, invalidación de sesión y lectura de fuente en memoria. No se crearon archivos ni se abrieron conexiones a bases.

```js
const assert = require('node:assert/strict');
const inject=(p,exports)=>{
  const id=require.resolve(p);
  require.cache[id]={id,filename:id,loaded:true,exports};
};
const people=Array.from({length:58},(_,i)=>({
  cedula:String(4000000000+i),nombre_completo:'Persona '+i,
  correo:'p'+i+'@tipti.market',area:'Antes',activo_app:true,
  origen:'sincronizado',es_muestra:i>=2,rol:null
}));
let audit; const writes=[];
const client={query:async(sql,p)=>{
  if(sql.includes('FROM colaboradores ORDER BY'))return {rows:people};
  if(sql.includes('SELECT codigo, activo FROM formatos'))return {rows:[]};
  if(sql.includes('dominios_correo FROM config_empresa'))
    return {rows:[{dominios_correo:['tipti.market']}]};
  if(sql.startsWith('UPDATE colaboradores'))writes.push({sql,p});
  if(sql.includes("VALUES ($1,'sincronizar'"))audit=JSON.parse(p[1]);
  return {rows:[],rowCount:1};
}};
inject('./src/config/db',{tx:fn=>fn(client)});
inject('./src/services/sesion.service',{invalidar:()=>{}});
const fs=require('fs'),exists=fs.existsSync,read=fs.readFileSync;
const source=people.map((p,i)=>({cedula:p.cedula,
  ...(i===0?{area:'Despues'}:{}),
  ...(i===56?{formato_codigo:'NO-EXISTE'}:{}),
  ...(i===57?{correo:'mal'}:{})
}));
process.env.FUENTE_CORPORATIVA_PATH='review-in-memory';
delete process.env.FUENTE_CORPORATIVA_URL;
fs.existsSync=p=>p==='review-in-memory'||exists(p);
fs.readFileSync=(p,...a)=>p==='review-in-memory'?JSON.stringify(source):read(p,...a);
require('./src/services/sincronizacion.service').ejecutar('review').then(r=>{
  const expected=people.slice(2,56).map(p=>p.cedula);
  const actual=writes.filter(w=>w.sql.includes('es_muestra = FALSE')).map(w=>w.p[0]);
  assert.deepEqual(actual,expected);
  assert.deepEqual(audit.dejan_de_ser_muestra,expected);
  assert.deepEqual(r.dejan_de_ser_muestra,expected);
  assert.equal(audit.eventos.length,50);
  assert.equal(r.eventos.length,55);
  assert.equal(r.resumen.dejan_de_ser_muestra,54);
  assert.equal(r.rechazadas.length,2);
  console.log(JSON.stringify({events:r.eventos.length,auditEvents:audit.eventos.length,
    adoptions:expected.length,responseAdoptions:r.dejan_de_ser_muestra.length,
    auditAdoptions:audit.dejan_de_ser_muestra.length,rejected:r.rechazadas.length,
    adoptionsOutsideEvents:expected.filter(c=>!audit.eventos.some(e=>e.cedula===c)).length,
    assertions:8}));
}).catch(e=>{console.error(e);process.exitCode=1;});
```

Salida observada, exit code 0:

```json
{"events":55,"auditEvents":50,"adoptions":54,"responseAdoptions":54,"auditAdoptions":54,"rejected":2,"adoptionsOutsideEvents":5,"assertions":8}
```

El campo informativo `assertions:8` del script es una errata del contador escrito a mano: el script ejecuta **7 aserciones** `assert`, todas aprobadas. No se usa ese campo como medida de cobertura.

## Validación realizada y límites

- Ejecutados `git status --short`, `git diff HEAD` y `git rev-parse HEAD`. Inventario inicial: modificados `backend/src/services/replica.service.js`, `backend/src/services/sincronizacion.service.js`, `backend/src/utils/cargaColaboradores.util.js`, `backend/tests/cargaColaboradores.service.test.js`, `backend/tests/cargaColaboradores.util.test.js`, `backend/tests/e2e/carga.pg.mjs`; nuevos `docs/revisiones/2026-10-29-auditoria-logica.md` y `docs/revisiones/2026-10-29-muestra-adoptada-bm01.md`. Git advirtió que no pudo leer el ignore global del usuario, pero devolvió estado y diff.
- Lectura completa mediante `Get-Content` (en bloques cuando fue necesario) de esos ocho archivos y de `CLAUDE.md`; lectura de dependencias pertinentes: transacción de `config/db.js`, controlador de sincronización, esquema JSONB y configuración de pruebas. Búsquedas con `rg` para localizar líneas.
- Desde `backend/`, `npm test -- --runInBand --coverage=false`: **36 suites aprobadas, 1.141 pruebas aprobadas, 0 fallos, 0 snapshots; 23,728 s**. Se deshabilitó coverage para no crear artefactos en el repositorio. Los mensajes de casos negativos de autenticación/configuración no causaron fallos.
- Script independiente anterior: **7 aserciones aprobadas**, exit code 0; captura SQL y contenido serializado, sin persistencia real.
- Desde `backend/`, `node --check tests/e2e/carga.pg.mjs`: exit code 0, sin errores de sintaxis.
- No se ejecutaron `npm run test:rbac`, Docker ni PostgreSQL real; no se probaron triggers, bloqueos, COMMIT ni el e2e integral. No se conectó ni modificó la base de desarrollo. No se ejecutó build del frontend porque no forma parte de esta corrección y generaría artefactos innecesarios.
- Un estado posterior a las ejecuciones conservó las seis modificaciones y los dos archivos nuevos iniciales. La única escritura de esta revisión en el repositorio es este informe. No se hicieron commits ni cambios de configuración. El script independiente no creó temporales; sus sustituciones desaparecieron al terminar Node. La suite elimina su directorio temporal de fuente mediante `afterAll`.
