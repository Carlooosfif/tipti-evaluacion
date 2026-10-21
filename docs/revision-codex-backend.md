# Auditoría de backend

Fecha: 12 de octubre de 2026. Revisión de solo lectura del código; el único archivo creado es este informe.

## Alcance y método

Se revisaron todos los módulos de `backend/src/`, el Dockerfile, manifiestos de dependencias, scripts y pruebas de `backend/`. Se contrastaron las reglas con `db/schema.sql`, la matriz RBAC y la configuración de Compose/nginx como contexto. Se excluyeron del análisis línea por línea los archivos generados de `coverage/` y las dependencias de `node_modules/`.

Los hallazgos describen comportamiento visible en el código. Los riesgos de concurrencia y de carga se deducen de sus intercalaciones y límites; no se ejecutaron pruebas de carga ni operaciones contra la base real. No se ejecutó el E2E que levanta y destruye una pila Docker. No se consultó un registro externo de vulnerabilidades: no se atribuyen CVE a las dependencias sin verificar versión y aviso.

Validación: `node node_modules/jest/bin/jest.js --runInBand --coverage=false`, desde `backend/`: **15 suites aprobadas, 1 fallida; 473 pruebas aprobadas y 2 fallidas, de 475**. Las dos fallas son timeouts de 5 segundos en `tests/seguridad.test.js:60` y `:68`. Jest también informa recursos asíncronos abiertos. Estos resultados no demuestran una evasión del limitador: las pruebas de login consultan PostgreSQL sin simularlo y dependen del entorno (ver B-03).

## Resumen

| Gravedad | Hallazgos |
|---|---:|
| Crítico | 0 |
| Alto | 6 |
| Medio | 16 |
| Bajo | 3 |

## Crítico

No se confirmó un hallazgo de gravedad crítica en el alcance revisado. Esto no certifica la seguridad del despliegue ni de sus secretos externos.

## Alto

### A-01. La única autenticación de producción no está implementada

- **Archivo y línea:** `backend/src/services/auth.service.js:58–72`; `backend/src/routes/index.js:43–46`.
- **Problema:** `googleLogin` siempre lanza 501 después de leer la configuración. No valida el token ni emite sesión. En producción el login simulado no se monta y se exige `AUTH_MODE=google`, por lo que ninguna cuenta puede iniciar sesión por las rutas disponibles. El `GOOGLE_CLIENT_ID` requerido en el arranque no se utiliza en este flujo. Es un bloqueo funcional, no una aceptación de tokens Google falsificados.
- **Corrección sugerida:** implementar la verificación criptográfica del ID token, audiencia, emisor, vencimiento y correo verificado; exigir dominio permitido y cuenta local activa con rol; emitir la sesión solo después de esas verificaciones. Añadir pruebas del flujo de producción con tokens inválidos y válidos.

### A-02. La sincronización deja el acceso de evaluaciones en el evaluador anterior

- **Archivo y línea:** `backend/src/services/sincronizacion.service.js:146–149`; `backend/src/repositories/evaluaciones.repo.js:109–111`.
- **Problema:** la llamada a `propagarReasignacion` omite `cedulaAnterior` y `cedulaNueva`. El repositorio compara ambas como `null`, retorna `[]` y no ejecuta el UPDATE. Cambia la asignación en colaboradores, pero el evaluador anterior conserva lectura y edición de las evaluaciones activas y el nuevo no las recibe. El resumen puede registrar una reasignación con cero evaluaciones actualizadas.
- **Corrección sugerida:** resolver las identidades anterior y nueva y pasarlas explícitamente; validar el evaluador destino con la misma política que las asignaciones manuales. Verificar el resultado por cédula en una prueba de integración de sincronización y autorización.

### A-03. Cerrar el período no congela sus evaluaciones pendientes

- **Archivo y línea:** `backend/src/services/evaluaciones.service.js:33–38`, `:110–119`, `:190–196`; `backend/src/services/periodos.service.js:216–247`.
- **Problema:** guardar y marcar lista solo comprueban el estado de la evaluación; nunca consultan el estado del período. Tras cerrar con pendientes, el evaluador puede seguir editando y completando filas `en_progreso` o `reabierta`, aunque el cierre dice que quedan congeladas. Las pendientes no reciben sello `cerrada_en`, de modo que esas modificaciones tampoco se identifican como correcciones posteriores al cierre. La base no contiene un trigger que impida este camino.
- **Corrección sugerida:** comprobar y bloquear el período dentro de la misma transacción, con un orden de bloqueos consistente con el cierre. Exigir período activo para completar pendientes y usar un flujo explícito de reapertura/corrección para resultados cerrados. Probar también cierre concurrente con guardado y marcado.

