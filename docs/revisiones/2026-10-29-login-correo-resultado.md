# Resultado: login por código de correo, configurable por instalación

Fecha: 2026-10-30. Plan aprobado: [`2026-10-29-login-correo-plan.md`](2026-10-29-login-correo-plan.md), con L1–L6 tal como se recomendaron.

**Estado:** implementado y verificado. **Sin commit** y **sin reconstruir** la base de desarrollo.

## 1. Qué hay ahora

- **`AUTH_MODE` = `google` o `correo`,** igual en desarrollo que en producción. Solo se montan las rutas del método elegido.
- **El login simulado solo existe con `NODE_ENV=test`** (Jest y la pila desechable de la e2e). En desarrollo ya no hay accesos rápidos.
- **La pantalla de login lee el método** de `GET /config-empresa` (`metodo_acceso`). Se retiró `VITE_AUTH_MODE` del build.
- **Modo `correo`, en dos pasos:**
  1. La persona escribe su correo y pulsa «Enviar código».
  2. Escribe el código de 6 dígitos y entra.

  «Reenviar código» se habilita a los 60 s, «Usar otro correo» vuelve al primer paso, y los avisos van dentro del formulario.
- **Seguridad del código** (`services/loginCorreo.service.js`, `utils/codigoAcceso.util.js`, tabla `codigos_acceso`):
  - en la base solo se guarda un HMAC, nunca el código;
  - vence en 10 minutos, admite 5 intentos, sirve una sola vez y queda invalidado al pedir otro;
  - se compara en tiempo constante;
  - está ligado a la cédula y al correo de la cuenta.
- **Sin enumeración de cuentas:**
  - pedir un código responde 202 con el mismo texto antes de mirar la base;
  - al verificar, cualquier fallo es el mismo 401;
  - todos los caminos ejecutan las mismas sentencias y tardan al menos 300 ms;
  - el bloqueo se toma por el correo enviado, exista o no la cuenta.
- **Envío directo**, no por la outbox, en segundo plano y en segundos. Se respetan TLS y `SMTP_DESTINATARIOS_PERMITIDOS`. El correo lleva solo el código y su vigencia.
- **Límites:**

  | Acción | Por correo | Por IP |
  |---|---|---|
  | Pedir código | 5 por hora | 20 cada 15 min |
  | Verificar | 10 cada 15 min | 30 cada 15 min |
- **Bitácora:** registra la solicitud, el envío o el fallo de envío, la entrada y los intentos fallidos con su motivo. Nunca registra el código.
- **Arranque:** en producción `AUTH_MODE` debe ser `google` o `correo`. Con `correo` se exige un SMTP real, autenticado y con TLS.

## 2. Verificación

| Comprobación | Resultado |
|---|---|
| `npm test` | **1309/1309**, 39 suites (antes 1257) |
| `npm run test:rbac` | **543/543** (63 rutas), con 14 comprobaciones del login por correo contra PostgreSQL real |
| `npm run build` | Correcto |
| Migración `2026-10-29-codigos-acceso.sql` sobre una base con el esquema de `HEAD`, dos veces | Sin error; 6 constraints, 2 índices; `app_rw` con SELECT/INSERT/UPDATE/DELETE; `analytics_ro` sin permisos |

**Nota sobre la e2e:** la comprobación de la sincronización falló en 2 de 5 corridas. La causa son los datos aleatorios del generador de muestra de la e2e: a veces un evaluador de la fuente simulada choca con uno generado y la sincronización rechaza en cascada a sus evaluados. No tiene relación con esta tarea. La e2e imprime ahora los rechazos raíz cuando ocurre. La solución de fondo es darle una semilla al generador en la e2e, y queda pendiente.

## 3. Revisión con Codex (2 rondas)

| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| LC-01 (media): verificar hacía distinto número de consultas según existiera la cuenta (el tiempo la delataba) | Confirmado | Mismas 7 sentencias en todos los caminos y mínimo de 300 ms | Unitario: sentencias idénticas en 6 caminos; tiempo mínimo |
| LC-02 (media): el vencimiento usaba la hora de inicio de la transacción; un código podía vencer mientras se esperaba un bloqueo y seguir valiendo | Confirmado | `clock_timestamp()` tras los bloqueos y al consumir; `lock_timeout` de 5 s | Unitario y **e2e real**: vence durante la espera y da 401 |
| LC-03 (media): `AUTH_MODE` con espacios pasaba el arranque y no montaba ninguna ruta | Confirmado | Se normaliza una vez en `config/env.js` | `auth.rutas.test.js` |
| LC2-01 (media): con la fila de la cuenta bloqueada (por ejemplo durante una carga CSV), la espera superaba el mínimo y delataba la cuenta | Confirmado | Bloqueo consultivo por el correo enviado; la cuenta se lee sin bloquearla | Unitario y **e2e real**: con la tabla bloqueada, verificar no espera. Sin tercera ronda (máximo 2) |
| LC2-02 (media): con `" google "` se saltaba la exigencia del client ID | Confirmado | La validación usa el valor normalizado | `config.validar.test.js`. Sin tercera ronda |

No quedan hallazgos altos ni críticos.

## 4. Antes de probarlo tú

1. **Reconstruir** (pendiente de tu aprobación): cambia `schema.sql`, porque hay una tabla nueva.

   ```powershell
   docker compose --profile dev down -v
   docker compose --profile dev up --build
   ```
2. **`.env`:** hoy tiene `AUTH_MODE=dev`. Cámbialo a `AUTH_MODE=correo`; con `dev` el backend no arranca, y el mensaje de error lo dice.
3. **Prueba con `admin@` y `evaluador@tipti-evaluacion.com`** (Zoho; tu `.env` ya tiene el SMTP y `SMTP_DESTINATARIOS_PERMITIDOS=tipti-evaluacion.com`):
   - Abre http://localhost:8080, escribe `admin@tipti-evaluacion.com` y pulsa «Enviar código». Llega a su buzón en segundos. Escribe el código y entras al panel de administración.
   - Repite con `evaluador@tipti-evaluacion.com`.
   - **Casos negativos:**

     | Prueba | Resultado esperado |
     |---|---|
     | Un código equivocado 5 veces | El código queda agotado |
     | Reutilizar un código ya usado | Rechazado |
     | Esperar más de 10 minutos | El código vence |
     | `empleado1@tipti-evaluacion.com` (sin rol) o un correo inventado | El mismo mensaje y ningún correo |
     | «Reenviar» antes de 60 s | El botón sigue deshabilitado |
     | Pedir un segundo código | El primero deja de valer |
   - **Auditoría:** entra como admin, abre Auditoría y busca los eventos `codigo_acceso_*` y `login_correo*`. Ninguno lleva el código.
   - **Tu Gmail** solo recibirá códigos por Zoho si lo añades como correo exacto a `SMTP_DESTINATARIOS_PERMITIDOS`.
   - **Sin buzones:** usa `SMTP_HOST=mailpit`, `SMTP_PORT=1025` y sin `SMTP_SECURE`, y lee los códigos en http://127.0.0.1:8025.

## 5. Verificación manual en PostgreSQL

Sobre una base desechable, con el backend real (`NODE_ENV=test` o la pila e2e) o el servicio importado como `app_rw`:

1. **Migración:** aplicar `2026-10-29-codigos-acceso.sql` dos veces sobre una base creada con el `schema.sql` de `17b07fe` (el `HEAD` actual) y una vez sobre una creada con el `schema.sql` nuevo. Comprobar en ambas:
   - las mismas columnas, CHECK (`hash` de 32 bytes, `intentos` 0..5, vigencia como máximo de 10 min, `usado_en` o `invalidado_en`, no ambos) e índice único parcial;
   - `app_rw` con SELECT/INSERT/UPDATE/DELETE y uso de la secuencia;
   - `analytics_ro` sin ningún permiso sobre la tabla ni sobre su secuencia (un `SELECT` da `42501`).
