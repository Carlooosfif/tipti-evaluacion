# Revisión independiente: competencias

Fecha: **2026-10-28**. HEAD completo (`git rev-parse HEAD`): `6cff1bb27fcd555211b3ed57f5ef381c3f66c86c`.

Alcance: cambios sin commitear contra ese HEAD, incluidos los archivos nuevos. Se revisaron completos los nueve archivos modificados y los ocho nuevos identificados con `git status --short`, `git diff HEAD` y `git ls-files --others --exclude-standard`: `CLAUDE.md`, controlador de formatos, servicio de períodos, e2e RBAC, README de migraciones, esquema, bitácora técnica, PanelAdmin y estilos; además, validador y prueba de catálogo, e2e de competencias, migración del catálogo, plantilla y prompt de revisión, espejo del frontend y script PowerShell. Se siguieron el repositorio de configuración, transacciones, manejador de errores, cliente HTTP y rutas. Los comentarios y cifras de la bitácora no se consideran evidencia de ejecución de esta revisión.

## Resultado

**3 hallazgos: 0 críticos, 0 altos, 2 medios y 1 bajo.** El cambio mejora la validación habitual y el aislamiento del snapshot, pero deja una protección SQL incompleta y puede borrar ediciones locales durante el guardado.

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| C1 | Media | Los controles SQL y la migración aceptan blancos que rechaza la aplicación | Inferido del SQL; rechazo JavaScript ejecutado |
| C2 | Media | La recarga después de guardar sobrescribe ediciones hechas durante la petición | Ejecutado con el cuerpo real de `guardar` y promesas controladas; sin navegador |
| C3 | Baja | NUL supera la validación y su rechazo de PostgreSQL queda como 500 | Validador y manejo de `22021` ejecutados con repositorio simulado; rechazo real de PostgreSQL inferido |

## C1 — Los controles SQL no usan la misma definición de blanco

**Severidad:** media.

**Ubicación:** `db/schema.sql:227`, `db/schema.sql:230`, `db/schema.sql:238`; `db/migraciones/2026-10-29-catalogo-competencias.sql:34`, `:40`, `:46`, `:59` y `:64`.

**Defecto e impacto:** `btrim(texto)` sin segundo argumento elimina únicamente el espacio ordinario, mientras que `String.trim()` elimina también tabulaciones, saltos de línea y espacios como U+00A0. Por tanto, las restricciones nuevas permiten nombres e ítems formados solo por esos blancos y nombres repetidos con esos caracteres en los extremos. Una base antigua con esos datos pasa el diagnóstico de la migración y conserva el estado inválido. También puede introducirlos una escritura SQL con los permisos ordinarios de `app_rw`. No es un bypass del PUT: ese camino sí los recorta o rechaza.

Esto contradice la decisión de `CLAUDE.md` de hacer los estados inválidos estructuralmente imposibles y su regla nueva de imponer la misma identidad y validación en base y aplicación. La discrepancia está en las nuevas barreras SQL, aunque los datos inválidos pudieran existir antes.

**Reproducción:** ejecuté desde la raíz, por stdin de Node:

```js
const { validarCatalogo } = require('./backend/src/utils/catalogoCompetencias.util');
for (const nombre of ['\t', '\n', '\u00a0']) {
  console.log(JSON.stringify(nombre),
    validarCatalogo([{ competencia: nombre, items: ['x'] }]).error.detalle.motivo);
}
```

Salida observada: los tres casos devuelven `nombre_vacio`.

La siguiente reproducción SQL se propone **exclusivamente sobre una base desechable con el esquema actual; no fue ejecutada**:

```sql
BEGIN;
INSERT INTO formatos(codigo, nombre) VALUES ('REV-C1', 'Revisión');
INSERT INTO catalogo_competencias(formato_id, orden, competencia)
SELECT id, 1, E'\t' FROM formatos WHERE codigo = 'REV-C1';
INSERT INTO catalogo_competencias(formato_id, orden, competencia)
SELECT id, 2, 'Integridad' FROM formatos WHERE codigo = 'REV-C1';
INSERT INTO catalogo_competencias(formato_id, orden, competencia)
SELECT id, 3, E'\tINTEGRIDAD\t' FROM formatos WHERE codigo = 'REV-C1';
INSERT INTO catalogo_competencia_items(competencia_id, orden, descripcion)
SELECT cc.id, 1, E'\n' FROM catalogo_competencias cc
JOIN formatos f ON f.id = cc.formato_id WHERE f.codigo = 'REV-C1';
ROLLBACK;
```

**Resultado inferido:** los INSERT pasan los CHECK y el índice nuevos. Igualmente, esos valores no disparan las ramas de vacíos/duplicados del diagnóstico de migración. No se afirma haber observado ese resultado en PostgreSQL.

**Corrección propuesta:** definir explícitamente el conjunto de blancos admitido y compartir su semántica entre la normalización JavaScript, los CHECK, el índice y el diagnóstico de migración. Incluir tabulación, CR/LF y NBSP en las pruebas contra PostgreSQL. No normalizar datos antiguos silenciosamente: diagnosticarlos y abortar antes de cambiar el esquema.

