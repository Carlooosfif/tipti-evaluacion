# Revisión independiente: paquete de interfaz simple

Fecha: 2026-10-31. Rama `feat/interfaz-simple` (worktree `tipti-ui`), sin commit.
Revisor: Claude (no implementó la rama; la implementó Codex). Insumos:
`2026-10-30-interfaz-simple-plan.md`, `-resultado.md` y el diff completo contra
`main`.

## Alcance pedido

1. `no_sujeto_evaluacion` en todos los caminos que cuentan sujetos.
2. `PATCH /asignaciones/:cedula/datos`: reutiliza `aplicarFormato`/`aplicarEvaluador` con el client de la transacción; ningún segundo camino escribe `correo_evaluador` o `formato_codigo`.
3. Bloqueo consultivo marcar/activar: orden, `lock_timeout` de 5 s, 409 y VA-01.
4. Migración `2026-10-30-no-sujeto-evaluacion.sql`: idempotente, coherente con `schema.sql`, S1.
5. Seed demo: el gerente evalúa al evaluador, nadie se evalúa a sí mismo, 7 trayectorias y 35 evaluaciones intactas.
6. `Asignaciones.jsx`: carga CSV accesible y mensajes junto al botón (`role="alert"`).

## Hallazgos

| Id | Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|---|
| IS-R04 | Las dos rutas PATCH nuevas no estaban clasificadas en `tests/e2e/rbac.e2e.mjs` (`SIN_CUERPO` / `CUERPO_VACIO_INOCUO`). La e2e aborta antes de probar nada si encuentra un endpoint de escritura sin estrategia: `npm run test:rbac` y el CI habrían fallado. `npm test` no lo detectaba. | **Confirmado, alto** (rompe CI) | Ambas en `CUERPO_VACIO_INOCUO`: con `{}` responden 400 por contrato antes de abrir la transacción (ya lo probaban los tests de contrato). | `permisos.test.js` «todo endpoint de escritura está clasificado en la e2e de RBAC», espejo en `npm test`; se comprobó que falla sin la corrección. |
| IS-R03 | Un solo aviso para las dos operaciones del editor, colocado después del botón de la marca: el error de «Guardar formato y evaluador» aparecía debajo del motivo y del otro botón, sin estilo de error. El editor se mostraba **debajo** de la tabla: con cientos de filas, al pulsar «Editar» en las primeras, el formulario y su aviso quedaban fuera de la vista. Es el mismo defecto que CLAUDE.md registra para el catálogo de competencias. | **Confirmado, medio** | Un aviso por operación (`de: 'datos' \| 'marca'`), dentro de su formulario o junto a su botón, con `role="alert"` y clase `ok`/`error`. Editor entre los filtros y la tabla, con `scrollIntoView` al abrir. | `frontend/tests/interfaz-simple.browser.cjs`: «editor antes de la tabla» y error dentro de `section form [role=alert].error` (10/10). |
| IS-R01 | `guardar()` comparaba sin normalizar: `' TEST '` frente a `'TEST'`, o un correo con otras mayúsculas, llamaba al núcleo y dejaba en bitácora `asignar_formato`/`asignar_evaluador` de un cambio que no había ocurrido. | **Confirmado, bajo** | Comparación con trim y el correo sin distinguir mayúsculas (el criterio de los núcleos). Al núcleo se le pasan los valores ya recortados. | `interfazSimple.test.js` «guardado conjunto: un valor igual no escribe ni audita» (3 casos, incluido que quitar el evaluador sí audita). |
| IS-R02 | La clave del bloqueo consultivo `(173026, 1)` estaba escrita a mano en `periodos.service.js` y en `asignaciones.service.js`. Si una cambiara sin la otra, la carrera marcado/activación volvería, y ningún test de un solo camino lo notaría. | **Confirmado, bajo** (riesgo de mantenimiento) | Una sola definición: `colaboradores.repo.js::bloquearSujetos(client)`, junto a `SUJETO_EVALUACION`. | `interfazSimple.test.js` «el bloqueo consultivo de sujetos tiene una única definición» (recorre `src/`). |

### Lo que se revisó y está bien

