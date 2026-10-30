# Plan: login por código de correo, configurable por instalación

Fecha: 2026-10-29. Estado: **PLAN, sin implementar**.

## 1. Qué hay hoy

- **`AUTH_MODE`** (variable de entorno) vale `google` o `dev`. En producción `config/validar.js` exige `google`.
- **`/auth/dev-login`:** existe con `AUTH_MODE=dev` fuera de producción. La interfaz lo muestra (correo libre y accesos rápidos) cuando el build no es `google` (`VITE_AUTH_MODE`).
- **`/auth/google`:** sigue el orden verificar → limitar → autorizar (`limitadorGoogle`), y la sesión sale de `auth.service.js::emitirSesion()` con `sesion_generacion`.
- **Correo:** todo correo sale por la outbox (`notificaciones_outbox`), que guarda **asunto y cuerpo en la base** y la despacha cada `OUTBOX_INTERVALO_SEGUNDOS` (hasta 10 s), con la revalidación H3, `SMTP_DESTINATARIOS_PERMITIDOS`, TLS impuesto en producción y plazo total por envío (`correo.service.js`).
- **Quién usa `dev-login`:** `rbac.e2e.mjs`, `revocacion.pg.mjs`, `seguridad.test.js`, `revocacion.test.js`, `auth.rutas.test.js`, `permisos.test.js` y `Login.jsx`.

## 2. Diseño

### 2.1 Un método por instalación
`AUTH_MODE` pasa a valer **`google` o `correo`**, en todos los entornos. `dev` desaparece.

| Ruta | Se monta cuando |
|---|---|
| `POST /auth/google` | `AUTH_MODE=google` |
| `POST /auth/correo/solicitar` y `POST /auth/correo/verificar` | `AUTH_MODE=correo` |
| `POST /auth/dev-login` | **Solo `NODE_ENV=test`** (Jest y la pila de la e2e). No existe en desarrollo ni en producción |

- Se monta solo la ruta del método elegido: una puerta que no se usa no existe.
- **La interfaz conoce el método en tiempo de ejecución:** `GET /config-empresa` (público) devuelve `metodo_acceso`, y se retira el build arg `VITE_AUTH_MODE`. Así el frontend y el backend no pueden discrepar, y cambiar de método no obliga a reconstruir el frontend. `VITE_GOOGLE_CLIENT_ID` se queda, porque el botón de Google lo necesita.

### 2.2 Flujo
1. **Solicitar.** `POST /auth/correo/solicitar { correo }`.
   - **Siempre** responde 202 con el mismo cuerpo: «Si el correo corresponde a una cuenta con acceso, recibirás un código en unos segundos. Vence en 10 minutos».
   - Solo hay 400 si el texto no es un correo, y 429 si se supera un límite. Ninguno de los dos depende de que la cuenta exista.
2. **Trabajo tras responder.** La respuesta sale **antes** de consultar nada; el resto ocurre en segundo plano (punto 2.4):
   - se busca la cuenta;
   - solo si está activa, tiene rol y su correo está permitido en `dominios_correo` (dominios y correos exactos), se genera el código;
   - se invalida el anterior;
   - se guarda el hash y se envía.

   Como la respuesta no espera a nada de esto, el tiempo de respuesta es el mismo exista o no la cuenta: no se puede enumerar por tiempos.
3. **Verificar.** `POST /auth/correo/verificar { correo, codigo }`, en una transacción:
   - se lee la cuenta por correo;
   - se toma su código vigente con `FOR UPDATE`;
   - se comprueba vencimiento, uso, intentos y hash (en tiempo constante);
   - se marca usado;
   - se vuelve a comprobar que la cuenta esté activa, con rol y con dominio permitido;
   - se emite la sesión con **`emitirSesion()`** y su `sesion_generacion`.

   Cualquier fallo da **401 con un único mensaje**: «Código incorrecto o vencido. Revisa el último correo o pide uno nuevo». Ese mensaje no distingue entre cuenta inexistente, sin código, vencido, usado, agotado o incorrecto. Cuando no hay cuenta o código, se calcula igual un HMAC contra un valor fijo, para que el tiempo no delate el caso.

### 2.3 El código

