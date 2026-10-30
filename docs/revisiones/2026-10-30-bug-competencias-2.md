# Revisión independiente de seguridad e integridad: bug-competencias

Fecha: 2026-10-30. HEAD: `fdfbed41fa698c2f43fa1b2320c613a0e27f71ab`.

Alcance: cambios sin commitear contra ese HEAD. Inventario inicial obtenido con `git status --short` y `git diff HEAD`: modificación de `frontend/src/pages/FormularioEvaluacion.jsx`; nuevos `frontend/src/puntajes.js`, `backend/tests/valorSelector.test.js` y `docs/revisiones/2026-10-30-bug-competencias.md`. Se leyeron completos los cuatro archivos, incluido el diagnóstico, cuyas afirmaciones sobre la base de desarrollo no se tomaron como evidencia propia. Este informe es el único archivo editado por el revisor.

Foco solicitado, literalmente:

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> Bug: los selectores de competencias mostraban vacio con puntaje guardado (diagnostico en docs/revisiones/2026-10-30-bug-competencias.md, opcion A). Revisar:
> - frontend/src/puntajes.js valorSelector: casos de entrada (texto NUMERIC con decimales, numeros, null, vacio, no numericos, valores fuera de 1..5 o con decimal real como "3.5"), y si algun caso puede mostrar un valor distinto del guardado o perder un dato al reenviar
> - su uso en frontend/src/pages/FormularioEvaluacion.jsx (select de competencias): interaccion con el estado local, el onChange, el autosave que reenvia todo el arreglo, y otros selectores o campos de la pantalla con el mismo problema
> - backend/tests/valorSelector.test.js: si carga el modulo real del frontend y comprueba lo que dice

## Resultado

**0 críticos, 0 altos, 1 medio, 0 bajos.** La corrección resuelve los enteros recibidos como texto decimal, pero sigue ocultando calificaciones fraccionarias admitidas por el contrato actual.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| BC-01 | Media | Un puntaje válido como 3.5 sigue sin opción seleccionable | Ejecutado: función real, renderizado React en servidor y validador real; inferido: presentación y riesgo de recalificación en navegador |

## BC-01 — Un puntaje válido como 3.5 sigue sin opción seleccionable

**Severidad:** media.

**Ubicación:** `frontend/src/puntajes.js:16`, integración en `frontend/src/pages/FormularioEvaluacion.jsx:316` y opciones en `frontend/src/pages/FormularioEvaluacion.jsx:321`. Cobertura insuficiente de este caso en `backend/tests/valorSelector.test.js:32`.

**Reproducción ejecutada:** desde la raíz, se ejecutó un script Node por entrada estándar (`@' ... '@ | node` en PowerShell), cargando el archivo real mediante `vm`, eliminando únicamente su palabra de exportación, y usando React y el validador instalados. Este núcleo reproduce las comprobaciones realizadas:

```js
const fs = require('fs'), vm = require('vm');
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync('frontend/src/puntajes.js', 'utf8')
  .replace('export function valorSelector', 'function valorSelector')
  + '\nglobalThis.f = valorSelector;', ctx);
const React = require('./frontend/node_modules/react');
const { renderToStaticMarkup } = require('./frontend/node_modules/react-dom/server');
const v = require('./backend/src/utils/evaluacionValidacion.util');
console.log(ctx.f('3.5'));
console.log(renderToStaticMarkup(React.createElement('select',
  { value: ctx.f('3.5'), onChange: () => {} },
  ['', 1, 2, 3, 4, 5].map(n => React.createElement('option',
    { key: n, value: n }, String(n))))));
console.log(v.validarParcial({ competencias: [
  { competencia: 'A', orden_item: 1, puntaje: 3.5 }
]}));
```

**Salida observada:** la función devuelve `"3.5"`; el HTML contiene opciones `""`, `"1"`…`"5"` y ninguna lleva `selected`; el validador acepta `puntaje: 3.5` y devuelve esa calificación (con `comentario: null`). Como control, para `"4.0"` React sí emite `<option value="4" selected="">4</option>`. Una importación ESM adicional del contenido real mediante URL `data:` confirmó `4` y `3.5` como salidas, sin transformar la función.

**Alcanzabilidad, inferida del código:** `backend/src/utils/evaluacionValidacion.util.js` admite puntajes entre 1 y 5 con un decimal; `guardarParcial` los escribe sin exigir enteros. `db/schema.sql:695` declara `NUMERIC(3,1) CHECK (puntaje BETWEEN 1 AND 5)`, por lo que 3.5 no es un dato corrupto. El repositorio devuelve el puntaje sin conversión. No se ejecutó una escritura SQL ni HTTP para comprobar persistencia.

**Impacto concreto:** una evaluación guardada mediante un consumidor de la API con 3.5 sigue sin poder representar ese valor en el selector. En un selector simple sin coincidencia, la presentación vacía es la consecuencia esperada en navegador; no se ejecutó un navegador. El evaluador puede interpretar que falta una nota y sustituirla por un entero. El renderizado por sí solo no modifica ni redondea el estado. Es un caso residual del defecto previo, expresamente incluido en el foco, no una regresión introducida para enteros. Las pruebas nuevas pasan porque solo enumeran enteros y no comprueban este valor válido.

**Corrección propuesta:** representar explícitamente el valor fraccionario actual, por ejemplo añadiendo una opción para ese valor cuando no exista entre las opciones normales, conservándolo al reenviar; o utilizar un control acorde con los decimales que admite el contrato. Añadir cobertura de `"3.5"` y `3.5` que compruebe la representación y su conservación. No redondear a 3 o 4 ni convertir silenciosamente a vacío. Si el dominio debe admitir únicamente enteros, eso exige una decisión de contrato y tratamiento de datos existentes, no solo ocultarlos en la interfaz.

