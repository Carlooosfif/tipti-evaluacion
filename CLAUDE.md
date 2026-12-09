# Sistema de Evaluación de Desempeño

Producto web configurable para la gestión de ciclos de evaluación de desempeño.
Nació como solución a medida para Tipti S.A. (e-grocery ecuatoriano, ~292
colaboradores) y fue generalizado a producto multiempresa: Tipti es el primer
cliente configurado, no el límite del sistema.

Es además el proyecto Capstone de Ingeniería de Software (UDLA), por lo que las
decisiones de diseño deben ser explicables y defendibles ante un tribunal.

---

## Stack

| Capa | Tecnología |
|---|---|
| Frontend | React (Vite), SPA |
| Backend | Node.js / Express |
| Microservicio analítico | Python / FastAPI + scikit-learn |
| Base de datos | PostgreSQL |
| Infraestructura | Docker Compose |
| CI/CD | GitHub Actions (`.github/`) |
| Autenticación | Google Identity Services (ID token verificado con google-auth-library) + JWT propio |
| Exportación | exceljs (Excel), generación de PDF firmable |

## Estructura

```
backend/src/{controllers,services,repositories,routes}
frontend/src/{pages,components}
analytics/            microservicio Python
db/schema.sql         esquema
db/seed/seed.py       datos iniciales
docker-compose.yml
```

## Comandos

```powershell
# Levantar (sin cambios de esquema)
docker compose --profile dev up -d

# Reconstruir tras cambiar código de un servicio
docker compose build backend frontend && docker compose --profile dev up -d

# Reconstruir tras cambiar schema.sql o seed.py  (BORRA la base)
docker compose --profile dev down -v && docker compose --profile dev up --build

# Verificación obligatoria antes de cerrar cualquier tarea
npm test          # backend  (1818/1818 al momento de escribir esto)
npm run build     # frontend

# Si cambias permisos o rutas
npm run docs:rbac # backend: regenera docs/matriz-rbac.md (un test lo exige)
npm run seed:demo # backend: regenera db/seed/demo.json y demo-colaboradores.csv
                  # (un test exige que coincidan con lo que genera el script)
npm run test:rbac # backend: e2e de RBAC sobre una pila Docker DESECHABLE
                  # (docker-compose.e2e.yml). Se niega a correr contra la base
                  # de desarrollo y la destruye al terminar. También corre en CI.
```

**Regla:** si tocas `db/schema.sql` o `db/seed/seed.py`, avísalo explícitamente
en el resumen final, porque obliga a reconstruir con `-v`.

**Migraciones (`db/migraciones/`):** para llevar una base EXISTENTE al esquema
nuevo sin `-v`. `AAAA-MM-DD-descripcion.sql`, idempotentes, aplicadas a mano
(ver su README). `schema.sql` sigue siendo el estado completo para bases
nuevas: todo cambio va primero ahí y, si hay bases que conservar, también como
migración.

---

## Decisiones de arquitectura (bloqueadas — no revertir sin discutirlo)

**Motor de cálculo dirigido por metadatos.** La estructura de los formatos, las
ponderaciones y las escalas viven en tablas de configuración, nunca en código.
Agregar un formato nuevo es configuración, no un despliegue. Esto es un
requerimiento no funcional del documento (RNF-04, mantenibilidad).

**Patrón snapshot, aplicado de forma consistente.** Las evaluaciones
snapshotean sus ponderaciones; los períodos snapshotean su frecuencia
(`periodos_por_anio`); las exportaciones PDF/Excel snapshotean la marca de la
empresa. Un cambio de configuración nunca debe alterar retroactivamente un
resultado histórico.

El patrón alcanza también a la **nomenclatura**: un período se etiqueta con la
frecuencia que él snapshoteó, leída de `config_periodo` vía `periodo_id`, nunca
con la vigente en `config_empresa`. La regla vive en
`periodo.util.js::etiquetaDesdeSnapshot()`. Regla práctica al escribir código
nuevo: **describir el pasado se hace con el snapshot; decidir sobre el presente
o crear algo nuevo, con la configuración vigente.**

**Auditoría append-only forzada por la base de datos.** Tabla de bitácora con
triggers que impiden UPDATE y DELETE. La integridad no depende de que el código
se porte bien.

**Separación de privilegios en PostgreSQL:** `app_rw` para el backend,
`analytics_ro` para el microservicio analítico: solo lectura del dominio
(evaluaciones, colaboradores, configuración) y escritura únicamente de sus
propias salidas (clasificaciones, versiones de modelo, análisis y
recomendaciones IA), por columnas y nunca de lo que decide una persona.

**Estados inválidos estructuralmente imposibles.** Es la filosofía transversal
del proyecto, y se expresa en varios lugares:
- `colaboradores.rol` es NULLABLE: NULL significa "es solo data, no es usuario
  del sistema". Distingue registros de colaborador de usuarios reales.
- `evaluaciones.correo_evaluador_actual` es NOT NULL: no puede existir una
  evaluación instanciada sin evaluador.
- FK con `ON DELETE RESTRICT` para las asignaciones: no se puede apuntar a algo
  inexistente ni borrar algo en uso.

**El token aporta identidad; la base aporta permisos.** `requireAuth` lee el rol
y `activo_app` de la base en cada petición (caché de 15 s, invalidada al
instante desde gestión de usuarios y sincronización) y sobrescriben lo que
venga en el JWT. Antes el rol se leía del token: desactivar una cuenta la
dejaba operando y escribiendo hasta 8 horas. `sesion.service.js` documenta la
ventana real y de qué NO protege (cambios hechos directamente en psql).

**Revocar una sesión es para siempre (H1/H2, revisión 2026-10-21).** El JWT
lleva la generación de sesión de la cuenta (`gen`) y `requireAuth` exige que
sea la vigente (`colaboradores.sesion_generacion`). La incrementa **la base**,
con el trigger `trg_colaboradores_revocar_sesiones`, al desactivar, cambiar el
rol (también ascender), cambiar el correo o desvincular Google. Sale de una
secuencia global y ningún código la escribe (un test lo vigila), así que
reactivar o devolver el rol no revive nada, y recrear una cédula tampoco. La
caché descarta una lectura que estaba en curso al invalidar, y todo productor
invalida **después** del COMMIT. Regla práctica: un camino nuevo que cambie
esos campos, o que cree una cuenta, no tiene que hacer nada para revocar; solo
`sesion.invalidar(cedula)` tras su COMMIT.

**Las funciones y triggers de la base nombran todo con esquema** (S1, revisión
2026-10-28): `pg_catalog.nextval('public.seq'::regclass)`, nunca
`nextval('seq')`, y `SET search_path = pg_catalog, public, pg_temp` en la
función, con `pg_temp` explícito y al final. Un nombre sin calificar se
resolvía por el `search_path` de quien ejecuta, y `app_rw` interponía su
propia secuencia en `pg_temp` para resucitar un JWT revocado. Además, los roles
de la aplicación no tienen `TEMPORARY` sobre la base.

**El arranque falla antes que arrancar inseguro.** En producción, el proceso no
levanta si `AUTH_MODE` no es `google` o `correo`, si falta un secreto, si
mide menos de 32 caracteres o si conserva un valor de `.env.example` — con un
mensaje que dice qué variable y por qué. Con `correo` exige además un SMTP
real (no de captura), autenticado y con TLS. **El login simulado solo existe
con `NODE_ENV=test`** (Jest y la pila de la e2e): ni en desarrollo ni en
producción se monta su ruta. Ver `config/validar.js`.

