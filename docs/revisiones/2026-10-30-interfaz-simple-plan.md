# Plan: paquete de interfaz simple

Fecha: 2026-10-30. Estado: propuesta, sin implementación.
Worktree: `C:\Users\Carlos\Desktop\tipti-ui`. Rama: `feat/interfaz-simple`.

## Alcance y límites

Se leyó `CLAUDE.md`. Esta entrega modifica únicamente este documento y se detiene aquí. No se hará commit, no se ejecutará `npm run test:rbac`, ni se levantará o reinicializará Docker. No se tocarán otra carpeta, `main`, `FormularioEvaluacion.jsx` ni el motor de cálculo, que está a cargo de otro agente.

La implementación posterior conservará el backend configurable, la analítica adaptativa, las frecuencias históricas y las reglas de snapshots. La simplificación afecta a la interfaz; la nueva excepción de evaluabilidad sí requiere persistencia, autorización y auditoría.

## Evidencia del estado actual

- `frontend/src/pages/PanelAdmin.jsx` contiene los controles de frecuencia y días de activación. `frontend/src/periodos.js` y los consumidores de reportes e históricos interpretan cadencias y deben conservar esa capacidad.
- `frontend/src/pages/Asignaciones.jsx` reúne asignación individual y masiva. Las rutas de asignación están en `backend/src/routes/index.js`; su núcleo compartido está en `services/asignaciones.service.js`.
- `backend/src/utils/evaluabilidad.util.js::motivoNoEvaluable()` centraliza los motivos; `repositories/colaboradores.repo.js::SUJETO_EVALUACION` excluye cuentas de sistema. La activación de períodos usa estos criterios para generación y avisos.
- `backend/scripts/seed-demo.js` asigna actualmente el evaluador al admin. Genera `db/seed/demo.json` y `db/seed/demo-colaboradores.csv`; `db/seed/seed.py` inserta los datos.
- Los permisos se declaran en `backend/src/config/permisos.js`. `docs/matriz-rbac.md` se genera y no se edita manualmente.

## 1. Ocultar configuración de frecuencia

Retirar de `PanelAdmin.jsx` los selectores, campos, ayudas y acciones que permiten configurar frecuencia y días de activación, así como su estado y llamadas de guardado exclusivas. Revisar el resto de pantallas para que no quede otra entrada de configuración. Mantener la creación y operación de períodos trimestrales y los avisos operativos de plazo que devuelve el backend.

Comprobar los valores de instalación y seed: frecuencia `trimestral`, cuatro períodos por año. Mantener los días vigentes (incluidos los 60 de la demo); ocultarlos no significa desactivar la ventana. No eliminar endpoints, validaciones, utilidades de cadencia, permisos existentes ni la analítica adaptativa. No sustituir por constantes trimestrales las etiquetas de datos históricos.

Para una base existente con otra frecuencia, no reescribir silenciosamente su configuración ni sus períodos. La implementación debe detectar/documentar esa condición y preparar el ajuste operativo de frecuencia futura con el mecanismo auditado existente; los snapshots previos quedan intactos. La instalación demo debe comprobarse trimestral desde sus fuentes reproducibles.

## 2. Asignaciones simples

Presentar una tabla con colaborador (nombre e identificador), formato, evaluador y estado: `Evaluable` o motivo explícito. Incluir búsqueda por nombre/cédula/correo y filtro de estado, con opción de ver a los no sujetos. Mantener visibles las personas con problemas de asignación.

Cada fila tendrá un botón `Editar`, que abrirá un formulario breve con formato y evaluador, guardar y cancelar. Reutilizar los catálogos, validaciones y núcleos actuales. Mostrar errores y confirmación junto al botón de guardado, con `role="alert"`. Evitar guardados parciales: añadir una operación individual transaccional para guardar ambos campos si el contrato actual no lo permite; no encadenar dos PATCH independientes como si fueran una operación atómica.

Retirar de la interfaz selección múltiple, selectores colectivos y botones de asignación masiva; la carga CSV continúa cubriendo ese flujo. Conservar los endpoints masivos y sus controles existentes: esta tarea pide retirarlos de la interfaz.

Conservar las reglas actuales: formato afecta a futuras evaluaciones; cambio de evaluador propaga únicamente donde hoy corresponde, usando `aplicarFormato` y `aplicarEvaluador`, sin duplicar lógica ni modificar históricos. La excepción de cima no impide aparecer en el catálogo de evaluadores válidos.

## 3. Marca explícita de persona no sujeta a evaluación

### Persistencia y semántica

Añadir `colaboradores.no_sujeto_evaluacion BOOLEAN NOT NULL DEFAULT FALSE` en `db/schema.sql` y una migración transaccional e idempotente `db/migraciones/2026-10-30-no-sujeto-evaluacion.sql`, documentada en el README. No deducir la marca por cargo, nivel, correo o ausencia de jefe; tampoco imponer un único marcado por instalación sin un requisito adicional.

La marca significa que la persona no recibe nuevas evaluaciones, aunque pueda evaluar a otras. Tiene precedencia sobre falta de formato/evaluador y se muestra como `No sujeto a evaluación`. Mantener las exclusiones de cuentas de sistema ya existentes.

Separar el conjunto que se lista en Asignaciones del conjunto sujeto a generación: ampliar la lista para ver y editar la marca sin volver a incluir a admin/superadmin como colaboradores pendientes. Actualizar coherentemente el predicado SQL, la función pura y todos sus consumidores para que la persona marcada no genere evaluación ni incremente avisos de `sin formato`, otros pendientes o sus totales. No convertir esta exclusión deliberada en una advertencia por corregir.