### A-04. Pesos negativos permiten aprobar puntajes fuera de la escala

- **Archivo y línea:** `backend/src/services/evaluaciones.service.js:129–137`, `:204–206`; `backend/src/services/motor.service.js:73–79`.
- **Problema:** se acepta cada `peso_objetivo` sin rango; al completar solo se comprueba que la suma sea aproximadamente 100. La columna de peso en `db/schema.sql:475` tampoco tiene CHECK. Dos objetivos con pesos 200 y -100 suman 100: con puntajes 5 y 0 producen subtotal 10 y pueden quedar `lista` con puntaje final 10 si objetivos pesa 100%. También se aceptan umbrales desordenados y valores que el motor convierte sin exigir números finitos.
- **Corrección sugerida:** validar números finitos, pesos entre 0 y 100, suma con precisión decimal y orden estricto de umbrales según el sentido. Reforzar rangos con CHECK en la base y rechazar el cierre si el resultado sale de 0–5.

### A-05. Una fuente vacía o incompleta desactiva masivamente cuentas

- **Archivo y línea:** `backend/src/services/sincronizacion.service.js:61–65`, `:163–173`.
- **Problema:** se trata cualquier array leído como un inventario completo y autorizado para bajas. Un export `[]`, o uno truncado pero válido, desactiva todos los colaboradores activos ausentes cuyo origen no sea manual, incluidas cuentas con rol. No hay validación de integridad del snapshot ni umbral de bajas. La transacción asegura que esa baja masiva se aplica íntegramente.
- **Corrección sugerida:** validar esquema, cédulas únicas, procedencia y marcador de export completo antes de abrir la transacción; rechazar una fuente vacía inesperada y exigir revisión explícita de bajas anómalas. Diferenciar snapshots completos de actualizaciones parciales.

### A-06. La caché puede restaurar permisos viejos después de invalidarlos

- **Archivo y línea:** `backend/src/services/sesion.service.js:54–67`; `backend/src/services/sincronizacion.service.js:106`, `:130`, `:170`.
- **Problema:** `estadoActual` hace una lectura asíncrona y después escribe en caché sin versión. Una lectura iniciada antes del cambio puede terminar después de `invalidar` y volver a guardar el estado anterior. En sincronización se invalida antes del COMMIT: una petición concurrente puede leer todavía el estado viejo y cachearlo hasta el TTL (15 segundos por defecto). La garantía comentada de revocación inmediata no se cumple incluso con un solo proceso.
- **Corrección sugerida:** invalidar después del COMMIT y usar generaciones por identidad para que una consulta iniciada antes de invalidar no pueda repoblar la entrada. Para acciones sensibles, considerar consultar el estado directamente. Probar intercalaciones con promesas controladas; al escalar a réplicas, usar invalidación compartida.

## Medio

### M-01. Cambiar el correo de un evaluador rompe las asignaciones futuras

- **Archivo y línea:** `backend/src/services/usuarios.service.js:185–192`, `:230–236`; `backend/src/services/periodos.service.js:123`; `backend/src/services/asignaciones.service.js:108–119`.
- **Problema:** la identidad de las evaluaciones existentes es estable, pero colaboradores sigue enlazando al evaluador por correo. Al cambiar ese correo no se actualizan los `correo_evaluador` de sus colaboradores. El siguiente JOIN de generación no encuentra al evaluador y omite esas filas; el informe de exclusión solo detecta correo NULL. Además, reasignar después puede resolver incorrectamente la identidad anterior si el correo viejo se reutiliza.
- **Corrección sugerida:** almacenar la cédula del evaluador como relación canónica en colaboradores y resolver su correo solo para contacto. Mientras se migra, actualizar las referencias en la misma transacción y detectar referencias huérfanas.

### M-02. Generación no valida que el evaluador pueda evaluar

- **Archivo y línea:** `backend/src/services/periodos.service.js:123–125`, `:149`; `backend/src/services/usuarios.service.js:147–155`.
- **Problema:** activar exige que el evaluador exista, pero no que esté activo, tenga permiso de editar ni que sea distinto del evaluado. Las asignaciones sincronizadas pueden producir evaluaciones para cuentas inactivas, lectura o autoasignaciones; referencias inexistentes se omiten sin aparecer en `no_evaluables`. Crear usuarios también acepta un evaluador existente pero inactivo y un formato existente desactivado.
- **Corrección sugerida:** reutilizar un predicado de evaluabilidad que valide existencia, estado, permisos, autoasignación y formato activo en todos los caminos. Informar cada exclusión y mantener ese predicado alineado con los JOIN de generación.

### M-03. Formato sin matriz para el período aborta la activación completa

