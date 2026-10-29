# Revisión independiente: muestra-adoptada-bm01

Fecha: 2026-10-29. HEAD: `f6f565bfe92cf3e9514e73b2f1708feac4dcf89c`.

Alcance: cambios sin commitear contra ese HEAD. `git status --short` identificó seis archivos modificados y ningún archivo nuevo al iniciar: los tres módulos y las tres pruebas enumerados en el foco. Se leyó su contenido completo, el diff y las dependencias pertinentes. No se modificó código ni datos de desarrollo.

## Foco solicitado (literal)

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> - cargaColaboradores.util.js::planificar: la transicion es_muestra true -> false (dejaDeSerMuestra) solo con origen 'sincronizado' y solo para filas aceptadas; su presencia en cambios, aplicar, resumen y por tanto en la huella; efecto sobre la accion (sin_cambios -> modificacion) y sobre la carga CSV
> - replica.service.js::aplicarPlan: la escritura de es_muestra = FALSE en el UPDATE de modificacion; si hay algun camino (alta, reactivacion, baja explicita, fila rechazada) en que el plan y la escritura discrepen
> - sincronizacion.service.js: que el cambio quede en la bitacora (resumen y eventos) y en la respuesta
> - interaccion con las bajas implicitas (planificador y WHERE AND NOT es_muestra), con el generador y con cualquier otro codigo que lea colaboradores.es_muestra (por ejemplo, borrado o listados de datos de muestra) y con evaluaciones.es_muestra de esa persona
> - tests: cargaColaboradores.util.test.js (BM-01), cargaColaboradores.service.test.js (BM-01) y e2e carga.pg.mjs (BM-01): si comprueban lo que dicen comprobar

## Resultado

**1 hallazgo: 0 críticos, 0 altos, 1 medio y 0 bajos.** La transición y su escritura son coherentes en los caminos examinados, pero su evento individual no queda garantizado en la auditoría persistente.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| BM-R01 | media | La adopción pierde su evento de auditoría después del evento 50 | Ejecutado: servicio y escritura reales con cliente SQL simulado; 51 eventos devueltos, 50 enviados a bitácora, adopción ausente |

## BM-R01 — La adopción pierde su evento de auditoría después del evento 50

- **Severidad:** media.
- **Ubicación:** `backend/src/services/sincronizacion.service.js:107` (`eventos.slice(0, 50)`); incorporación del contador en `:93`. Prueba que no detecta el caso: `backend/tests/e2e/carga.pg.mjs:323`.
- **Reproducción ejecutada:** desde `backend/`, script por entrada estándar a `node`, sin archivos ni base real. Se ejecutaron `sincronizacion.ejecutar`, el planificador y `replica.aplicarPlan` reales; se sustituyeron el cliente de base, la invalidación de sesión y la lectura del JSON en memoria. Script reproducible:

```js
const inject = (p, exports) => {
  const id = require.resolve(p);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
const people = Array.from({ length: 51 }, (_, i) => ({
  cedula: String(4000000000 + i), nombre_completo: 'Persona ' + i,
  correo: 'p' + i + '@tipti.market', area: 'Antes', activo_app: true,
  origen: 'sincronizado', es_muestra: i === 50, rol: null
}));
let audit, updates = [];
const client = { query: async (sql, p) => {
  if (sql.includes('FROM colaboradores ORDER BY')) return { rows: people };
  if (sql.includes('SELECT codigo, activo FROM formatos')) return { rows: [] };
  if (sql.includes('dominios_correo FROM config_empresa'))
    return { rows: [{ dominios_correo: ['tipti.market'] }] };
  if (sql.startsWith('UPDATE colaboradores')) updates.push({ sql, p });
  if (sql.includes("VALUES ($1,'sincronizar'")) audit = JSON.parse(p[1]);
  return { rows: [], rowCount: 1 };
}};
inject('./src/config/db', { tx: fn => fn(client) });
inject('./src/services/sesion.service', { invalidar: () => {} });
const fs = require('fs'), exists = fs.existsSync, read = fs.readFileSync;
const source = people.map((p, i) => ({
  cedula: p.cedula, area: i < 50 ? 'Despues' : 'Antes'
}));
process.env.FUENTE_CORPORATIVA_PATH = 'bm01-in-memory';
delete process.env.FUENTE_CORPORATIVA_URL;
fs.existsSync = p => p === 'bm01-in-memory' || exists(p);
fs.readFileSync = (p, ...args) => p === 'bm01-in-memory'
  ? JSON.stringify(source) : read(p, ...args);
require('./src/services/sincronizacion.service').ejecutar('review').then(r => {
  console.log(JSON.stringify({
    responseEvents: r.eventos.length,
    adoptions: r.resumen.dejan_de_ser_muestra,
    auditEvents: audit.eventos.length,
    responseAdoption: r.eventos.find(e => e.cedula === people[50].cedula),
    auditAdoption: audit.eventos.find(e => e.cedula === people[50].cedula) || null,
    write: updates[50]
  }, null, 2));
});
```