## C2 — La recarga borra cambios locales realizados durante el guardado

**Severidad:** media.

**Ubicación:** `frontend/src/pages/PanelAdmin.jsx:592` y `frontend/src/pages/PanelAdmin.jsx:631`; controles editables en `:659` y siguientes, con bloqueo limitado al botón Guardar en `:690`.

**Defecto e impacto:** mientras se espera el PUT y el GET posterior, los campos y botones de agregar/quitar siguen habilitados. El PUT contiene el catálogo del instante inicial; al terminar, `cargarCatalogo()` asigna incondicionalmente el catálogo del servidor al estado. Una modificación posterior al clic desaparece y se muestra un aviso de éxito. La recarga incondicional es nueva en este diff y provoca pérdida de trabajo local, especialmente con red lenta.

**Reproducción ejecutada:** extraje del archivo actual el cuerpo completo de `guardar` de `EditorCatalogoCompetencias`, lo ejecuté mediante `vm` y mantuve el PUT pendiente con una promesa. Simulé la edición local y después devolví el catálogo efectivamente enviado al servidor. Este fragmento reproduce el experimento desde la raíz (`node` por stdin):

```js
const fs = require('fs');
const vm = require('vm');
(async () => {
  const src = fs.readFileSync('frontend/src/pages/PanelAdmin.jsx', 'utf8');
  const ini = src.indexOf('  const guardar = async () => {',
    src.indexOf('function EditorCatalogoCompetencias'));
  const cuerpo = src.slice(ini, src.indexOf('\n  return (', ini))
    .replace('const guardar =', 'globalThis.guardar =');
  const inicial = [{ competencia: 'A', items: ['x'] }];
  let visible = inicial, persistido, liberar;
  const espera = new Promise(r => liberar = r);
  const ctx = {
    competencias: inicial, formato: { codigo: 'AA' },
    problemasCatalogo: () => [], setMarcados() {}, setGuardando() {},
    setAviso(a) { ctx.aviso = a; },
    api: async (_, op) => {
      persistido = structuredClone(op.body.competencias);
      await espera;
    },
    cargarCatalogo: async () => { visible = structuredClone(persistido); },
  };
  vm.createContext(ctx); vm.runInContext(cuerpo, ctx);
  const pendiente = ctx.guardar();
  visible = [{ competencia: 'A', items: ['editado durante PUT'] }];
  console.log('antes', JSON.stringify(visible));
  liberar(); await pendiente;
  console.log('después', JSON.stringify(visible), JSON.stringify(ctx.aviso));
})();
```

**Salida observada:** antes, `items:["editado durante PUT"]`; después, `items:["x"]` y aviso `tipo:"ok"`, «Catálogo de competencias de AA guardado (aplica a evaluaciones futuras).» La prueba aísla la secuencia asíncrona: no monta React ni mide el navegador; que los controles permanecen habilitados se comprobó leyendo el JSX.

**Corrección propuesta:** bloquear todos los controles del catálogo mientras dure PUT+GET, por ejemplo con un `fieldset disabled={guardando}`, o llevar una versión local y aplicar la respuesta únicamente si no hubo ediciones posteriores al envío. Verificar con una petición demorada y edición durante la espera.

## C3 — Un NUL aceptado sigue terminando en 500

**Severidad:** baja.

**Ubicación:** `backend/src/utils/catalogoCompetencias.util.js:33` y `backend/src/controllers/formatos.controller.js:140`.

**Defecto e impacto:** JSON permite `\u0000`. Ni el nombre ni los ítems lo rechazan; `trim()` lo conserva. PostgreSQL no admite el byte NUL en texto y su error de codificación `22021` no está entre los tres códigos traducidos a 400. Una petición autenticada con ese carácter alcanza el repositorio y acaba en un error interno, en lugar de señalar el campo inválido. No implica pérdida persistente: la transacción del repositorio revierte. Es una laguna de la garantía de esta tarea de no producir 500 por un catálogo inválido; no se atribuye como regresión exclusiva del nuevo código.

**Reproducción ejecutada:** probé las entradas `[{competencia:'A\u0000B',items:['Cumple']}]` y `[{competencia:'Integridad',items:['A\u0000B']}]` con `validarCatalogo`: ambas devuelven `{catalogo:...}` sin error. Después cargué el controlador real con un repositorio simulado cuyo `reemplazarCompetencias` lanza `Object.assign(new Error(...), {code:'22021'})`, y pasé el error al `errorHandler` real, con configuración de producción simulada.

Salida observada para **cada uno de los dos campos**: `enviado=true HTTP=500`. El código de carga usado fue:

```js
function modulo(ruta, requerir) {
  const m = { exports: {} };
  new Function('require', 'module', 'exports',
    require('fs').readFileSync(ruta, 'utf8'))(requerir, m, m.exports);
  return m.exports;
}
```

Se inyectaron únicamente el repositorio y la configuración; validador, controlador y manejador de errores proceden de los archivos actuales. **No se ejecutó el rechazo contra PostgreSQL:** el SQLSTATE y la imposibilidad de almacenar NUL se usan como inferencia; lo ejecutado demuestra la aceptación y la clasificación de ese error como 500.