- **Archivo y línea:** `backend/src/services/periodos.service.js:94–97`, `:103–130`; `backend/src/utils/periodo.util.js:92–97`.
- **Problema:** una matriz ausente se traduce en pesos 0/0. Si ese formato activo tiene colaboradores, el INSERT incumple el CHECK de suma 100 de evaluaciones (`db/schema.sql:444`) y revierte la activación de toda la empresa con 500. Es alcanzable creando un formato, asignándolo y activando antes de completar su matriz; también al pasar a frecuencia mensual con matriz de solo cuatro períodos.
- **Corrección sugerida:** validar antes de generar la matriz de cada formato usado y su catálogo si aplica competencias; devolver 422 con formatos/períodos pendientes de configuración.

### M-04. Guardar datos y matriz de formato no es atómico

- **Archivo y línea:** `backend/src/controllers/formatos.controller.js:59–64`; `backend/src/repositories/config.repo.js:117–136`.
- **Problema:** primero se confirma nombre/metadatos y su bitácora, después se reemplaza la matriz en otra transacción. Una matriz inválida devuelve error pero deja aplicada la mitad del cambio. Si `matriz` viene con tipo incorrecto o vacía, la actualización la ignora y devuelve éxito.
- **Corrección sugerida:** validar todo el cuerpo antes de escribir y ejecutar metadatos, matriz y bitácora con un cliente transaccional compartido. Definir explícitamente la semántica de matriz vacía.

### M-05. Cambios sensibles pueden quedar confirmados sin bitácora

- **Archivo y línea:** `backend/src/services/usuarios.service.js:169–171`, `:235–236`, `:270–275`; `backend/src/services/periodos.service.js:49–60`; `backend/src/services/empresa.service.js:104–108`, `:149–154`; `backend/src/repositories/config.repo.js:124–135`, `:142–149`.
- **Problema:** múltiples escrituras y sus entradas de auditoría usan commits separados. Si falla la bitácora, la API responde 500 aunque ya creó una cuenta/período, cambió permisos o configuración. La operación queda sin trazabilidad y los reintentos pueden causar conflictos o repetir acciones.
- **Corrección sugerida:** confirmar la mutación y el registro en la misma transacción; invalidar caché después del commit. Verificar fallos deliberados del INSERT de bitácora.

### M-06. La carga de muestra puede quedar incompleta e irreparable por reintento

- **Archivo y línea:** `backend/src/services/datosMuestra.service.js:356–398`.
- **Problema:** `ED-1A2` actúa como marcador de carga completa, pero se crea al principio y cada paso confirma por separado. Un fallo posterior deja formatos, catálogos o población incompletos; el reintento ve el primer formato y omite toda la carga. Si ese código ya existe como formato real, también omite datos faltantes. Dos invocaciones concurrentes superan el mismo prechequeo y chocan en las restricciones únicas.
- **Corrección sugerida:** usar un marcador dedicado que solo se confirme al completar, transacción compartida y bloqueo de la carga; o reconciliar cada artefacto idempotentemente por su identidad y origen de muestra.

### M-07. La sincronización no reactiva una cuenta que vuelve a la fuente

- **Archivo y línea:** `backend/src/services/sincronizacion.service.js:102–130`; `backend/src/utils/sincronizacion.util.js:31–33`.
- **Problema:** `activo_app=false` tiene una rama de baja, pero `true` nunca se escribe para registros existentes. Una persona dada de baja explícita o implícitamente permanece inactiva cuando vuelve con `activo_app=true`, incluso si cambian sus demás campos.
- **Corrección sugerida:** definir la política de reactivación y procesar una transición explícita a activo con bitácora e invalidación tras commit. Si requiere revisión manual, devolver una advertencia concreta.

### M-08. Booleanos coercionados ejecutan acciones con valores ambiguos

- **Archivo y línea:** `backend/src/controllers/cuentas.controller.js:27`; `backend/src/controllers/formatos.controller.js:79`; `backend/src/controllers/periodos.controller.js:17`; `backend/src/repositories/config.repo.js:176`.
- **Problema:** `!!"false"` es `true`. Un cliente que manda `confirmar:"false"` autoriza el cierre con pendientes; `activo:"false"` activa una cuenta/formato y `aplica:"false"` habilita una sección. Omitir `activo` desactiva silenciosamente.
- **Corrección sugerida:** exigir booleanos JSON reales y campo presente; para confirmación destructiva aceptar exclusivamente `confirmar === true`. Devolver 400 para valores ambiguos.

### M-09. Entrada inválida se convierte en 500 en varios endpoints

