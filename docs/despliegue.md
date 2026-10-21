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
- **Desvincular no revoca las sesiones ya abiertas**, igual que quitar un
  dominio. Para cortar el acceso de inmediato, se desactiva la cuenta.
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

**Si hay que cortar sesiones abiertas.** Desvincular no revoca las sesiones
ya emitidas. Si la cuenta de Google anterior podría tener una sesión abierta
en manos de otra persona:

- **Lo correcto:** desactivar la cuenta del sistema y mantenerla desactivada
  durante `JWT_EXPIRES` (8 h por defecto) antes de reactivarla. La sesión va
  ligada a la cédula, no a la cuenta de Google: si se reactiva antes, un token
  anterior todavía vigente vuelve a funcionar.
- **Si no se puede esperar:** rotar `JWT_SECRET`. Esto invalida las sesiones
  de **todos** los usuarios.