- **(1) Caminos que cuentan sujetos.** La marca entra en `SUJETO_EVALUACION`, y por ahí en el INSERT y el aviso de `activar()` y en los listados `sin-formato`/`sin-evaluador`/`formato-inactivo`. `motivoNoEvaluable` le da precedencia y la pantalla replica ese orden. No hay otra consulta que cuente sujetos pendientes. Consolidado, reportes, analítica (`db.py`, `/tendencias`) y recordatorios parten de **evaluaciones** existentes, no de la población. Una persona marcada no tiene evaluación en el período activo (marcar con una da 409), así que no aparece ahí salvo por su histórico, que debe seguir saliendo. El KPI «Colaboradores» de Inicio es una plantilla de personal, no un recuento de sujetos.
- **(2) DRY.** `guardar` pasa por `aplicarFormato` y `aplicarEvaluador` con el `client` de su transacción. Los únicos `UPDATE` de `correo_evaluador` y `formato_codigo` en `src/` son los anteriores a la rama. La marca no se puede escribir por `asignaciones` individual o masiva, usuarios, CSV ni sincronización.
- **(3) Bloqueos.** Marcar: consultivo → período activo FOR SHARE → todos los períodos FOR SHARE → `colaboradores` EXCLUSIVE → fila FOR UPDATE → lectura de evaluaciones. Activar: consultivo → período FOR UPDATE → inserción. El orden es el mismo que el de la réplica (período → colaboradores → evaluaciones), sin ciclo. `lock_timeout` de 5 s con `SET LOCAL` **antes** del consultivo, porque `lock_timeout` también acota las esperas de los bloqueos consultivos. `40P01`/`55P03` se traducen a 409 en los dos caminos. Toda consulta usa el `client` (VA-01). El espacio de claves de dos `int4` no se solapa con el `bigint` del login por correo.
- **(4) Migración.** `ADD COLUMN IF NOT EXISTS` en una transacción, con la misma definición que `schema.sql`. Sin funciones ni triggers, así que S1 no aplica.
- **(5) Seed.** `0912345618` tiene un dígito verificador válido. El gerente no tiene formato ni evaluador y está marcado. El evaluador apunta al gerente. Nadie es su propio evaluador. El diff de `demo.json` solo toca esas dos filas: las 35 evaluaciones y las trayectorias no cambian, y `seedDemo.test.js` lo exige contra el motor real.
- **(6) CSV.** Vive en Colaboradores (`Colaboradores.jsx`), que la rama no toca. Asignaciones ahora lo indica en su texto de ayuda («usa la carga CSV en Colaboradores»).

### Observaciones sin corrección (decisión o fuera de alcance)

- **Cambio de comportamiento aceptado:** el INSERT de `activar()` pasó de `c.activo_app` a `SUJETO_EVALUACION`, así que también excluye cuentas de administración. Ahora coincide con el aviso, que ya usaba ese predicado. Antes, un admin con formato habría recibido una evaluación sin aparecer en el aviso. Hoy ningún camino le asigna formato a un admin.
- **Cambio de comportamiento aceptado:** `activar()` ahora espera como máximo 5 s por un bloqueo; antes no tenía límite. Si una carga CSV larga retiene `colaboradores`, la activación responde 409 reintentable en vez de quedarse esperando.
- **Caso límite documentado:** marcar a alguien con una evaluación solo en un período cerrado está permitido. Si después se **reabre** ese período, esa evaluación vuelve a estar en curso. No es una evaluación nueva, y reabrir no genera ninguna. Se deja así.
- **Fuera de alcance (anterior a la rama):** `asignarFormatoMasivo` escribe con `repo.asignarFormato` en vez de pasar por `aplicarFormato`. Su resultado es equivalente (misma validación y una bitácora resumen), pero es un segundo camino.
- **Documentación:** la regla de evaluabilidad de `CLAUDE.md` y el párrafo de las cuentas de sistema no mencionaban la marca. Se añadió antes del commit.

## Verificación de esta revisión

| Comprobación | Resultado |
|---|---|
| `npm test` (backend) antes de corregir | 45/45 suites, **1431/1431** |
| `npm test` (backend) tras corregir | 45/45 suites, **1436/1436** (+5: 3 de IS-R01, 1 de IS-R02, 1 de IS-R04) |
| Guardia IS-R04 sin la corrección | Falla y nombra `PATCH /api/asignaciones/:cedula/datos` |
| `npm run build` (frontend) | Salida 0, 852 módulos (aviso de tamaño de bundle, ya existente) |
| `node tests/interfaz-simple.browser.cjs` | **10/10** (eran 9; +1 por el editor antes de la tabla, y la comprobación de error se hizo más estricta) |
| `npm run test:rbac` (con confirmación del usuario) | Salida 0, **553/553** (300 de matriz sobre 65 rutas, 253 de reglas). Rutas nuevas: admin permitido; superadmin, evaluador y lectura 403; anónimo 401. |
| Arnés `tests/interfazSimple.pg.cjs` (ya con `bloquearSujetos`) | Salida 0, **18/18**, en un contenedor desechable `postgres:16-alpine` (`tipti_ui_simple`, solo en `127.0.0.1:55447`, sin volumen), eliminado al terminar. |

## Pendiente

- Verificación manual en la app de Codex de los hallazgos de base de datos (regla de CLAUDE.md). El arnés ya repitió las carreras y las reversiones con `bloquearSujetos` (18/18).
- ~~Actualizar `CLAUDE.md` con la marca~~: hecho (regla de evaluabilidad y párrafo de cuentas de sistema).
- Aceptación visual del usuario.
