# Revisión independiente: bug-competencias, corrección de BC-01

Fecha: 2026-10-30.

HEAD: `fdfbed41fa698c2f43fa1b2320c613a0e27f71ab`.

Alcance: cambios sin commitear contra ese HEAD, limitados a verificar la corrección de BC-01. Inventario obtenido mediante `git status --short` y `git diff HEAD`: modificado `frontend/src/pages/FormularioEvaluacion.jsx`; nuevos `frontend/src/puntajes.js`, `backend/tests/valorSelector.test.js`, `docs/revisiones/2026-10-30-bug-competencias.md` y `docs/revisiones/2026-10-30-bug-competencias-2.md`. Se leyeron completos los cinco archivos, incluidos los nuevos que no aparecen en el diff. Los informes anteriores se utilizaron para identificar el defecto, sin aceptar sus ejecuciones como evidencia propia.

Foco solicitado, literalmente:

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> Segunda pasada: verificar SOLO la correccion de BC-01 de docs/revisiones/2026-10-30-bug-competencias-2.md.
> - frontend/src/puntajes.js opcionesPuntaje y su uso en FormularioEvaluacion.jsx: que un puntaje decimal valido (3.5) se muestre seleccionado en su lugar, sin redondear, que se conserve al reenviar, que enteros y vacio no anadan opciones, y que elegir otro valor despues se comporte bien
> - backend/tests/valorSelector.test.js (BC-01): si comprueba lo que dice

## Resultado

**0 críticos, 0 altos, 0 medios y 0 bajos.** No se encontraron hallazgos en la corrección de BC-01. El decimal dispone de una opción coincidente y ordenada y conserva su valor en el recorrido aislado de edición y reenvío. No se verificó el navegador ni persistencia real.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| — | — | Sin hallazgos | Ejecutado: helper real, renderizado React en servidor, handler y autosave aislados, suite de pruebas. Inferido: integración en navegador y persistencia según código. |

No hay apartados individuales de hallazgos porque no se identificaron defectos dentro del foco solicitado.

## Lo comprobado sin hallazgos

### Valor decimal seleccionado y ordenado

**Ejecutado:** importación ESM del contenido real de `frontend/src/puntajes.js` mediante URL `data:`, sin quitar ni sustituir exports. Para `"3.5"` y `3.5`, `valorSelector` devuelve `"3.5"` y `opcionesPuntaje` devuelve `["1","2","3","3.5","4","5"]`. Se construyó un select React con esas funciones y se ejecutó `react-dom/server.renderToStaticMarkup`: se comprobó con una aserción que contiene `value="3.5" selected=""`. El decimal tiene su posición entre 3 y 4 y no se redondea.

El mismo renderizado se ejecutó para **7 entradas**: `"3.5"`, `3.5`, `"4.0"`, `4`, `null`, `""` y `undefined`. En todas existe una opción seleccionada coincidente; los dos enteros producen cinco opciones numéricas y los tres vacíos también, más la opción vacía del formulario.

**Ejecutado:** barrido de los **41 puntajes** `"1.0"` a `"5.0"` en pasos de 0.1. Para cada uno se exigió coincidencia única, orden numérico, cinco opciones para enteros o seis para fracciones y conservación exacta de su valor numérico. Todas las aserciones pasaron. No se afirmó validar entradas ajenas al contrato: el helper normaliza valores, no sustituye la validación de dominio.

**Inferido por lectura:** `FormularioEvaluacion.jsx:316` emplea `valorSelector(it.puntaje)` y la línea 322 genera las opciones con `opcionesPuntaje(it.puntaje)`. La comprobación de selección anterior reproduce esas propiedades con React real, pero no monta la pantalla completa ni un DOM de navegador.

### Reenvío y elección posterior

**Ejecutado:** un script Node por entrada estándar extrajo del archivo real los cuerpos de `programarGuardado`, `mutar` y el handler `onChange` de competencias y los ejecutó en `vm`. Se usó la función real `texto` del frontend; se simularon `setEv`, los indicadores de guardado, red y temporizador. El callback del temporizador se ejecutó explícitamente y el payload se serializó y deserializó como JSON.

Estado inicial de los tres ítems de competencia A, órdenes 1, 2 y 3: `["3.5","4.0",null]`. Resultados observados, con aserciones aprobadas:

| Acción ejecutada | Puntajes del payload JSON |
|---|---|
| Cambiar el segundo ítem a `"5"` | `[3.5,5,null]` |
| Cambiar el primer ítem de 3.5 a `"4"` | `[4,5,null]` |
| Vaciar el primer ítem | `[null,5,null]` |
| Elegir `"2"` en el primer ítem vacío | `[2,5,null]` |

Tras pasar a 4, se comprobó además que `opcionesPuntaje` ya no contiene 3.5. La desaparición de la opción transitoria corresponde al nuevo valor del estado; no queda una selección huérfana. La primera transición demuestra que editar otro ítem conserva el decimal sin redondearlo.