**Un método de acceso por instalación (2026-10-29).** `AUTH_MODE` = `google`
(botón de Google) o `correo` (código de 6 dígitos por correo), igual en
desarrollo que en producción; solo se montan las rutas del elegido (en test,
las tres). La interfaz lo lee de `GET /config-empresa` (`metodo_acceso`), no
de un build arg. El login por correo vive en `services/loginCorreo.service.js`
y `utils/codigoAcceso.util.js`:
- **Sin enumeración:** `solicitar` responde 202 con el mismo texto ANTES de
  mirar la base; el trabajo va en segundo plano. Solo genera y envía a cuentas
  activas, con rol y correo permitido (`dominios_correo`, correos exactos
  incluidos). `verificar` da el MISMO 401 por cualquier fallo; el motivo solo
  en la bitácora (`login_correo_fallido`), nunca el código.
- **El código:** en `codigos_acceso` solo su HMAC-SHA256 (cédula + correo +
  código) con clave derivada de `JWT_SECRET` por HKDF; 10 minutos, 5
  intentos, un solo uso, uno vigente por cuenta (índice único parcial),
  comparación con `timingSafeEqual`. `analytics_ro` no lee la tabla.
- **Envío directo, sin outbox:** la outbox guarda el cuerpo en la base (el
  código quedaría en claro) y tarda hasta 10 s; `correo.service` sigue
  imponiendo TLS, plazo y `SMTP_DESTINATARIOS_PERMITIDOS`.
- **Límites** (memoria, por proceso): solicitar 5/h por correo enviado (exista
  o no) y 20/15 min por IP; verificar 10/15 min por correo y 30 por IP.
- **Sesión:** `auth.service::emitirSesion`, como los otros logins.
- **Tiempos (LC-01, LC-02, LC2-01):** `verificar` ejecuta SIEMPRE las mismas
  7 sentencias (también sin cuenta o sin código) y tarda al menos 300 ms. Se
  serializa con un bloqueo CONSULTIVO cuya clave es el correo enviado, nunca
  con `FOR UPDATE` sobre la fila de la cuenta (solo esperaba si existía, y
  también tras una carga CSV). El vencimiento se decide con `clock_timestamp()`
  tras los bloqueos y se vuelve a exigir al consumir; `lock_timeout` de 5 s.
  Al tocar este servicio, el test «mismas sentencias en todos los caminos» de
  `tests/loginCorreo.test.js` tiene que seguir pasando. El compose de desarrollo declara
`NODE_ENV: development` explícitamente, porque la imagen trae `production`
cableado en su Dockerfile (seguro por defecto).

**Separación de funciones y mínimo privilegio entre superadmin y admin.**
Ningún rol hereda de otro:
- **Superadmin = Sistemas:** configura la *instalación* — marca, dominios de
  Google con acceso, cuentas de administrador y diagnóstico técnico. No ve
  evaluaciones, colaboradores, períodos, formatos, reportes, analítica ni la
  auditoría.
- **Admin = RRHH:** *opera* el proceso de evaluación, incluida la gestión de
  evaluadores y la auditoría. No toca marca, dominios ni cuentas de admin.
- **Nadie crea un superadmin ni asigna ese rol por la API:** solo existe por
  seed. Nadie puede desactivar su propia cuenta.

Por qué se abandonó el "superadmin ⊇ admin" de antes: quien configura la
instalación (Sistemas) no tiene por qué ver el desempeño de 292 personas, y
quien lo ve (RRHH) no debe poder cambiar quién entra al sistema. Además, la
herencia no vivía en ningún sitio concreto: era la cadena `'superadministrador'`
copiada a mano en cinco grupos de rutas, dos servicios, un repositorio y el
menú, y por eso se colaba en sitios inesperados (el superadmin podía figurar
como evaluador de alguien).

**Mecanismo: permisos explícitos, no grupos de roles.** La fuente de verdad es
`backend/src/config/permisos.js` (permiso → roles, tabla congelada). Las rutas
declaran `permitir('permiso')` o `publica('motivo')`; los servicios preguntan
`puede(user, 'capacidad')`, nunca por nombres de rol. Denegado por defecto: un
permiso inexistente tumba el arranque, y un test falla si alguna ruta no declara
nada. `docs/matriz-rbac.md` se **genera** (`npm run docs:rbac`) desde
`permisos.js` y el enrutador; un test falla si el documento no coincide. No
editarlo a mano. La gestión de cuentas es un solo núcleo con dos **políticas**
(`usuarios.service.js::POLITICAS`): el rol actual y el destino de una cuenta
deben estar en la política de quien actúa.

**El sistema evalúa solo trimestralmente (2026-11-09).** Alineado con el
anteproyecto (evaluaciones trimestrales). `PUT /config-empresa/frecuencia`
responde 400 a cualquier frecuencia distinta de `'trimestral'`
(`empresa.service.js::FRECUENCIA_UNICA`) y la interfaz no la ofrece. **Solo se
impide CONFIGURAR otra:** el soporte interno se conserva a propósito
(`periodos_por_anio` snapshoteado, `FRECUENCIAS`, `etiquetaDesdeSnapshot`, la
analítica adaptativa y su test de no-regresión), y un período creado con otra
frecuencia se sigue describiendo con la suya. No borrarlo «porque ya no se usa».

**Una instalación por empresa**, no multi-tenancy. Decisión consciente por
simplicidad y por alcance de Capstone.

**DRY en la reasignación de evaluador.** La propagación vive en una única
función, `evaluacionesRepo.propagarReasignacion()`, usada por la
sincronización automática (RF-03), la carga CSV y la asignación manual del
admin (las dos primeras, a través de `aplicarEvaluador`).
Actualiza solo las evaluaciones del período activo e inserta en
`historial_reasignacion`. No duplicar esta lógica en ningún camino nuevo.

Para que ningún camino pueda *omitirla*, el núcleo de la operación vive en
`asignaciones.service::aplicarEvaluador(client, …)` (y `aplicarFormato`), que
recibe el `client` de la transacción del llamador. La gestión de usuarios lo
invoca en vez de escribir `correo_evaluador` por su cuenta, que es lo que hacía
antes: el mismo cambio propagaba o no según la pantalla desde la que se hiciera.

**Identidad vs contacto: el evaluador se identifica por CÉDULA.**
`evaluaciones` y `historial_reasignacion` guardan `cedula_evaluador_*`, y todo
el filtrado y la autorización van por ahí. El nombre y el correo son snapshot
de contacto y **no se reescriben nunca** por un cambio de correo: solo cambian
cuando cambia la persona. Antes la identidad era el correo, así que cambiarlo
desde la gestión de usuarios le quitaba a esa persona el acceso a todas sus
asignaciones. Consecuencia práctica: para *decir a quién se asignó* se usa el
snapshot (PDF, consolidado, bitácora); para *escribirle* (recordatorios) se
resuelve su correo vigente en `colaboradores`.

**Quién puede evaluar se deriva del RBAC, no de una lista aparte.**
`asignaciones.service::ROLES_QUE_PUEDEN_EVALUAR` = `rolesCon('evaluaciones.editar')`,
los mismos roles que pueden editar una evaluación (hoy evaluador y admin). Había
una segunda lista en la gestión de usuarios que exigía rol `evaluador` estricto
y contradecía al enrutador, y la anterior a esta incluía al superadmin.

---