| Requisito | Cómo |
|---|---|
| 6 dígitos | `crypto.randomInt(0, 1_000_000)`, con ceros a la izquierda |
| Nunca en claro | Se guarda **HMAC-SHA256** de `cédula + correo + código`, con una clave derivada por HKDF de `JWT_SECRET` (etiqueta propia, para separar claves). Con un millón de valores posibles, un SHA-256 simple se rompería sin conexión si la tabla se filtrara; el HMAC exige además la clave. Al entrar el correo en el cálculo, un código deja de servir si cambia el correo de la cuenta |
| Vence en 10 min | `expira_en = creado_en + 10 min`, comprobado al verificar, con la hora de la base |
| Un solo uso | `usado_en` se marca en la misma transacción que emite la sesión; con dos verificaciones simultáneas, solo una pasa (`UPDATE … WHERE usado_en IS NULL`) |
| Se invalida al pedir otro | Al crear uno, se cierra el vigente (`invalidado_en`). Un índice único parcial impide dos vigentes por cuenta |
| Máx. 5 intentos | `intentos` se incrementa con el código bloqueado; al llegar a 5 el código queda invalidado y hay que pedir otro. CHECK `0..5` |
| Tiempo constante | `crypto.timingSafeEqual` sobre los dos HMAC |

**Tabla nueva `codigos_acceso`:** `id`, `cedula` (FK a colaboradores), `hash BYTEA` (CHECK de 32 bytes), `creado_en`, `expira_en` (CHECK `> creado_en`), `intentos`, `usado_en`, `invalidado_en`.
- No es append-only: es un estado de corta vida. Las filas de más de un día se borran al pedir códigos.
- La auditoría va en la bitácora.
- Permisos para `app_rw`; `analytics_ro` no la ve.
- Va en `schema.sql` y en la migración idempotente `db/migraciones/2026-10-29-codigos-acceso.sql`.

### 2.4 Envío: directo, sin outbox (decisión que pido confirmar)
**Propuesta:** envío directo con `correo.service.enviar()` en segundo plano, **después del COMMIT** y sin que la respuesta lo espere.

Por qué la outbox no sirve aquí:
- **Guardaría el código en claro.** La outbox persiste el cuerpo del mensaje, y el requisito es que el código nunca esté en claro. Cifrarlo en la outbox sería un mecanismo nuevo solo para esto.
- **Latencia.** Su intervalo es de hasta 10 s.
- **Los reintentos no aportan.** Un código que se reintenta minutos después ya no sirve, y lo correcto es que la persona pida otro (reenvío a los 60 s).

Lo que conserva:
- `correo.service` sigue siendo el único transporte: TLS impuesto en producción, plazo total que cierra el socket y `SMTP_DESTINATARIOS_PERMITIDOS`, que rechaza y se audita como `codigo_acceso_no_enviado` con motivo `destinatario_no_permitido`.
- Un fallo de envío no rompe la respuesta (que ya salió): queda en la bitácora y en el log sin el destinatario.

Lo que se pierde frente a la outbox es la entrega garantizada con reintentos. Para un código de 10 minutos, el reenvío manual es el mecanismo adecuado.

### 2.5 Límites (en memoria, como los actuales; valores propuestos)
| Límite | Clave | Valor |
|---|---|---|
| Solicitudes por correo | correo normalizado, **exista o no** (no es un oráculo) | 5 por hora |
| Solicitudes por IP | IP | 20 cada 15 min |
| Verificaciones por correo | correo normalizado | 10 cada 15 min (además de los 5 intentos por código) |
| Verificaciones por IP | IP | 30 cada 15 min |
| Reenvío | interfaz (60 s) y servidor: si el código vigente tiene menos de 60 s, se responde igual y no se genera otro | 60 s |

Igual que los limitadores actuales, son por proceso: con varias réplicas del backend haría falta un almacén compartido. Es la limitación ya documentada.

### 2.6 Bitácora (sin código, sin hash, sin IP)
| Evento | `usuario` | `detalle` |
|---|---|---|
| `codigo_acceso_solicitado` | el correo de la cuenta | `{}` |
| `codigo_acceso_enviado` / `codigo_acceso_no_enviado` | ídem | `{ modo: smtp\|consola }` / `{ motivo }` |
| `login_correo` | ídem | `{}` |
| `login_correo_fallido` | el correo de la cuenta, o `'desconocido'` | `{ motivo: incorrecto\|vencido\|usado\|agotado\|sin_codigo\|sin_acceso }` (para auditar; la respuesta no lo dice) |

Una solicitud para un correo sin cuenta **no** deja evento: no es actividad de ninguna cuenta y llenaría la auditoría de RRHH con correos ajenos.

### 2.7 El correo
- **Asunto:** «Tu código de acceso».
- **Cuerpo:** «Tu código para entrar en {nombre del sistema} es: 123456. Vence en 10 minutos y solo sirve una vez. Si no lo pediste, ignora este mensaje».
- Sin nombre, rol, cédula ni enlace con datos. Es una plantilla pura, con su test.