- **Archivo y línea:** `backend/src/middleware/error.js:15–20`; `backend/src/controllers/colaboradores.controller.js:10–11`; `backend/src/controllers/bitacora.controller.js:10–11`; `backend/src/services/usuarios.service.js:72`, `:185`; `backend/src/services/evaluaciones.service.js:123–154`.
- **Problema:** JSON malformado o body demasiado grande llega con 400/413 de Express, pero el manejador responde 500 porque solo reconoce `AppError`. Límites negativos/NaN, enums o fechas inválidos llegan a PostgreSQL; números/null en campos que usan `.trim()` y colecciones no iterables causan TypeError. Una competencia inexistente en autosave hace UPDATE de cero filas y aun así devuelve éxito.
- **Corrección sugerida:** aplicar esquemas por endpoint para tipos, rangos, longitud, enums y colecciones; validar identificadores enteros completos en vez de aceptar prefijos con `parseInt`; conservar errores seguros de parser 400/413 y comprobar filas actualizadas. No devolver mensajes SQL crudos.

### M-10. Nombres de competencia chocan con propiedades heredadas

- **Archivo y línea:** `backend/src/services/motor.service.js:84–88`; `backend/src/services/datosMuestra.service.js:516–517`.
- **Problema:** se agrupa con `{}` y claves de texto editables por el administrador. Una competencia `constructor`, `toString` o `__proto__` encuentra una propiedad heredada y falla al ejecutar `.push()`. El catálogo acepta esos nombres; guardar evaluaciones o generar muestras puede fallar sistemáticamente. Se confirma una colisión de claves, no una explotación general de contaminación de prototipos.
- **Corrección sugerida:** usar `Map` o `Object.create(null)` para agrupaciones basadas en datos, también en índices de sincronización. Probar estos nombres de competencia.

### M-11. Proxy analítico permite alterar rutas y parámetros internos

- **Archivo y línea:** `backend/src/controllers/analitica.controller.js:36–46`.
- **Problema:** `cedula`, `atencion` y `k` se concatenan sin validar ni codificar en una URL a la que se añade el token de servicio. Caracteres decodificados como `?`, `&`, `/` y segmentos `..` pueden cambiar la ruta o inyectar parámetros del microservicio, en lugar de representar un identificador. El rol lectura puede alcanzar estos GET. No se confirmó cambio de host ni acceso a un endpoint de escritura por esta vía.
- **Corrección sugerida:** validar formato de cédula, enum de atención y rango entero de k; construir query con `URLSearchParams` y codificar cada segmento. Rechazar segmentos de navegación y conservar autorización en el microservicio.

### M-12. Operaciones externas y de base carecen de plazos explícitos

- **Archivo y línea:** `backend/src/controllers/analitica.controller.js:18–29`; `backend/src/config/db.js:10`, `:21–25`.
- **Problema:** el fetch no tiene una fecha límite de la aplicación ni cancelación al desconectarse el cliente; el pool no configura tiempo de conexión/consulta y las transacciones no fijan `statement_timeout` o `lock_timeout`. Un servicio lento, una conexión pendiente o un bloqueo prolongado puede retener peticiones y las diez conexiones, afectando otros endpoints. Los límites por defecto del transporte no representan un presupuesto de respuesta controlado.
- **Corrección sugerida:** definir plazos acordes a cada operación, cancelación y errores 503/504; limitar entrenamiento/consolidación a trabajos de cola cuando excedan ese presupuesto. Establecer tiempos de espera del pool y de PostgreSQL.

### M-13. Listado y exportación acumulan todos los registros en memoria

- **Archivo y línea:** `backend/src/repositories/evaluaciones.repo.js:63–66`; `backend/src/services/reportes.service.js:335–353`, `:392–439`.
- **Problema:** listar evaluaciones no tiene paginación ni límite temporal obligatorio. El XLSX lee todas las filas y construye un `Workbook` completo antes de escribir. El historial crece por año; varias consultas/exportaciones autorizadas concurrentes elevan memoria, CPU y tiempo de respuesta del proceso.
- **Corrección sugerida:** paginar el listado con orden estable, limitar rangos y concurrencia; usar cursor de lectura y escritor streaming para XLSX o generar exportaciones en cola. Medir con el volumen esperado antes de fijar límites.

### M-14. Trabajo masivo ejecuta consultas secuenciales sin límite de elementos

- **Archivo y línea:** `backend/src/services/asignaciones.service.js:225–267`, `:289–322`; `backend/src/services/sincronizacion.service.js:56`, `:78–173`; `backend/src/services/datosMuestra.service.js:482–581`.
- **Problema:** los arrays masivos solo se validan como no vacíos y se procesan fila a fila dentro de transacciones largas. Se repiten lecturas/bloqueos y consultas de validación por colaborador; dos lotes con orden inverso pueden causar deadlocks. Sincronización lee y parsea todo el archivo de forma síncrona, bloqueando el event loop, y hace consultas por registro. El límite JSON de 3 MB no equivale a un límite razonable de operaciones SQL.
- **Corrección sugerida:** limitar y deduplicar lotes, ordenar identidades para bloquear consistentemente, validar destinos una sola vez y usar operaciones SQL por conjunto. Leer fuente de forma asíncrona; llevar importaciones grandes a trabajos controlados con estado y presupuesto de tiempo.

