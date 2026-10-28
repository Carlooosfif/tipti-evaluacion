# Revisión independiente de seguridad e integridad: outbox y OAuth

Fecha: **2026-10-21** (America/Bogota). Commit base **HEAD: `676a742e36bec159d1a751a54503ffd66fd3362a`**.

**Incluye cambios sin commitear**, tanto archivos modificados como nuevos y el archivo eliminado, identificados con `git diff HEAD` y `git status --short`. Las líneas corresponden a la copia de trabajo revisada. Se revisó además el commit **`4768f68cbce87205c3fdde8bbcecae00add030fb`** de correo/outbox. Entre este y HEAD solo está el commit de documentación `676a742`.

Solo se escribió este informe. No se corrigió código, no se crearon pruebas en el repositorio, no se hicieron commits ni se modificaron datos de negocio.

## Resultado y alcance

**7 hallazgos: 0 críticos, 3 altos y 4 medios.** Pasar las pruebas actuales no cubre los fallos identificados.

| ID | Severidad | Hallazgo | Evidencia |
|---|---|---|---|
| H1 | Alto | JWT anteriores sobreviven a desvincular y reviven al restaurar acceso | Ejecución del middleware y servicios, repositorio simulado |
| H2 | Alto | Una lectura pendiente restaura autorización antigua después de invalidar la caché | Ejecución con promesa controlada |
| H3 | Alto | Correos pendientes salen hacia contactos que ya perdieron el acceso | Ejecución del consumidor, transporte simulado; escenario completo inferido |
| H4 | Medio | El primer vínculo Google puede persistir sin auditoría | PostgreSQL real, tablas temporales |
| H5 | Medio | Errores de verificación registran correo y `sub` decodificados | Criptografía y google-auth-library reales, claves sintéticas |
| H6 | Medio | SMTP permite autenticar y transmitir sin TLS | Transporte real contra servidor SMTP local sintético |
| H7 | Medio | Falta un plazo total de envío: un SMTP que gotea puede detener la cola | Inferencia del flujo y de los timeouts, sin prueba prolongada |

Se leyeron completos los archivos afectados por ambos cambios, incluidos esquema, configuración, productores, consumidor, repositorios, transporte, rutas, servicios, controladores, pruebas, script RBAC, seed, PanelAdmin y documentación. Del archivo eliminado `tokenGoogle.util.js` se leyó la versión de HEAD; de `.claude/settings.local.json`, también la versión del commit revisado. Se siguieron las dependencias relevantes de sesión, RBAC, auditoría, sincronización y errores. Los informes anteriores se trataron como antecedentes, no como evidencia de ejecución de esta revisión.

Archivos nuevos incluidos: `controllers/identidad.controller.js`, `middleware/limitadores.js`, `services/identidad.service.js`, `utils/identidadGoogle.util.js`, `tests/auth.certificados.test.js`, `tests/identidad.test.js`, `tests/respuestas.google_sub.test.js` bajo `backend/`, y `docs/despliegue.md`, `docs/revision-codex-backend.md`.

## Hallazgos

### H1 — Alto: desvincular no invalida JWT; restaurar acceso resucita sesiones anteriores

**Ubicación:** `backend/src/services/identidad.service.js:46`, `:55`; `backend/src/services/auth.service.js:82`; `backend/src/middleware/auth.js:40`, `:45`, `:53`.

El JWT identifica únicamente la cédula, sin versión de sesión ni vínculo con la identidad Google que lo obtuvo. Desvincular cambia `google_sub` y borra una entrada de caché, pero la consulta de autorización no incluye ese campo. Un JWT del titular anterior sigue operando inmediatamente y después de vincular otra cuenta Google a la misma cédula. El impacto alcanza los permisos vigentes de esa cuenta, incluidos los administrativos si corresponde.

**Confirmado ejecutando:** se firmó un solo JWT sintético de una hora y se llamó al `requireAuth` real en cada transición. Se usaron el servicio de sesiones y el servicio de desvinculación reales, con almacenamiento simulado. Resultado, sin cambiar el JWT:

```text
activa → desactivada → reactivada → desvinculada → otro sub vinculado
  200         401          200           200               200
rol NULL → rol restaurado → correo cambiado
   401           200               200
```

El 200 representa que el middleware dejó pasar; no una petición HTTP real. La desvinculación se ejecutó con motivo válido y actor superadministrador sintético. **La reactivación ya era conocida** y está documentada en `docs/despliegue.md`; se confirma, no se presenta como descubrimiento nuevo. También se confirma la restauración de rol y la continuidad tras desvinculación, nuevo vínculo y cambio de correo. Un token antiguo recibe el rol vigente: una promoción posterior concede ese nuevo permiso al portador del token anterior.

**Reproducción:** obtener un JWT de A; desactivar y reactivar A antes de su `exp`, o desvincular A y vincular B a su cédula; presentar el JWT de A en una ruta permitida por el rol actual. Para el caso de rol, retirar el rol y restaurarlo antes de `exp` por un mecanismo autorizado de administración de datos. La API de usuarios limita las transiciones de rol según su política; no se afirma que permita poner cualquier rol.

**Corrección propuesta:** agregar una generación de sesión persistida por cédula, incluirla en el JWT y compararla en cada autorización. Incrementarla atómicamente al desactivar, desvincular y realizar un cambio de identidad; reactivar o restaurar rol no debe reducirla. Rotar `JWT_SECRET` sigue siendo una revocación global, no una solución por cuenta. Para privilegios elevados puede exigirse una sesión nueva.

**Origen:** el modelo de sesión es preexistente; el nuevo endpoint extiende sus efectos al cambio de identidad. La documentación reconoce que desvincular no revoca, pero esa decisión deja este riesgo operativo.

### H2 — Alto: invalidar la caché no cancela lecturas antiguas en curso

**Ubicación:** `backend/src/services/sesion.service.js:59`, `:60`, `:66`; `backend/src/services/usuarios.service.js:274`; `backend/src/services/sincronizacion.service.js:106`, `:130`, `:170`.

`estadoActual()` espera una lectura y después hace `cache.set()` sin comprobar si hubo una invalidación durante la espera. Una consulta que leyó la cuenta activa puede terminar después de la desactivación y volver a cachearla como activa. Se pierde la garantía de revocación inmediata incluso con un solo proceso. La ventana restante llega hasta el TTL, 15 segundos por defecto. Lo mismo afecta a degradaciones de rol. En sincronización, además, la invalidación ocurre antes del COMMIT: otro lector puede cachear el estado anterior mientras la transacción sigue abierta.

**Confirmado ejecutando:** con la caché vacía, se dejó pendiente la promesa de `repo.estadoAutorizacion`; se cambió el almacenamiento sintético a inactivo y se llamó `sesion.invalidar('TEST')`; después se resolvió la consulta pendiente con el estado activo anterior. La siguiente autorización produjo:

```json
{"dbActivo":false,"cacheActivo":true,"acceso":200}
```

**Reproducción:** intercalar `lectura antigua iniciada → UPDATE/COMMIT de desactivación → invalidar → lectura antigua finaliza → nueva petición`. La variante de sincronización se deduce de su posición de invalidación; no se ejecutó una sincronización real.

**Corrección propuesta:** usar generaciones por cédula: una lectura anterior a la invalidación no puede poblar la caché y debe releer antes de autorizar. Invalidar tras un COMMIT exitoso en todos los productores de cambios. Para operaciones sensibles, considerar comprobación sin caché; varias réplicas requieren coordinación compartida.

**Origen:** preexistente, ya descrito como A-06 en la revisión anterior; reproducido independientemente aquí por su relación directa con las sesiones solicitadas.

### H3 — Alto: el outbox conserva destinatarios que pueden dejar de estar autorizados

**Ubicación:** `backend/src/services/evaluaciones.service.js:80`, `:97`, `:98`, `:99`; `backend/src/services/outbox.consumidor.js:32`; `db/schema.sql:564`.

La selección de destinatarios comprueba permisos y estado al encolar, pero el consumidor envía siempre a `fila.para`. No conserva una relación explícita de destinatario por cédula ni vuelve a comprobar estado, rol o contacto vigente. Una caída SMTP prolongada permite que un aviso con nombre y puntaje salga posteriormente a un administrador desactivado, degradado o a su buzón anterior, aunque ya no pueda consultar la evaluación por la API. El cambio de correo de contacto no actualiza las filas pendientes.

**Confirmado ejecutando:** se pasó al `procesarFila` real un aviso sintético pendiente dirigido a `ex-admin@example.test`. Se sustituyó solo el transporte y el registro de éxito, y se hizo fallar cualquier consulta general a la base para detectar una revalidación. Resultado:

```json
{"result":"enviado","para":"ex-admin@example.test","consultaDePermisos":0}
```

**Escenario completo inferido/reproducción:** mantener SMTP caído; marcar una evaluación lista, encolando el aviso a un administrador activo; desactivar/degradar esa cuenta o cambiarle el correo; restablecer SMTP y procesar la cola. El consumidor usa el destinatario original. No se envió correo real ni se modificó una cuenta de negocio para reproducirlo.

**Corrección propuesta:** persistir la cédula destinataria y el contexto mínimo del evento; al despachar, resolver contacto vigente y comprobar autorización actual para ese tipo de aviso. Cancelar y auditar los avisos que perdieron destinatario autorizado. Para reducir exposición residual, enviar enlaces autenticados y evitar puntajes en el cuerpo. Definir la política de concurrencia entre envío y baja; una consulta previa por sí sola no elimina esa carrera.

**Origen:** introducido por el envío diferido del commit `4768f68`.

### H4 — Medio: vínculo y auditoría del primer login no son atómicos

**Ubicación:** `backend/src/repositories/colaboradores.repo.js:43`; `backend/src/services/auth.service.js:194`, `:202`.

El UPDATE del primer vínculo se confirma antes del INSERT de bitácora, en operaciones independientes. Si el proceso muere o falla el INSERT, `google_sub` ya quedó fijado. Al reintentar, el servicio ve un vínculo existente y no vuelve a auditarlo. Puede emitir sesión sin que exista el evento que explica quién fijó esa identidad. Dos primeros logins con el mismo `sub` también pueden producir dos eventos de vinculación aunque solo uno haya escrito el vínculo.

**Confirmado con PostgreSQL real:** en una única conexión se crearon tablas **TEMP** llamadas `colaboradores` y `bitacora`, que ocultaron únicamente para esa sesión las tablas reales. Se usaron el repositorio y `autorizarGoogle` reales, sustituyendo solo la obtención de dominios. Un CHECK temporal rechazó la acción `vincular_google`. Tras el primer error se retiró ese CHECK y se reintentó:

```json
{"primerError":"23514","retryJWT":true,"google_sub":"SUB-TEST","auditorias":"0"}
```

**Reproducción:** hacer fallar exclusivamente el INSERT de auditoría posterior al UPDATE del vínculo, restaurar la auditoría y repetir el mismo login. Consultar la columna y la bitácora. Los datos y tablas usados desaparecieron al cerrar la conexión; no se tocó el esquema permanente. La duplicación de auditoría bajo dos logins simultáneos es inferencia, no prueba concurrente ejecutada.

**Corrección propuesta:** fijar vínculo y auditarlo en una sola transacción, bloqueando/releyendo la cuenta. El repositorio debe informar si esta operación creó el vínculo; auditar solo ese caso. Mantener el UPDATE condicional y la unicidad por `sub`. Emitir sesión después del COMMIT y comprobar el estado autorizado dentro de esa misma decisión.

**Origen:** cambios OAuth sin commitear.

### H5 — Medio: el saneamiento de errores no elimina datos personales del payload

**Ubicación:** `backend/src/services/auth.service.js:70`, `:152`. Dependencia instalada: `backend/node_modules/google-auth-library/build/src/auth/oauth2client.js:724`.

`sanear()` sustituye el JWT completo y cadenas con forma de JWT, pero algunos errores de google-auth-library contienen `JSON.stringify(payload)`, no el token codificado. Un token caducado puede registrar correo, nombre y `sub` en claro. También hay errores de encabezado que incorporan datos controlados por el cliente. Recortar a 300 caracteres no anonimiza los primeros campos.

**Confirmado ejecutando criptografía real:** se generó en memoria una clave RSA de 2048 bits y se firmó un JWT sintético con `iat=ahora-2000`, `exp=ahora-1000`, audiencia correcta, correo y `sub` sintéticos al principio del payload. Se dio su clave pública al cliente real mediante el punto de prueba `_usarCliente`; no se simuló el error de verificación ni se contactó con Google. Resultado al llamar `googleLogin` y capturar `console.warn`:

```json
{"status":401,"email":true,"sub":true,"jwt":false}
```

**Reproducción:** presentar un ID token correctamente firmado pero suficientemente caducado para superar también la tolerancia de reloj de la biblioteca; inspeccionar el log del rechazo. La prueba local usa claves propias exclusivamente para verificar el comportamiento del código, no demuestra una falsificación aceptada como Google.

**Corrección propuesta:** registrar códigos de fallo normalizados, sin mensajes arbitrarios de la dependencia. Si se necesita correlación, usar un identificador de petición o una huella controlada. Añadir pruebas para errores que incluyen payload JSON, no solo `Invalid token signature: <jwt>`.

**Origen:** el saneamiento ya existía antes de los cambios OAuth actuales; el fallo sigue presente en el código bajo revisión.

### H6 — Medio: SMTP no exige cifrado antes de enviar credenciales y evaluaciones

**Ubicación:** `backend/src/services/correo.service.js:39`; `backend/src/config/validar.js:134`.

