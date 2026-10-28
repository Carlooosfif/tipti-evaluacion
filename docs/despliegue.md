# Despliegue

Notas de despliegue que afectan a la seguridad del inicio de sesión. La guía
completa de instalación (asistente de primer arranque) es parte de la Fase 5.

## Dominios de acceso y cuentas de Google

Solo pueden iniciar sesión las cuentas de Google cuyo correo pertenece a uno de
los dominios de `config_empresa.dominios_correo`. Los edita el
superadministrador (`PUT /api/config-empresa/dominios`).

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

`gmail.com` solo se usa en entornos de **demostración y desarrollo**. Ahí lo
añade el seed cuando `DEV_ADMIN_CORREO` es una cuenta de Gmail (ver
`.env.example`). El seed no corre en producción.

**Comprobación antes de abrir la instalación al cliente:**

```sql
SELECT dominios_correo FROM config_empresa;
-- No debe contener 'gmail.com' (ni otro dominio de correo personal).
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