### M-15. Notificaciones de lanzamiento y finalización no se envían

- **Archivo y línea:** `backend/src/services/periodos.service.js:183–188`; `backend/src/services/evaluaciones.service.js:221–226`; `backend/src/services/correo.service.js:12–20`.
- **Problema:** activar y marcar lista solo insertan eventos de bitácora; no llaman a correo ni existe aquí un consumidor de esos eventos. Los recordatorios sí usan el transporte, pero sin `SMTP_HOST` se registran como `correo_enviado` en modo consola incluso en producción. Una operación puede aparentar una notificación que nunca llegó.
- **Corrección sugerida:** implementar una outbox transaccional con consumidor, destinatarios y estados pendientes/enviados/fallidos. Validar configuración SMTP de producción si el correo es requerido y distinguir simulación de entrega. Añadir identificadores idempotentes para evitar duplicados al reintentar.

### M-16. La frecuencia puede mezclarse dentro de un mismo año

- **Archivo y línea:** `backend/src/services/empresa.service.js:170–180`; `backend/src/services/periodos.service.js:38–57`.
- **Problema:** cambiar frecuencia solo consulta períodos del año del servidor. Crear permite años pasados/futuros y siempre copia la frecuencia global vigente. Se pueden crear dos períodos del mismo año futuro bajo frecuencias distintas; también existe una carrera entre comprobar que no hay períodos, cambiar frecuencia y crear uno con la frecuencia anterior. No hay bloqueo compartido ni validación de frecuencia por año.
- **Corrección sugerida:** definir frecuencia por año o exigir coherencia con los períodos ya existentes del año solicitado. Serializar creación y cambio con bloqueo de configuración/año y usar la zona horaria de negocio para las reglas temporales.

## Bajo

### B-01. Importación y configuración sin uso; adaptador corporativo pendiente

- **Archivo y línea:** `backend/src/services/sincronizacion.service.js:40`, `:46–49`; `backend/src/config/env.js:58`.
- **Problema:** `correo` se importa en sincronización y no se usa. `GOOGLE_CLIENT_ID` solo se declara/valida, relacionado con A-01. El adaptador PostgreSQL corporativo es un stub que siempre responde 501 cuando se define su URL: ese modo de integración todavía no funciona.
- **Corrección sugerida:** retirar imports sin uso. Implementar el adaptador de solo lectura antes de anunciar sincronización corporativa disponible; hacer visibles estas capacidades pendientes en los criterios de despliegue.

### B-02. Errores durante una descarga no se manejan como stream

- **Archivo y línea:** `backend/src/services/reportes.service.js:139–144`, `:439–440`; `backend/src/middleware/error.js:15–20`.
- **Problema:** PDF conecta el stream sin manejador de `error`; el manejador global tampoco comprueba `res.headersSent`. Una excepción después de comenzar PDF/XLSX intenta responder JSON sobre una descarga parcial, pudiendo causar `ERR_HTTP_HEADERS_SENT`; un evento de error no manejado del stream puede terminar el proceso. El lector tampoco garantiza un snapshot coherente entre cabecera, detalles y puntajes ante edición concurrente.
- **Corrección sugerida:** gestionar finalización, errores y desconexión del stream; delegar errores cuando ya se enviaron cabeceras. Leer los datos del reporte en una transacción de lectura con snapshot consistente y señalar descargas incompletas correctamente.

### B-03. Las pruebas de seguridad no están aisladas de PostgreSQL

- **Archivo y línea:** `backend/tests/seguridad.test.js:5–9`, `:58–75`; `backend/src/config/db.js:10`.
- **Problema:** el comentario afirma que las rutas probadas no tocan la base, pero los intentos con `correo` llegan a `devLogin` y `porCorreo`. No se simula el repositorio ni se cierra el pool en esa suite. Se observaron dos timeouts y Jest no termina limpiamente; el éxito depende de PostgreSQL y de su configuración local.
- **Corrección sugerida:** simular la consulta de cuenta para las pruebas del limitador o declarar una base de integración aislada y cerrar el pool. No aumentar únicamente el timeout: verificar que el test realmente alcanza 429 sin depender de conexiones externas.

## Seguridad revisada sin hallazgo confirmado

