# Revisión independiente: ventana de activación

Fecha: 2026-10-28. HEAD: `eeacbbfce97cee275e3f1d4749e1ec4613973590`.

Alcance: cambios sin commitear contra ese HEAD, incluidos los archivos nuevos. Se inspeccionaron servicios, controlador, utilidades, zona, esquema, migración y README, PanelAdmin, pruebas unitarias y e2e y el prompt registrado; se siguieron db.js, empresa.repo.js, rutas, permisos, controlador de períodos y la generación de muestras. CLAUDE.md y docs/bitacora-tecnica.md aparecieron modificados durante la revisión por actividad externa: se incluyeron sus cambios documentales, sin aceptar sus afirmaciones de validación como evidencia propia.

## Resultado

**2 hallazgos: 0 críticos, 1 alto, 1 medio y 0 bajos.** La aritmética y los rechazos ordinarios pasan las pruebas, pero la nueva lectura de configuración puede bloquear el pool y el cambio de días puede persistir sin auditoría.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| VA-01 | Alta | Activar retiene una conexión y pide otra al mismo pool | Ejecutado con pool simulado y servicio/repositorio reales; bloqueo en PostgreSQL inferido del flujo y de max=10 |
| VA-02 | Media | Los días cambian aunque falle su bitácora | Ejecutado con fallo SQL simulado y servicio/repositorio reales; persistencia real inferida del autocommit |

## VA-01 — Activar puede agotar y bloquear el pool

**Severidad:** alta.

**Ubicación:** `backend/src/services/periodos.service.js:132`, en relación con `backend/src/services/periodos.service.js:42`, `backend/src/repositories/empresa.repo.js:13` y `backend/src/config/db.js:10`.

`activar` ya tiene el client de db.tx y el bloqueo FOR UPDATE cuando llama a diasActivacion. Esta termina en empresaRepo.obtener → db.query → pool.query, que necesita otra conexión. El pool compartido tiene máximo 10 y no configura un plazo de adquisición. Con diez activaciones concurrentes pueden quedar ocupadas las diez conexiones: una retiene el período y necesita una conexión libre para leer empresa; las otras nueve esperan ese período reteniendo sus conexiones. Ninguna puede terminar y devolver su conexión. PostgreSQL no puede resolver este ciclo como un deadlock SQL porque una de las esperas ocurre en la cola del pool de Node.

**Reproducción ejecutada:** desde backend, mediante un here-string de PowerShell enviado a `node`. El siguiente JavaScript reproduce la dependencia circular con el servicio y empresa.repo reales y un pool simulado; no abre conexiones ni escribe archivos:

```js
const path = require('path');
const root = process.cwd();
const put = (p, exports) => {
  const id = require.resolve(path.join(root, p));
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
let used = 0, wait = 0, done = 0;
const db = {
  tx: async fn => {
    used++;
    try {
      return await fn({ query: async sql =>
        /FROM config_periodo WHERE id/.test(sql)
          ? { rows: [{ id: 1, anio: 2026, numero_periodo: 4,
              periodos_por_anio: 4, frecuencia: 'trimestral',
              estado: 'configuracion' }] }
          : { rows: [], rowCount: 0 } });
    } finally { used--; done++; }
  },
  query: async () => {
    if (used >= 10) { wait++; return new Promise(() => {}); }
    return { rows: [{ dias_activacion_periodo: 30 }] };
  }
};
put('src/config/db.js', db);
put('src/config/zona.js', { hoy: () => '2026-10-28' });
const svc = require('./src/services/periodos.service');
Promise.all(Array.from({ length: 10 }, () => svc.activar(1, 'admin@x')));
setTimeout(() => console.log(JSON.stringify({ transacciones: used,
  lecturasEmpresaEsperando: wait, terminadas: done })), 100);
```

**Salida observada:** `{"transacciones":10,"lecturasEmpresaEsperando":10,"terminadas":0}`. Este simulador no implementa los bloqueos de filas: demuestra la petición de conexiones adicionales mientras se retienen las diez originales. La variante real de una lectura pendiente y nueve esperas FOR UPDATE es **inferencia**, pendiente de ejecución sobre PostgreSQL desechable.

**Impacto:** un administrador puede dejar bloqueadas activaciones y las restantes operaciones que usan ese pool, aun con peticiones legítimas repetidas. El consumidor tiene pool separado, pero el backend principal comparte el afectado.