## Reglas de dominio

- La **cédula** es el identificador único del colaborador.
- Un colaborador es **evaluable** solo si tiene formato válido (asignado y
  activo) **Y** evaluador asignado **Y válido**: su correo es el de una cuenta
  activa con permiso de evaluar que no es la propia persona. La regla vive en
  una sola función pura, `utils/evaluabilidad.util.js::motivoNoEvaluable()`;
  su traducción SQL es `colaboradores.repo.js::condicionEvaluadorValido`, que
  usan el INSERT y el aviso de `periodos.service.js::activar()` y la pantalla
  de Asignaciones. Quien no cumpla queda excluido de la generación de período
  con aviso explícito, separado por motivo (sin formato / formato desactivado
  / sin evaluador / evaluador no válido) — nunca con un fallo silencioso.
  **Excepción explícita (2026-10-30): `colaboradores.no_sujeto_evaluacion`.**
  Una persona marcada (p. ej. la cima de la organización) no recibe
  evaluaciones nuevas aunque tenga formato y evaluador válidos, y no cuenta
  como pendiente: es una exclusión deliberada, no una carencia por corregir.
  Tiene **precedencia** sobre las carencias (primer motivo de
  `MOTIVOS_NO_EVALUABLE`, «No sujeto a evaluación») y puede seguir evaluando a
  otros. Ver el párrafo de cuentas de sistema para quién la cambia y cómo.
- **Un cambio de correo de una cuenta arrastra a sus evaluados** (2026-10-29):
  `asignaciones.service::seguirCambioDeCorreo`, en la misma transacción y
  después de escribir el correo, por `aplicarEvaluador`. Lo llaman la gestión
  de usuarios y de administradores y la réplica (CSV y sincronización, con la
  lista en el plan y en la huella). Si la cuenta ya no puede evaluar, el
  puntero la sigue igual (nadie hereda el correo viejo) y activar() informa a
  esos evaluados como «evaluador no válido». Un camino nuevo que cambie el
  correo de una cuenta debe llamarlo.
- **Nadie ocupa un correo con evaluados huérfanos** (CE-03, 2026-10-29):
  crear una cuenta, o cambiarle el correo, hacia un correo al que apuntan
  evaluados sin dueño se rechaza (400 en Usuarios y Administradores, fila
  rechazada en CSV y sincronización) con la lista y la indicación de
  reasignarlos antes desde Asignaciones. Si no, los heredaría sin que nadie lo
  decidiera. En la réplica solo exime asignarle al huérfano OTRO evaluador en
  su fila; repetir el mismo correo no cuenta (la fuente lo repite siempre).
  Todo camino que ocupa o cambia un correo de cuenta lo hace bajo el MISMO
  bloqueo (`replica.bloquearColaboradores`): el alta manual también, en una
  transacción (HC-01; antes, en autocommit, una carrera podía crear y heredar
  un huérfano). El generador de datos de muestra comprueba sus correos antes
  de escribir nada (409).
  Texto único: `evaluabilidad.util.js::mensajeEvaluadosHuerfanos`; consulta:
  `asignaciones.service::evaluadosHuerfanosDe`.
- **Deuda planificada: la asignación futura debería guardar la CÉDULA del
  evaluador, no su correo.** `colaboradores.correo_evaluador` es un puntero por
  CONTACTO: todo lo anterior (seguir el cambio de correo, «evaluador no
  válido», rechazar la ocupación de correos huérfanos) son defensas alrededor
  de esa decisión. Con `cedula_evaluador` (FK a `colaboradores`) la identidad
  no dependería del contacto, como ya ocurre en `evaluaciones` e
  `historial_reasignacion`, y las tres defensas sobrarían. No se hizo ya
  porque cambia el esquema y a todos los consumidores de `correo_evaluador`
  (activación, Asignaciones, CSV, sincronización, la fuente corporativa, que
  identifica al evaluador por correo, y el frontend).
- Las **cuentas de sistema** (administrador, superadministrador) no son sujetos
  de evaluación: no llevan formato y no cuentan en esos avisos. El criterio
  está centralizado en `colaboradores.repo.js::SUJETO_EVALUACION`, que además
  excluye a quien tiene `no_sujeto_evaluacion` (el INSERT y el aviso de
  `activar()` lo usan; Asignaciones lista a las personas marcadas, con su
  estado, a través de `COLABORADOR_ASIGNABLE`). La marca la cambia **solo el
  administrador** (permiso `asignaciones.excluir`, sin superadmin), únicamente
  por `PATCH /asignaciones/:cedula/no-sujeto-evaluacion`: booleano estricto,
  **motivo** de 10 a 1000 caracteres y **bitácora**
  (`cambiar_no_sujeto_evaluacion`, antes/después y motivo) en la misma
  transacción; un envío sin cambio no audita. **409 si la persona tiene
  evaluación en el período activo** (no se borra ni se oculta nada; los
  históricos se conservan). Desmarcar no genera evaluaciones por sí solo.
  Usuarios, CSV, sincronización y asignaciones convencionales no pueden
  escribirla (400 o fila rechazada) y la conservan al cambiar otros campos.
  Marcado y activación se serializan con `colaboradores.repo.js::
  bloquearSujetos` (consultivo, primer bloqueo de la transacción). Las cuentas
  de sistema no se marcan: ya están fuera.
- **Un campo vacío en la fuente corporativa no borra el valor local.** Ausencia
  de información no es una orden de borrado: la sincronización (RF-03) conserva
  lo que ya había. Un valor presente sí manda, la fuente es la verdad hacia
  adelante. Vacío = `null`, campo ausente o cadena en blanco; `false` y `0` son
  valores presentes (`activo_app: false` **es** una baja y debe procesarse). La
  regla vive en `utils/sincronizacion.util.js` y cubre los 11 campos
  sincronizados. Contrapartida asumida: la fuente ya no puede vaciar un campo —
  formato y evaluador se quitan desde Asignaciones, con bitácora.
- No puede existir más de una evaluación por colaborador en el mismo período.
- Una evaluación marcada **"revisada y lista"** queda bloqueada para el
  evaluador; solo el administrador puede reabrirla, con justificación en
  bitácora.
- **Un resultado ya cerrado se puede corregir, pero nunca en silencio** (H8).
  Al cerrar un período, cada evaluación que estaba `lista` recibe su **sello de
  cierre** (`cerrada_en`, `puntaje_al_cierre`): ese es el resultado oficial. A
  partir de ahí toda edición suya se marca como corrección posterior al cierre
  —bandera persistente en la fila, contador, autor, fecha y motivo—, visible en
  el **PDF** y en el **consolidado**, con el puntaje al cierre junto al actual,
  y con el valor anterior y el nuevo en bitácora.
  **Lo decisivo es el sello, no `config_periodo.estado`.** Desde que un período
  cerrado se puede reabrir, mirar el estado del período sería un control que el
  propio administrador puede apagar: reabrir el período, editar sin marca y
  volver a cerrar. El sello vive en la evaluación, no se borra al reabrir y no
  se re-escribe al volver a cerrar (`cerrada_en IS NULL` en el UPDATE), así que
  el puntaje oficial original nunca se pierde. Solo se sellan las que estaban
  `lista`: una que quedó sin terminar nunca fue un resultado, y completarla
  después es completarla, no reescribir el pasado.