**Corrección propuesta:** rechazar NUL en nombres e ítems antes de entrar al repositorio, con 400 y posición del campo, y reflejarlo en el frontend. Añadir una prueba de integración del carácter real; no convertir indiscriminadamente cualquier fallo de base en un error de entrada.

## Lo comprobado sin hallazgos

- **Ejecutado:** `npm test` termina con **811/811 pruebas y 27/27 suites correctas**, incluidos los 21 casos nuevos de catálogo. Confirma el rechazo habitual de lista vacía, nombre vacío, nombre de 81 caracteres, duplicado con mayúsculas/espacios ordinarios, ausencia de ítems e ítem vacío; normalización y aceptación del límite de 80. Los casos del controlador y de activación de esa suite usan mocks, no PostgreSQL.
- **Leído/inferido:** el repositorio reemplaza el catálogo y audita dentro de `db.tx`; el wrapper hace ROLLBACK ante un error. No se encontró una escritura parcial en ese camino. Los valores se envían como parámetros SQL. Las rutas de catálogo mantienen el permiso `formatos.gestionar`; este diff no abre permisos nuevos.
- **Leído más pruebas unitarias ejecutadas:** la activación conserva los identificadores devueltos por `INSERT ... RETURNING id`, restringe el detalle a esos IDs y evita insertar cuando no hay nuevos. El INSERT del detalle ya no usa `ON CONFLICT DO NOTHING`. No hay un UPDATE/DELETE del detalle histórico en ese cambio. Esto corrige la alteración por reactivación y la omisión silenciosa por conflicto en los casos cubiertos por mocks.
- **Inferido del SQL:** con catálogo válido, cada ítem participa en el JOIN de inserción de detalle para las evaluaciones nuevas que usan competencias. No hay filtro adicional que descarte ítems. No se verificó el conteo real de una activación nueva.
- **Leído/inferido:** la migración está encerrada en BEGIN/COMMIT, diagnostica antes del DDL y no contiene UPDATE/DELETE/TRUNCATE de datos. Sus operaciones están protegidas para una segunda aplicación en el esquema esperado. No se reprodujo su idempotencia ni su rollback en una base real; C1 limita la cobertura del diagnóstico.
- **Leído/inferido:** los tres editores instancian `AvisoLocal` dentro de su propia tarjeta; matriz y catálogo inmediatamente después del botón, formato después del bloque de edición. El componente tiene `role="alert"` y estilos de éxito/error. No se comprobó visibilidad geométrica, desplazamiento ni anuncio por lector de pantalla en un navegador. C2 afecta la fiabilidad del estado comunicado por el catálogo.
- No se hallaron otras contradicciones arquitectónicas en los cambios revisados; la contradicción de integridad de base está descrita en C1.

## Validación realizada y límites

Comandos ejecutados desde el repositorio, salvo donde se indica:

| Comando o experimento | Resultado |
|---|---|
| `git status --short`, `git diff HEAD`, `git rev-parse HEAD`, `git ls-files --others --exclude-standard` | Inventario de 9 modificados y 8 nuevos; HEAD indicado arriba |
| Lecturas completas mediante `Get-Content -Encoding utf8`, búsquedas `rg` y seguimiento de dependencias | Revisión estática del alcance descrito |
| En `backend/`: `npm test -- --runInBand --coverageDirectory=$env:TEMP/tipti-review-competencias-coverage` | Salida 0; 811 pruebas, 27 suites; 25,138 s |
| En `frontend/`: `npm run build -- --outDir $env:TEMP/tipti-review-competencias-build` | Salida 1; esbuild no puede leer directorio padre ni resolver `vite.config.js` por permisos. No es evidencia de un defecto del código |
| `docker version --format '{{.Server.Version}}'` | Sin acceso a `docker_engine` ni a configuración Docker; no se pudo usar una pila desechable |
| `Get-Command psql,postgres,initdb -ErrorAction SilentlyContinue` | Ningún ejecutable encontrado en PATH |
| Experimentos Node por stdin | Dos aceptaciones de NUL, dos respuestas 500 ante `22021` simulado, tres rechazos JavaScript de blancos y una pérdida de edición durante PUT/GET |
| `git status --short --untracked-files=all` al cerrar la validación | Mismos archivos iniciales; el informe se agrega después |

No se ejecutó `npm run test:rbac` porque Docker está inaccesible. No se usó ni modificó la base de desarrollo. No se verificaron con PostgreSQL real la activación nueva, la reactivación, las restricciones, la migración ni la concurrencia de guardados. Tampoco se automatizó un navegador ni se probaron dispositivos o lectores de pantalla. Las 435 comprobaciones e2e y las mediciones visuales que cita la bitácora no se adoptan como resultados de esta revisión.

Las salidas de cobertura se dirigieron fuera del repositorio y se eliminaron al finalizar; el build no creó su directorio de salida. Los experimentos se ejecutaron por stdin sin crear scripts. No se corrigió código ni se modificaron pruebas, configuración, datos o commits. El único archivo escrito deliberadamente en el repositorio es este informe.
