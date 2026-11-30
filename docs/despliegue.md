# Despliegue

## Producción para la revisión del sábado 14: Windows y Cloudflare Tunnel

Esta instalación corre en tu PC con Docker Desktop (contenedores Linux). El
dominio público es `https://tipti-evaluacion.com`; Cloudflare Tunnel conecta
por salida a `http://frontend:80`. No requiere VPS, abrir puertos del router,
Caddy, certificado de origen ni GitHub Actions. La PC debe estar encendida,
con Internet y sin suspenderse. Docker Desktop debe estar **Running**, no Paused.
Los datos persisten en volúmenes del proyecto `tipti-prod`, separados del Compose
de desarrollo `tipti-evaluacion`. No ejecutar el Compose de desarrollo para operar
esta instalación. Nunca usar `down -v`, `docker volume prune` ni el seed de desarrollo.

### Preparar el entorno privado

Desde PowerShell, situado en la raíz del repositorio:

```powershell
docker version
docker compose version
Copy-Item .env.prod.example .env.prod
notepad .env.prod
```

Si Windows bloquea los scripts locales, puedes autorizar únicamente el proceso
actual con `Set-ExecutionPolicy -Scope Process Bypass`. No hace falta cambiar la
política global. Los scripts resuelven el Compose desde su propia ubicación.

Genera un secreto nuevo para **cada una** de `POSTGRES_PASSWORD`,
`APP_RW_PASSWORD`, `ANALYTICS_RO_PASSWORD`, `JWT_SECRET` y `SERVICE_TOKEN`:

```powershell
$bytes = New-Object byte[] 32
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
([BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
$rng.Dispose()
```

Repite el bloque cinco veces y pega cada resultado en su variable. Son 64
caracteres hexadecimales, seguros para las URLs internas. No uses las claves
de `.env.example`. No cambies las contraseñas de DB en un `.env` que ya tenga
volumen: eso no rota las claves de PostgreSQL; el runner detectará la discrepancia.

Completa `.env.prod` (no sube a git):

| Variables | Contenido |
|---|---|
| Los cinco secretos anteriores | Valores independientes generados localmente |
| `SMTP_USER` | Cuenta completa dedicada de Zoho |
| `SMTP_PASS` | Contraseña de Zoho; de aplicación si usas 2FA |
| `SMTP_FROM` | La misma cuenta o un alias autorizado suyo |
| `CLOUDFLARE_TUNNEL_TOKEN` | Token privado del túnel remoto; solo necesario al publicar |
| `BOOTSTRAP_SUPERADMIN_CEDULA`, `_NOMBRE`, `_CORREO` | Identidad de Sistemas, cédula de hasta 15 caracteres, correo que recibirá códigos |
| `BOOTSTRAP_ADMIN_CEDULA`, `_NOMBRE`, `_CORREO` | Identidad distinta de RRHH; las mismas reglas |
| `FRONTEND_PORT` | Puerto libre local, por defecto 18080; nunca 5432, 4098 o 4099 para las pruebas |
| `APP_URL_PUBLICA`, `CORS_ORIGINS` | `https://tipti-evaluacion.com` |

En los nombres anteriores `_NOMBRE` y `_CORREO` reemplazan el sufijo `_CEDULA`;
la plantilla contiene los seis nombres completos. Para usar el perfil demo
con las identidades originales puedes elegir las cédulas/correos de las dos
cuentas de `db/seed/demo.json`; también admite tus propias cuentas bootstrap.

Compose fija `NODE_ENV=production`, `AUTH_MODE=correo`,
`SMTP_HOST=smtppro.zoho.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`.
No habilita Mailpit, login simulado, destinatarios SMTP de desarrollo ni
generador HTTP de datos de muestra. No montamos la fuente corporativa simulada
de desarrollo: una sincronización no puede sobrescribir datos de la revisión.
Si una clave SMTP contiene `$`, usa comillas simples en el archivo `.env.prod`
para evitar interpolación; no compartas ese archivo ni captures `compose config`
con valores expandidos. Las plantillas nunca contienen claves reales.

### Crear el túnel (solo cuando quieras publicar)

1. Tener `tipti-evaluacion.com` en la cuenta Cloudflare y sus nameservers
   delegados. Conservar los MX, SPF, DKIM y DMARC de Zoho; los registros de
   correo son solo DNS, nunca proxied.
2. En Cloudflare Zero Trust / Cloudflare One, abrir **Networks / Tunnels**
   (en la navegación nueva, **Networking / Tunnels**), crear un túnel de tipo
   **Cloudflared**, con nombre identificable para tu PC, y elegir Docker.
3. Copiar únicamente el token de ejecución a `CLOUDFLARE_TUNNEL_TOKEN` en tu
   `.env.prod`. No pegar en git el comando que muestra Cloudflare.
4. Añadir hostname público / published application route: hostname
   `tipti-evaluacion.com` (sin subdominio), tipo **HTTP**, URL **frontend:80**.
   El servicio completo es `http://frontend:80`, no localhost ni el dominio
   público. No introducir una política Access con login adicional salvo que
   quieras deliberadamente una segunda barrera de acceso para la revisión.
5. Cloudflare crea el registro DNS asociado al túnel. Si ya existe un A/AAAA/
   CNAME para ese hostname, revisar y sustituir el registro conflictivo en
   lugar de mantener dos destinos. Excluir `/api/*` de cualquier regla de caché
   personalizada; no usar «Cache Everything» para la API.