- Las rutas del enrutador declaran permisos o su carácter público; el RBAC se basa en el estado local de la cuenta y las evaluaciones del evaluador se filtran por cédula. Los reportes solo admiten administrador, por lo que la ausencia de filtro por evaluador en PDF no constituye hoy un IDOR.
- Los valores SQL de entrada se parametrizan. Los identificadores dinámicos se construyen con objetos de cambios seleccionados por los servicios/controladores; no se confirmó SQL injection desde las rutas actuales. M-11 corresponde a construcción de URL interna, no a inyección SQL.
- Se encontraron credenciales y tokens conocidos de desarrollo en `config/env.js:37`, `:44`, `:50`. La validación de producción los rechaza: no se identificó un secreto real de producción expuesto dentro de los archivos propios revisados. Un despliegue accesible configurado como desarrollo conservaría el login sin credencial y esos valores; Compose se declara expresamente de desarrollo. Los secretos del entorno y el historial Git no se inspeccionaron.
- `trust proxy=1` coincide con el salto nginx declarado y el backend no publica su puerto en el Compose revisado. Su seguridad exige que un despliegue alternativo preserve esa topología; no se confirmó evasión de IP en la configuración actual.
- La retirada de dominios no revoca por sí sola JWT existentes: el middleware comprueba rol/estado, mientras la configuración habla de impedir nuevos inicios de sesión. Conviene decidir explícitamente si esa es la política deseada al implementar OAuth; no se presenta como vulnerabilidad demostrada independiente de A-01.

## Límites y prioridades de validación

Primero resolver A-01 a A-06. Después ejecutar integración contra una base desechable para cierre/edición concurrente, sincronización de evaluadores, revocación, pesos y rollback de auditoría. Las pruebas actuales aprobadas, mayoritariamente con mocks, no sustituyen esa validación. Confirmar vulnerabilidades de dependencias con un análisis actualizado del lockfile y revisar configuración/secretos del despliegue como tareas separadas.

---

## Anexo — Segunda revisión: endurecimiento de OAuth (R2-1 a R2-5)

Fecha: 21 de octubre de 2026.

**Origen.** Este informe se escribió el 12-oct sobre el código anterior al commit `41db394`, el que implementó A-01; por eso A-01 describe un `googleLogin` que siempre responde 501. Después de ese commit hubo una segunda revisión, solo de A-01. Sus cinco hallazgos, R2-1 a R2-5, no estaban en este documento y se recogen aquí.

**Método.** Antes de corregir nada, cada hallazgo se confirmó o se refutó contra el código de `41db394`. Los refutados se conservan como evidencia de verificación. Las líneas marcadas «antes» se refieren a `41db394`; las demás, al código tras la corrección.

**Validación final.**
- `npm test`, con la base levantada: 23 suites y 651 pruebas aprobadas, sin el aviso de Jest «A worker process has failed to exit gracefully».
- `npm run test:rbac`, sobre la pila desechable: 314 de 314 comprobaciones, 270 de ellas de la matriz de 57 rutas; ninguna de sus 316 respuestas expone `google_sub`.
- `npm run docs:rbac`: matriz regenerada.

### Resumen

| # | Hallazgo | Veredicto | Corrección | Prueba que lo cubre |
|---|---|---|---|---|
| R2-1 | El correo verificado no garantiza la identidad corporativa actual | **Parcialmente confirmado.** La comprobación de `hd` ya existía; faltaba vincular la cuenta al `sub` | `hd` presente y perteneciente a `dominios_correo`; vínculo con `sub`; desvinculación por superadmin | `auth.google.test.js` («claim hd», «vínculo con el sub de Google»); `identidad.test.js` |
| R2-2 | Evasión del límite por cuenta rotando un correo arbitrario | **Refutado el vector citado** (el `correo` del cuerpo); **confirmado el de fondo** (correo de un token sin verificar) | La clave sale del `sub` verificado o, sin verificación, de la IP | `auth.rutas.test.js` («H2 — limitador por HTTP») |
| R2-3 | Fallos de infraestructura de Google presentados como credenciales inválidas | **Refutado** | Ninguna en el código; se añadió una prueba con un error de red real | `auth.certificados.test.js` («H3»); `auth.google.test.js` («fallo de RED…») |
| R2-4 | Descarga de certificados sin plazo; descargas concurrentes independientes | **Refutado el plazo; confirmada la concurrencia** | Una sola descarga en curso, compartida (`ClienteGoogle`) | `auth.certificados.test.js` («H4») |
| R2-5 | La validación acepta espacios que luego rompen la audiencia | **Refutado** | Ninguna | `auth.google.test.js:316`; `auth.rutas.test.js:169` |

### R2-1 — Identidad: `hd` y vínculo con `sub`