### Escritura, permisos y bitácora

Exponer la marca en la fila y en el editor individual para admin. Proponer `PATCH /asignaciones/:cedula/no-sujeto-evaluacion`, con booleano estricto y motivo obligatorio, respaldado por un permiso explícito exclusivo de `administrador` (sin herencia para superadmin). Registrar actor, persona, antes/después y motivo en la bitácora append-only, dentro de la misma transacción que modifica la marca. Un envío sin cambio no debe duplicar eventos de cambio.

CSV, sincronización, altas/ediciones genéricas y asignación masiva no podrán conceder ni quitar esta marca: conservarla al actualizar otros datos y rechazar intentos de escritura por caminos no autorizados, conforme al contrato de cada entrada. Revisar listas permitidas y proyecciones para que un payload adicional no eluda la autorización.

Usar el orden de bloqueos existente (período antes de colaborador) y serializar la modificación con la generación. Si ya hay una evaluación en el período activo, rechazar el marcado con 409 y mensaje explícito: no borrar ni ocultar evaluaciones existentes. Los históricos se conservan. Desmarcar habilita la elegibilidad futura; no genera evaluaciones automáticamente ni evita los plazos de activación. Repetir la activación respetará las restricciones y unicidad existentes.

Actualizar permisos y rutas, regenerar la matriz con `npm run docs:rbac` y comprobar denegación efectiva a evaluador, lectura, superadmin y anónimo. Si el guardado conjunto requiere ruta nueva, declararla también con el permiso de asignaciones correspondiente.

## 4. Demo reproducible

Añadir al generador demo un Gerente General con cédula demo propia y estable, correo `gerente@tipti-evaluacion.com`, rol `evaluador`, cuenta activa y `no_sujeto_evaluacion=true`, sin formato ni evaluador asignados. Cambiar la asignación del evaluador existente para que lo evalúe el gerente, en lugar del admin. Mantener al admin como operador del proceso.

Adaptar `seed.py` para insertar la marca y regenerar JSON/CSV desde `backend/scripts/seed-demo.js`; no editar únicamente artefactos generados. El CSV debe seguir produciendo «sin cambios» y no otorgar control sobre la marca. Conservar las siete trayectorias y el uso del motor existente sin editarlo. Revisar cualquier evaluación demo del evaluador y sus snapshots para que la identidad del evaluador sea coherente con el gerente, sin alterar resultados oficiales de una base existente.

Actualizar pruebas del seed y documentación que cuenten cuentas o describan la jerarquía. La migración de una base existente solo incorpora el campo con valor falso: no crea al gerente ni reasigna personas reales mediante correos de demo.

## Secuencia de implementación posterior

1. Revalidar rama y cambios concurrentes; delimitar los archivos del otro agente.
2. Añadir esquema/migración, regla de evaluabilidad, operación auditada y permisos.
3. Simplificar Asignaciones y ocultar configuración de frecuencia/días.
4. Actualizar generador/insertador demo, regenerar artefactos y matriz RBAC.
5. Ejecutar comprobaciones y documentar resultados reales, limitaciones y despliegue.

## Criterios de aceptación y verificación futura

- La interfaz no ofrece configuración de cadencia/días ni asignación masiva; sí permite buscar, filtrar y editar individualmente.
- Formato y evaluador se guardan juntos o se revierten juntos; las validaciones y propagación actuales permanecen.
- Una persona marcada aparece con su estado explícito, no suma pendientes y no genera evaluación, incluso si tiene formato/evaluador válidos; puede seguir evaluando a otros.
- Solo admin puede cambiar la marca. Los intentos por otros roles o canales no alteran datos ni crean eventos de éxito. El cambio y la bitácora se confirman o revierten juntos.
- Cubrir marcado/desmarcado, payload inválido, no-op, conflicto con evaluación activa, preservación histórica y concurrencia con activación en PostgreSQL desechable. Probar la migración dos veces y sobre esquema nuevo, sin usar la base compartida.
- El gerente existe en la demo con la marca y rol pedidos; el evaluador apunta a él; los artefactos regenerados coinciden y el CSV no desmarca a nadie.
- Ejecutar `npm test` en backend y `npm run build` en frontend durante la implementación; verificar manualmente tabla, editor, filtros y controles ocultos. Conservar las pruebas de snapshots y de analítica adaptativa. No modificar el motor para satisfacer pruebas.
- **Antes de cualquier `npm run test:rbac`, avisar expresamente al usuario**; no ejecutarlo en esta entrega de plan. Las demás pruebas no sustituyen evidencia e2e de autorización.
- Al finalizar la implementación, seguir las revisiones independientes de `CLAUDE.md`, máximo dos rondas, y solicitar la verificación manual de base de datos que allí se exige. Registrar evidencia real en la bitácora técnica. No hacer commit por instrucción del usuario.

## Despliegue y contrapartidas

Se prevén cambios en `db/schema.sql` y `db/seed/seed.py`: habrá que advertirlo en el resultado de implementación. Para bases existentes se usará la migración sin borrar datos; no ejecutar `down -v` ni relanzar el perfil dev para aplicar este paquete. El seed dev borra datos al ejecutarse.

Ocultar opciones no revoca las APIs de configuración o asignación masiva: conservan su autorización. Marcar a alguien no cancela evaluaciones preexistentes; el conflicto activo requiere resolución explícita antes de marcar. No se cambia en esta tarea la identidad del evaluador futuro de correo a cédula ni la lógica del motor o de la analítica.

**Punto de parada:** plan escrito; esperar la revisión del usuario antes de implementar.