**Corrección propuesta:** permitir `empresaRepo.obtener(client)` y leer mediante el mismo client de activación. Para coordinar además cambios concurrentes de días, tomar un bloqueo compatible con lectura y excluyente de UPDATE sobre la fila de empresa hasta finalizar la activación, con orden de adquisición documentado. Añadir una prueba con diez peticiones al mismo período y pool real limitado; todas deben terminar.

## VA-02 — Cambio de días sin bitácora atómica

**Severidad:** media.

**Ubicación:** `backend/src/services/empresa.service.js:204` y `backend/src/services/empresa.service.js:213`.

El UPDATE de empresa y sus INSERT de bitácora usan sentencias independientes fuera de db.tx. Si falla la auditoría o termina el proceso entre ambas, el nuevo plazo ya queda guardado, pero la petición falla y no existe evento del cambio. El `anterior` también se obtiene antes del UPDATE sin bloqueo: dos ediciones concurrentes pueden registrar el mismo anterior aunque la segunda haya sobrescrito el cambio de la primera.

**Reproducción ejecutada:** desde backend, enviar este JavaScript a `node` por entrada estándar. Se conserva empresa.repo real y se simula únicamente db.query:

```js
const path = require('path');
let dias = 30, bitacoras = 0;
const db = { query: async (sql, p) => {
  if (sql.startsWith('SELECT * FROM config_empresa'))
    return { rows: [{ frecuencia_evaluacion: 'trimestral',
      dias_activacion_periodo: dias }] };
  if (sql.includes('UPDATE config_empresa')) {
    dias = p[0];
    return { rows: [{ frecuencia_evaluacion: 'trimestral',
      dias_activacion_periodo: dias }] };
  }
  if (sql.includes('INSERT INTO bitacora'))
    throw Error('fallo simulado bitacora');
  throw Error(sql);
} };
const id = require.resolve(path.resolve('src/config/db.js'));
require.cache[id] = { id, filename: id, loaded: true, exports: db };
const svc = require('./src/services/empresa.service');
(async () => {
  try { await svc.actualizarCiclo({ dias_activacion_periodo: 0 }, 'admin@x'); }
  catch (e) { console.log(JSON.stringify({ error: e.message,
    diasPersistidos: dias, bitacoras })); }
})();
```

**Salida observada:** `{"error":"fallo simulado bitacora","diasPersistidos":0,"bitacoras":0}`. “Persistidos” es el estado del doble en memoria, no de una base real. La consecuencia sobre PostgreSQL se deduce del autocommit de las llamadas independientes a pool.query. La carrera del valor anterior se deduce del orden SELECT/UPDATE y no se ejecutó.

**Impacto:** se pueden vencer o reabrir ventanas sin registro del anterior/nuevo; un 500 comunica fracaso aunque la política ya cambió. La bitácora append-only no evita que falte un INSERT. Esto debilita el principio de trazabilidad declarado en CLAUDE.md:91 y la afirmación documental de que el cambio queda auditado; no supone que el trigger append-only esté roto.

**Corrección propuesta:** en una misma transacción, bloquear y leer empresa, validar, actualizar y escribir todas las entradas de bitácora usando su client. Un fallo debe revertir todo; una edición concurrente debe leer el anterior que efectivamente reemplaza. Verificar rollback ante fallo del INSERT y dos cambios concurrentes.

## Lo comprobado sin hallazgos

