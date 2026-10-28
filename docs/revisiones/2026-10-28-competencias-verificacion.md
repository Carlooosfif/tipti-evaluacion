# Verificación independiente: competencias, segunda pasada

**Fecha:** 2026-10-28. **HEAD:** `6cff1bb27fcd555211b3ed57f5ef381c3f66c86c`.

**Alcance:** cambios sin commitear contra ese HEAD, incluidos los nuevos, limitado a las correcciones C1, C2 y C3 de `docs/revisiones/2026-10-28-competencias.md` y sus posibles regresiones. Se comenzó leyendo ese informe y obteniendo `git status --short`, `git diff HEAD`, `git rev-parse HEAD` y `git ls-files --others --exclude-standard`. El inventario inicial contiene 9 archivos modificados y 11 archivos nuevos. Se revisaron los validadores completos, controlador, servicio, repositorio, esquema, migración, pruebas y componentes afectados, además de las decisiones de `CLAUDE.md`. Los registros y afirmaciones de verificaciones anteriores no se adoptan como evidencia propia.

## Resultado

**1 hallazgo: 0 críticos, 0 altos, 1 medio y 0 bajos.** C1 está corregido por inspección y por las comprobaciones JavaScript ejecutadas, pendiente de confirmación contra PostgreSQL; C3 queda corregido en los caminos comprobados. C2 bloquea correctamente el editor que guarda, pero queda una pérdida de edición en otra matriz de la misma pantalla durante la recarga compartida.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| V1 (C2 residual) | Media | Guardar un formato todavía puede borrar la edición de su matriz durante la petición | Ejecutado con `guardar`, `completarMatriz` y el efecto reales aislados; conexión entre componentes inferida del JSX, sin navegador |

## V1 — La recarga compartida borra ediciones de matrices vecinas

**Severidad:** media.

**Ubicación:** `frontend/src/pages/PanelAdmin.jsx:491`; bloqueo local en `:490` y `:528`; recarga desde el formato en `:359`, propagación del callback en `:444` y reemplazo de formatos en `:56`.

**Defecto:** `guardando` pertenece a cada editor. Al guardar los datos de un formato, solo se bloquea su propio formulario. Su matriz permanece habilitada porque su `guardando` sigue en `false`. Al finalizar el PUT, `onGuardado()` llama a `cargar()`, que reemplaza todos los objetos `formato` con la respuesta del GET. El efecto de la matriz depende de la identidad completa de `formato` y asigna incondicionalmente la matriz del servidor, aunque el cambio haya sido solamente el nombre del formato. Esto también alcanza a matrices de otros formatos al guardar una matriz.

**Impacto concreto:** un administrador pulsa «Guardar cambios» de un formato y, mientras espera, ajusta su matriz de 100/0 a 60/40. Al completar el guardado del formato, pierde 60/40 sin haber guardado la matriz y sin advertencia de descarte. Los nuevos `fieldset` no cierran este caso. Es una cobertura incompleta de C2; no se atribuye como una regresión introducida exclusivamente por esos `fieldset`.

**Reproducción manual propuesta (no ejecutada en navegador):** demorar el PUT del formato, cambiar los pesos en la matriz habilitada durante la espera, liberar el PUT y observar la recarga. No requiere dos usuarios ni dos pestañas.

**Reproducción ejecutada:** desde la raíz, envié por stdin a `node` un experimento que extrae el código actual. El siguiente script reproduce la parte correspondiente del experimento:

```js
const fs = require('fs'), vm = require('vm');
const src = fs.readFileSync('frontend/src/pages/PanelAdmin.jsx', 'utf8');
const inicio = src.indexOf('const SECCIONES_CANONICAS');
const definiciones = src.slice(inicio,
  src.indexOf('// ============================================================================',
    src.indexOf('function completarMatriz')));
const efecto = src.match(/useEffect\(\(\) => setMatriz\(completarMatriz\(formato.matriz, totalPeriodos\)\), \[formato, totalPeriodos\]\);/)[0];
let visible, liberar;
const espera = new Promise(r => liberar = r);
const contexto = {
  formato: { codigo: 'AA', matriz: [
    { numero_periodo: 1, seccion: 'objetivos', aplica: true, peso: 100 },
    { numero_periodo: 1, seccion: 'competencias', aplica: false, peso: 0 },
  ] }, totalPeriodos: 1,
  datos: { nombre: 'Actualizado' },
  setMatriz: v => visible = v, useEffect: fn => fn(),
  setGuardando() {}, setAviso() {}, setEditando() {},
  api: async () => espera,
  onGuardado: async () => {
    contexto.formato = structuredClone(contexto.formato);
    vm.runInContext(efecto, contexto);
  },
};
vm.createContext(contexto);
vm.runInContext(definiciones, contexto);
vm.runInContext(efecto, contexto);
const ini = src.indexOf('  const guardar = async () => {',
  src.indexOf('function EditorFormato'));
const guardar = src.slice(ini, src.indexOf('\n  const cambiarEstado', ini))
  .replace('const guardar =', 'globalThis.guardar =');
vm.runInContext(guardar, contexto);
(async () => {
  const pendiente = contexto.guardar();
  visible = [
    { numero_periodo: 1, seccion: 'objetivos', aplica: true, peso: 60 },
    { numero_periodo: 1, seccion: 'competencias', aplica: true, peso: 40 },
  ];
  console.log('matriz editada durante PUT de formato: ' + visible.map(m => m.peso));
  liberar(); await pendiente;
  console.log('matriz tras recarga: ' + visible.map(m => m.peso));
})();
```

**Salida observada:**

```text
matriz editada durante PUT de formato: 60,40
matriz tras recarga: 100,0
```

El experimento ejecuta las funciones reales con peticiones y setters simulados. No monta React: la habilitación de la matriz durante el guardado ajeno y el disparo del efecto por el GET se deducen del JSX y sus dependencias. No se presenta como prueba de interacción en un navegador.

**Corrección propuesta:** conservar los borradores de matrices cuando la recarga solo cambia otros campos; aplicar una respuesta a una matriz únicamente si corresponde a su propio guardado y su versión local no cambió. Alternativamente, coordinar el bloqueo de todos los editores que puede reemplazar la recarga. Verificar también el guardado de una matriz mientras se edita la de otro formato.

## Lo comprobado sin hallazgos

- **C1, ejecución JavaScript independiente:** recorrí los 25 caracteres de `BLANCOS`. Para cada uno probé nombre vacío, ítem vacío y duplicado de `Integridad` como `blanco + INTEGRIDAD + blanco`: **75 entradas rechazadas por el backend y las mismas 75 por el frontend**. Cargué el módulo real del frontend en `vm`, retirando únicamente `export`; el backend se cargó con `require`. Incluye tabulación, CR/LF, NBSP, espacio ideográfico, U+FEFF y el resto de la lista explícita. No se confunde esta definición con todos los caracteres que Unicode clasifica de alguna manera como espacios: es el conjunto explícito de 25 caracteres equivalente a `String.trim()`.
- **C1, pruebas ejecutadas:** la suite compara las listas de los cuatro archivos (esquema, migración, backend y frontend), comprueba que contienen 25 caracteres y verifica el recorte de extremos sin tocar blancos interiores. Pasó. La comparación de SQL es textual con decodificación de escapes en JavaScript; no es ejecución SQL.
- **C1, inspección SQL:** `public.recortar_blancos()` usa `pg_catalog.btrim` con la misma lista explícita en el esquema y la migración. Ambos CHECK la invocan y el índice usa `lower(public.recortar_blancos(competencia))`. La función es `IMMUTABLE`, `STRICT`, usa nombre calificado y fija `search_path` con `pg_temp` al final, conforme a `CLAUDE.md`. No se encontró otra discrepancia de blancos en esos caminos. La equivalencia de minúsculas Unicode entre JavaScript y las posibles configuraciones regionales de PostgreSQL no se probó.
- **Migración, inferido:** contiene `BEGIN/COMMIT`; crea/reemplaza la función dentro de la transacción y diagnostica vacíos y duplicados antes de recrear CHECK e índice. Recrearlos incondicionalmente, después del diagnóstico, sustituye las restricciones antiguas basadas en `btrim()` incluso si ya existen sus nombres. La segunda aplicación deja las mismas reglas y filas; no conserva los OID de los objetos recreados. No hay DML que corrija o borre datos. Ante datos inválidos, la excepción deja la transacción abortada y el rollback debe revertir también el cambio de función. **No ejecutado contra PostgreSQL**: actualización desde la versión anterior, segunda aplicación y rollback permanecen sin confirmar en motor real. La e2e existente no prepara explícitamente las restricciones anteriores basadas en `btrim()`; elimina restricciones para fabricar el catálogo inválido.
- **C2, inferido del código:** los tres formularios tienen `fieldset disabled={guardando}` y sus campos y acciones de agregar/quitar/guardar están dentro. El catálogo mantiene el bloqueo durante PUT y GET; matriz y formato durante PUT y `onGuardado()`, con desbloqueo en `finally`, también ante error. Editar/cancelar y activar/desactivar el formato también se bloquean mientras guarda ese formato. Esto cierra el caso original de editar el propio catálogo durante su PUT/GET. El botón de ocultar catálogo no modifica el borrador. V1 limita la garantía entre editores.
- **C3, ejecución independiente del controlador real:** inyecté un repositorio contador y la clase de error en un cargador de módulo por `new Function`; validador y cuerpo del controlador son los archivos actuales. Con nombre `A\u0000B` y con ítem `x\u0000y` obtuve respectivamente `HTTP=400 campo=competencia repositorio=0` y `HTTP=400 campo=items repositorio=0`. Son estados del error remitido a `next`, no peticiones HTTP reales. La suite ejecutada también prueba ambos rechazos y la traducción defensiva de `22021` a 400 con repositorio simulado. La escritura de NUL no se alcanza en esos casos.
- **Regresión habitual, ejecución:** la suite conserva aceptación y recorte de catálogo válido, límite de 80 caracteres, rechazo de lista vacía, duplicados, nombre largo, falta de ítems e ítem vacío, además de errores 400/404 y propagación de fallos ajenos a la validación.
- **Activación/reactivación, pruebas unitarias ejecutadas e inspección:** se conserva `RETURNING id`, la inserción de detalle restringida a IDs nuevos y la ausencia de `ON CONFLICT` en ese detalle; con cero evaluaciones nuevas no se inserta detalle. Los dos casos específicos pasaron con base simulada. No hay una modificación de este camino necesaria para C1-C3 que altere esas garantías. No se ejecutó una activación nueva contra una base real ni se midió su número de ítems.
- **Avisos, inspección:** siguen junto a las acciones dentro de las tarjetas, con `role="alert"`, estilos de éxito/error y conversión segura del detalle de error. Los `fieldset` no contienen el aviso local y no lo deshabilitan. No se verificó visibilidad geométrica ni anuncio por lector de pantalla. No se encontró una nueva contradicción de arquitectura dentro de las correcciones revisadas.