- **Cerrar un período exige confirmación explícita.** Si quedan evaluaciones sin
  terminar, la primera llamada responde 409 con el desglose; solo se cierra con
  `confirmar: true`. Un período cerrado se puede **reabrir** (solo admin, motivo
  obligatorio, y siempre que no haya otro activo): mismo criterio que la
  reapertura de una evaluación, porque un cierre accidental no puede ser una
  trampa sin salida.
- Las evaluaciones **históricas conservan el evaluador que tenían al cerrarse**.
  Una reasignación solo afecta al período activo.
- El evaluador **solo ve sus propias asignaciones**. El filtrado se aplica en el
  backend, nunca únicamente en la interfaz.
- Nadie puede ser su propio evaluador.
- La sección de "comportamientos" fue eliminada y consolidada en competencias,
  tras validarlo con el cliente.
- **Una competencia se identifica por su nombre dentro del formato** (sin
  distinguir mayúsculas ni espacios de los extremos): índice único y CHECK de no
  vacío en la base, y la misma regla en `utils/catalogoCompetencias.util.js`
  (400 con índice y campo) y en su espejo `frontend/src/competencias.js`. Un
  catálogo vacío no se permite. Activar un período copia el catálogo solo a las
  evaluaciones creadas en esa activación, sin `ON CONFLICT`: reactivar no altera
  las evaluaciones en curso.
- **En pantallas largas, el resultado de guardar se avisa junto al botón**
  (`role="alert"`), no en el aviso general de arriba de la página: el usuario no
  lo veía (bug del catálogo de competencias, 2026-10-29).
- **Umbrales de un objetivo calculados desde la meta** (2026-10-31). Con
  `umbrales_modo = 'auto'`, el mínimo y el supera los calcula SIEMPRE el
  backend (`utils/umbrales.util.js`, espejo `frontend/src/umbrales.js`) con los
  porcentajes GUARDADOS en la evaluación (`evaluaciones.pct_minimo_meta`/
  `pct_supera_meta`, copiados de `config_empresa` al crearla): más es mejor,
  meta × %; menos es mejor, el recíproco (meta × 100 / %). Con meta ≤ 0, colapso
  por redondeo o desbordamiento no hay cálculo: manual obligatorio. En la
  ENTRADA automática se ignoran los umbrales del cliente; las filas guardadas
  conservan los suyos (OS-01: si no, sin puntaje y sin poder marcar lista).
  Los objetivos anteriores son `'manual'` y nunca se recalculan solos.
- **Precarga de objetivos al activar** (2026-10-31; siempre sin confirmar): cada evaluación NUEVA nace
  con los objetivos de la evaluación MÁS RECIENTE de la persona en un período
  anterior (orden cronológico con la frecuencia de cada período, cualquier
  estado). Si esa no tiene objetivos, nace vacía: no se salta a una más vieja.
  Copia nombre, sentido, meta, peso, palanca, unidad y modo, nunca resultado,
  puntaje, ponderado ni comentario. En automático los umbrales se recalculan con
  los porcentajes de la evaluación nueva (si colapsan, se conservan los
  anteriores y pasa a manual). Marca `evaluaciones.objetivos_precargados` solo si
  copió algo, y el formulario avisa. Reactivar no toca las evaluaciones en curso.
- **Dos fases por período** (2026-11-07, `config_periodo.fase`; plan
  `docs/revisiones/2026-11-07-fases-periodo-plan.md`). `activar` abre la
  **definición de objetivos** y genera las evaluaciones; `POST /periodos/:id/
  iniciar-evaluacion` pasa a **evaluación** (409 con desglose por evaluador si hay
  objetivos sin confirmar; procede con `confirmar: true`). `estado = 'activo'`
  sigue significando «en curso» en las dos. Sin vuelta atrás y sin cerrar en
  definición (CHECK y `trg_periodo_transicion`). Reactivar no cambia la fase.
  - **Objetivos:** se definen en `PUT /evaluaciones/:id/objetivos` (pantalla
    `ObjetivosEvaluacion.jsx`) y se confirman por evaluación, no por fase: quien se
    incorpora tarde, o lo que queda sin confirmar al iniciar, se confirma después.
    Confirmados, su definición la protege también la base
    (`trg_detalle_objetivos_bloqueo`); solo el admin los desbloquea, motivo ≥ 10 y
    bitácora. El PATCH del formulario admite de cada objetivo solo `orden`,
    `resultado_alcanzado` y `comentario` (400 con cualquier otro campo), y solo con
    el período en evaluación y los objetivos confirmados. Las filas que sobreviven a
    un guardado se ACTUALIZAN: conservan id, resultado y comentario. Quien inserte
    objetivos de una evaluación ya `lista` o confirmada (seed, datos de muestra) debe
    crearla `en_progreso` y confirmarla después de sus detalles.
- **Historial importado** (2026-11-09; plan
  `docs/revisiones/2026-11-09-csv-historial-plan.md`). Resultados de trimestres
  ANTERIORES al sistema, por CSV desde Colaboradores → «Cargar desde CSV» →
  pestaña Historial, en **lotes**, con el mismo patrón de vista previa y huella
  que la carga de personal. Tablas propias (`historial_lotes`,
  `historial_importado`), **nunca filas en `evaluaciones`**: lo importado no
  tuvo formato, evaluador ni sello. Una fila es `(cédula, año, trimestre)` con
  `puntaje_final` obligatorio y los parciales opcionales, en [0,5] con 2
  decimales (punto o coma, sin redondear); se guarda con `frecuencia =
  'trimestral'` y `periodos_por_anio = 4` (snapshot por fila, fijado por CHECK).
  - **Reglas** (`utils/cargaHistorial.util.js::planificarHistorial`, puro): la
    cédula existe, no es cuenta de sistema ni no sujeto (una inactiva se
    importa con aviso); el trimestre terminó (su último día es anterior a
    `zona.hoy()`); ni evaluación real ni importado previo de esa persona en ese
    (año, trimestre); repetido en el archivo, se rechazan todas esas filas.
    **Todo o nada:** con una fila rechazada no se confirma (422).
  - **La base lo impone también** (`trg_historial_importado_valido`): una fila
    importada no se modifica (y `app_rw` no tiene UPDATE: por eso el borrado no
    usa `FOR UPDATE`), no se importa para una cuenta de sistema, un no sujeto o
    un trimestre con evaluación; y `trg_evaluacion_sin_historial` impide la
    evaluación en un trimestre ya importado. Por eso **`activar()` excluye a
    quien ya tiene ese trimestre importado** y lo informa aparte
    (`con_historial_importado`), no como una carencia de `no_evaluables`.
  - **Borrar un lote** (`historial.eliminar`, solo admin): motivo de 10 a 1000
    caracteres, bitácora `eliminar_lote_historial` con TODAS las filas (con su
    frecuencia), y borrado físico. Un dato mal importado se corrige así, nunca
    editándolo. **La base impone el camino auditado:** una fila solo se borra
    con su lote completo (constraint trigger diferido
    `trg_historial_fila_borrada_con_lote`) y el lote solo con su evento de
    bitácora en la misma transacción (`trg_historial_lote_borrado_auditado`).
    Por eso `eliminarLote` escribe la bitácora ANTES de borrar, y el seed
    desactiva esos dos triggers para vaciar las tablas.
  - **Límite asumido:** «el trimestre ya terminó» lo impone el backend
    (`zona.hoy()` en el planificador), no la base, como el plazo de reapertura:
    un CHECK no puede depender del reloj. Un INSERT directo por SQL de un
    trimestre futuro se acepta.
  - Bloqueos: el consultivo de sujetos primero (como `activar` y el marcado de
    no sujeto) y, al confirmar, `replica.bloquearColaboradores`.
  - CSV demo: `backend/src/recursos/demo-historial.csv` (2024-Q3 a 2025-Q2 de
    los 7 empleados), generado por `npm run seed:demo`, que exige que cada serie
    de 9 puntos dé la etiqueta prevista; un test exige que se cargue sin
    rechazos sobre la base demo. Vive en `src/` porque la imagen solo copia `src/`.
