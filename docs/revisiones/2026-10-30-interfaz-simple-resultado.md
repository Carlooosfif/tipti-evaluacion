# Resultado: paquete de interfaz simple

Fecha: 2026-10-30. Worktree: `C:\Users\Carlos\Desktop\tipti-ui`.
Rama: `feat/interfaz-simple`. Implementado, sin commit; revisión independiente pendiente de otro agente antes de integrar.

## Comportamiento entregado

La administración ya no presenta controles para configurar frecuencia ni días de activación. La instalación/seed conserva frecuencia trimestral. Los endpoints y reglas de cadencia, plazos, snapshots y analítica adaptativa permanecen; los datos históricos no se reinterpretan como trimestrales ni se modifican. Los días de demo siguen siendo 60 y el valor por defecto del esquema sigue siendo 30. Una instalación existente con otra cadencia no se convierte silenciosamente: su ajuste futuro debe hacerse mediante el mecanismo auditado de configuración existente.

Asignaciones presenta colaborador, formato, evaluador y estado explícito, búsqueda por nombre/cédula/correo, filtro por estado y botón `Editar` por persona. Se retiró toda asignación masiva de la pantalla; sus APIs siguen protegidas y la carga CSV continúa disponible. El editor guarda formato y evaluador en una sola transacción; errores y confirmación aparecen junto a los botones. Los selectores no guardan automáticamente. Se puede cerrar el editor sin guardar.

La marca persistida `no_sujeto_evaluacion` tiene precedencia sobre las carencias. Las personas marcadas permanecen visibles en Asignaciones y pueden evaluar a otras, pero no generan evaluaciones ni cuentan en los avisos de pendientes. Solo admin puede cambiar la marca, con booleano estricto y motivo de 10 a 1000 caracteres, mediante una operación propia auditada. La bitácora registra actor, cédula, valor anterior/nuevo y motivo en la misma transacción. Un envío sin cambio no duplica el evento. Usuarios, CSV, sincronización y asignaciones convencionales no pueden escribir la marca; actualizar otros campos conserva su valor local.

Marcar a una persona con evaluación en el período activo responde 409: no se borra ni oculta la evaluación. Los históricos se conservan. Desmarcar no genera automáticamente; la activación posterior mantiene su plazo y unicidad. Un bloqueo transaccional consultivo compartido por marcado/activación serializa ambos caminos, incluido el caso sin período activo previo; los cambios individuales respetan el orden período → colaboradores → evaluaciones. Las esperas de bloqueo nuevas se limitan a cinco segundos y se traducen a 409 reintentable.

La demo incorpora `Gerente General`, cédula `0912345618`, correo `gerente@tipti-evaluacion.com`, rol `evaluador`, marcado como no sujeto, sin formato ni evaluador propio. Ahora evalúa al evaluador existente. Las siete trayectorias y las 35 evaluaciones históricas de empleados conservan sus valores. El CSV regenerado tiene nueve colaboradores y sigue dando «sin cambios» sobre la demo sembrada; el CSV no contiene la marca administrativa.

## Cambios por archivo