El transporte no configura `requireTLS`, ni una política explícita de TLS por entorno. SMTP_HOST obligatorio en producción no implica transporte cifrado. STARTTLS oportunista permite continuar si el servidor no lo anuncia; con autenticación configurada, se pueden transmitir credenciales y contenido en claro. Un intermediario con capacidad de alterar la conexión SMTP puede explotar esa degradación. El riesgo depende de la red y del servidor desplegados; Mailpit local sin TLS es un uso legítimo de desarrollo.

**Confirmado ejecutando:** un servidor `net.createServer` local anunció `AUTH PLAIN` sin STARTTLS. Se configuraron host/puerto locales y usuario/contraseña sintéticos antes de importar el servicio. El `correo.enviar` real completó la entrega:

```json
{"authEnClaro":true,"starttls":false}
```

**Reproducción:** usar un SMTP de pruebas que anuncie autenticación pero no STARTTLS, configurar SMTP_USER/PASS sintéticos y enviar con el servicio. Inspeccionar los comandos en ese servidor. No se usaron credenciales reales ni se enviaron mensajes fuera de localhost.

**Corrección propuesta:** exigir STARTTLS en producción (`requireTLS: true` con validación de certificado), o TLS implícito configurado explícitamente para el proveedor. Mantener la excepción de Mailpit limitada a desarrollo y probar que producción falla si falta el cifrado.

**Origen:** transporte presente en `4768f68`; la falta de política TLS también tenía antecedente en el transporte anterior, por lo que no se atribuye exclusivamente al patrón outbox.

### H7 — Medio: los timeouts SMTP no acotan la duración total y pueden detener toda la cola

**Ubicación:** `backend/src/services/correo.service.js:28`, `:35`, `:37`; `backend/src/services/outbox.consumidor.js:32`, `:58`, `:76`.

`socketTimeout` es de inactividad. La suma de DNS, conexión, saludo y socket, llamada `PEOR_CASO_SMTP_MS`, no es un máximo de duración real. Un SMTP que envíe respuestas parciales periódicas, por ejemplo una respuesta multilinea que nunca termine después de DATA, puede mantener pendiente `sendMail`. El consumidor es secuencial y conserva `ocupado=true`: el mismo proceso no ejecuta nuevos lotes aunque venza el reclamo. Si hay otro consumidor, puede reclamar la fila y duplicar el envío mientras el original continúa.

**Evidencia: inferencia**, respaldada por el flujo y por el propio comentario del transporte; no se mantuvo una conexión goteando durante minutos. Los tests de transporte solo comparan la suma de constantes con el plazo de 120 segundos, no prueban un máximo efectivo.

**Reproducción propuesta:** SMTP local que complete saludo y DATA y emita `250-...\r\n` cada menos de 20 segundos sin la línea final; encolar dos correos y comprobar que el segundo no se procesa al pasar los 120 segundos. Con un segundo consumidor, comprobar el nuevo reclamo. No usar el SMTP de producción.

**Corrección propuesta:** agregar una fecha límite total por envío inferior al lease y cancelar/cerrar efectivamente el transporte al vencerla. Un `Promise.race` que solo abandone la espera deja el envío original vivo y no resuelve duplicados. Si se necesita prolongar operaciones, usar renovación de lease condicionada al token y límites totales igualmente finitos. No describir la suma actual como peor caso garantizado.

**Origen:** consumidor serial y cálculo de plazo del commit `4768f68`; el límite de inactividad está reconocido en el comentario, pero sus efectos sobre la cola no están resueltos.

## Outbox: garantías comprobadas y muerte del proceso

Los tres productores pasan el cliente de `db.tx` al INSERT: activación (`periodos.service.js:192`), marcado lista (`evaluaciones.service.js:256`) y recordatorios (`notificaciones.controller.js:43`). Estado de negocio y cola se confirman juntos. Las pruebas ejecutadas cubren rollback después de encolar y error del encolado; esas pruebas usan almacenamiento simulado, no inyección de fallos en datos de negocio reales.

El reclamo es un UPDATE con subconsulta `FOR UPDATE SKIP LOCKED`, un nuevo UUID y plazo por fila (`outbox.repo.js:60`). Su forma evita que dos transacciones reclamen simultáneamente una fila bloqueada; **esa concurrencia entre dos conexiones se revisó por código, no se ejecutó**. Se ejecutó el SQL real en una tabla TEMP creada con el DDL del esquema, con estos resultados:

```json
{"primero":"1","segundo":null,"tokenCambio":true,"errorViejo":null,"exitoNuevo":true}
```

Se reclamó una fila, se confirmó que no era reclamable otra vez mientras su plazo estaba vigente, se venció artificialmente el plazo en la tabla TEMP y se reclamó de nuevo. El error con el token antiguo no modificó la fila; el éxito del nuevo sí se aplicó. Éxito/error y sus auditorías finales usan una transacción. Un resultado con lease vencido aún puede aceptarse si nadie lo ha reclamado de nuevo; el token protege contra otra propiedad, no impone por sí solo un corte horario del envío.

| Punto de muerte/fallo | Resultado esperado del código | Tipo de evidencia |
|---|---|---|
| Antes del COMMIT de negocio | Ni negocio ni correo confirmados | Lectura y tests de rollback simulados |
| Después del COMMIT, antes de reclamar | Pendiente persistente; otro ciclo la toma | Lectura |
| Durante el reclamo, antes del COMMIT | El UPDATE se revierte | Semántica transaccional, inferencia |
| Después de reclamar, antes de enviar | Vuelve a ser reclamable tras plazo; el intento ya cuenta | SQL real de vencimiento y tests simulados |
| Durante SMTP, recepción desconocida | Puede llegar o no; el reintento puede duplicar | Inferencia inherente a SMTP |
| SMTP aceptó, antes de registrar éxito | Se reenvía tras vencer; posible duplicado | Lectura y test de fallo de registro simulado |
| Registro de éxito falla, incluido su INSERT de bitácora | Su transacción revierte; queda enviando hasta recuperación | Lectura; test simula fallo de transacción |
| Tras el COMMIT de éxito | No se vuelve a reclamar | Lectura y tests de estados |
| Se agotan intentos por fallos o muertes | `fallido`, no se vuelve a intentar automáticamente | Tests simulados ejecutados |

Reintentos: 30, 60, 120, 240 segundos, con techo de 3600; cinco intentos por defecto. Se cuentan al reclamar, incluso si el proceso muere antes de enviar. Por eso la garantía práctica es **reintento persistente con presupuesto finito**, no entrega asegurada: cinco muertes antes de SMTP pueden terminar sin entrega, y un último envío aceptado pero sin registro puede quedar marcado fallido. `enviado` significa aceptación del transporte, no lectura ni llegada demostrada al buzón.