- **Una evaluación reabierta tiene plazo** (2026-11-07,
  `evaluaciones.plazo_edicion_hasta`, snapshot de la fecha; `(estado = 'reabierta')
  = (plazo IS NOT NULL)`). Días calendario, último día inclusive, «hoy» de
  `config/zona.js`; 3 por defecto (`config_empresa.dias_plazo_reapertura`) o
  `dias_plazo` al reabrir, de 1 a 60. Vencido, 409 **también para el admin**; la
  salida es `extender-plazo` (motivo ≥ 10, solo hacia adelante). Nunca vuelve sola a
  `lista`: **si estaba sin sellar y el período se cierra así, no recibe sello**, y
  `cerrar` lo avisa (`reabiertas_plazo_vencido`). El vencimiento lo impone el backend
  (`periodo.util.js::plazoEdicion`) bajo el `FOR UPDATE`: un CHECK no puede depender
  del reloj. Un `DATE` de `SELECT *` llega como `Date` a medianoche local: usar
  `fechaTexto()`.
- **Un aviso se programa con `proximoIntento`, sin planificador** (`plazo_por_vencer`,
  el día anterior a las 08:00 de Guayaquil): el consumidor no lo reclama antes y, al
  llegar su hora, `VIGENCIA` lo cancela si la fecha cambió (`plazo_cambiado`).
- **Un período solo se activa hasta su inicio + `dias_activacion_periodo`**
  (`config_empresa`, 30 por defecto, 0 a 366), con «hoy» en America/Guayaquil
  (`config/zona.js`, nunca el día del servidor). El inicio se **deriva** de
  `(anio, numero_periodo, periodos_por_anio)` snapshoteado, no de la columna
  `fecha_inicio`; los días son los **vigentes**. La regla vive en
  `periodo.util.js::ventanaActivacion()`; `crear` (que deriva las fechas e
  ignora las del cliente) y `activar` la aplican con 409 «El período X solo
  podía activarse hasta el DD/MM/AAAA.», también a un período ya activo:
  **quien se incorpore después del plazo entra en el período siguiente**.
  Reabrir e iniciar la evaluación no la miran (no generan evaluaciones). `GET /periodos` expone
  `activable_hasta`/`activable` y la interfaz no duplica la regla.
- **Con una transacción abierta, nunca pedir otra conexión al pool** (VA-01,
  2026-10-28): `activar` leía la configuración con `db.query` reteniendo su
  client, y 14 activaciones concurrentes bloqueaban el pool entero sobre
  PostgreSQL real. Los repositorios que se usen dentro de una transacción
  reciben el `client` (`empresaRepo.obtener(client, { bloqueo })`).

## Componente analítico

Clasificador Random Forest entrenado con weak labeling sobre datos objetivos; la
corrección human-in-the-loop cambia la etiqueta mostrada, con motivo, pero no
entrena el modelo (2026-12-09). Features estadísticas: tau y p-value de Mann-Kendall, pendiente de
regresión lineal, Z-score, varianza y declive acumulado.

**Umbrales automáticos y cumplimiento de metas (2026-11-30).** La atención ya no usa
un Z fijo: `atencion.contexto_cohortes` calcula en cada análisis el percentil del
último puntaje dentro de la cohorte (nivel); prioritaria < 10, monitoreo < 25, y
solo si además el último puntaje está bajo la meta del motor (3): **piso absoluto**,
para que no sea una curva forzada (con < 10 personas en el nivel, contra toda la
empresa; con < 10 en total, Z fijos). El cumplimiento de metas (1 + desvío/|meta|
por objetivo, ponderado, solo del último período evaluado, `db.cumplimiento_objetivos`)
entra como dos features (`cumplimiento_metas`, `tendencia_cumplimiento`) y como
alerta de monitoreo bajo el `pct_minimo_meta` de esa evaluación. La validación
cruzada del RF agrupa por persona (`StratifiedGroupKFold`) y el mínimo de 100 cuenta
personas (revisión 2026-11-30; desde 2026-12-09 las correcciones ya no entrenan y
queda como salvaguarda). El contexto y el mínimo usados se
guardan en `features` (snapshot) y `atencion.util.js` los reaplica igual: el
archivo `backend/tests/fixtures/atencion-paridad.json` lo comprueban las dos
suites. Un modelo entrenado antes predice con `feature_names_in_` hasta reentrenar.

**Plantillas de objetivos por cargo y nivel, del equipo del evaluador (2026-12-02;
dueño el evaluador desde 2026-12-09).** El jefe (rol evaluador, no RRHH) define en
«Objetivos de mi equipo» los objetivos de cada cargo + nivel (+ área opcional) de su
equipo (`plantillas_objetivos.cedula_evaluador`, permiso `plantillas_objetivos.gestionar`
solo para evaluador: única ruta operativa que el admin no tiene). Al activar,
`plantillasObjetivos.service::aplicarAEvaluaciones` copia a cada evaluación nueva la
plantilla de SU evaluador actual (la del área antes que la general) y marca
`evaluaciones.plantilla_objetivos_id` (snapshot); sin plantilla, sigue la precarga
desde la evaluación anterior. Con plantilla, `guardarObjetivos` es 403 salvo para el
admin (excepción individual en bitácora). Las plantillas creadas por el admin antes
del 2026-12-09 quedaron inactivas (sin dueño).

**Cursos sugeridos por persona (2026-12-09).** No hay pestaña de catálogo: al abrir una
persona en Analítica, `GET /api/analitica/tendencias/:cedula/cursos` → analytics
`/cursos/persona/{cedula}` calcula sus brechas (`recomendador.brechas_persona`, misma
regla: últimas 3 evaluaciones cerradas, meta 4) y busca para las 3 mayores en Coursera
y Udemy con la búsqueda web de Azure OpenAI, solo URL citadas (la búsqueda de la API de
Coursera respondió 405 en producción).
Enlaces verificados por dominio y ruta; caché de 12 h por fuente y competencia. Solo
sugiere: sin aprobación ni plan. A internet solo viaja el nombre de la competencia.

**Sin reentrenamiento manual (2026-12-09).** Las correcciones de RRHH cambian la etiqueta
mostrada (con motivo, auditadas) pero NO entrenan el modelo, para no convertir un
criterio personal en sesgo. El modelo se entrena solo con datos objetivos y etiquetas
por reglas; `modelo.reentrenar_si_cambio` corre antes de cada análisis y reentrena
únicamente si cambió la huella de los datos y hay ≥ 100 personas.

La analítica es **adaptativa a la frecuencia del ciclo**: el orden temporal usa
`anio + (numero_periodo - 1) / periodos_por_anio`, tomando `periodos_por_anio`
snapshoteado de cada período (soporta frecuencias mixtas entre años). Los
mínimos de períodos varían por cadencia. Existe un test de no-regresión que
compara el orden nuevo contra la fórmula trimestral vieja: **no debe romperse**.