**Inferido por lectura:** el autosave de la línea 51 convierte el valor almacenado mediante `Number`, no mediante la lista de opciones. `frontend/src/api.js` serializa el body con `JSON.stringify`. El validador real leído en `backend/src/utils/evaluacionValidacion.util.js` admite un decimal entre 1 y 5. El fragmento de `guardarParcial` leído en `backend/src/services/evaluaciones.service.js:220` escribe el puntaje recibido; su respuesta incluye objetivos y agregados, sin reemplazar el arreglo de competencias local. No se ejecutó esa transacción ni una petición HTTP.

### Qué demuestra la prueba BC-01

**Comprobado por lectura y ejecución:** `backend/tests/valorSelector.test.js` lee el helper real y ejecuta su cuerpo en `vm`, eliminando las palabras `export function`; no copia una implementación alternativa. El test BC-01 comprueba ambos tipos de 3.5, el arreglo completo ordenado, pertenencia del valor seleccionado, ausencia de opciones adicionales para `"4.0"`, `4`, `null` y `""`, y `Number(valorSelector('3.5')) === 3.5`. Son aserciones efectivas sobre el módulo real.

El comentario «el selector lo muestra seleccionado» se apoya allí en la pertenencia a la lista, sin renderizar React. La frase sobre reenvío comprueba la conversión numérica aislada, no el autosave. El otro test de integración solo busca expresiones regulares en el archivo JSX. Estas limitaciones no son un defecto demostrado de la corrección: la revisión complementó esas comprobaciones con renderizado en servidor y ejecución aislada del handler/autosave. La suite no cubre por sí sola interacciones posteriores, navegador, red ni persistencia.

### Arquitectura e integridad dentro del foco

**Inferido por lectura:** se revisó `CLAUDE.md`. No se encontró una contradicción nueva con sus decisiones bloqueadas: el cambio adapta la representación del valor existente y no modifica cálculo, snapshots, permisos ni auditoría. Las cinco opciones enteras ya estaban en HEAD; su traslado al helper no introduce una escala distinta. No se amplió esta segunda pasada a defectos anteriores o ajenos a BC-01.

## Validación realizada y límites

- `git status --short`, `git diff HEAD`, `git rev-parse HEAD` y `git diff --stat HEAD`: inventario y HEAD indicados. Git advirtió que no pudo leer el archivo global de exclusiones por permisos; sí devolvió el estado y el diff del repositorio.
- Lecturas completas con `Get-Content`, repetidas en tramos donde la salida se truncó: los cinco archivos del inventario y `CLAUDE.md`. Dependencias leídas: cliente HTTP y validación del frontend, validador del backend y fragmento de escritura/respuesta de `guardarParcial`; también ambos `package.json`.
- Desde `backend/`: `npm test -- --runInBand --coverage=false`, salida 0, **45/45 suites y 1421/1421 pruebas aprobadas**, 0 snapshots, 35.854 s. Incluye la suite modificada. Se desactivó cobertura para evitar escribir artefactos adicionales en el repositorio.
- Desde `frontend/`: `npm run build`, salida 1, **2 errores de esbuild**: `Cannot read directory "../../..": Access is denied` y `Could not resolve ... frontend\\vite.config.js`. El build no quedó validado; el error ocurre al cargar configuración y no demuestra un defecto de BC-01.
- Script `@' ... '@ | node` desde la raíz: **7 renderizados**, **41 puntajes válidos** y **4 transiciones** descritas arriba; salida 0. Carga del helper con `import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync('frontend/src/puntajes.js','utf8')).toString('base64'))`; renderizado con React y ReactDOM instalados. Para el recorrido de edición se extrajo el tramo entre `const programarGuardado =` y `const abrirAltaObjetivo =`, y el handler coincidente con `onChange={(e) => mutar('competencias', ...)}`. Salidas finales: `41 puntajes validos: coincidencia unica, orden, cantidad y conservacion OK` y `4 transiciones del handler y autosave reales OK; temporizador y red simulados`.
- No se instalaron dependencias. Se comprobó disponibilidad local de herramientas de prueba: no hay `jsdom` ni `react-test-renderer`; no se ejecutó navegador. No se verificaron reconciliación DOM, espera real de 1.2 segundos, recarga, fallos de red ni concurrencia. La ejecución de handlers con estado simulado no demuestra la coordinación temporal de React.
- No se consultó ni modificó la base de desarrollo, no se crearon bases o tablas y no se levantó Docker. No se ejecutó `test:rbac` porque la corrección no cambia permisos ni rutas. No se auditaron nuevamente las cifras de datos del diagnóstico anterior.
- Los scripts se ejecutaron por entrada estándar, sin archivos temporales persistentes. El estado Git se volvió a comprobar tras las validaciones y conservaba el inventario inicial. Este informe es el único archivo añadido por el revisor; no se corrigió código ni se hicieron commits.