Duplicados: clave UNIQUE evita encolar dos lanzamientos iguales. El marcado usa fecha de marcado; los recordatorios usan un UUID nuevo por petición, por lo que repetir la petición crea otro recordatorio intencionalmente. Reintentar tras perder la respuesta HTTP también puede duplicarlo. El Message-ID estable ayuda a correlacionar; **no fuerza deduplicación en el receptor**. Si se necesita idempotencia entre peticiones de recordatorio, aceptar una clave aportada por el cliente.

## OAuth, desvinculación y exposición de datos

- **Verificación:** se pide firma, audiencia, emisor y tiempo a google-auth-library; el servicio vuelve a comprobar `aud`, `iss`, `exp` y `sub`, y exige `email_verified === true`. Los tests de claims usan mocks; los de certificados usan biblioteca y HTTP local reales. No se usó un token Google auténtico ni se hizo una validación contra Google en esta revisión.
- **`hd`:** salvo `gmail.com`, tanto el dominio del correo como `hd` deben pertenecer exactamente a la lista permitida. Permitir un `hd` distinto del dominio del correo es deliberado para dominios secundarios del Workspace. Gmail requiere estar permitido explícitamente; su prohibición en instalaciones de cliente es documental, no una validación del arranque.
- **Primer uso y carreras:** el UPDATE `WHERE google_sub IS NULL` impide sobrescribir un primer vínculo; el segundo login compara con el ganador, y UNIQUE impide asignar un sub a dos cédulas. Distintos subs simultáneos: solo debe entrar el ganador; mismo sub: ambos pueden entrar, con la salvedad de auditoría H4. Los tests de carreras simulan el resultado del repositorio; no ejecutan dos conexiones reales. Sigue siendo confianza en el primer uso, incluida la ventana posterior a desvincular: no se reserva de antemano el vínculo para una cuenta nueva concreta.
- **Limitador:** la ruta aplica verificar → limitar por sub probado/IP → autorizar. El techo amplio por IP actúa antes de verificar, como protección adicional. Rotar el correo del cuerpo o de un token falso ya no estrena contador; las pruebas HTTP ejecutadas lo verifican. La verificación criptográfica sigue ocurriendo antes del límite estricto por identidad. Un 400/503 no cuenta en ese límite, pero **sí** en el techo global por IP; las afirmaciones documentales de que no cuentan deben entenderse con esa distinción.
- **Endpoint de desvinculación:** exige `identidad.desvincular`, exclusivamente superadministrador; usa cédula parametrizada, motivo string de al menos diez caracteres tras trim, 404 si no existe y 409 si no tiene vínculo. Bloquea la fila con FOR UPDATE y confirma NULL + auditoría en una sola transacción. No permite escribir un sub arbitrario. No se encontró evasión RBAC; las pruebas de permisos y del servicio pasaron. No se añadió una exigencia de doble aprobación inexistente en el alcance. H1 limita su utilidad como respuesta a compromiso de identidad.
- **`google_sub` en respuestas:** no se encontró una ruta que lo exponga. El login emite un payload explícito; las filas completas del repositorio pasan por `cuentaPublica`, el listado selecciona el booleano, y el camino de usuarios que consulta directamente también filtra. Se ejecutó la barrida HTTP existente con base simulada y los casos de gestión de cuentas. No equivale a probar todas las respuestas posibles en producción ni soluciona la fuga en logs H5.
- **Otros datos en logs/auditoría:** modo consola imprime destinatario y asunto; en avisos de evaluación el asunto lleva nombre. Está limitado a desarrollo por la validación de SMTP de producción. Outbox registra destinatario/asunto en bitácora y persiste mensajes de error SMTP sin normalización; esos mensajes pueden contener destinatarios. El manejador global registra errores inesperados completos, incluidos posibles detalles PostgreSQL. No se confirmó exposición de una contraseña/token real por esos caminos; conviene aplicar la política de minimización también ahí. La bitácora es información personal con acceso de administrador, no un log anónimo.

## Sesiones: otros casos similares y límites

| Cambio | JWT vigente anterior | Evidencia de esta revisión |
|---|---|---|
| Desactivar | 401 tras releer estado, salvo carrera H2 o caché de otra réplica | Middleware ejecutado |
| Reactivar antes de `exp` | Vuelve a funcionar | Ejecutado; conocido |
| Desvincular Google | Continúa funcionando | Servicio y middleware ejecutados |
| Vincular otro sub a la misma cédula | El JWT anterior continúa funcionando | Estado de repositorio simulado y middleware real |
| Quitar rol y restaurarlo | Deja de funcionar y revive | Ejecutado |
| Degradar/promover rol | Usa el rol vigente, no mantiene el anterior | Suite de sesiones ejecutada y lectura |
| Cambiar correo | Conserva acceso por cédula y adopta el correo nuevo | Ejecutado |
| Retirar dominio permitido | Conserva sesión; solo se impiden logins nuevos | Inferencia del middleware; documentado |
| Suspender/eliminar cuenta en Google o invalidar su ID token | No invalida automáticamente el JWT local | Inferencia: no se consulta Google en cada petición |
| Borrar fila local y recrear la misma cédula antes de `exp` | Puede revivir al releer una cuenta activa con rol | Inferencia; no hay endpoint de borrado revisado ni se borró una cuenta real |
| Expirar JWT o cambiar secreto efectivo del proceso | Verificación rechazada | Lectura del middleware; tests de firma inválida ejecutados |

No se confunde invalidar caché con revocar una credencial. Las peticiones ya autorizadas antes de una baja tampoco se cancelan automáticamente.

## Validación realizada y límites

Comando ejecutado desde `backend/`, sin generar cobertura:

```powershell
node node_modules/jest/bin/jest.js --runInBand --coverage=false
```

**23 suites y 651 pruebas aprobadas; 0 fallidas.** Incluye outbox, transporte, Google/claims, certificados reales locales, rutas/limitadores, permisos, identidad, respuestas sin sub y sesiones.

Las reproducciones adicionales se ejecutaron con scripts por stdin (`@' ... '@ | node`), sin archivos nuevos de código. PostgreSQL disponible: **16.15**. Las comprobaciones SQL usaron tablas temporales de conexión, datos sintéticos y módulos de esta copia de trabajo. Las sustituciones en memoria y los límites de cada reproducción están identificados arriba. No se capturaron tokens ni datos personales reales.

No se ejecutó `npm run test:rbac`: levanta/reconstruye y destruye una pila; sus resultados históricos en otro informe no se contabilizan aquí. No se probó concurrencia de PostgreSQL con dos conexiones, un proceso terminado con SIGKILL, entrega externa SMTP, carga sostenida, ni el escenario prolongado de goteo H7. No se auditó el entorno de secretos ni se hizo un análisis CVE. No se ejecutó build de frontend por tratarse de una revisión sin cambios de implementación.