Entrada: 50 personas con cambio de área seguidas de una muestra aceptada sin otro cambio. Salida observada: `responseEvents: 51`, `adoptions: 1`, `auditEvents: 50`, `auditAdoption: null`. La respuesta sí incluye `4000000050`, tipo `modificacion`, campo `es_muestra`. Se capturó el SQL `UPDATE colaboradores SET activo_app = $2, sincronizado_en = now(), es_muestra = FALSE WHERE cedula = $1`, parámetros `["4000000050", true]`.

- **Impacto concreto:** la bitácora conserva el número total de adopciones, pero no la identidad de esta persona ni su transición. La respuesta transitoria sí la contiene; un administrador que consulte después la auditoría no podrá reconstruir qué muestra se adoptó, pese a que ahora podrá recibir una baja implícita. No se comprobó un COMMIT PostgreSQL: sí se comprobó el contenido exacto preparado para persistir.
- **Origen del defecto:** el recorte ya existía en HEAD; el cambio introduce una nueva transición auditable sin resolver esa limitación. Se reporta por afectar directamente al requisito del foco, no como regresión del mecanismo de recorte.
- **Corrección propuesta:** persistir todos los eventos (en el detalle o en entradas adicionales completas), manteniendo el resumen. Añadir una prueba con al menos 51 eventos y una adopción al final, verificando su identidad y campo dentro de lo enviado a bitácora. El e2e BM-01 verifica el evento de la respuesta y el contador de bitácora, pero no busca el evento en `bit.detalle.eventos`; debe comprobarlo también.

## Lo comprobado sin hallazgos