6. Arrancar con `-Publicar`, comprobar túnel **Healthy**, abrir el dominio y
   probar códigos de correo en ambos buzones. No hay ninguna regla de entrada
   al router: cloudflared establece la conexión saliente cifrada.

La imagen de cloudflared incorpora wget para consultar `/ready` en su puerto
interno 2000; ese puerto no se publica. El token se entrega como variable
`TUNNEL_TOKEN` al proceso `tunnel run`, no como argumento en la línea de comandos.
Documentación oficial: [crear el túnel](https://developers.cloudflare.com/tunnel/get-started/),
[rutas públicas](https://developers.cloudflare.com/tunnel/concepts/routing/) y
[estado del conector](https://developers.cloudflare.com/tunnel/guides/kubernetes/).

### Primer arranque y operaciones manuales

Primero crea las cuentas y luego, **si deseas datos demo**, carga el perfil:

```powershell
.\deploy\ejecutar.ps1 bootstrap
.\deploy\ejecutar.ps1 demo
.\deploy\ejecutar.ps1 up
# Al publicar, usar esto en lugar del up anterior:
.\deploy\ejecutar.ps1 up -Publicar
.\deploy\ejecutar.ps1 status
```

El argumento es la acción explícita. `bootstrap` y `demo` construyen imágenes,
detienen la app, ejecutan el runner y dejan la app detenida. `up` ejecuta el
runner e inicia sin insertar cuentas o datos de muestra. Estas tres acciones
(y un `docker compose up` directo) usan el runner en modo `--sin-pendientes`:
inicializa una base vacía o verifica una al día, pero si hay migraciones
pendientes sobre datos existentes se detiene y pide `update`, el único camino
que respalda antes de migrar. Los scripts funcionan en Windows PowerShell 5.1
(el `powershell.exe` de Windows) y en PowerShell 7.

Bootstrap solo se ejecuta una vez con unas identidades: repetirlo con las
mismas no hace nada; con otras `BOOTSTRAP_*` (un `.env` editado) se niega, en
vez de crear un segundo superadministrador. Las cuentas de administrador
posteriores se gestionan desde la aplicación. `-Publicar` activa exclusivamente
el perfil `tunnel`; sin él no se conecta a Cloudflare y además se detiene un
túnel que estuviera ejecutándose. El perfil `ops` solo se usa con `run`, no con
un `up --profile ops` general.

Los comandos de bajo nivel equivalentes, con la app **ya detenida** y migrada,
son explícitos también:

```powershell
docker compose --env-file .env.prod -f docker-compose.prod.yml --profile ops run --rm --no-deps tools bootstrap
docker compose --env-file .env.prod -f docker-compose.prod.yml --profile ops run --rm --no-deps tools demo --confirm-demo
docker compose --env-file .env.prod -f docker-compose.prod.yml --profile ops run --rm --no-deps tools regenerar-modelo --confirmar-regeneracion
```

Bootstrap crea las dos cuentas activas de origen manual y configuración mínima
con sus correos exactos permitidos. Repetir con los mismos datos no las duplica;
una identidad en conflicto falla sin sobrescribir. No asigna formato evaluable
a las cuentas de sistema ni crea contraseñas de usuario: se entra con código
enviado a Zoho.

Demo exige que solo existan las dos cuentas bootstrap y el dominio vacío.
Inserta los cuatro formatos, el evaluador, siete personas y cinco períodos
cerrados (35 evaluaciones) de `demo.json`; conserva tus dos cuentas de sistema
en vez de insertar otras dos. No borra tablas ni desactiva triggers. Permite los
correos exactos demo en la configuración, nunca un dominio personal completo.
Entrena con la cohorte sintética de 150 personas del módulo analítico, registra
origen/métricas, persiste el modelo y clasifica a los siete empleados. Repetir
una carga completada es inocuo; un fallo del entrenamiento deja registrada la
fase de datos y permite reintentar sin insertarlos otra vez. Una nueva tentativa
de entrenamiento puede registrar otra versión si la anterior falló a medio camino.

Abre `http://127.0.0.1:18080` (o tu `FRONTEND_PORT`) para probar la SPA/API. Las
URLs de los correos siguen apuntando al dominio público. Los datos demo incluyen
correos: no pedir códigos ni activar avisos para esos contactos salvo que
controles sus buzones. Para comprobar entrega usa las dos cuentas bootstrap.
El estado healthy comprueba HTTP y DB según el servicio, **no** que Zoho acepte
una contraseña o que Cloudflare esté publicado sin el perfil del túnel.

### Actualizar sin perder datos

Antes de cambiar de versión, guarda respaldo, revisión actual y copia privada
de `.env.prod`. Obtén la versión nueva sin sobrescribir cambios de otra rama.
Desde esa versión:

```powershell
.\deploy\ejecutar.ps1 update -BackupDirectory "$env:USERPROFILE\TiptiRespaldos" -Publicar
```

Omite `-Publicar` para seguir local. Construye antes de cerrar el servicio,
detiene y retira contenedores de app y túnel, conserva DB y volúmenes, respalda,
ejecuta un runner nuevo y arranca solo si este termina con éxito. Si falla,
la app queda detenida; corregir la causa y repetir. No arreglarlo borrando datos.
No hacer `docker compose up` directamente para actualizar contenedores existentes:
`depends_on` no detiene un backend que ya estaba ejecutándose.

El runner crea roles con las claves privadas antes del esquema y ejecuta
`schema.sql` solo en una base vacía. Luego aplica todos los `*.sql` ordenados
por nombre completo. `deploy_control.migrations` conserva nombre, SHA-256 y fecha;
cuerpo SQL y registro comparten transacción. Un hash cambiado o archivo histórico
faltante detiene la operación. No hay eliminación de datos. El runner conserva
intactos los SQL originales y respeta los bloques DO/funciones al retirar solo
su transacción exterior. Se rechazan formatos transaccionales no compatibles.
Un advisory lock impide dos runners a la vez; conexiones de los roles de app
impiden migrar mientras la app está conectada. Además se rechazan, en el nivel
superior de cada SQL, `DELETE`, `TRUNCATE` y `DROP TABLE/SCHEMA/DATABASE/OWNED/
SEQUENCE/MATERIALIZED VIEW`. Es un filtro, no una garantía: no inspecciona el
interior de bloques `DO` ni `ALTER TABLE ... DROP COLUMN`; esos se revisan al
escribir la migración.

**Una base con datos y sin `deploy_control` no se adopta.** Si el runner
encuentra objetos en la base pero no su registro de migraciones, se detiene
**antes** de crear roles, esquema o registro, y explica el procedimiento. Sin
registro no sabe qué migraciones ya tiene esa base, y reaplicarlas sobre datos
que quizá ya usaron la versión nueva puede fallar o romperlos (FP-04 de
`revisiones/2026-11-07-fases-periodo.md`). El único traslado soportado es un
respaldo de `respaldar.ps1` (que conserva `deploy_control`) restaurado con
`restaurar.ps1 -EnInstalacionVacia`; ver «Trasladar o recuperar una instalación».
Una base que nunca tuvo el runner (la de desarrollo, por ejemplo) no se
traslada: se instala en base vacía y se carga con bootstrap/demo o la carga CSV.

`2026-11-07-fases-periodo.sql` exige el backend detenido; `update` lo detiene
**antes** de aplicarla. Ensayada el 2026-11-07 sobre una instalación con la
demo y el registro del runner: solo se aplicó esa migración, los 5 períodos
cerrados quedaron en fase `evaluacion` y las 35 evaluaciones confirmadas por
`migracion`, con sellos, puntajes, objetivos y bitácora previa idénticos (un
evento nuevo, `migrar_fases_periodo`). En una instalación nueva, `demo` carga
los períodos ya en fase `evaluacion` y las evaluaciones confirmadas.

#### Al actualizar a la versión con recomendaciones IA (`2026-11-09-ia-recomendaciones.sql`)

Desde esta versión cada modelo RF se guarda en su propio archivo
(`/app/modelos/rf_<id>.joblib`) con su SHA-256 en `modelo_versiones`, y
analytics se niega a clasificar con una versión cuyo archivo no coincide (A01).
Una versión activa **anterior** a la actualización no tiene esa huella, así que
tras `update` el análisis responde «requiere regeneración». En una instalación
con la demo, regenera el modelo preentrenado:

```powershell
.\deploy\ejecutar.ps1 update -BackupDirectory "$env:USERPROFILE\TiptiRespaldos"
.\deploy\ejecutar.ps1 regenerar-modelo
```

`regenerar-modelo` construye, detiene la app, verifica que no haya migraciones
pendientes, vuelve a entrenar con la cohorte sintética de `app/preentreno.py`
(misma semilla, algoritmo y umbral), publica la versión nueva con su archivo y
huella, reclasifica, deja constancia en `deploy_control.operations`
(`regenerar-modelo`) y en la bitácora (`regenerar_modelo`) y arranca la app.
Si la versión activa ya es verificable, no hace nada. **Nunca reemplaza un
modelo entrenado con datos de la instalación** (origen distinto de
`sintetico_preentrenado`): ese se reentrena desde el Dashboard o se restaura con
el respaldo de modelos. Tampoco crea un modelo sintético en una instalación sin
la demo. Repetir `demo` en una instalación completa comprueba ahora el archivo y
la huella de la versión activa, y remite a `regenerar-modelo` si no coinciden.

Tras regenerar, el análisis de IA funciona sin clave de Azure: las explicaciones
quedan con la plantilla. Para usar Azure, completa `AZURE_OPENAI_API_KEY` en
`.env.prod` y ejecuta `up`. La primera vez carga también el catálogo de cursos
(Analítica → Catálogo de cursos) antes de ejecutar el análisis.

### Respaldo manual y restauración aislada

```powershell
.\deploy\respaldar.ps1 -Destino "$env:USERPROFILE\TiptiRespaldos"
# Usar la ruta concreta devuelta por el comando anterior:
.\deploy\restaurar.ps1 -Archivo "$env:USERPROFILE\TiptiRespaldos\<archivo>.dump" -BaseAislada tipti_restore_ensayo
```

El respaldo usa `pg_dump -Fc` del contenedor PostgreSQL 16, valida su índice,
lo copia de forma binaria con `docker cp` y guarda SHA-256. La carpeta debe
estar fuera del repo: protégela con permisos de Windows y copia también fuera
de la PC si necesitas resistir la pérdida del equipo. No hay tarea diaria ni
retención automática en este alcance. No borrar respaldos automáticamente.

La restauración comprueba SHA-256, crea una base **nueva** cuyo nombre debe
empezar con `tipti_restore_`, restaura con ACL y propietarios y vuelve a quitar
TEMPORARY. Si ya existe, falla sin tocarla. No usa `--clean`, DROP ni sustituye
`tipti_eval`; sirve para ensayar y revisar sin afectar la app. Usa los roles ya
creados en ese PostgreSQL: un dump de base no incluye contraseñas/roles globales.
La restauración es de una sola transacción: si falla, la base queda vacía.

### Trasladar o recuperar una instalación

Para llevar la instalación a otra PC, o recuperarla en volúmenes nuevos, se
restaura un respaldo de `respaldar.ps1` en la base de un proyecto **vacío**:

```powershell
# En la PC (o proyecto) de destino, con su propio .env.prod y sin bootstrap/up previos:
.\deploy\restaurar.ps1 -Archivo "$env:USERPROFILE\TiptiRespaldos\<archivo>.dump" -EnInstalacionVacia
.\deploy\ejecutar.ps1 update -BackupDirectory "$env:USERPROFILE\TiptiRespaldos"
```

`-EnInstalacionVacia` comprueba el checksum y que el respaldo contiene
`deploy_control.migrations`; mira la base **antes** de detener nada y, si
tiene cualquier objeto, se niega sin parar la app. Si está vacía, el runner lo
vuelve a verificar bajo su bloqueo, crea `app_rw` y `analytics_ro` con las
claves de **este** `.env.prod` (pueden ser distintas a las de origen) y se
restaura en una sola transacción. Después, `update` aplica las migraciones que
el respaldo no tuviera, tras respaldar. Si el destino ya tiene datos, usar otro
nombre de proyecto (`-Project tipti-prod-<nombre>`), nunca vaciarlo.

El dump contiene la referencia del modelo, pero el archivo joblib está en otro
volumen. Para un respaldo completo de la revisión, con app detenida, copia
también `/app/modelos` desde un contenedor del volumen (por ejemplo, analytics
antes de retirarlo con `down`) mediante `docker cp`; conserva juntos dump,
modelos y revisión del código. No se restaura el modelo ejecutando pickle/joblib
de origen desconocido. En una restauración DB aislada dentro del mismo proyecto
el volumen original de modelos sigue intacto. El [ensayo de restauración y sus
resultados](revisiones/2026-11-07-despliegue-resultado.md) verifica DB; no cambia
el destino de conexión de la aplicación.

Para comparar el ensayo con el original:

```powershell
$db = docker compose --env-file .env.prod -f docker-compose.prod.yml ps -q db
docker exec $db psql -U postgres -d tipti_eval -c 'SELECT count(*) FROM evaluaciones; SELECT count(*) FROM bitacora;'
docker exec $db psql -U postgres -d tipti_restore_ensayo -c 'SELECT count(*) FROM evaluaciones; SELECT count(*) FROM bitacora;'
```

Una recuperación real se prepara sobre otro proyecto/volúmenes, verificando
conteos, permisos, triggers y modelos antes de cambiar el destino del túnel.
No hay rollback SQL automático: volver a imágenes/código anterior solo si es
compatible con el esquema actual; si no, recuperar el respaldo previo en una
pila separada. Conservar la base fallida y tener presente que el respaldo no
contiene escrituras posteriores a su fecha.

### Prueba local aislada y apagado

Una prueba no usa `.env` ni los volúmenes de desarrollo. Copiar la plantilla
a `.env.prod.test`, generar cinco secretos independientes, usar cuentas de prueba
y elegir un puerto libre (por ejemplo, uno devuelto por TcpListener con puerto 0).
No activar `-Publicar`. Las credenciales Zoho ficticias permiten probar arranque
pero **no** prueban entrega; para ella necesitas credenciales válidas y buzones
controlados. No sustituir Zoho por Mailpit ni cambiar NODE_ENV a test.

```powershell
.\deploy\ejecutar.ps1 bootstrap -EnvFile .env.prod.test -Project tipti-prod-prueba
.\deploy\ejecutar.ps1 demo -EnvFile .env.prod.test -Project tipti-prod-prueba
.\deploy\ejecutar.ps1 up -EnvFile .env.prod.test -Project tipti-prod-prueba
.\deploy\ejecutar.ps1 status -EnvFile .env.prod.test -Project tipti-prod-prueba
# Apagar prueba o producción, conservando todos sus volúmenes:
.\deploy\ejecutar.ps1 down -EnvFile .env.prod.test -Project tipti-prod-prueba
.\deploy\ejecutar.ps1 down
```

Los servicios persistentes tienen `restart: unless-stopped`; migrate y tools
son tareas efímeras con `restart: "no"`. Un healthcheck no reinicia por sí solo
un contenedor unhealthy. La única publicación al host es frontend en loopback.
El limitador por IP del backend confía en un salto Nginx: con el túnel adicional,
sin ajustar el origen de IP en Nginx, agruparía visitantes bajo la IP del conector;
tenerlo presente al ensayar muchos logins. No se modifica `backend/src` para ello.

Las secciones siguientes conservan los detalles de autenticación y seguridad
del proyecto; las instrucciones de Mailpit/Compose de desarrollo no se aplican
a esta pila de producción.

## Método de acceso (`AUTH_MODE`)

Cada instalación elige **uno**; solo existen las rutas de ese método:

| `AUTH_MODE` | Cómo se entra | Requisitos en producción |
|---|---|---|
| `google` | Botón de Google; se exige cuenta local activa con rol y dominio permitido (ver abajo) | `GOOGLE_CLIENT_ID` con formato válido |
| `correo` | La persona escribe su correo y recibe un **código de 6 dígitos** que vence en 10 minutos | SMTP real (no `mailpit`), con usuario y contraseña y TLS (ver «Correo saliente», Zoho) |

**Login por código de correo:**
- **Sin enumeración de cuentas:** la pantalla responde lo mismo exista o no la
  cuenta. Solo se envía un código a cuentas activas, con rol y con su correo en
  `dominios_correo` (dominios o correos exactos).
- **El código:** se guarda como HMAC (nunca en claro), sirve una vez, admite 5
  intentos y se invalida al pedir otro. Reenvío a los 60 s.
- **Límites por proceso:** con varias réplicas del backend haría falta un
  almacén compartido para los limitadores.
- **Envío inmediato y directo** (no por la cola de notificaciones): llega en
  segundos. Si el SMTP falla, la persona pide otro código; el fallo queda en la
  bitácora (`codigo_acceso_no_enviado`).
- **Cambiar de método no revoca las sesiones abiertas.** Para cortar un acceso
  de inmediato, se desactiva la cuenta.

El login simulado (correo sin credencial) solo existe con `NODE_ENV=test`, en
las pruebas automáticas; en desarrollo se entra igual que en producción.

## Dominios de acceso y cuentas de Google

Solo pueden iniciar sesión las cuentas de Google cuyo correo pertenece a uno de
los dominios de `config_empresa.dominios_correo`, o que figura en esa lista
como **correo exacto**. Los edita el superadministrador
(`GET`/`PUT /api/config-empresa/dominios`).

### Correos exactos

Una entrada con `@` en medio (`persona@gmail.com`) admite **solo ese correo**,
no su dominio entero. Sirve para dejar entrar una cuenta concreta (por ejemplo
el Gmail de quien hace la demostración) sin abrir `gmail.com` a cualquiera:
el CSV, la sincronización y el alta de cuentas aplican la misma regla.

Lo que se protege es la **lista de acceso**: los correos exactos no salen en
`GET /api/config-empresa` (público: lo usa la pantalla de inicio), ni en los
mensajes de error, ni en el detalle de la bitácora que lee RRHH (que muestra
los dominios y cuántos correos exactos hay). Solo el endpoint de dominios del
superadministrador devuelve la lista completa. **No** se oculta la identidad
de quien actúa: la auditoría identifica a cada actor por el correo de su
cuenta, así que si el superadministrador entra con un correo exacto, RRHH lo
ve como autor de sus acciones. Es deliberado: RRHH audita las acciones de
todos. Un correo exacto de un dominio de Workspace exige
`hd` igual a su dominio, como cualquier cuenta corporativa.

### Cuentas corporativas: se exige el claim `hd`

Para cualquier dominio salvo `gmail.com`, el ID token debe traer el claim `hd`
(el Workspace al que pertenece la cuenta), y ese `hd` debe estar entre los
dominios permitidos. Si falta, el acceso se rechaza con 403.

Así se descarta la cuenta personal de Google que alguien registró con una
dirección corporativa: Google solo pone `hd` cuando la cuenta la gestiona un
Workspace.

### `gmail.com` es solo para demostración

Las cuentas `@gmail.com` son propiedad de Google, no de ningún Workspace, así
que **nunca traen `hd`**. El sistema las admite sin `hd` únicamente si
`gmail.com` figura en `dominios_correo`. La excepción existe por dos motivos:

- Google no recicla direcciones `@gmail.com`.
- El vínculo con el `sub` (siguiente apartado) impide que otra cuenta de Google
  herede la cuenta del sistema.

**La instalación de un cliente NO debe incluir `gmail.com` en
`dominios_correo`.** Una cuenta de Gmail no la controla la empresa:

- no puede suspenderla al despedir a alguien;
- no puede exigirle verificación en dos pasos;
- no puede recuperarla si la roban.

La baja quedaría dependiendo solo de desactivar la cuenta local. Además, un
correo de Gmail dado de alta por error (una errata) daría acceso a un
desconocido.

`gmail.com` entero no lo añade nadie automáticamente. En desarrollo, el seed
de demo añade el **correo exacto** de `DEV_ADMIN_CORREO` (ver `.env.example`),
no su dominio. El seed no corre en producción.

**Comprobación antes de abrir la instalación al cliente:**

```sql
SELECT dominios_correo FROM config_empresa;
-- No debe contener 'gmail.com' (ni otro dominio de correo personal).
-- Un correo exacto (con @) solo si es una decisión consciente del cliente.
```

### Vínculo con la cuenta de Google (`sub`)

El primer inicio de sesión con Google fija `colaboradores.google_sub`, el
identificador inmutable de esa cuenta de Google. Desde entonces solo esa cuenta
de Google entra como esa cuenta del sistema. Si el correo pasa a otra persona,
la cuenta de Google de esa persona tiene otro `sub` y recibe 403, con registro
en la bitácora.

- **Confianza en el primer uso.** Quien entre primero con un correo queda
  vinculado. Conviene que cada persona inicie sesión pronto tras su alta.
- **Cambio de cuenta de Google de un empleado.** El superadministrador
  desvincula la cuenta anterior (`POST /api/identidad/:cedula/desvincular-google`).
  El motivo es obligatorio (mínimo 10 caracteres) y queda en la bitácora junto
  con una huella del `sub` anterior. El siguiente inicio de sesión con el
  correo de la cuenta fija el vínculo nuevo. Mientras no exista pantalla, se
  invoca a mano: ver el procedimiento de abajo.
- **Desvincular revoca todas las sesiones abiertas de la cuenta**, en la
  petición siguiente, y no reviven aunque luego se vincule otra cuenta de
  Google. Ver «Revocación de sesiones», abajo.
- **Quitar un dominio NO revoca sesiones abiertas**: decide quién entra a
  partir de ahora. Para cortar el acceso de inmediato, se desactiva la cuenta.
- **El administrador (RRHH) no puede desvincular.** Si pudiera, podría soltar
  una cuenta y dejar que el nuevo titular de su correo la heredara.
- **La API nunca devuelve el `sub`.** Las respuestas de gestión de cuentas
  (`/api/usuarios`, `/api/administradores`) traen `vinculado_google`
  (`true` o `false`) en su lugar.

### Desvincular una cuenta mientras no exista la pantalla

> **Pendiente (Fase 5):** pantalla de desvinculación en el panel del
> superadministrador. Hasta entonces, el procedimiento es manual y usa la API
> directamente. No se resuelve con SQL: el endpoint deja la bitácora con el
> motivo, y un `UPDATE` en `psql` no la dejaría.

**Quién interviene.** Lo ejecuta el **superadministrador** (Sistemas). Si la
cuenta es de un evaluador o de lectura, **RRHH (administrador)** le da la cédula,
porque el superadministrador no ve esas cuentas. RRHH la encuentra en la
pantalla de Usuarios o en `GET /api/usuarios`, junto con `vinculado_google`.

1. **Confirmar el caso.** El empleado recibe al entrar el mensaje «Esta cuenta
   del sistema está vinculada a otra cuenta de Google». RRHH puede verlo en la
   bitácora como `login_google_sub_discrepante`, con la cédula.
2. **Obtener la sesión del superadministrador.** Iniciar sesión en la
   aplicación con la cuenta de superadministrador. En las herramientas de
   desarrollador del navegador (F12), pestaña Consola, ejecutar:

   ```js
   localStorage.getItem('token')
   ```

   Ese valor es el token de sesión. Dura `JWT_EXPIRES` (8 h por defecto) y da
   acceso de superadministrador: no se comparte ni se guarda en ningún archivo.
3. **Invocar el endpoint** (sustituir el dominio, `<cedula>` y `<token>`):

   ```bash
   curl -X POST https://evaluacion.miempresa.com/api/identidad/<cedula>/desvincular-google \
     -H "Authorization: Bearer <token>" \
     -H "Content-Type: application/json" \
     -d '{"motivo": "Cambio de cuenta de Google solicitado por RRHH, ticket 1234"}'
   ```

   Desde PowerShell:

   ```powershell
   Invoke-RestMethod -Method Post `
     -Uri "https://evaluacion.miempresa.com/api/identidad/<cedula>/desvincular-google" `
     -Headers @{ Authorization = "Bearer <token>" } -ContentType "application/json" `
     -Body '{"motivo": "Cambio de cuenta de Google solicitado por RRHH, ticket 1234"}'
   ```

   En desarrollo, la URL base es `http://localhost:8080/api`.

4. **Interpretar la respuesta.**

   | Código | Significado |
   |---|---|
   | 200 | Desvinculada: `{ "cedula", "correo", "vinculada": false }` |
   | 400 | Motivo ausente o de menos de 10 caracteres |
   | 401 | Token ausente, caducado o inválido: repetir el paso 2 |
   | 403 | La sesión no es de superadministrador |
   | 404 | No existe ninguna cuenta con esa cédula |
   | 409 | La cuenta ya no tenía vínculo: no había nada que quitar |

5. **Verificar.** RRHH ve en la bitácora la acción `desvincular_google` con el
   motivo, y la cuenta aparece con `vinculado_google: false`. El empleado
   inicia sesión con su cuenta de Google nueva, y eso fija el vínculo nuevo
   (acción `vincular_google` en la bitácora).

**Sesiones abiertas.** La desvinculación ya las corta: la sesión que tuviera
abierta la cuenta de Google anterior recibe 401 en su petición siguiente.

## Revocación de sesiones

Cada sesión (JWT) lleva la **generación de sesión** que tenía la cuenta al
emitirse, y el backend exige en cada petición que siga siendo la vigente. La
base la incrementa sola (trigger `trg_colaboradores_revocar_sesiones`) cuando
la cuenta:

- se **desactiva**, desde la gestión de usuarios o de administradores o por la
  sincronización con la fuente corporativa;
- **cambia de rol**, también si se asciende o se le quita el rol;
- **cambia de correo**;
- se **desvincula** de su cuenta de Google.

Las sesiones anteriores al cambio quedan inútiles **para siempre**: reactivar
la cuenta o devolverle el rol no las revive. Quien estaba conectado vuelve a
la pantalla de inicio de sesión con el aviso «Tu sesión ya no es válida.
Vuelve a iniciar sesión.» y entra de nuevo. Es el mismo aviso, y la misma
respuesta del servidor, que para una sesión caducada: no revela que hubo un
cambio sobre la cuenta.

**Cortar las sesiones de una sola cuenta** (por ejemplo, un token que pudo
quedar en manos de otra persona): desactivar la cuenta y reactivarla. Basta
con hacerlo seguido; ya no hace falta esperar `JWT_EXPIRES`.

**Cortar todas las sesiones a la vez:** rotar `JWT_SECRET`.

**Límites:**

- Un cambio hecho **directamente en la base** (`psql`, una restauración)
  también incrementa la generación, pero el backend no se entera hasta que
  caduca su caché de autorización: hasta `SESION_CACHE_SEGUNDOS` (15 s por
  defecto) de margen. Pasado ese tiempo, la sesión anterior tampoco revive.
- La caché vive en la memoria del proceso: con varias réplicas del backend,
  cada una tiene la suya. Hoy hay un solo proceso por instalación.
- **Al actualizar a esta versión**, todas las sesiones abiertas dejan de valer
  una vez (no traen la generación) y cada persona vuelve a iniciar sesión. Las
  migraciones son `db/migraciones/2026-10-27-sesion-generacion.sql` y
  `2026-10-28-revocar-temporary.sql`.
- **Los roles de la aplicación no pueden crear objetos temporales.** La segunda
  migración (y `schema.sql`) quita `TEMPORARY` sobre la base a `PUBLIC`,
  `app_rw` y `analytics_ro`. Si alguna vez una herramienta conectada con esos
  roles necesitara tablas temporales, fallará con «permission denied»: es
  intencionado. El seed y las migraciones corren como `postgres`.

## Correo saliente (SMTP)

Las notificaciones (inicio de período, evaluación lista, recordatorios) se
encolan en `notificaciones_outbox` y las despacha el propio backend. En
producción, el arranque **falla** si la configuración permitiría enviar en
claro o es incoherente; el mensaje dice qué variable y por qué.

### TLS obligatorio

En producción el código impone TLS en todos los casos y verifica el
certificado del servidor contra su nombre (TLS 1.2 como mínimo):

| `SMTP_SECURE` | Puerto | Qué hace |
|---|---|---|
| `true` | 465 | TLS implícito: la conexión es cifrada desde el primer byte |
| `false` | 587 | STARTTLS **obligatorio**: si el servidor no lo ofrece, el envío falla antes de autenticarse |

Cualquier otra combinación (465 con `false`, 587 con `true`, `SMTP_SECURE` sin
definir) aborta el arranque. También lo abortan `NODE_TLS_REJECT_UNAUTHORIZED=0`,
un `SMTP_USER` sin `SMTP_PASS` (o al revés), la falta de `SMTP_FROM` y una
`APP_URL_PUBLICA` ausente o sin `https://`. En desarrollo, Mailpit funciona sin
TLS (`SMTP_SECURE=false` y fuera de producción).

### Zoho Mail

Zoho admite las dos configuraciones:

```
# TLS implícito
SMTP_HOST=smtp.zoho.com
SMTP_PORT=465
SMTP_SECURE=true

# o STARTTLS
SMTP_HOST=smtp.zoho.com
SMTP_PORT=587
SMTP_SECURE=false

# en ambos casos
SMTP_USER=evaluaciones@miempresa.com     # el correo COMPLETO de la cuenta
SMTP_PASS=<contraseña>                   # con verificación en dos pasos: contraseña de aplicación
SMTP_FROM=evaluaciones@miempresa.com     # la cuenta o uno de sus alias: Zoho rechaza otro remitente
APP_URL_PUBLICA=https://evaluacion.miempresa.com
```

Comprobado el 2026-10-29 con una organización de pago y dominio propio:
`smtppro.zoho.com:465` con `SMTP_SECURE=true`, autenticando con una cuenta
y enviando como **un alias** de esa misma cuenta (con nombre visible,
`Sistema de Evaluación <alias@dominio>`). Zoho aceptó la entrega a un buzón
del propio dominio y a uno de Gmail. «Aceptado» significa que el servidor lo
recibió para entregarlo: la llegada al buzón (y no a spam) depende de los
registros SPF y DKIM del dominio.

- **Host:** `smtp.zoho.com` para cuentas personales y de organizaciones
  gratuitas; `smtppro.zoho.com` para organizaciones de pago con dominio propio.
  La documentación de Zoho no es coherente entre páginas, y las cuentas de
  otros centros de datos usan dominios regionales (p. ej. `.eu`). **La fuente
  definitiva es la sección *Server Configuration* de la propia cuenta en Zoho
  Mail.**
- **Contraseña de aplicación:** si la cuenta tiene verificación en dos pasos,
  la contraseña normal no sirve; se genera una específica en la configuración
  de seguridad de Zoho.
- Conviene una cuenta dedicada (`evaluaciones@…`), no la de una persona.

### Probar con un servidor real desde desarrollo

En desarrollo, el correo va a Mailpit (`SMTP_HOST=mailpit`) y no sale a ningún
buzón. Para probar la entrega real, el `.env` lleva la configuración de Zoho
de arriba **y** `SMTP_DESTINATARIOS_PERMITIDOS`:

```
SMTP_DESTINATARIOS_PERMITIDOS=dominio-pruebas.com,persona@gmail.com
```

- Dominios (cualquier buzón de ese dominio exacto) o correos exactos,
  separados por coma, sin distinguir mayúsculas.
- Fuera de producción, con un `SMTP_HOST` que no sea de captura (`mailpit`,
  `localhost`, `127.0.0.1`, `::1`), **el backend no arranca sin ella**: la
  base de desarrollo podría tener correos reales (por ejemplo, tras una
  sincronización con la fuente corporativa), y cualquier aviso les llegaría.
- Un aviso a cualquier otro destinatario queda en la outbox como `cancelado`
  con motivo `destinatario_no_permitido`, con su evento `correo_cancelado` en
  la bitácora, y no se reintenta. `correo.service` lo rechaza además como
  última barrera (código `EDESTINO_NO_PERMITIDO`).
- Los dominios genéricos completos (`gmail.com`, `outlook.com`,
  `hotmail.com`, `yahoo.com`, `icloud.com`) se rechazan al arrancar: de ellos
  solo se admiten correos exactos.
- Solo direcciones simples: letras, dígitos y `. _ % + -` antes de la `@`.
  Comentarios, grupos o comillas se rechazan, en la lista y en el
  destinatario: nodemailer los reinterpretaría y el sobre SMTP podría llevar
  otra dirección que la comprobada.
- **En producción debe estar vacía:** con un valor, el arranque falla, para
  que nadie limite por error los avisos reales. (Vacía y no ausente:
  `docker-compose.yml` la pasa siempre, vacía si el `.env` no la define.)

Para alternar, cambia el `.env` y recrea solo el backend, sin el perfil `dev`
(que relanzaría el seed y borraría los datos):
`docker compose up -d backend`. Para volver a Mailpit: `SMTP_HOST=mailpit`,
`SMTP_PORT=1025`, sin `SMTP_SECURE`.

### Plazos

| Variable | Por defecto | Qué acota |
|---|---|---|
| `SMTP_PLAZO_TOTAL_SEGUNDOS` | 60 | Un envío completo, de la resolución DNS a la respuesta final. Al vencer, la conexión se **cierra** y la notificación vuelve a la cola con espera |
| `OUTBOX_PLAZO_RECLAMO_SEGUNDOS` | 120 | Cuánto se reserva una notificación en curso. Debe ser al menos el doble del anterior |
| `OUTBOX_PLAZO_SQL_SEGUNDOS` | 10 | Cada consulta de la cola a la base (`statement_timeout`). Menor que el reclamo |

Las tres relaciones se comprueban al arrancar, en cualquier entorno.

### Qué se envía y a quién

- **El destinatario se resuelve al enviar**, por cédula: si la persona cambió
  de correo desde que se encoló el aviso, sale al correo nuevo.
- **Antes de enviar se comprueba** que la cuenta sigue activa, que su rol
  todavía tiene el permiso de ese aviso y que el aviso sigue aplicando (el
  recordatorio, si aún hay pendientes; el de evaluación lista, si no se
  reabrió). Si no, el aviso queda **cancelado** con su motivo y un evento
  `correo_cancelado` en la bitácora, y no sale.
- **El contenido va minimizado:** nombre del evaluado (en el aviso de lista) y
  un enlace a `APP_URL_PUBLICA`. Ni puntajes ni correos de terceros.
- La bitácora de los correos registra cédula, tipo y clave, no el correo ni el
  asunto.

**Política de concurrencia (límite asumido):** la autorización corresponde al
**instante de la revalidación**. Un cambio de la cuenta confirmado después de
leerla (una baja, un cambio de rol o de correo, hecho durante la consulta de
vigencia, su confirmación o la conversación con el servidor SMTP, que puede
durar hasta `SMTP_PLAZO_TOTAL_SEGUNDOS`) no detiene ese envío: sale con el
estado que se leyó. Los envíos posteriores sí ven el cambio. No se bloquean los
cambios de cuenta mientras se habla con el SMTP, y un mensaje que el servidor
ya aceptó no se puede retirar. Si hay que cortar los avisos de alguien con
urgencia (una baja por un incidente), conviene desactivar la cuenta y esperar
ese plazo antes de dar por hecho que no saldrá ninguno más.

### Al actualizar a esta versión

Aplicar `db/migraciones/2026-10-28-outbox-destinatario.sql` **con el backend
detenido**. Solo toca las notificaciones **anteriores** a la versión (las que no
tienen cédula de destinatario): las nuevas ya la traen, así que reaplicarla no
les afecta. A cada una le asigna la cédula que figura en su **clave de
idempotencia** (nunca la del dueño actual de su correo, que puede ser otra
persona) y el contexto de esa misma clave. Cancela, con su evento en la
bitácora, las pendientes que no pueden salir: las de «evaluación lista»
(llevaban el puntaje en el cuerpo) y aquellas cuya clave no permite reconstruir
una cédula existente.

### Plazos de la cola con la base

El consumidor usa su **propio** pool de conexiones (dos como máximo), y cada
operación con la base tiene un plazo absoluto, `OUTBOX_PLAZO_SQL_SEGUNDOS`: la
espera de conexión, cada sentencia (también COMMIT y ROLLBACK) y el
`statement_timeout` del servidor usan ese valor, y al vencer la conexión se
destruye en vez de volver al pool. Una base caída o saturada hace fallar ese
ciclo del consumidor, que lo vuelve a intentar en el siguiente.