Prioridad de corrección: revocación por generación y caché coherente (H1/H2), autorización/contacto al despachar (H3), atomicidad de identidad (H4), minimización de errores y política TLS/plazo total (H5–H7).

---

## Anexo — Correcciones aplicadas antes del commit de OAuth

Fecha: 2026-10-21. Alcance: **H4 y H5**. El resto queda pendiente, cada uno como tarea propia.

### Estado

| ID | Severidad | Estado | Corrección | Prueba que lo cubre |
|---|---|---|---|---|
| H1 | Alto | **Confirmado y corregido** (2026-10-28, ver «Anexo 2») | Generación de sesión por cuenta en el JWT, incrementada por un trigger en la misma sentencia que el cambio | `sesion.test.js`, `revocacion.test.js` y e2e con PostgreSQL real (`revocacion.pg.mjs`) |
| H2 | Alto | **Confirmado y corregido** (2026-10-28, ver «Anexo 2») | Versión por cédula en la caché; la lectura vieja no repuebla y se relee; invalidación tras el COMMIT en todos los productores | `sesion.test.js` (promesa controlada) y `revocacion.test.js` |
| H3 | Alto | **Confirmado y corregido** (2026-10-28, ver «Anexo 3») | Cédula y contexto en la fila; el consumidor resuelve el correo vigente y revalida con `puede()`; estado `cancelado` con motivo; plantillas sin puntajes | `outbox.test.js` y e2e con PostgreSQL real (`outbox.pg.mjs`) |
| H4 | Medio | **Confirmado y corregido** | Vínculo y auditoría en una transacción, sobre la fila bloqueada y releída; solo se audita si esta operación creó el vínculo; sesión tras el COMMIT | e2e con PostgreSQL real (`vinculo.pg.mjs`) y `auth.google.test.js` |
| H5 | Medio | **Confirmado y corregido** | Logs con código normalizado e id de petición; `ultimo_error` del outbox con código SMTP normalizado | `auth.certificados.test.js` (criptografía real), `auth.google.test.js` y `outbox.test.js` |
| H6 | Medio | **Confirmado y corregido** (2026-10-28, ver «Anexo 3») | TLS impuesto por el código en producción (implícito o `requireTLS`, certificado verificado); el arranque falla con configuración incoherente | `correo.transporte.test.js` (SMTP y TLS locales reales) y `config.validar.test.js` |
| H7 | Medio | **Confirmado y corregido** (2026-10-28, ver «Anexo 3») | Plazo total que cierra el socket (`getSocket` propio); lote acotado; `statement_timeout` en el consumidor | `correo.transporte.test.js` (SMTP que gotea) y `outbox.pg.mjs` |

**Validación.**
- `npm test`: 23 suites y 677 pruebas aprobadas.
- `npm run test:rbac`, sobre la pila desechable: 326 de 326 comprobaciones; 270 de la matriz de 57 rutas y 56 de reglas, de las cuales 12 son de H4 contra PostgreSQL real.

### H4 — Vínculo y auditoría del primer login no eran atómicos

**Veredicto: confirmado.** Se reprodujo la causa leyendo el código: el `UPDATE` del vínculo (`colaboradores.repo.js`) y el `INSERT` de bitácora (`auth.service.js`) iban en operaciones independientes con autocommit. Con eso, el resultado de la revisión (`google_sub` fijado y 0 eventos tras el reintento) es el esperado.

**Corrección.**
- La decisión final del login vive en una única transacción, `auth.service.js:228` (`decidirAccesoGoogle`):
  1. `cuentaParaLogin(client, cédula)` bloquea la cuenta con `FOR UPDATE` y la **relee** (`colaboradores.repo.js:50-53`). Estado de autorización y vínculo se deciden sobre esa lectura, no sobre la inicial; la lectura sin bloqueo de `autorizarGoogle` solo localiza la cuenta.
  2. `vincularGoogleSub(client, …)` (`colaboradores.repo.js:63`) mantiene el `UPDATE … WHERE google_sub IS NULL` y devuelve **si esta operación creó el vínculo**. Solo entonces se inserta `vincular_google`, con el mismo `client` (`auth.service.js:237`).
  3. Si esta operación no creó el vínculo, se relee y se compara (`:245`), nunca se da por bueno.
  4. Un `sub` discrepante se audita y la transacción confirma ese evento antes de denegar. Si se lanzara dentro, el ROLLBACK borraría la auditoría.
  5. Si la `UNIQUE` sobre `google_sub` falla, la transacción se revierte entera y el evento `login_google_sub_en_otra_cuenta` se escribe aparte (`:260`).
- **Si falla la auditoría, el vínculo se revierte y no se emite sesión.** El error real sube; no se convierte en 403.
- **La sesión se emite después del COMMIT** (`:265`), con la fila releída.
- Dos logins simultáneos con el mismo `sub` se serializan en el `FOR UPDATE`: el segundo encuentra el vínculo hecho, no crea nada y no audita.

**Pruebas.**
- **PostgreSQL real** (`backend/tests/e2e/vinculo.pg.mjs`, ejecutado por `npm run test:rbac`). Usa las tablas reales de la base desechable, con sus triggers, la `UNIQUE` y la bitácora append-only, y el código real de `autorizarGoogle` conectado como `app_rw`. Se niega a ejecutar si la base no es `tipti_eval_e2e`.
  - **A.** Con un CHECK temporal que rechaza `vincular_google` (puesto con la conexión de superusuario y retirado en un `finally`): el login falla con `23514` y sin sesión, `google_sub` sigue NULL y hay 0 eventos. Sin el CHECK, el reintento emite sesión, fija el vínculo y deja **exactamente 1 evento**.
  - **B.** Tres logins simultáneos con el mismo `sub`, en conexiones distintas del pool: los tres entran y hay **un solo evento** de vinculación.
  - **C.** Dos logins simultáneos con `sub` distintos: entra uno y el otro recibe 403. La cuenta queda vinculada al ganador, con 1 evento de vinculación y 1 de discrepancia.
- **Unitarias** (`auth.google.test.js:332-372`), con una transacción simulada que aplica COMMIT y ROLLBACK:
  - la decisión usa la fila releída;
  - una auditoría fallida revierte el vínculo y no hay sesión;
  - el reintento deja un evento;
  - si esta operación no creó el vínculo, no lo audita;
  - un fallo en el COMMIT no emite sesión;
  - la auditoría usa el `client` de la transacción.

**Fuera de alcance.** La revisión infería la duplicación de eventos con dos logins simultáneos; el caso B ahora la descarta ejecutándolo. Ni la revisión ni esta corrección prueban la muerte del proceso a mitad de la transacción. Por la semántica transaccional, en ese caso PostgreSQL revierte el vínculo junto con el evento.

### H5 — Los logs de verificación filtraban datos personales

