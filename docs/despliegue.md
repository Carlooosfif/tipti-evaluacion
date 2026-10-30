# Despliegue

Notas de despliegue que afectan a la seguridad del inicio de sesión. La guía
completa de instalación (asistente de primer arranque) es parte de la Fase 5.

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