## Validación realizada y límites

| Comando o experimento ejecutado | Resultado |
|---|---|
| `git status --short`, `git diff HEAD`, `git diff HEAD --stat`, `git rev-parse HEAD`, `git ls-files --others --exclude-standard` | Inventario y HEAD indicados; avisos de permisos al leer el ignore global de Git |
| Lecturas UTF-8 mediante `Get-Content`, búsquedas `rg`, revisión de dependencias | Inspección estática de código, SQL, pruebas y decisiones de arquitectura |
| En `backend/`: `npm test -- --runInBand --coverage=false` | **845/845 pruebas, 27/27 suites**, salida 0, 24,601 s; cobertura desactivada para evitar escribir artefactos en el repositorio |
| Node por stdin: validadores reales de backend y frontend | 75 entradas de blancos rechazadas en cada capa |
| Node por stdin: controlador real con repositorio contador | 2 rechazos de NUL con estado 400; 0 llamadas al repositorio |
| Node por stdin: guardado real de formato y efecto real de matriz con promesa controlada | 1 pérdida de borrador reproducida: 60/40 → 100/0 |
| En `frontend/`: `npm run build -- --outDir "$env:TEMP/tipti-competencias-verificacion-build"` | Salida 1: esbuild no puede leer el directorio padre ni resolver `vite.config.js` por permisos. No demuestra un defecto del código |
| `docker version --format '{{.Server.Version}}'` | Acceso denegado a configuración y `docker_engine`; no se levantó ninguna pila |
| `Get-Command psql,postgres,initdb -ErrorAction SilentlyContinue` | Ninguno encontrado en PATH |

No se ejecutó `npm run test:rbac` porque Docker está inaccesible. No se consultó ni modificó la base de desarrollo. No se crearon bases ni tablas desechables. No se verificaron en PostgreSQL real CHECK, índice, SQLSTATE, cambio desde restricciones anteriores, idempotencia o rollback de migración. No se instalaron dependencias ni se automatizó un navegador. Las cifras e2e y visuales de la bitácora y del registro anterior no sustituyen estas verificaciones pendientes.

Los experimentos se ejecutaron por stdin, sin crear scripts temporales. El build falló antes de generar su salida. Solo se escribió este informe; no se corrigió código, no se modificaron pruebas, configuración o datos, ni se hicieron commits.