**Veredicto: confirmado.** `sanear()` solo quitaba cadenas con forma de JWT, y google-auth-library incluye el **payload decodificado** en varios mensajes (`Token used too late, …: {"email":…,"sub":…,"name":…}`, `oauth2client.js:724`, y otros cinco similares). La nueva prueba con criptografía real reproduce el escenario de la revisión.

**Corrección.**
- **Login.** Se elimina `sanear()`. El log de un rechazo registra solo `{evento, peticion, codigo}` (`auth.service.js:76-95`, `:172`, `:177`), donde `codigo` sale de una lista cerrada que clasifica el mensaje de la librería **sin copiarlo**: `token_caducado`, `token_futuro`, `caducidad_excesiva`, `tiempos_invalidos`, `firma_invalida`, `clave_desconocida`, `audiencia_invalida`, `emisor_invalido`, `token_mal_formado` u `otro`. Un fallo de red registra `codigo: "red"` y una causa cerrada: el código de sistema, como `ECONNREFUSED`, o `http_<status>`.
- **Id de petición.** Lo genera el controlador (`auth.controller.js:22`) y se devuelve también al cliente en `detalle.peticion`, para que soporte pueda correlacionar sin que el log guarde nada del token.
- **SMTP.** `notificaciones_outbox.ultimo_error`, y con él el campo `error` del evento `correo_fallido`, guarda `smtp:<CÓDIGO>[:<status>]`, por ejemplo `smtp:EENVELOPE:550` (`utils/errorSmtp.util.js:19`; `outbox.consumidor.js:38`). Nunca guarda el mensaje del servidor, que suele citar al destinatario; un código con forma inesperada se registra como `smtp:DESCONOCIDO`. Los logs de errores de base del consumidor registran solo el código SQLSTATE (`:50`, `:86`).

**Pruebas.**
- **Criptografía real** (`auth.certificados.test.js:125-208`). Se genera en memoria un par RSA de 2048 bits y la librería real verifica contra un servidor de certificados local que publica la clave pública.
  - Un token bien firmado pero **caducado** (`iat` = ahora−2000, `exp` = ahora−1000), con correo, `sub` y nombre sintéticos, da 401. El log es exactamente `{evento:"token_rechazado", peticion, codigo:"token_caducado"}` y ni el log ni la respuesta contienen el correo, el `sub` ni el nombre.
  - Lo mismo con firma de otra clave (`firma_invalida`), con audiencia ajena (`audiencia_invalida`) y con un `kid` desconocido (`clave_desconocida`).
  - **Control:** el mismo token, vigente y bien firmado, sí se acepta. Así se demuestra que la prueba no pasa por un rechazo trivial.
- **Clasificación** (`auth.google.test.js:212-252`): diez mensajes literales de la librería, incluidos los que llevan payload JSON, producen su código y nunca su contenido.
- **SMTP** (`outbox.test.js:373-405`):
  - errores con destinatario, usuario o host en el mensaje dejan solo el código;
  - un `code` con forma inesperada se registra como `DESCONOCIDO`;
  - el log de un fallo al registrar el éxito lleva el SQLSTATE, no el texto (que citaba la fila).

**Fuera de alcance.** El modo consola de `correo.service.js` sigue imprimiendo destinatario y asunto. Solo existe fuera de producción, porque la validación de arranque exige `SMTP_HOST`. El manejador global de errores (`middleware/error.js`) sigue registrando el error completo de un 500 inesperado. La bitácora conserva destinatario y asunto de cada correo como auditoría con acceso de administrador, tal como describe la revisión. Ninguno de estos tres casos formaba parte del encargo.

---

## Anexo 2 — Corrección de H1 y H2 (revocación de sesiones)

Fecha: 2026-10-28. Alcance: **H1 y H2**. Siguen pendientes H3, H6 y H7. **Sin commit.**

> **Revisión independiente posterior** (`docs/revisiones/2026-10-28-sesiones.md`): encontró que `app_rw` podía eludir la secuencia con una secuencia temporal y resucitar un JWT (S1, alto), además de dos hallazgos bajos (S2, caché negativa; S3, aviso que revelaba la causa). Los tres se corrigieron antes del commit; detalle en el anexo de ese informe. **H1 queda cerrado con esa corrección**, no antes. Las cifras de abajo son las de la primera entrega. Las finales son `npm test` 712/712 y `test:rbac` 380/380.

### H1 — Desvincular no invalidaba el JWT y restaurar el acceso resucitaba sesiones

**Veredicto: confirmado.** Se reprodujo la causa leyendo el código: `emitirSesion` firmaba `{correo, nombre, rol, cedula}` sin ninguna versión (`auth.service.js:103-112` de HEAD), y `requireAuth` solo comprobaba `activo_app` y `rol` (`middleware/auth.js:45`). Con eso, la secuencia de la revisión es la esperada.

**Corrección.**
- **Generación de sesión por cuenta.** `colaboradores.sesion_generacion INTEGER NOT NULL`, tomada de una secuencia global `seq_sesion_generacion` (`AS integer`). Viaja en el JWT como claim `gen`, y `requireAuth` exige un entero igual al vigente. Un token sin `gen` da 401.
- **El incremento lo hace la base**, con el trigger `trg_colaboradores_revocar_sesiones` (`BEFORE INSERT OR UPDATE`, `db/schema.sql`), en la misma sentencia que el cambio. Revoca:
  - la baja (`activo_app` TRUE→FALSE);
  - cualquier cambio de rol, también ascender o quitarlo;
  - el cambio de correo;
  - el cambio de `google_sub` cuando ya tenía valor (desvincular).

  Reactivar y el primer vínculo NULL→sub no incrementan. Cualquier otro UPDATE conserva el valor: ningún código puede bajarlo ni fijarlo. Así quedan cubiertos los nueve caminos de escritura (gestión de usuarios y de administradores, sincronización con sus tres ramas, desvinculación, altas) y también un `UPDATE` en psql.
- **No se usó `DEFAULT 0`**, como proponía el primer diseño: borrar y recrear la misma cédula habría vuelto a 0 y revivido el token (fila «borrar y recrear» de la tabla de sesiones). Con la secuencia, una generación nunca se reutiliza.
- **El token nace con la generación de la fila con la que se decidió el acceso**: la releída bajo `FOR UPDATE` en el login con Google, y la leída en el login de desarrollo.

**Tabla «Sesiones: otros casos», después de la corrección.**

| Cambio | JWT vigente anterior |
|---|---|
| Desactivar | 401, y no revive |
| Reactivar antes de `exp` | Sigue en 401 |
| Desvincular Google | 401 |
| Vincular otro sub a la misma cédula | Sigue en 401 |
| Quitar el rol y restaurarlo | 401 en los dos pasos |
| Degradar o promover el rol | 401 (ascender también revoca) |
| Cambiar el correo | 401 |
| Retirar un dominio permitido | **Sin cambios:** conserva la sesión (decisión documentada) |
| Suspender la cuenta en Google | **Sin cambios:** no se consulta Google en cada petición |
| Borrar la fila y recrear la misma cédula | 401: la generación nueva es otra |
| Cambio hecho en psql | 401 en cuanto caduca la entrada de caché (≤ 15 s); no revive |