### 2.8 Arranque (`config/validar.js`)
- **Producción:** `AUTH_MODE` debe ser `google` o `correo`.
- **`google`:** exige `GOOGLE_CLIENT_ID`, como hoy.
- **`correo`:** exige `SMTP_HOST`, que no sea de captura (`mailpit`, `localhost`…), con usuario y contraseña, y la coherencia TLS que ya exige `revisarSmtp`. Sin correo real, nadie podría entrar.
- **Fuera de producción:** `AUTH_MODE` también debe ser `google` o `correo` (el `dev` antiguo da un error que explica el cambio), salvo con `NODE_ENV=test`.

### 2.9 Desarrollo
- `docker-compose.yml`: `AUTH_MODE: ${AUTH_MODE:-correo}`.
- **Con Mailpit** (`SMTP_HOST=mailpit`), los códigos se leen en http://127.0.0.1:8025.
- **Con Zoho**, llegan a los buzones reales, y `SMTP_DESTINATARIOS_PERMITIDOS=tipti-evaluacion.com` ya los cubre.
- **El Gmail de `DEV_ADMIN_CORREO`** solo recibirá su código con Zoho si se añade como correo exacto a esa variable. Con Mailpit no hace falta.

### 2.10 Interfaz (`Login.jsx`)
- **`metodo_acceso = correo`:**
  - **Paso 1:** campo de correo y botón «Enviar código».
  - **Paso 2:** «Te enviamos un código a {correo}», campo de 6 dígitos (`inputMode="numeric"`, `autocomplete="one-time-code"`) y botón «Entrar».
  - Los avisos van **dentro del formulario** (`role="alert"`): código incorrecto o vencido, demasiados intentos, error de red.
  - «Reenviar código» queda deshabilitado con cuenta atrás de 60 s.
  - «Usar otro correo» vuelve al paso 1.
- **`metodo_acceso = google`:** el botón de Google, como hoy.
- Se eliminan el formulario de desarrollo y los accesos rápidos.

## 3. Qué cambia en tests, e2e y documentación

| Elemento | Cambio |
|---|---|
| `auth.rutas.test.js` | Montaje por modo: `correo` monta solo las suyas, `google` solo la suya, `dev-login` solo con `NODE_ENV=test` |
| `permisos.test.js` | Las rutas públicas nuevas en la lista |
| `config.validar.test.js` | `AUTH_MODE=correo` en producción: SMTP real con TLS; `dev` rechazado fuera de test; `google` como hoy |
| `seguridad.test.js`, `revocacion.test.js` | Siguen con `dev-login` (Jest corre con `NODE_ENV=test`) |
| **Nuevo** `codigoAcceso.util.test.js` | Generación, HMAC ligado a cédula y correo, `timingSafeEqual`, plantilla sin datos de la cuenta |
| **Nuevo** `loginCorreo.test.js` (servicio y rutas con base simulada) | Ver la lista de abajo |
| `docker-compose.e2e.yml` | El backend pasa a `NODE_ENV=test` (`dev-login` sigue para la matriz RBAC) y se añade **Mailpit** (de captura: nada sale) para leer los códigos por su API |
| **Nueva** e2e `correo.pg.mjs` (PostgreSQL real, backend con `AUTH_MODE=correo`) | Ver la lista de abajo |
| `rbac.e2e.mjs`, `revocacion.pg.mjs` | Sin cambios de lógica (`dev-login` con `NODE_ENV=test`); la matriz incluye las rutas nuevas |
| `docs/matriz-rbac.md` | Regenerada |
| `README.md` | Cómo entrar en desarrollo (Mailpit o Zoho) |
| `docs/despliegue.md` | Elegir el método; requisitos de `correo` (SMTP con TLS, Zoho); que cambiar de método no revoca sesiones abiertas |
| `.env.example` | `AUTH_MODE=correo\|google` |
| `CLAUDE.md` | Arranque, `dev-login` solo en test, método por instalación |
| Bitácora técnica | Entrada de la tarea |