El módulo nunca decide sobre el desempeño de nadie; solo provee insumos
analíticos para decisiones humanas.

**El historial importado entra en la serie, marcado** (2026-11-09), con el
mismo criterio que las correcciones tras el cierre: `db.py::historico_evaluaciones`
y `main.py::tendencia_detalle` unen `historial_importado` (con su propio
`periodos_por_anio` y el nivel actual de la persona), cada punto lleva
`importado` y el detalle devuelve `periodos_importados` y `serie_cambio` (la
clasificación guardada se calculó con otra serie). **No es una feature:**
`FEATURE_COLS` no cambia, y el PDI sigue leyendo solo `evaluaciones`. El orden
lo pone `app/serie.py` con `orden_cronologico`, también en el detalle (antes un
`ORDER BY anio, numero_periodo` que fallaba con dos frecuencias en un año).
Tras importar o borrar un lote, la interfaz reclasifica sin reentrenar.

---

## Convenciones de trabajo

- **Leer antes de escribir.** Antes de modificar, revisar los archivos
  relacionados y reutilizar el patrón que ya existe. El proyecto tiene
  consistencia interna y hay que preservarla.
- **Trabajar la tarea completa de una vez**, con un resumen al final: qué se
  cambió, qué endpoints se crearon, qué decisiones se tomaron y por qué, si
  pasaron tests y build, y si hace falta reconstruir con `-v`.
- **Avisar en vez de obedecer ciegamente.** Si una instrucción tiene una
  consecuencia no evidente (por ejemplo, cambiar un umbral que excluiría
  registros que hoy sí se procesan), decirlo antes de aplicarla.
- **Commitear al cerrar cada tarea verificada.** Mensajes descriptivos, sin
  tildes en el mensaje de commit.
- **Bitácora técnica antes del commit.** Al cerrar cada tarea verificada, antes
  del commit, añade su entrada al final de `docs/bitacora-tecnica.md` con el
  formato de las anteriores: Problema, Decisiones tomadas (tabla Decisión |
  Resuelto como | Por qué), Alternativas descartadas, Contrapartidas,
  Verificación (cifras reales) y Hallazgos no buscados. Commit '(este)'. Si hubo
  revisión independiente, incluye sus veredictos y qué quedó pendiente.
- **Revisión independiente obligatoria antes del commit.** Al terminar una
  tarea verificada (tests en verde), ejecuta `scripts/revisar-con-codex.ps1`
  con el tema y un foco que liste QUÉ revisar, nunca qué concluir. Lee el
  informe completo. Corrige los hallazgos de la tarea y ejecuta una segunda
  pasada de Codex que solo verifique las correcciones. Máximo 2 rondas. Si tras
  la segunda quedan hallazgos altos o críticos, o uno exige una decisión de
  diseño, detente y preséntamelos. No modifiques la plantilla de revisión
  (`docs/revisiones/PLANTILLA-REVISION.md`). No hagas commit hasta que yo lo
  apruebe. En el resumen final incluye la tabla hallazgo → veredicto →
  corrección → test.
  Codex CLI no tiene Docker ni PostgreSQL. Si la tarea toca `db/schema.sql`,
  migraciones, triggers o transacciones, después de las rondas automáticas
  detente y pídeme una verificación manual en la app de Codex sobre los
  hallazgos de base de datos; indícame qué debe reproducir.
- Interfaz y mensajes al usuario **en español**.

## Estado actual

Sistema funcionalmente completo. Último trabajo (2026-11-09): **carga CSV en
dos pestañas e historial importado** (ver la regla de dominio y el componente
analítico), y **solo trimestral** (ver la decisión de arquitectura). La
plantilla de la pestaña Personal es ahora solo los encabezados.

**RF-03 (sincronización con la base maestra corporativa) queda SIN INTERFAZ
desde 2026-11-09.** Se quitó la tarjeta «Base maestra corporativa» de
PanelAdmin: la base se carga por CSV. El backend, el permiso
`sincronizacion.ejecutar`, la ruta `POST /api/sincronizacion` (admin) y sus
tests se conservan.

Antes: **endurecimiento de la
outbox** (H3, H6 y H7 de `docs/revisiones/2026-10-21-outbox-oauth.md`, con
lo que esa revisión queda cerrada):
- **H3:** cada notificación guarda la CÉDULA del destinatario y el contexto
  del aviso. El consumidor resuelve el correo vigente al enviar y lo revalida
  con `puede()` y con `PERMISO_POR_TIPO` (`utils/notificaciones.util.js`, el
  mismo mapa que usan los productores con `rolesCon`). Si la cuenta ya no está
  activa o autorizada, o el aviso dejó de aplicar, queda `cancelado` con su
  motivo y no sale. Plantillas sin puntajes; bitácora del correo sin correo ni
  asunto.
- **H6:** TLS impuesto por el código en producción (TLS implícito o
  `requireTLS`, certificado verificado). La configuración incoherente aborta el
  arranque. Zoho documentado en `docs/despliegue.md`.
- **H7:** plazo total por envío que CIERRA el socket (gancho `getSocket` de
  nodemailer: el socket, también el DNS, es nuestro). El consumidor usa un
  **pool propio** (`config/dbOutbox.js`): cada operación con la base tiene un
  plazo absoluto (espera de conexión, sentencias, COMMIT/ROLLBACK y un reloj
  que destruye el socket), y una conexión que no terminó en COMMIT no vuelve
  al pool. Un `pg.Client` prestado necesita su propio manejador de `error`:
  sin él, cortar su socket tumba el proceso (lo encontró la e2e).
- **Política de concurrencia:** la autorización de un aviso corresponde al
  instante de su revalidación; un cambio de cuenta posterior no detiene ese
  envío (límite asumido y documentado).
- **Migración de la outbox:** solo toca filas legadas (sin cédula) y saca la
  cédula de la clave de idempotencia, nunca del correo actual.
- Además, el manejador de errores ya no registra el error de un 500: código,
  id de petición y patrón de ruta; el stack, solo fuera de producción.

**Destinatarios permitidos fuera de producción (2026-10-29):**
`SMTP_DESTINATARIOS_PERMITIDOS` (dominios exactos o correos exactos; los
dominios genéricos completos se rechazan). Con un SMTP real que no sea de
captura, el arranque la exige; en producción debe estar vacía. Un aviso a otro
destinatario se cancela (`destinatario_no_permitido`) y `correo.service`
lo rechaza como última barrera. Solo direcciones simples ASCII, validadas
sobre el texto original: lo validado es exactamente el `RCPT TO`. Ver
`utils/destinatariosPermitidos.util.js` y `docs/despliegue.md`.

**Regla práctica para un aviso nuevo:** se añade su tipo con su permiso en
`PERMISO_POR_TIPO`, su consulta de vigencia en `outbox.repo.js::VIGENCIA` y su
plantilla. Se encola siempre con la cédula y el contexto, nunca solo con el
correo; el CHECK `notificaciones_outbox_enviable_check` lo exige.

Antes: **revocación de sesiones** (H1 y H2 de esa misma revisión), con la
primera migración versionada. Y antes: **separación de
funciones entre superadmin y admin** (ver la decisión de arquitectura),
con autorización por permisos explícitos, dominios de acceso múltiples
(`config_empresa.dominios_correo TEXT[]`) y RBAC verificado de punta a punta
sobre una pila desechable. Antes: H8 (corrección posterior al cierre), el
renombrado `trimestre` → `numero_periodo` y los hallazgos de integridad H5-H11.