### H2 — Invalidar la caché no cancelaba las lecturas en curso

**Veredicto: confirmado.**
- `estadoActual()` hacía `cache.set` tras el `await` sin comprobar si hubo una invalidación (`sesion.service.js:59-60` de HEAD).
- La sincronización invalidaba dentro de su `db.tx`, antes del COMMIT (`sincronizacion.service.js:106`, `:130`, `:170` de HEAD).
- Los otros tres productores ya invalidaban después del COMMIT.

**Corrección.**
- `sesion.service.js` lleva una **versión por cédula** (más una época para `invalidarTodo`). Si cambió mientras se leía, el resultado no se cachea y se relee una vez. Esa relectura empezó después de un `invalidar()`, que ocurre tras el COMMIT, así que ya ve el cambio. Si vuelve a cambiar durante la relectura, se usa su resultado sin cachearlo.
- La caché guarda la generación:
  - un token de generación más vieja se rechaza aunque la entrada esté cacheada;
  - uno más nueva fuerza una relectura (la caché va atrasada, por ejemplo tras un cambio en psql).
- La sincronización acumula las cédulas tocadas y las invalida en un `finally`, cuando la transacción ya terminó.

### Pruebas

- **Unitarias** (`npm test`: 706/706 en 24 suites):
  - `sesion.test.js` reproduce la secuencia de esta revisión con un mismo JWT: `200, 401, 401, 401, 401, 401, 401, 401`, con un control de login nuevo en cada estado válido.
  - También reproduce la carrera de H2 con una promesa controlada. El resultado de la revisión era `{"dbActivo":false,"cacheActivo":true,"acceso":200}`; ahora la petición en curso y la siguiente reciben 401.
  - `revocacion.test.js` comprueba el orden COMMIT → invalidar en los cuatro productores.
  - Con el `sesion.service.js` anterior fallan 5 de las 34 de sesión; con el `sincronizacion.service.js` anterior, las 2 de orden de la sincronización.
- **PostgreSQL real y backend real** (`tests/e2e/revocacion.pg.mjs`, dentro de `npm run test:rbac`: 367/367):
  - La secuencia por HTTP: `activa:200 desactivada:401 reactivada:401 desvinculada:401 otro sub:401 rol quitado:401 rol restaurado:401 rol cambiado:401 correo cambiado:401`.
  - Atomicidad: otra conexión no ve ni el cambio ni el incremento antes del COMMIT, y un ROLLBACK deshace los dos. El servicio de desvinculación, con un fallo inyectado en su bitácora, ni desvincula ni incrementa. `app_rw` no puede tocar la generación. Recrear la cédula da una generación nueva.

### Fuera de alcance

- Varias réplicas del backend: la caché sigue en la memoria del proceso.
- Revocar al retirar un dominio.
- Un endpoint de «cerrar todas mis sesiones»: requería un permiso nuevo. Desactivar y reactivar la cuenta ya revoca al instante.

---

## Anexo 3 — Corrección de H3, H6 y H7 (outbox)

Fecha: 2026-10-28. Alcance: **H3, H6 y H7**, más el manejador global de errores mencionado en «OAuth, desvinculación y exposición de datos». Con esto quedan corregidos los siete hallazgos de esta revisión. **Sin commit**, pendiente de revisión independiente.

**Validación.**
- `npm test`: 25 suites y 776 pruebas aprobadas.
- `npm run test:rbac`, sobre la pila desechable: 400 de 400 comprobaciones (270 de matriz y 130 de reglas).
- `npm run build` del frontend: correcto.

### H3 — El outbox conservaba destinatarios que podían dejar de estar autorizados

**Veredicto: confirmado.**
- La fila solo guardaba `para`: `schema.sql` y `outbox.repo.js::encolar`.
- El consumidor enviaba a `fila.para` sin consultar nada más (`outbox.consumidor.js:33` de HEAD).
- El aviso de evaluación lista llevaba el **puntaje final** y el correo del autor en el cuerpo (`evaluaciones.service.js:99-100` de HEAD).
- La bitácora de cada correo guardaba el destinatario y el asunto, que lleva el nombre del evaluado.

**Corrección.**
- **Destinatario por cédula y contexto del aviso.** Columnas `cedula_destinatario` (FK, `ON DELETE RESTRICT`) y `contexto` (`evaluacion_id` o `periodo_id`). Un CHECK impide que una fila que todavía puede enviarse carezca de cualquiera de las dos. `encolar` exige la cédula.
- **Revalidación al despachar**, entre el reclamo y el envío:
  - se lee la cuenta **tal como está ahora** y se decide con `motivoCancelacion()` (`utils/notificaciones.util.js`): existe, `activo_app`, `puede({ rol }, PERMISO_POR_TIPO[tipo])`, y el aviso sigue aplicando;
  - `PERMISO_POR_TIPO` es el mismo mapa con el que los productores eligen destinatarios (`rolesCon`): `evaluacion_lista` → `evaluaciones.reabrir`; `lanzamiento` y `recordatorio` → `evaluaciones.editar`;
  - «sigue aplicando» significa: la evaluación sigue `lista`; el evaluador aún tiene asignaciones (lanzamiento) o pendientes (recordatorio) en ese período, y el período sigue activo.
- **Estado `cancelado`** con `motivo_cancelacion` de una lista cerrada, impuesta por CHECK: `cuenta_inexistente`, `cuenta_inactiva`, `sin_permiso`, `sin_pendientes`, `sin_asignaciones`, `ya_no_lista`, `plantilla_retirada`, `sin_destinatario`. La cancelación usa el token de reclamo y deja el evento `correo_cancelado`. Nunca se envía.
- **Correo vigente:** se envía al correo actual de la cuenta, y `para` queda con la dirección a la que de verdad salió.
- **Contenido minimizado:**

  | Tipo | Antes | Ahora |
  |---|---|---|
  | `evaluacion_lista` | Puntaje final y correo del autor | Nombre del evaluado y enlace a `APP_URL_PUBLICA` |
  | `lanzamiento` | Mensaje y nº de asignadas | Igual, más el enlace |
  | `recordatorio` | Mensaje | Igual, más el enlace |

- **Bitácora del correo** (`correo_enviado`, `correo_simulado`, `correo_fallido`, `correo_cancelado`): cédula, tipo, clave e intentos. Ya no lleva el correo ni el asunto.
- **Migración** `db/migraciones/2026-10-28-outbox-destinatario.sql`, idempotente y con el backend detenido:
  - rellena la cédula y el contexto de las filas existentes a partir de su clave de idempotencia (corregido por O3 de `2026-10-28-outbox.md`: la primera versión deducía la cédula del correo actual);
  - **cancela** las pendientes de `evaluacion_lista` (`plantilla_retirada`, porque llevan el puntaje) y las que no tienen cuenta identificable (`sin_destinatario`), cada una con su evento.
  - En desarrollo: 150 filas, todas enviadas; las 150 recibieron cédula y contexto y no se canceló ninguna. La segunda aplicación no cambió nada.