| Archivo | Cambio |
|---|---|
| `frontend/src/pages/PanelAdmin.jsx` | Retira controles, estado y guardado de frecuencia/días; conserva operación de períodos, etiquetas y aviso operativo de plazo. |
| `frontend/src/pages/Asignaciones.jsx` | Tabla simple, búsqueda, filtro por estado y editor individual; guardado conjunto y marca administrativa separada con motivo; elimina interfaz masiva y vistas duplicadas. |
| `backend/src/config/permisos.js` | Nuevo permiso `asignaciones.excluir`, exclusivo de administrador. |
| `backend/src/routes/index.js` | Dos nuevas rutas PATCH, cada una con permiso explícito. |
| `backend/src/controllers/asignaciones.controller.js` | Controladores de guardado conjunto y marcado; rechaza la marca en operaciones convencionales. |
| `backend/src/services/asignaciones.service.js` | Guardado atómico reutilizando núcleos existentes; marcado/desmarcado auditado, validación, conflicto activo, no-op y bloqueos con timeout/409. |
| `backend/src/repositories/colaboradores.repo.js` | Separa población visible de sujetos evaluables; proyecta la marca y excluye marcados de consultas de pendientes. |
| `backend/src/services/periodos.service.js` | Generación y avisos usan el predicado de sujetos; serializa activación con el cambio de marca. |
| `backend/src/utils/evaluabilidad.util.js` | Nuevo motivo explícito con precedencia y etiqueta en español. |
| `backend/src/services/usuarios.service.js` | Rechaza la marca en altas/ediciones genéricas, manteniendo una única operación administrativa. |
| `backend/src/services/sincronizacion.service.js` | Hace llegar intentos de escritura de la marca al validador para rechazar la fila. |
| `backend/src/utils/cargaColaboradores.util.js` | Rechaza el campo administrativo en filas de la fuente; CSV ya rechaza columnas desconocidas. |
| `db/schema.sql` | Columna booleana no nula con valor por defecto falso y documentación de su significado. |
| `db/migraciones/2026-10-30-no-sujeto-evaluacion.sql` | Migración transaccional e idempotente para bases existentes, sin reasignar ni marcar filas reales. |
| `db/migraciones/README.md` | Registra la migración y su orden de despliegue. |
| `backend/scripts/seed-demo.js` | Define al gerente y cambia el evaluador del evaluador; mantiene generación determinista con el motor existente. |
| `db/seed/seed.py` | Inserta la marca del JSON, usando falso cuando el campo no existe. |
| `db/seed/demo.json` | Artefacto regenerado: gerente marcado y nueva asignación del evaluador. |
| `db/seed/demo-colaboradores.csv` | Artefacto regenerado: nueve filas, sin columna administrativa. |
| `docs/matriz-rbac.md` | Regenerado con `npm run docs:rbac`; incluye permiso y rutas nuevos. |
| `backend/tests/evaluabilidad.util.test.js` | Actualiza el catálogo esperado de motivos. |
| `backend/tests/seedDemo.test.js` | Verifica gerente, cédula válida, asignación, nueve filas CSV, archivos reproducibles y resultados del motor. |
| `backend/tests/interfazSimple.test.js` | Doce pruebas nuevas de precedencia, desmarcado, contratos y protección de la marca. |
| `backend/tests/interfazSimple.pg.cjs` | Arnés de integración real con guardas de host/puerto/nombre de base; 18 comprobaciones, incluidos rollback y concurrencia. |
| `frontend/tests/interfaz-simple.browser.cjs` | Nueve comprobaciones de interfaz compilada en Edge headless, con API simulada y perfil dentro del worktree. |
| `docs/revisiones/2026-10-30-interfaz-simple-plan.md` | Plan aprobado en la entrega anterior; conservado. |
| `docs/revisiones/2026-10-30-interfaz-simple-resultado.md` | Este resultado, evidencia y pendientes. |
| `docs/bitacora-tecnica.md` | Entrada de implementación y verificación, sin revisión independiente ni commit. |

## Contratos añadidos

- `PATCH /api/asignaciones/:cedula/datos`, permiso `asignaciones.gestionar`: cuerpo exacto `{ formato_codigo: string|null, correo_evaluador: string|null }`. Ambos campos obligatorios; otros campos se rechazan. Un fallo revierte asignaciones, propagación y bitácora juntos. Una asignación sin cambio no fuerza a revalidar/reasignar un valor anterior inactivo.
- `PATCH /api/asignaciones/:cedula/no-sujeto-evaluacion`, permiso `asignaciones.excluir`: cuerpo exacto `{ no_sujeto_evaluacion: boolean, motivo: string }`. Rechaza cuentas de sistema y persona inexistente; 409 si se intenta marcar con evaluación activa. No cambia formato, evaluador ni históricos.

Las APIs existentes de asignación masiva y configuración de ciclo permanecen con su RBAC; ocultar la interfaz no equivale a retirar la API.

## Verificación ejecutada