**Veredicto: parcialmente confirmado.**
- **Refutado, que no se comprobaba `hd`.** Antes ya se exigía `hd` igual al dominio del correo, salvo en `gmail.com` (`auth.service.js:202`, antes).
- **Confirmado, que no había vínculo con `sub`.** El acceso se resolvía solo por correo (`auth.service.js:209`, antes), y el propio código lo declaraba como mejora futura (`:171`, antes). Un correo reasignado a otra persona heredaba la cuenta.

**Corrección.**
- **Regla de `hd`.** Para todo dominio salvo `gmail.com`, `hd` debe estar presente y pertenecer a `dominios_correo` (`auth.service.js:300`). Un `hd` vacío o en blanco cuenta como ausente. Un dominio secundario del mismo Workspace entra, porque trae como `hd` el dominio principal. Falta de `hd` → **403**: la identidad está probada, lo que falta es acceso.
- **`gmail.com`.** Sigue exento de `hd`, ahora protegido por el vínculo con `sub`, y solo si figura en `dominios_correo`. `docs/despliegue.md` establece que una instalación de cliente no debe incluirlo y que se usa solo en demostración.
- **Columna nueva.** `colaboradores.google_sub VARCHAR(255) UNIQUE`, que admite NULL (`db/schema.sql`).
- **Primer login.** Fija el vínculo con `UPDATE … WHERE google_sub IS NULL` (`colaboradores.repo.js:38`). Dos primeros logins simultáneos no se pisan: el que pierde la carrera se compara con el ganador.
- **Logins siguientes.** Exigen que el `sub` coincida (`auth.service.js:189`):
  - `sub` distinto → **403**, auditado como `login_google_sub_discrepante`;
  - `sub` ya vinculado a otra cédula (choque con el `UNIQUE`) → **403**, auditado como `login_google_sub_en_otra_cuenta`;
  - token sin `sub` → **401**, porque no identifica a ninguna cuenta (`auth.service.js:172`).
- **Auditoría.** Guarda la cédula y una huella SHA-256 truncada del `sub` (`utils/identidadGoogle.util.js`), nunca el `sub` ni el token.
- **Desvinculación.** `POST /api/identidad/:cedula/desvincular-google`, con permiso `identidad.desvincular` (solo superadministrador):
  - el motivo es obligatorio y debe tener al menos 10 caracteres;
  - 404 si la cédula no existe y 409 si la cuenta no tiene vínculo (`identidad.service.js:32-44`);
  - queda en la bitácora con el motivo y la huella del `sub` anterior.
- **Nadie más escribe `google_sub`.** La gestión de cuentas y la sincronización construyen sus cambios campo a campo y no lo incluyen. Una prueba recorre todo `src/` y falla si aparece un tercer camino que lo escriba.
- **Ninguna respuesta de la API expone `google_sub`.** Toda fila completa de `colaboradores` (`SELECT *`, `RETURNING *`) pasa por `cuentaPublica()` (`utils/identidadGoogle.util.js`), que quita la columna y añade `vinculado_google` (boolean). El listado de cuentas lo calcula en el propio SQL. Lo comprueban:
  - `respuestas.google_sub.test.js`, que recorre las 57 rutas con un rol permitido contra una base simulada que devuelve la columna siempre que PostgreSQL lo haría, y comprueba además las cuatro operaciones de cuentas de cada política;
  - el e2e, que inspecciona las 316 respuestas de la pila real.

  Prueba de mutación: con `cuentaPublica` desactivada, fallan 6 pruebas.

**Pruebas.**
- `auth.google.test.js:194-247` (claim `hd`) y `:250-313` (vínculo con `sub`).
- `identidad.test.js:50-100` (desvinculación) y `:102-150` (nadie escribe `google_sub` por la API).
- `rbac.e2e.mjs`: la ruta nueva da 403 a administrador, evaluador y lectura, y 401 a anónimo.

### R2-2 — Clave del limitador en `/auth/google`

**Veredicto: refutado el vector citado, confirmado el de fondo.**
- **Refutado.** El `correo` del cuerpo ya se ignoraba en `/google` (`index.js:78`, antes), y existía una prueba HTTP que lo verificaba.
- **Confirmado.** La clave era el correo leído de un ID token **sin verificar** (`utils/tokenGoogle.util.js:14`, antes). Fabricar tokens sin firma, con un correo distinto en cada uno, estrenaba contador en cada intento; solo frenaba el techo por IP, que es 20 veces mayor. La prueba existente no cubría esta vía.

**Corrección.**
- `/auth/google` pasa a ser **verificar → limitar → autorizar** (`routes/index.js:51`; `auth.controller.js:15-30`).
- La clave de `limitadorGoogle` (`middleware/limitadores.js:53-57`) es:
  - `sub:<sub>` si el token se verificó;
  - `ip:<ip>` si no se pudo verificar.
  Nunca sale del cuerpo ni de un token sin verificar.