**Límite asumido**, que señalaba la revisión: la autorización corresponde al instante de la revalidación. Un cambio de la cuenta confirmado después de leerla (durante la consulta de vigencia, su COMMIT o la conversación SMTP, hasta el plazo total del envío) no detiene ese envío. No se retiene un bloqueo de la base durante una conversación SMTP (ver `2026-10-28-outbox.md`, que lo reprodujo).

### H6 — SMTP permitía autenticar y transmitir sin TLS

**Veredicto: confirmado.** `correo.service.js` no fijaba `secure`, `requireTLS` ni `tls`. nodemailer solo usa STARTTLS si el servidor lo anuncia (`smtp-connection/index.js:1506` de nodemailer 9.0.3).

**Corrección.**
- `opcionesTransporte()` **impone en producción**: `secure` si `SMTP_SECURE=true` (465) y, si no, `requireTLS` (587). Siempre con `tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2', servername: host }`.
- Lo impone el código, no solo la validación. Mailpit sin TLS solo fuera de producción.
- **El arranque falla en producción** con:
  - `SMTP_SECURE` ausente o con valor no admitido;
  - 465 con `false` o 587 con `true`;
  - `NODE_TLS_REJECT_UNAUTHORIZED=0`;
  - `SMTP_USER` sin `SMTP_PASS` (o al revés);
  - `SMTP_FROM` ausente;
  - `APP_URL_PUBLICA` ausente o sin `https://`.
- Zoho Mail, con sus dos configuraciones, documentado en `docs/despliegue.md`.

**Pruebas** con servidores locales reales:
- **Reproducción de esta revisión:** el servidor anuncia AUTH sin STARTTLS. En producción el envío falla y el servidor **no recibe** ni AUTH ni MAIL. Control: en desarrollo, el mismo servidor sí recibe AUTH.
- **TLS implícito** con un certificado autofirmado: rechazado sin llegar a hablar SMTP. Control: con su CA, el mismo servidor acepta el correo.

### H7 — Los timeouts SMTP no acotaban la duración total

**Veredicto: confirmado**, y ahora reproducido. Con un servidor que gotea `250-…` cada 200 ms sin la línea final, `socketTimeout` (de inactividad) no salta nunca.

**Qué permite nodemailer 9.0.3.**
- `sendMail` no acepta `AbortSignal`, y `SMTPTransport.send` no expone su `SMTPConnection`.
- Sí ofrece el gancho público `getSocket`: si devuelve `{ connection }`, la conexión usa ese socket, con TLS implícito o STARTTLS montados encima (`smtp-connection/index.js:275-293` y `:1041-1110`).

**Corrección.**
- **Transporte por envío con socket propio:** `net.connect`, que incluye la resolución DNS. Al vencer `SMTP_PLAZO_TOTAL_SEGUNDOS` (60 s), el socket se **destruye**; nodemailer emite su error y `enviar()` rechaza con `smtp:EPLAZO_TOTAL`.
- No es un `Promise.race`: cuando `enviar()` rechaza, la conexión ya está cerrada. Un margen de 2 s cubre que nodemailer no respondiera tras el cierre.
- El arranque exige (en cualquier entorno) que el plazo de reclamo sea al menos el doble del plazo total. Se elimina `PEOR_CASO_SMTP_MS`.
- El lote deja de reclamar filas nuevas pasado 4 × el plazo total.
- **Residual de la base:** en la primera versión, cada transacción del consumidor fijaba `set_config('statement_timeout', …, true)`. La revisión `2026-10-28-outbox.md` (O1) mostró que eso no acotaba la espera de conexión ni una respuesta que no llega. Ahora el consumidor tiene un pool propio con plazo absoluto por operación (`config/dbOutbox.js`). Un error de base al revalidar no tumba el lote: la fila espera a su plazo de reclamo.

**Pruebas.**
- **Contra servidores reales**, con un plazo de 1,2 s. Todas terminan con `EPLAZO_TOTAL` en unos 1,2–1,3 s, y el servidor observa el cierre:
  - goteo en texto plano;
  - goteo sobre TLS implícito;
  - DNS que no responde (un `lookup` que nunca contesta);
  - servidor que acepta TCP y no saluda;
  - IP no enrutable (el SYN quedó sin respuesta y lo cortó el plazo).
- **Mutación:** sin la destrucción del socket fallan 6 tests: los 5 de corte (3,2–3,5 s y sin cierre en el servidor) y el del consumidor (8 s).
- **Consumidor con el transporte real:** la fila que gotea vuelve a `pendiente` con `smtp:EPLAZO_TOTAL` y la siguiente de la cola se envía.
- **`statement_timeout` contra PostgreSQL real:** con la fila bloqueada por otra transacción, `registrarError` aborta con 57014 a los ~300 ms (plazo de prueba de 0,3 s). Liberado el bloqueo, funciona. La conexión del pool sigue con `statement_timeout = 0`.

### Manejador global de errores

- **Antes:** `console.error('[error]', err)` registraba el error completo de un 500, incluido el detalle de PostgreSQL, que cita valores de la fila.
- **Ahora:**
  - `middleware/peticion.js` asigna un id por petición, siempre generado por el servidor, y lo devuelve en `X-Request-Id`;
  - un 500 registra `{ evento, peticion, metodo, ruta (patrón), codigo }`, donde el código es el SQLSTATE, el código de sistema o el nombre de la clase de error;
  - el stack, solo fuera de producción;
  - la respuesta lleva `detalle.peticion`.
- Prueba: `errores.test.js`.

### PostgreSQL real (`tests/e2e/outbox.pg.mjs`)

- **Restricciones:** una fila pendiente sin cédula o sin contexto, un `cancelado` sin motivo y un motivo fuera de la lista dan 23514.
- **Revalidación con cuentas reales que cambian después de encolar:**
  - correo cambiado → sale al nuevo;
  - cuenta de lectura → `sin_permiso`;
  - cuenta dada de baja → `cuenta_inactiva`;
  - período cerrado → `sin_pendientes`;
  - evaluación reabierta → `ya_no_lista`;
  - evaluación lista → sale.
  - Cuatro eventos `correo_cancelado`, y ningún evento de correo con el correo ni el asunto.
- Aplicar las 3 migraciones sobre la base creada con `schema.sql` no cambia nada.

### Fuera de alcance

- La garantía sigue siendo **al menos una vez**: un envío aceptado por el SMTP cuyo registro falla se repite tras el reclamo, con el mismo Message-ID.
- `enviado` significa aceptado por el servidor, no entregado.