2. **CHECK reales:** con psql, como superusuario, cada uno de estos debe fallar:
   - insertar un hash de 31 bytes;
   - `intentos = 6`;
   - `expira_en` 11 minutos después de `creado_en`;
   - una fila con `usado_en` e `invalidado_en` a la vez;
   - un segundo código vigente para la misma cédula (`23505`).
3. **Concurrencia de verificaciones:** 5 a 10 llamadas simultáneas a `verificar` con el código correcto deben dar una sola sesión, con `usado_en` fijado una sola vez. Lo mismo con 5 llamadas simultáneas con códigos incorrectos: `intentos` debe acabar en 5 exactos (sin incrementos perdidos) y el código invalidado.
4. **Concurrencia de solicitudes:** 5 llamadas simultáneas a `procesarSolicitud` para la misma cuenta deben dejar un solo código vigente y ningún `23505` sin tratar. Se espera que una genere el código y las demás respondan «reenvío temprano».
5. **Vencimiento durante una espera (LC-02):**
   - dejar un código con 1 s de vigencia;
   - retener desde psql `pg_advisory_xact_lock(hashtextextended('codigo-acceso:' || lower('<correo>'), 0))` durante 3 s;
   - verificar con el código correcto en ese intervalo.

   Debe dar 401, sin `usado_en`.
6. **Contención con otras operaciones (LC2-01):** con `LOCK TABLE colaboradores IN EXCLUSIVE MODE` retenido (lo que hacen la carga CSV y la sincronización), verificar una cuenta existente y una inexistente. Ambas deben responder en el tiempo mínimo (unos 300 ms), sin esperar al bloqueo.
7. **`lock_timeout`:** retener el bloqueo consultivo de un correo más de 5 s. Verificar debe responder 401 a los 5 s, sin escribir en `codigos_acceso`.
8. **Revocación:** entrar por código. Después:
   - desactivar la cuenta o cambiarle el correo: la sesión emitida deja de valer (`sesion_generacion`);
   - pedir un código, cambiar el correo de la cuenta y verificar con el correo nuevo: 401.
9. **Bitácora:** tras el recorrido, ningún `detalle` de `codigo_acceso_*` ni de `login_correo*` contiene un código ni un hash. Las solicitudes para correos sin cuenta no dejan evento.
10. **Seed:** `seed.py` con el perfil `demo` y con el `e2e` vacía `codigos_acceso` antes que `colaboradores`, sin error de clave foránea, también si la tabla tenía filas.

## 6. Archivos

- **Nuevos:**
  - `backend/src/services/loginCorreo.service.js`
  - `backend/src/utils/codigoAcceso.util.js`
  - `db/migraciones/2026-10-29-codigos-acceso.sql`
  - `backend/tests/loginCorreo.test.js`
  - `backend/tests/codigoAcceso.util.test.js`
  - `backend/tests/e2e/correo.pg.mjs`
  - los informes de Codex `2026-10-29-login-correo.md` y `2026-10-30-login-correo.md`
- **Modificados:**
  - **Esquema y datos:** `db/schema.sql` y `db/seed/seed.py` (vaciar la tabla nueva).
  - **Backend:**
    - `config/env.js`, `config/validar.js` y `routes/index.js`
    - `controllers/auth.controller.js`
    - `services/auth.service.js` (exporta `emitirSesion`) y `services/empresa.service.js` (`metodo_acceso`)
    - `middleware/limitadores.js` e `index.js`
    - `scripts/generar-matriz-rbac.js`
  - **Tests:** `auth.rutas.test.js`, `config.validar.test.js`, `dominios.test.js`, `permisos.test.js`, `e2e/rbac.e2e.mjs` y `e2e/carga.pg.mjs` (diagnóstico).
  - **Frontend:** `frontend/src/pages/Login.jsx` y `frontend/Dockerfile`.
  - **Compose:** `docker-compose.yml` y `docker-compose.e2e.yml`.
  - **Documentación:** `README.md`, `CLAUDE.md`, `docs/despliegue.md`, `.env.example`, `db/migraciones/README.md`, `docs/matriz-rbac.md` (regenerada) y la bitácora técnica.