- **Ejecutado:** 29 suites y 892 tests pasan. Los 32 de periodos.ventana y 15 de empresa.ciclo comprueban las seis frecuencias, febrero bisiesto, cruces de año, límite inicio+30 inclusive y rechazo al día siguiente, días cero y ausentes, fechas del cliente ignoradas, creación vencida, reactivación vencida, snapshot de cadencia, listado y reapertura sin ventana. Las pruebas de servicio usan mocks; no acreditan bloqueos reales ni rollback SQL.
- **Ejecutado:** zona.hoy devuelve el 31/10 a `2026-11-01T04:59:59Z` y el 01/11 a `05:00:00Z`; los tests cambian TZ entre UTC, Tokio, Kiritimati y Los Ángeles. **Lectura:** la zona explícita de Intl y el calendario UTC de las utilidades evitan depender de la TZ del servidor. No se ejecutó la imagen del contenedor ni se verificó su ICU.
- **Ejecutado adicionalmente:** actualizarCiclo rechaza con 400 los ocho valores `true`, `false`, `[]`, `[30]`, `{}`, `' '`, `'2.5'` y `'1e2'`. Los tests cubren null, vacío, decimales y límites 0/366. El controlador solo pasa los dos campos previstos y la frecuencia usa el año de zona.hoy.
- **Lectura:** el rechazo de activar ocurre después de FOR UPDATE y de «ya está cerrado», antes del UPDATE y de generar evaluaciones; los días se vuelven a consultar en cada petición y la cadencia procede del período. Las cadenas comparadas por el flujo ordinario tienen formato fijo YYYY-MM-DD.
- **Lectura:** schema y migración coinciden en SMALLINT, NOT NULL, DEFAULT 30 y CHECK 0..366; el nombre previsto es `config_empresa_dias_activacion_periodo_check`. La migración es transaccional y usa IF NOT EXISTS; para el esquema anterior sin columna añade el default a las filas existentes. No se ejecutaron idempotencia ni restricciones en PostgreSQL. La consulta de pg_constraint solo filtra por nombre, no por tabla: no se reprodujo una colisión y no se cuenta como defecto demostrado del esquema soportado.
- **Lectura:** PanelAdmin elimina las fechas, consume la ventana del servidor, condiciona Activar a configuracion y activable, envía solo campos cambiados y recarga períodos después de guardar. No se ejecutó un navegador.
- **Lectura:** los cambios de outbox/catalogo fijan una fecha dentro de la ventana y completan el snapshot que ahora requiere el servicio; sus suites pasan. Sin embargo, el mock de empresa oculta la adquisición adicional de conexión de VA-01.
- **Lectura de la e2e:** prueba rechazos, ausencia de nuevas evaluaciones, reapertura, validación SQL y migración, y avanza la preparación hasta un período en plazo. En éxito restaura estado activo y 30 días, pero no restaura exactamente toda la base: quedan eventos, sellos de cierre del período original y fechas de cierre actualizadas; en excepción, finally tampoco restaura el período activo. Actualmente solo siguen comprobaciones de sesiones y sincronización diferida, sin una aserción identificada que dependa de esos sellos. No se atribuye un fallo de pruebas posteriores sin reproducirlo. La pila es desechable.
- **Búsqueda y lectura:** los únicos INSERT de evaluaciones en backend/src están en activar y datosMuestra.service.js. Este último genera historia cerrada marcada `es_muestra=TRUE`, omite períodos existentes y no activa un período real. Reabrir cambia estado pero no genera evaluaciones. No se identificó otro camino de generación real que eluda el rechazo.

## Validación realizada y límites

- `git status --short`, `git diff HEAD`, `git rev-parse HEAD`, búsquedas con rg y lectura de archivos/dependencias. El HEAD fue el indicado arriba; no se hicieron commits ni cambios de código/configuración/datos.
- Desde backend: `npm test -- --runInBand --coverage=false`: **29/29 suites, 892/892 pruebas, 0 snapshots, 22,527 s**. Se desactivó la escritura de cobertura para respetar que solo se modifique el informe.
- Dos reproducciones Node por stdin, descritas completas arriba, sin PostgreSQL, con dependencias SQL simuladas. Ocho entradas adicionales rechazadas con 400. No se crearon scripts ni datos temporales.
- Desde frontend: `npm run build -- --outDir "$env:TEMP/tipti-review-build-20261028"`: **falló antes de compilar**, con `Cannot read directory "../../..": Access is denied` y fallo de resolución de vite.config.js. No se atribuye al código ni se declara build aprobado. No se generó el directorio de salida.
- `docker version`: cliente 29.8.0, acceso al motor denegado (`permission denied ... docker_engine`). No se lanzó `npm run test:rbac`, ni se tocaron bases de desarrollo o desechables. Los 469/469 e2e y build correcto escritos en la bitácora son afirmaciones ajenas, **no verificación de esta revisión**.
- No se ejecutaron concurrencia real, migraciones, navegador ni escenarios de caída de PostgreSQL. La carrera activar/cambio de días no está serializada: un UPDATE puede confirmar después de la lectura y antes de generar evaluaciones; esto es inferido y requiere decidir si la política se fija al leer o al confirmar. No se cuenta por separado como incumplimiento demostrado sin esa definición. VA-01 debe corregirse aun si se acepta fijarla al leer.