| Comprobación | Resultado real |
|---|---|
| Backend: `npm.cmd test -- --runInBand` | **45/45 suites, 1431/1431 pruebas**, con cobertura, 0 fallos; 39,991 s en la ejecución final. Incluye pruebas HTTP de denegación de las rutas nuevas con sesión simulada; no es el comando `test:rbac`. |
| Frontend: `npm.cmd run build` | Salida 0, **852 módulos**, 2,34 s en la última compilación. Avisos de Vite: API CJS y bundle mayor de 500 kB. |
| `npm.cmd run seed:demo` | Salida 0; JSON y CSV regenerados. La suite exige igualdad exacta con el generador, las siete trayectorias y **35** resultados calculados con el motor real. |
| `npm.cmd run docs:rbac` | Salida 0; matriz generada y prueba de correspondencia aprobada. |
| `node --test tests/interfazSimple.pg.cjs` | Salida 0; **18/18 comprobaciones PostgreSQL**, un escenario secuencial completo, 0 fallos, 1,705 s. |
| `node tests/interfaz-simple.browser.cjs` | Salida 0; **9/9 comprobaciones de navegador**. Edge headless ejecutó el bundle compilado con API simulada. |
| `git diff --check` | Salida 0. |

Las comprobaciones PostgreSQL cubrieron: migración dos veces sobre esquema nuevo y sobre tabla anterior con una fila conservada; exclusión aun con asignaciones válidas; visibilidad y capacidad de evaluar; motivo/no-op; permisos HTTP contra cuentas reales (admin 200, evaluador/lectura/superadmin 403, anónimo 401); protección de otros endpoints; CSV que modifica un cargo sin perder la marca; rollback de guardado conjunto y de marca/bitácora ante fallo; generación, reactivación idempotente, desmarcado, conflicto activo, conservación histórica y ambas órdenes de concurrencia marcado/activación.

Las primeras ejecuciones del arnés PostgreSQL detectaron errores del fixture (campos obligatorios de config faltantes, orden lexicográfico esperado y uso de PATCH en vez de PUT para Usuarios). Se corrigió el arnés y se repitió desde una base vacía; la ejecución final completó las 18 comprobaciones.

El navegador comprobó tabla/avisos, búsqueda por correo, filtro de no sujetos, ausencia de guardado automático, una única petición para formato/evaluador, error visible junto al botón, marca con motivo y guardado separado, cierre sin guardar y ausencia de controles de frecuencia/días.

## Aislamiento y límites respetados

PostgreSQL 16 Alpine se ejecutó exclusivamente en el contenedor propio `tipti-ui-simple-pg-20261030`, base `tipti_ui_simple`, puerto publicado **127.0.0.1:55447**, sin volumen de datos compartido. Las operaciones funcionales usaron `app_rw`; el superusuario solo preparó esquema/migración/fixture y el trigger de fallo de prueba. El contenedor fue eliminado al terminar. No se usaron puertos 5432, 4098, 4099 ni 55439 del host; el 5432 interno del contenedor no se publicó como 5432.

No se ejecutó `npm run test:rbac`, `scripts/revisar-con-codex.ps1`, una revisión independiente propia ni ningún commit. No se modificaron `FormularioEvaluacion.jsx`, el motor, la analítica o `main`. No se aplicó la migración ni el seed a una base existente. Se eliminaron las cachés npm locales creadas para instalar dependencias y el log temporal de Jest.

## Despliegue y pendientes

1. **Revisión independiente por el otro agente antes de integrar**, según instrucción del usuario. Este documento registra implementación y pruebas; no emite un veredicto de revisión.
2. **Se modificaron `db/schema.sql` y `db/seed/seed.py`.** Una base nueva usa el esquema/seed actualizado. Para una base existente, aplicar primero `2026-10-30-no-sujeto-evaluacion.sql` y desplegar el backend/frontend nuevos; no hace falta borrar su volumen. La migración deja todas las marcas en falso y no crea al gerente demo.
3. No ejecutar `docker compose --profile dev up` para actualizar una base que se quiera conservar: relanza el seed que borra datos. No se hizo `down -v` ni reconstrucción destructiva. La generación de artefactos demo se verificó; no se ejecutó el proceso Python completo de seed/entrenamiento analítico.
4. `test:rbac` sigue sin ejecutarse; avisar al usuario antes de ejecutarlo en una entrega posterior. La evidencia HTTP real de este paquete está en el arnés PostgreSQL aislado y no sustituye la e2e completa.
5. Las pruebas de navegador usan API simulada. Queda la aceptación visual del usuario y el recorrido de la demo con autenticación real tras integrar/desplegar. No se hizo prueba de carga prolongada.
6. Si una instalación existente tiene otra frecuencia, decidir su ajuste futuro usando la API auditada de ciclo; nunca reescribir los snapshots anteriores. Las APIs de frecuencia y asignación masiva continúan accesibles para sus roles autorizados.