**Qué cubre `loginCorreo.test.js`:**
- **Misma respuesta en todos los casos:** cuenta inexistente, inactiva, sin rol, con dominio no permitido y válida. Solo se envía en el último caso.
- **Un código vigente:** al pedir uno nuevo, el anterior queda invalidado.
- **El código no queda en claro:** la tabla guarda el hash, nunca el código.
- **Vencimiento, uso y límite de intentos:** a los 10 min el código vence, sirve una sola vez y al quinto intento fallido se invalida.
- **El correo forma parte del hash:** si la cuenta cambia de correo, el código anterior deja de servir.
- **Revalidación al entrar:** si la cuenta se desactiva entre solicitar y verificar, no entra.
- **Sesión:** se emite con `emitirSesion()` y la generación vigente.
- **Límites de solicitudes:** por correo y por IP, iguales exista o no la cuenta.
- **Reenvío:** antes de 60 s no se genera otro código.
- **Bitácora:** los eventos no llevan el código.
- **Destinatarios permitidos:** un correo fuera de `SMTP_DESTINATARIOS_PERMITIDOS` no sale y se audita.

**Qué cubre la e2e `correo.pg.mjs`:**
- **Flujo completo:** pedir el código para el administrador, leerlo en Mailpit, entrar y usar la sesión.
- **Reutilización:** el mismo código no sirve una segunda vez (401).
- **Intentos:** al quinto fallo el código queda agotado.
- **Sin enumeración:** una cuenta inactiva o inexistente recibe la misma respuesta y no genera correo.
- **Códigos superpuestos:** al pedir un segundo código, el primero deja de valer.
- **Correo:** el mensaje lleva solo el código y su vigencia.
- **Tabla:** guarda el hash, nunca el código.
- **Concurrencia:** dos verificaciones simultáneas del mismo código dan una sola sesión.

## 4. Cómo lo probarás tú con `admin@` y `evaluador@tipti-evaluacion.com`

Requisito: la base de demo sembrada (la reconstrucción con `-v` pendiente) y `AUTH_MODE=correo` en `.env`.

1. **Con Zoho** (buzones reales; `.env` ya tiene SMTP Zoho y la lista de destinatarios): `docker compose build backend frontend` y `docker compose up -d backend frontend`, sin `--profile dev` para no volver a sembrar.
2. Abrir http://localhost:8080, escribir `admin@tipti-evaluacion.com` y pulsar «Enviar código». El código llega en pocos segundos al buzón de Zoho. Al escribirlo, se entra al panel de administración.
3. Repetir con `evaluador@tipti-evaluacion.com`: entra a sus 0 evaluaciones pendientes, porque no hay período activo. Si se activa 2026-Q4, verá a sus 7 empleados.
4. **Casos negativos:**

   | Prueba | Resultado esperado |
   |---|---|
   | Un código equivocado 5 veces | Agotado; hay que pedir otro |
   | Reutilizar un código ya usado | Rechazado |
   | Esperar más de 10 minutos | Vencido |
   | `empleado1@tipti-evaluacion.com` (sin rol) o un correo inventado | El mismo mensaje y ningún correo |
   | «Reenviar» antes de 60 s | Botón deshabilitado |
   | Pedir un segundo código | El primero deja de valer |

5. **Bitácora:** entrar como admin, abrir Auditoría y ver los eventos `codigo_acceso_*` y `login_correo*`, sin el código.
6. **Alternativa sin buzones:** `SMTP_HOST=mailpit` y leer los códigos en http://127.0.0.1:8025.

## 5. Decisiones que necesito antes de implementar

| # | Decisión | Recomendación |
|---|---|---|
| L1 | Envío del código | **Directo en segundo plano, sin outbox** (2.4): la outbox guardaría el código en claro y tarda hasta 10 s |
| L2 | Clave del HMAC | **Derivada de `JWT_SECRET` por HKDF** (sin secreto nuevo). Alternativa: `CODIGO_ACCESO_SECRETO` propio, uno más que gestionar y validar |
| L3 | Método en la interfaz | **En tiempo de ejecución** desde `GET /config-empresa` (`metodo_acceso`), retirando `VITE_AUTH_MODE` |
| L4 | Un método por instalación | **Solo se montan las rutas del método elegido**: con `correo`, `/auth/google` no existe |
| L5 | Límites | Los de 2.5 |
| L6 | Solicitudes de correos sin cuenta | **Sin evento en la bitácora** (2.6) |

## 6. Cierre

- Revisión con Codex según `CLAUDE.md`.
- Como toca `schema.sql`, una migración y transacciones, te pediré una verificación manual en PostgreSQL:
  - la migración, aplicada dos veces;
  - el índice de un código vigente por cuenta;
  - verificaciones concurrentes del mismo código, que deben dar una sola sesión;
  - el incremento de intentos bajo concurrencia;
  - que `analytics_ro` no lea la tabla.
- Sin commit hasta tu aprobación.