**Corregido (2026-10-29), antes defecto conocido:** la sincronización (RF-03)
ya no aborta con un 500 cuando un registro de la fuente trae un correo que en
la réplica es de otra cédula: esa fila se rechaza con su motivo y el resto se
aplica. Lo cerró la extracción del núcleo de la carga CSV (ver abajo).

**Carga CSV de colaboradores y núcleo compartido con la sincronización
(2026-10-29).** El administrador carga la base desde Colaboradores en dos
pasos: vista previa (no escribe; devuelve el plan y su huella) y confirmación
(reenvía el archivo con la huella; bajo bloqueo se recalcula el plan y, si la
huella no coincide, 409 y hay que repetir la vista previa). Un mismo núcleo
para los dos caminos:
- **Decidir:** `utils/cargaColaboradores.util.js::planificar()` (puro). Rechazo
  por FILA con fila, columna, valor y motivo; nunca un 500 por un dato. Se
  valida contra el estado PROYECTADO (un evaluador dado de alta en el mismo
  archivo vale) y en cascada. Rol solo `evaluador`/`lectura`/vacío; cuentas
  manuales y de administración no se tocan, tampoco por bajas implícitas. El
  plan fija la cédula del evaluador y las evaluaciones exactas que se moverán.
- **Escribir:** `services/replica.service.js::aplicarPlan()`, en dos pasadas
  (personas; después formato y evaluador por `aplicarFormato`/
  `aplicarEvaluador`). Bloqueo con `lock_timeout` de 5 s: períodos (FOR
  SHARE) y luego `colaboradores` (EXCLUSIVE), el mismo orden que `activar`; si
  no se obtiene, 409 «Hay otra operación en curso…».
- Diferencias deliberadas: el CSV no da bajas por ausencia y `activo = si`
  reactiva; la sincronización da bajas implícitas y no reactiva.
- **Origen de cada fila** (`origen_colaborador`: `manual`, `sincronizado`,
  `csv`). Las altas del CSV llevan `csv`; las de la sincronización,
  `sincronizado`. Las bajas implícitas **solo alcanzan a `sincronizado` que
  no sea dato de muestra** (lista blanca, más `NOT es_muestra`, en el
  planificador y en el `WHERE` de la escritura), nunca a `csv`, `manual` ni
  `es_muestra = true`: su ausencia en la fuente no dice nada. Una baja
  explícita de la fuente sí los alcanza. **Una fila `csv` que la fuente trae, y que se acepta, pasa a
  `sincronizado`**: desde entonces la fuente manda sobre ella, también para
  darla de baja. Al revés no: un CSV no saca a nadie de la fuente. Una fila
  `csv` que la fuente trae pero se rechaza sigue siendo `csv`. Igual un dato
  de muestra (BM-01): si la sincronización lo acepta, pasa a `es_muestra =
  false` (cambio del plan, huella, y bitácora con la lista entera de cédulas);
  sus evaluaciones de muestra siguen marcadas. `planificar()`
  exige la opción `origen` (sin valor por defecto). Migración:
  `db/migraciones/2026-10-29-origen-csv.sql`.
- Lectura del archivo sin dependencias (`utils/csv.util.js`): BOM, UTF-8 o
  Windows-1252, `;` o `,`, RFC 4180 estricto, 1 MB y 5 000 filas.
- «Generar datos de muestra» salió de la interfaz: su ruta solo se monta con
  `DATOS_MUESTRA_HABILITADOS=1`, que pone únicamente la pila de la e2e (en
  producción, el arranque falla si está). El desarrollo usa la base de demo.

**`propagarReasignacion` toma el evaluador anterior de cada EVALUACIÓN**, no
del correo del colaborador: cuando un evaluador cambia de correo, sus evaluados
conservan el viejo en `correo_evaluador`, y deducir la cédula de ahí daba NULL
y un 500 en Asignaciones, sincronización y carga.

**Login con Google (A-01): implementado.** `POST /api/auth/google` verifica el
ID token (firma, audiencia, emisor y vencimiento, y además los vuelve a
comprobar sobre el payload), exige `email_verified`, dominio permitido y cuenta
local activa con rol, y emite la sesión con el mismo `emitirSesion()` del login
de desarrollo. **Nunca crea cuentas.** 401 si el token no prueba la identidad;
403 si la identidad es válida pero no tiene acceso (mismo mensaje para cuenta
inexistente, inactiva o sin rol). Exige el claim `hd` presente y perteneciente
a `dominios_correo`, salvo en `gmail.com` (cuentas propiedad de Google, que
nunca lo traen; solo para demostración, ver `docs/despliegue.md`). Fallo de red
al verificar → 503 (timeout de 4 s y un reintento, con una sola descarga de
certificados en vuelo compartida); token inválido → 401. Quitar un dominio no
revoca sesiones abiertas: para cortar el acceso, se desactiva la cuenta.

**Identidad anclada al `sub` de Google (R2-1).** El correo vincula la cuenta
solo la primera vez: ese login fija `colaboradores.google_sub` y los siguientes
exigen que coincida (`sub` distinto o ya vinculado a otra cédula → 403
auditado, con huella del sub, nunca el sub). Solo el superadministrador lo
desvincula (`identidad.desvincular`, motivo ≥ 10 caracteres; sin pantalla aún,
procedimiento manual en `docs/despliegue.md`, pendiente de Fase 5). Ningún
otro camino escribe `google_sub`: un test recorre `src/` y falla si aparece
otro. Y ninguna respuesta lo expone: toda fila completa de `colaboradores` sale
por `cuentaPublica()`, que lo cambia por `vinculado_google`; un test barre
todas las rutas y el e2e inspecciona cada respuesta real.
Los cinco hallazgos de la segunda revisión de OAuth, con veredicto y
evidencia, están en el anexo de `docs/revision-codex-backend.md`.
El client ID llega al frontend como build arg (Vite lo fija al construir) desde
el mismo `GOOGLE_CLIENT_ID` del `.env` que usa el backend; el login de
desarrollo ni siquiera se compila en un build con `AUTH_MODE=google`. En
desarrollo, `DEV_ADMIN_CORREO` (en `.env`, fuera de git) hace que el seed cree
esa cuenta como administrador y permita ese **correo exacto** (no su dominio).
**`dominios_correo` admite correos exactos** (D1, 2026-10-29): una entrada con
`@` vale solo para ese correo, en el login, el alta de cuentas, el CSV y la
sincronización (`utils/dominios.util.js`). Lo que se protege es la LISTA de
acceso: el `GET /config-empresa` público (proyección explícita de campos) y
los mensajes de error solo muestran los dominios (`soloDominios`,
`textoPermitidos`); la bitácora de `editar_dominios` muestra a RRHH los
dominios y cuántos correos exactos, no cuáles; la lista completa sale solo por
`GET /config-empresa/dominios` (superadmin). **No** se oculta la identidad de
quien actúa (SD2-02, decidido 2026-10-29): la auditoría identifica al actor
por el correo de su cuenta, como en todo el sistema, así que si el superadmin
entra con un correo exacto RRHH lo ve como autor de sus acciones. El limitador de
`/auth/google` va EN la ruta, entre verificar y autorizar
(`middleware/limitadores.js`): su clave es el `sub` verificado o, sin
verificación, la IP — nunca el cuerpo ni un token sin verificar (R2-2).