## Lo comprobado sin hallazgos

- **Caso original, ejecutado:** `"4.0"`, `4` y `"4"` producen `"4"`; React selecciona la opción 4. Los tests nuevos recorren también los cinco enteros como texto `n.0`. `null`, `undefined`, `""` y `"abc"` producen `""`. No se introduce escritura desde `valorSelector`.
- **Matriz adicional ejecutada:** `"3.5"` y `3.5` → `"3.5"`; `"0"` → `"0"`; `"6"` → `"6"`; espacio → `"0"`; `"NaN"` e `"Infinity"` → `""`; `true` → `"1"`; `"0x4"` → `"4"`. La función normaliza con `Number`, no valida dominio ni tipo. Las entradas fuera de rango no coinciden con opciones. No se eleva otro hallazgo por entradas incompatibles con el contrato: la lectura normal de NUMERIC no produce booleanos, hexadecimal ni espacios, y el esquema limita el rango. La precisión de los puntajes válidos con un decimal no se pierde por esta conversión.
- **Conservación al reenviar, ejecutado parcialmente:** se reprodujeron las expresiones de `onChange` y mapeo de autosave sobre tres ítems con `"3.5"`, `"4.0"` y `null`, cambiando solo el segundo a 5. Tras serialización JSON y validación real del backend, se obtuvieron puntajes `[3.5, 5, null]`; el arreglo original conservó `["3.5", "4.0", null]`. Esto demuestra la conversión y conservación en ese mapeo, sin ejecutar el componente ni una transacción.
- **Estado y respuesta, inferido por lectura:** la normalización se aplica solo a `value`; `onChange` guarda número o `null` y el autosave convierte todo el arreglo a números. La respuesta de `guardarParcial` devuelve objetivos y agregados, no competencias; su mezcla con el estado no sustituye estas últimas. No se encontró pérdida causada por el nuevo helper en ese recorrido.
- **Prueba real, comprobado por lectura y ejecución:** `backend/tests/valorSelector.test.js` lee `frontend/src/puntajes.js` desde disco y ejecuta su cuerpo en `vm`; no mantiene una copia de la implementación. Hay 9 casos parametrizados y 2 tests adicionales. La comprobación de integración es textual mediante expresiones regulares: no demuestra eventos, DOM ni autosave. Su afirmación sobre cada puntaje de 1 a 5 cubre solo los cinco enteros, con la limitación BC-01.
- **Otros campos de la pantalla, inferido por lectura completa:** el otro selector es `sentido` (directa/indirecta), sin comparación NUMERIC. Metas, pesos y resultados usan inputs numéricos; puntajes de objetivos, totales y escala se muestran como texto. No aparece otro selector numérico afectado por la misma discrepancia textual.
- **Arquitectura y seguridad:** se leyó `CLAUDE.md` y las dependencias de validación, repositorio, servicio y cliente HTTP. Los cambios no alteran permisos, consultas, auditoría, snapshots ni cálculo. No se identificó una contradicción nueva con las decisiones bloqueadas. La lista fija 1…5 ya existía en HEAD; esta revisión no la atribuye al cambio.

## Validación realizada y límites

- `git status --short`, `git diff HEAD` y `git rev-parse HEAD`: inventario y HEAD indicados arriba. Los cuatro archivos afectados se leyeron completos. Se siguieron `frontend/src/api.js`, `frontend/src/evaluacionValidacion.js`, `backend/src/utils/evaluacionValidacion.util.js`, `backend/src/services/evaluaciones.service.js`, `backend/src/repositories/evaluaciones.repo.js` y el esquema relevante. Se revisaron también los manifiestos de paquetes.
- Desde `backend/`: `npm test -- --runInBand` (ejecuta `jest --coverage --runInBand`), código de salida 0: **45/45 suites, 1420/1420 pruebas, 0 snapshots**, 39.191 s. Esto incluye la nueva suite. El éxito no demuestra el caso fraccionario omitido ni comportamiento real del navegador.
- Desde `frontend/`: `npm run build`, código de salida 1: **2 errores de esbuild**, acceso denegado al leer `../../..` y resolución fallida de `vite.config.js`. El build queda sin validar por restricciones del entorno; no se atribuye este resultado al cambio.
- Scripts Node por entrada estándar: matriz de **16 entradas**, renderizado React de **3 casos** (`"4.0"`, `"3.5"`, `null`), reenvío de **3 ítems**, validación real del payload e importación ESM adicional. No se crearon scripts ni datos temporales persistentes.
- No se consultó ni modificó la base de desarrollo. No se corroboraron sus conteos ni los identificadores del diagnóstico previo. No se levantó Docker ni se ejecutó `test:rbac`: no cambian autorización ni rutas.
- No se ejecutó la pantalla completa, recarga real, red ni debounce con un navegador. El mapeo de autosave se comprobó aisladamente, no su coordinación temporal. Por lectura hay riesgos anteriores al diff: un único temporizador puede cancelar otra sección pendiente y `marcarLista` cancela el guardado pendiente antes de cerrar. No se presentan como pérdidas demostradas ni como defectos introducidos por esta tarea; limitan cualquier afirmación global de que el autosave nunca pierde cambios.
- El estado Git comprobado tras las ejecuciones conservó el inventario original; no se hicieron commits ni cambios de código, configuración o datos. Los artefactos de cobertura son los generados por el comando de pruebas autorizado.