- Los intentos fallidos de un atacante cuentan contra su IP, nunca contra el `sub` de nadie, así que no bloquean a un usuario legítimo de la misma oficina.
- Un 503 (Google no disponible) y un 400 no cuentan como intentos.
- El limitador genérico por cuenta deja de aplicarse a `/google` (`limitadores.js:41`) y se elimina `tokenGoogle.util.js`.

**Pruebas.** `auth.rutas.test.js:91-139`:
- `id_token` falso con el `correo` del cuerpo y el correo del token rotando en cada intento → diez 401 y 429 en el intento 11;
- un usuario verificado no queda bloqueado por los fallos de otro desde la misma IP;
- cada `sub` lleva su propio contador;
- 503 y 400 no cuentan.

Además, `:71-89` cubre la clave del limitador sin HTTP.

### R2-3 — 401 frente a 503

**Veredicto: refutado.** Ya estaba corregido en `41db394`:
- un fallo de red al verificar (prefijo «Failed to retrieve verification certificates» o un código de red) responde **503**;
- cualquier otro error de verificación responde **401** (`auth.service.js:146-155`);
- el diagnóstico se registra en el servidor con el token saneado (`:148`).

El frontend solo cierra la sesión ante un 401 **con sesión abierta** (`frontend/src/api.js:19`); un 503 nunca la cierra.

**Corrección:** ninguna en el código. La prueba anterior usaba errores fabricados; se añadió una con un error de red **real** de la librería, contra un puerto sin servidor.

**Pruebas.**
- `auth.certificados.test.js:120-141`: ECONNREFUSED real → 503, y la clasificación reconoce el error real de la librería.
- `auth.google.test.js:151-191`: las dos ramas, y que el log no contiene el token.

### R2-4 — Plazos de la descarga de certificados y descargas concurrentes

**Veredicto: refutado el plazo, confirmada la concurrencia.**
- **Refutado.** El cliente ya se creaba con `timeout: 4000` y `retry: 1` / `noResponseRetries: 1` (`auth.service.js:47`). Se comprobó en la versión instalada (google-auth-library 9.15.1 sobre gaxios 6.7.1) que esos valores sí se aplican: gaxios fusiona en profundidad los valores por defecto del transporte con la configuración de cada petición (`gaxios.js:353`), así que el `retry: 1` sobrevive al `RETRY_CONFIG` que añade la librería.
- **Confirmado.** `getFederatedSignonCertsAsync` (`oauth2client.js:544-606`) no comparte una descarga en curso: con la caché fría, N verificaciones simultáneas hacían N descargas.

**Corrección.** Una subclase, `ClienteGoogle` (`auth.service.js:100`), sobrescribe `getFederatedSignonCertsAsync` para compartir la promesa en curso. Es un método público del `.d.ts`; no hay monkeypatch. La promesa se libera al terminar, así que un fallo no queda en caché.

**Pruebas.** `auth.certificados.test.js:62-118`, con la librería **real** contra un servidor de certificados local:
- 5 verificaciones simultáneas → 1 descarga;
- tras una descarga completa, la siguiente es nueva;
- un fallo compartido falla a todos los que esperaban, y la siguiente descarga reintenta;
- un servidor que nunca responde → 503 tras exactamente 2 peticiones (intento más reintento), en menos de 3 s;
- un 503 de Google → 503, también tras 2 peticiones.

### R2-5 — Normalización de `GOOGLE_CLIENT_ID`

**Veredicto: refutado.**
- El client ID se normaliza **una sola vez** (`config/env.js:31`), con la misma función que usa la validación de arranque (`validar.js:75`, `:94`).
- Ese valor normalizado es la audiencia de `verifyIdToken` (`auth.service.js:143`) y el que se compara con `payload.aud` (`:161`).
- La prueba que acepta espacios (`auth.rutas.test.js:169`) es coherente con esa normalización, y otra comprueba que la verificación usa el valor ya normalizado (`auth.google.test.js:316`).

**Corrección:** ninguna. Se decidió conservar la prueba.

### Relacionado: B-03 y el aviso de Jest

`seguridad.test.js` abría conexiones reales a PostgreSQL desde el login de desarrollo y nunca cerraba el pool. Esa era la causa del aviso «A worker process has failed to exit gracefully» y de los timeouts con la base caída. Se diagnosticó así:
- el aviso aparecía en el 100 % de las corridas completas en paralelo;
- desaparecía al quitar esa suite;
- importar `index.js` por sí solo no lo provocaba: el consumidor de la outbox solo arranca con `require.main` (`index.js:73`).

**Corrección.** Se simula la consulta de la cuenta, y cada aserción exige el código exacto (401 o 429), nunca «distinto de 429», que con la base caída aceptaba un 500.