**Latente, no se dispara hoy:** `/api/auth/me` cuelga del limitador de intentos
de login por (IP + cuenta), y para cualquier ruta que no sea el login de
desarrollo la cuenta es vacía; así que todas las llamadas de una misma IP
comparten contador y la undécima en 15 min daría 429 a toda la oficina. El
frontend no llama hoy a `/auth/me`.

Antes de eso: asignación de **formato** por el admin, unificada con la del
evaluador en `Asignaciones.jsx` (selector individual y masiva para ambos), y
aviso de exclusión separado por motivo al activar un período.

Nota para no repetir un diagnóstico equivocado: `colaboradores.formato_codigo`
**siempre tuvo integridad referencial** — es FK a `formatos(codigo)` desde el
primer commit (`87c4492`). Lo que faltaba era el camino de producto para
asignarlo, y que la pantalla de Asignaciones dejara de esconder (con un
`formato_codigo IS NOT NULL`) justo a quien había que arreglar. Es NULLABLE a
propósito y no lleva `ON DELETE` explícito: el default `NO ACTION` ya impide
borrar un formato en uso.

**Deuda de frontend: cerrada.** El patrón snapshot aplicado a la nomenclatura
ya alcanza también al cliente. `evaluaciones` y `bitacora` exponen la
`frecuencia` snapshoteada del período (un `JOIN` a `config_periodo` en cada
repositorio), y el espejo `frontend/src/periodos.js` gana
`etiquetaDesdeSnapshot()`, gemelo del de `periodo.util.js`. Ninguna pantalla
etiqueta ya el pasado con `configEmpresa().frecuencia_evaluacion`, y se
quitaron las dos `Q` cableadas que quedaban (nombre del PDF en
`PanelEvaluador.jsx`, respaldo del gráfico en `Dashboard.jsx`).

**Regla práctica al escribir una pantalla nueva:** si muestra algo que ya
ocurrió, la frecuencia sale del registro; `configEmpresa()` solo sirve para
construir selectores de períodos *futuros*, como el de Reportes.

Verificación completa por rol: **hecha**, contra la API real. El RBAC pasó
entero (aislamiento del evaluador sin fugas, 21 endpoints de escritura cerrados
a `lectura`, superset de superadmin confirmado — modelo luego reemplazado por la
separación de funciones) y destapó que el problema no
estaba en la lógica de permisos sino en la **frontera** y en la **integridad**.
Cerrados: H1-H4 y H12 (seguridad de frontera) y H5, H6, H7, H9, H10, H11
(integridad), estos últimos con una raíz común — dos caminos para la misma
operación y solo uno cumplía las reglas.

**H8: decidido y cerrado.** Se eligió permitir la corrección de un resultado
cerrado, pero como **corrección auditada y marcada**, no como una edición más.
Se descartó prohibirla: habría contradicho la decisión que ya se tomó en H5
—un cierre no puede ser una trampa sin salida— y habría dejado sin salida un
reclamo formal legítimo. El principio que el proyecto sostiene no es "lo cerrado
es inmutable" sino **"la irreversibilidad no es integridad; la trazabilidad
sí"**. Ver la regla de dominio arriba.

El patrón snapshot es lo que hace que la marca no sea evadible: el cierre se
*sella* sobre la evaluación en el momento en que ocurre, en vez de consultarse
después en un estado que el propio corrector puede cambiar. Hay un test
(`evaluaciones.correccion.test.js`) cuyo caso central es precisamente la
evasión por el período reabierto, para que nadie la reintroduzca
"simplificando" el predicado a `periodo.estado = 'cerrado'`.

En la analítica, una evaluación corregida **sí entra** en el histórico
—excluirla distorsionaría la tendencia en silencio y el valor corregido es el
bueno— pero viaja marcada: `corregida_tras_cierre` acompaña a cada punto de la
serie y `/tendencias/:cedula` informa cuántas correcciones la sostienen. **No es
una feature del modelo**: cambiar el vector de entrada del clasificador es otra
decisión y no se tomó aquí.

**Deuda de nomenclatura: cerrada.** `evaluaciones.trimestre` pasó a llamarse
`numero_periodo`, el mismo nombre que ya usaban `config_periodo` y
`formato_periodo_secciones`. Un producto que soporta cadencias de anual a
mensual no puede tener una columna que afirme que todo es un trimestre. El
cambio alcanzó a la columna, su índice y su restricción única, a la analítica
(que lee la base directamente), a tres claves de respuesta de la API y a sus
consumidores en el frontend. **No se dejó alias de compatibilidad**: aceptar los
dos nombres habría conservado el problema con otro rótulo. Se retiró también el
alias que `etiquetaDesdeSnapshot()` mantenía para leer `trimestre`.

Lo que **no** se tocó, porque es correcto: el valor de frecuencia `'trimestral'`
y el prefijo `Q` de las etiquetas. Para una cadencia trimestral real, `2026-Q3`
sigue siendo la etiqueta buena — el renombrado es de identificadores y no movió
nada de lo que el usuario ve. Hay un test que fija `Q1..Q4` por si alguien toma
el prefijo por parte de esta deuda.

**Base de pruebas mínima (seed `demo`, 2026-10-29).** El perfil `dev` siembra
`db/seed/demo.json`, que genera `backend/scripts/seed-demo.js` con el motor y
las fechas reales (`seed.py` solo inserta; plan en
`docs/revisiones/2026-10-29-seed-plan.md`): superadmin
`carlos.ochoa@tipti-evaluacion.com`, admin `admin@tipti-evaluacion.com`, los 4
formatos, el evaluador y 7 empleados (origen `csv`), 5 trimestres cerrados
(2025-Q3 a 2026-Q3) con trayectorias 2 mejora / 2 estable / 2 declive / 1
irregular, sin período activo y `dias_activacion_periodo = 60` (configuración
de DEMO, para activar 2026-Q4 en noviembre). Los datos cumplen ya las
invariantes del lote 1 (pesos enteros que suman 100, metas en orden,
puntajes del motor). `db/seed/demo-colaboradores.csv` da «sin cambios» sobre
esa base. `SEED_PERFIL` es obligatorio: `demo` (desarrollo) o `e2e` (la base
de siempre de la e2e, `tipti.market`).

**Modelo preentrenado (demo).** Entrenar exige 100 registros (RF-08) y la demo
tiene 7 personas: el seed entrena con una cohorte SINTÉTICA determinista de 150
personas que no se inserta en la base (`analytics/app/preentreno.py`), la
registra con origen `sintetico_preentrenado` y una nota en sus métricas, y
clasifica a los 7. El Dashboard muestra la versión activa y la advertencia
(`GET /analitica/modelo`). De `modelo.py` solo se extrajo `entrenar_con()`
del cuerpo de `entrenar()` (sin cambio de comportamiento): el lote 3 de la
auditoría (A01-A07) lo reescribirá.

**Cuidado al levantar el entorno de desarrollo:** `db/seed/seed.py` empieza con
un `DELETE FROM` de **todas** las tablas (y desactiva temporalmente el trigger
append-only de la bitácora para poder vaciarla). El servicio `seed` corre en
cada `docker compose --profile dev up -d`, así que **cualquier `up -d` con el
perfil `dev` vuelve a la base de demo**, no solo el `--build`. Para recargar
solo un servicio sin perder el estado: `docker compose up -d backend` (sin
`--profile dev`). En producción no aplica: sin el perfil, `seed` no se levanta.

**Pendiente inmediato:** Fase 5 de empaquetado (asistente de primer arranque y
documentación de despliegue).