- **Plan y escritura (ejecutado):** un segundo script por stdin usó `assert/strict`, `planificar` y `replica.aplicarPlan` reales, con cliente SQL capturador. Siete casos pasaron: adopción sin otro cambio → `modificacion`; baja explícita → `baja`; inactivo con `activo:true` sin permiso de reactivar → sigue inactivo y `modificacion`; reactivación habilitada → `reactivacion`; CSV con cambio de área → modificación sin adopción; rechazo posterior por formato inexistente → sin aplicación; alta → sin marca de transición. En los cuatro primeros el SQL contiene `es_muestra = FALSE`; en los otros tres no. La opción de reactivación habilitada se probó directamente en el núcleo; la sincronización real la deshabilita.
- **Huella (ejecutado):** la comparación con `assert.notEqual` entre la misma entrada y contexto con `es_muestra:true/false` pasó. La transición está en `cambios`, `aplicar` y `resumen`, y el hash serializa el plan completo. Las pruebas BM-01 unitarias verifican además contador, acción y exclusión de CSV/rechazo inicial.
- **Bajas implícitas (ejecutado con simulación):** la suite de servicios comprueba adopción y posterior ausencia con desactivación; también comprueba que una muestra ausente permanece activa y que el `WHERE AND NOT es_muestra` rechaza un plan incompatible y provoca rollback simulado. La prueba unitaria de segunda sincronización modifica el contexto a mano: por sí sola no demuestra la escritura; la de servicios sí pasa por la escritura real con base simulada.
- **Respuesta y auditoría pequeña (ejecutado con simulación):** BM-01 de servicios verifica evento, resumen, detalle enviado a bitácora y estado en memoria. No usa PostgreSQL; su intérprete del UPDATE reconoce el literal `FALSE`. El script independiente de BM-R01 confirma que ese literal realmente aparece en el SQL construido.
- **Evaluaciones y generador (inferencia por lectura):** la adopción solo cambia `colaboradores.es_muestra`; no reetiqueta evaluaciones históricas. `datosMuestra.service.js` crea sus evaluaciones con `es_muestra=TRUE`, y sus filas siguen exponiendo esa marca en `evaluaciones.repo.js` y en el panel del evaluador. Mantener esa procedencia evita presentar puntajes sintéticos como reales y es consistente con el patrón snapshot de `CLAUDE.md`. El generador decide si cargar personas por existencia de `ED-1A2`, no por el flag de esta persona; generar evaluaciones toma todos los elegibles y no reescribe evaluaciones existentes. La adopción no introduce un camino nuevo de regeneración.
- **Otros consumidores (inferencia por búsqueda y lectura):** la búsqueda global de `es_muestra` y de borrado de colaboradores no encontró un borrado selectivo ni listado de personas basado en `colaboradores.es_muestra` que pierda protección al adoptar. Los lectores de esa columna en el backend son el contexto de réplica y el filtro de bajas; las marcas de formatos, períodos y evaluaciones son independientes. No se detectó contradicción nueva con las decisiones de arquitectura bloqueadas de `CLAUDE.md`.
- **Prueba e2e (solo inspección y sintaxis):** prepara una segunda persona de la fuente con `es_muestra=TRUE` y comprueba en SQL flag, actividad y predicado de elegibilidad para bajas. Comprueba respuesta y contadores. No ejecuta una ausencia posterior de esa persona: la expresión `sujeta` demuestra el predicado, no una baja real posterior. Su carencia de comprobación del evento persistido corresponde a BM-R01.

## Validación realizada y límites

- Ejecutados `git status --short`, `git diff HEAD`, `git rev-parse HEAD`; lectura completa de los seis archivos tocados, `CLAUDE.md` y lectura dirigida de esquema, generador, servicio CSV y consumidores con `rg`/`Get-Content`. Git avisó que no pudo leer el ignore global del usuario; devolvió el diff y el estado solicitados.
- Ejecutado desde `backend/`: `npm test -- --runInBand --coverage=false`. **36 suites y 1.140 pruebas pasaron; 0 fallos; 0 snapshots; 23,905 s**. Se deshabilitó coverage para no escribir artefactos en el repositorio. Los avisos de autenticación/configuración emitidos por casos negativos no hicieron fallar las pruebas.
- Ejecutados los dos scripts de stdin descritos: reproducción de 51 eventos y matriz de siete caminos más comprobación de huella. Sin archivos temporales ni conexiones a bases. Sus sustituciones solo existieron dentro de cada proceso Node y desaparecieron al terminar.
- Ejecutado `node --check tests/e2e/carga.pg.mjs`: salida 0, sin errores de sintaxis.
- No se ejecutó `npm run test:rbac` ni se levantó Docker: no se verificaron escrituras, rollback, bloqueos ni triggers sobre PostgreSQL real. El e2e fue leído, no ejecutado. No se conectó a la base de desarrollo.
- No se ejecutó build de frontend: no hay cambios de frontend y se evitó crear artefactos en el repositorio. No se ensayaron UI ni analítica en funcionamiento.
- Un `git status --short` posterior a las ejecuciones conservó exactamente las seis modificaciones iniciales; la única escritura adicional de esta revisión es este informe. No se hicieron commits, correcciones ni cambios de configuración.
