# Verificación independiente del login por código de correo con PostgreSQL real

Fecha: 2026-10-30, America/Bogota. Referencia verificada: **807df58689401012a11673586a482a625f921d32**. Alcance: los diez puntos de la sección 5 de `2026-10-29-login-correo-resultado.md`.

**Resultado: 10/10 puntos aprobados.** No se encontraron defectos en las propiedades comprobadas. Las conclusiones se limitan a estas sondas; no sustituyen pruebas de SMTP, límites HTTP ni carga sostenida.

## Entorno y procedencia

- PostgreSQL **16.15**, contenedor exclusivo `tipti-correo-pg-55457`, publicado únicamente en `127.0.0.1:55457`. El servidor también escuchó **internamente en 55457**: no se usaron 5432, 4098 ni 4099.
- Bases independientes: `correo_actual`, `correo_legado`, `correo_seed_demo` y `correo_seed_e2e`. Todas pertenecían al contenedor desechable. No se conectó a la base de desarrollo ni a la pila e2e del proyecto.
- Servicio, transacciones y middleware reales; conexión comprobada con `SELECT current_user, current_database(), inet_server_port()`: **app_rw / correo_actual / 55457**. Se usó el pool real de `config/db.js`, sin reemplazar consultas ni transacciones.
- Única dependencia sustituida: `correo.service.enviar`, en memoria del proceso, para capturar los mensajes sintéticos y extraer los códigos. Generación aleatoria, HMAC, comparación, emisión del JWT, bloqueos, restricciones y bitácora fueron los reales. No salió ningún correo.
- `NODE_ENV=test`, `AUTH_MODE=correo`, secreto JWT exclusivamente sintético. No se redujo el piso de 300 ms de `verificar` ni su `lock_timeout` de 5 s. La ampliación de revocación del punto 8 usó la caché normal de **15 s**.
- Cuentas de prueba en `prueba.invalid` y `otro.invalid`; datos de demo sintéticos para el seed. No se publican códigos, tokens ni huellas de acceso en este informe.
- Imagen PostgreSQL: `sha256:3c5c8892d184f738f4fe282d14ddaa613a38f00f4189d2d94725ebe6f2909ddb`. Ejecutor Python desechable, imagen local de analytics: `sha256:5005f081d6f8af3ee93d85e78195a052d7dc43ebdd00d6e97c7776218c3d9e92`.

### Incidencia del worktree y fijación de fuentes

Al comenzar, `git status --porcelain` estaba limpio y se registraron el commit anterior y las huellas de 242 archivos. Durante la preparación, `C:\Users\Carlos\Desktop\tipti-lote1` apareció vacío; no se determinó la causa. No se ejecutó ninguna orden de borrado o restauración sobre el repositorio.

Para continuar sin restaurar archivos ni verificar otra versión por accidente, las fuentes del backend se obtuvieron de **`git show 807df58:<ruta>` y se compilaron en memoria**. Se reutilizaron las dependencias instaladas del repositorio principal solo para lectura. Los esquemas y la migración también se leyeron de objetos Git. El seed y el código analítico se transmitieron con `git archive` de esa misma revisión a un contenedor desechable; no se montaron carpetas del host con permiso de escritura.

Las sondas Node se ejecutaron por entrada estándar, sin crear archivos de pruebas. La única escritura de archivo en el host realizada por esta verificación es **este informe**, en la ubicación solicitada. No se modificaron aplicación, tests, `.env`, bitácora técnica ni referencias Git.

## Veredicto y evidencia por punto

| Punto | Veredicto | Evidencia ejecutada |
|---|---|---|
| **1. Migración y permisos** | **APROBADO** | Migración dos veces sobre el esquema de `17b07fe`, y una vez sobre el esquema actual. Estructuras, restricciones e índices idénticos; segunda aplicación sin cambios. CRUD y uso/lectura de secuencia reales como `app_rw` en ambas bases. `analytics_ro` recibió **42501** al consultar tabla y al usar secuencia, en ambas bases |
| **2. CHECK y unicidad reales** | **APROBADO** | Ejecutados primero por SQL y repetidos con **psql como postgres**. Hash de 31 bytes, intentos 6, vigencia 11 minutos y usado+invalidado simultáneos: **23514**. Segundo código vigente de la misma cédula: **23505** |
| **3. Verificaciones concurrentes** | **APROBADO** | **10** verificaciones simultáneas correctas: **1 sesión y 9 rechazos 401**. Un único evento `login_correo`; `usado_en` permaneció igual al reintentar. Otras **5** verificaciones incorrectas simultáneas: cinco rechazos, `intentos=5` exactos, código invalidado y no usado |
| **4. Solicitudes concurrentes** | **APROBADO** | **5** llamadas simultáneas a `procesarSolicitud`: **1 generado/enviado**, **4 reenvio_temprano**, exactamente **1 vigente**, ninguna promesa rechazada ni 23505 sin tratar |
| **5. Vencimiento durante espera, LC-02** | **APROBADO** | Código con 1 s restante; bloqueo consultivo retenido 3 s. Se observó la espera real en `pg_stat_activity`. Respuesta **401 en 3.029 ms**; `usado_en=NULL`, código invalidado |
| **6. Contención con colaboradores, LC2-01** | **APROBADO** | Con `LOCK TABLE colaboradores IN EXCLUSIVE MODE` todavía retenido, cuenta existente: **401 en 302 ms**; inexistente: **401 en 311 ms**. Ambas respondieron antes de liberar la tabla |
| **7. lock_timeout** | **APROBADO** | Bloqueo consultivo retenido hasta después de recibir la respuesta. `verificar` respondió **401 en 5.007 ms**. Repetición adicional: **401 en 5.023 ms**, comparando la fila completa, hash, `xmin` y `ctid`: todo idéntico, sin escritura |
| **8. Revocación y vinculación al correo** | **APROBADO** | Sesión emitida por código y admitida por `requireAuth`. Con caché calentada y TTL 15 s, baja mediante `usuarios.cambiarEstado` real: **401 inmediato**; reactivar no revive el token. Cambio de correo mediante `usuarios.actualizar` real: **401 inmediato**. Código pedido antes de otro cambio, presentado con el correo nuevo: **401** |
| **9. Bitácora sin secretos y sin enumeración por solicitudes** | **APROBADO** | Inspeccionados **49 eventos**: 12 solicitudes, 12 envíos, 5 entradas y 20 fallos. Ningún detalle contenía códigos capturados, ninguna huella almacenada, secuencias de seis dígitos ni cadenas hexadecimales de 64 caracteres. Las únicas claves de detalle fueron `modo` y `motivo`. Pedir para inexistente, inactiva, sin rol o dominio no permitido añadió **0 eventos y 0 envíos** |
| **10. Seed demo y e2e con códigos presentes** | **APROBADO** | `seed.py` real, ambos perfiles, cada uno con **1 código y 1 colaborador referenciado antes de ejecutarlo**. Ambas ejecuciones terminaron con salida **0**, códigos **0** y colaborador anterior **0**, sin error FK. Demo terminó con 10 colaboradores y 35 evaluaciones; e2e con 2 colaboradores y 0 evaluaciones |

Los 401 anteriores son el `status` de `AppError` del servicio/middleware real; no se levantó un servidor HTTP para estas sondas. El punto 8 comprobó autorización mediante `requireAuth`, no solo decodificación del JWT.

## Detalle reproducible

### 1. Migración

Se crearon dos bases vacías:

1. `correo_legado`: `schema.sql` de **17b07fe**, que no contiene `codigos_acceso`; después, dos aplicaciones de `2026-10-29-codigos-acceso.sql`.
2. `correo_actual`: `schema.sql` de **807df58**; después, una aplicación de esa migración.

Se compararon `information_schema.columns`, `pg_constraint` con `pg_get_constraintdef` y `pg_indexes`, incluyendo valores por defecto y nulabilidad. Resultado: ocho columnas idénticas:

`id, cedula, hash, creado_en, expira_en, intentos, usado_en, invalidado_en`.

Se obtuvieron seis restricciones: PK, FK y cuatro CHECK:

- `octet_length(hash) = 32`;
- `intentos BETWEEN 0 AND 5`;
- `expira_en > creado_en` y hasta diez minutos después;
- `usado_en IS NULL OR invalidado_en IS NULL`.

Dos índices, incluido el índice único parcial:

```sql
CREATE UNIQUE INDEX ux_codigo_acceso_vigente
ON public.codigos_acceso (cedula)
WHERE usado_en IS NULL AND invalidado_en IS NULL;
```

En ambas bases `app_rw` insertó, leyó, actualizó y eliminó una fila; ejecutó `nextval`. Se comprobó también la lectura real de `last_value`. Se verificó ausencia de privilegios de tabla y secuencia para `analytics_ro`, además de las denegaciones reales 42501.

### 2. Rechazos mediante psql

Con `psql -p 55457 -U postgres -d correo_actual -v ON_ERROR_STOP=1`, las sentencias se ejecutaron dentro de subtransacciones de una sonda `DO`; cada excepción se capturó únicamente para comprobar el SQLSTATE esperado. Si una sentencia se hubiera aceptado o hubiera devuelto otro código, la sonda habría fallado.

Salida observada:

```text
P2 hash31 -> SQLSTATE 23514 (rechazo esperado)
P2 intentos6 -> SQLSTATE 23514 (rechazo esperado)
P2 vigencia11 -> SQLSTATE 23514 (rechazo esperado)
P2 usado_e_invalidado -> SQLSTATE 23514 (rechazo esperado)
P2 segundo_vigente -> SQLSTATE 23505 (rechazo esperado)
DO
```

### 3–4. Concurrencia real

Las llamadas se lanzaron con `Promise.allSettled`, usando el pool real de diez conexiones de `config/db.js`. No se serializaron en el arnés ni se reemplazó `db.tx`.

```js
await Promise.allSettled(Array.from({ length: 10 }, () =>
  servicio.verificar(correoSintetico, codigoCorrecto)));

await Promise.allSettled(Array.from({ length: 5 }, () =>
  servicio.verificar(correoSintetico, codigoIncorrecto)));

await Promise.allSettled(Array.from({ length: 5 }, () =>
  servicio.procesarSolicitud(correoSintetico)));
```

El código correcto se obtuvo del mensaje capturado en memoria, no se sustituyó el generador ni se insertó a mano una huella para estas pruebas. Se contrastaron los resultados con las filas persistidas y el número de eventos de entrada.

### 5–7. Esperas y reloj real

La conexión retenedora fue distinta de las conexiones del servicio:

```sql
BEGIN;
SELECT pg_advisory_xact_lock(
  hashtextextended('codigo-acceso:' || lower('activa@prueba.invalid'), 0)
);
-- Ejecutar verificar concurrentemente desde app_rw.
-- Punto 5: liberar a los 3 s; punto 7: mantener hasta obtener el rechazo.
COMMIT;
```

Para el punto 5, antes de tomar el bloqueo se ajustó exclusivamente la fila sintética:

```sql
WITH reloj AS (SELECT clock_timestamp() AS t)
UPDATE codigos_acceso
SET creado_en = reloj.t - interval '599 seconds',
    expira_en = reloj.t + interval '1 second'
FROM reloj
WHERE cedula = 'CORREO'
  AND usado_en IS NULL AND invalidado_en IS NULL;
```

Se confirmó `wait_event_type='Lock'` de `app_rw` en `pg_stat_activity`. En el punto 7 la respuesta llegó mientras el bloqueo seguía retenido; se compararon antes/después los campos de estado, fechas y contador. Se repitió después con otra cuenta sintética y un código válido, comparando `SELECT *, xmin::text, ctid::text`: respuesta 401 en 5.023 ms, fila completa, hash, versión y ubicación idénticos. Esta segunda comparación comprueba también que no hubo una escritura que dejara los mismos valores visibles.

Para el punto 6 se retuvo `LOCK TABLE colaboradores IN EXCLUSIVE MODE` hasta completar ambas verificaciones. El piso de 300 ms no se alteró; los tiempos 302/311 ms muestran que ninguna esperó a la liberación. Son dos mediciones de contención funcional, no un análisis estadístico de canales temporales.

### 8. Revocación con caché normal

Además de una sonda de generación con caché desactivada, se repitió el recorrido relevante en un proceso nuevo con **TTL 15 s**, calentando la caché mediante `requireAuth` antes de cada cambio:

1. Entrar por código; middleware admite la sesión.
2. Desactivar mediante `usuarios.cambiarEstado`; middleware rechaza inmediatamente.
3. Reactivar mediante el mismo servicio; el token anterior sigue rechazado.
4. Entrar nuevamente; cambiar correo mediante `usuarios.actualizar`; middleware rechaza inmediatamente el token previo.
5. Pedir otro código, cambiar otra vez el correo y presentar el código con la nueva dirección: rechazo 401.

Se comprobó el incremento de `sesion_generacion`. Las operaciones de Usuarios fueron reales, con una cuenta administradora sintética. La sonda no presupone invalidación inmediata de caché para SQL externo: ese camino tiene la ventana documentada del TTL.

### 9. Bitácora

Distribución final de eventos inspeccionados:

```text
codigo_acceso_solicitado: 12
codigo_acceso_enviado:    12
login_correo:             5
login_correo_fallido:    20
Total:                  49
```

Los fallos usan motivos técnicos como `sin_codigo`, `incorrecto` o `vencido`; esos textos no son códigos de acceso. Una primera aserción del arnés buscaba también la palabra «codigo» y marcó un falso positivo por esos motivos. Se corrigió **solo la sonda en memoria**, comprobando códigos concretos, huellas, patrones de secreto y claves permitidas; no se cambió la aplicación.

Las cuatro solicitudes sin acceso devolvieron `{ generado: false, motivo: 'sin_acceso' }`, con delta cero de bitácora y envíos. Las verificaciones de cuentas inexistentes sí generan el evento de fallo previsto; no se confundieron con solicitudes.

### 10. Ejecución completa del seed

Se ejecutó el `seed.py` de 807df58 en un contenedor Python propio, conectado únicamente a PostgreSQL desechable. Se transmitieron `db/seed` y `analytics/app` mediante `git archive`; los archivos del host no se modificaron.

Se probaron ambos perfiles dos veces. En la repetición final se insertó y comprobó explícitamente una fila `FKAUDIT` y su código antes de cada ejecución:

| Base/perfil | Antes: códigos / referencia | Después: códigos / referencia | Resultado de la siembra |
|---|---|---|---|
| `correo_seed_demo` / demo | 1 / 1 | **0 / 0** | 10 colaboradores, 35 evaluaciones; salida 0 |
| `correo_seed_e2e` / e2e | 1 / 1 | **0 / 0** | 2 colaboradores, 0 evaluaciones; salida 0 |

El código de limpieza ejecutado elimina `codigos_acceso` antes de `colaboradores`; solo desactiva temporalmente el trigger append-only de bitácora, no la FK de códigos. La finalización con ambas filas presentes demuestra el vaciado sin violación referencial.

El perfil demo ejecutó también su preentrenamiento real con datos sintéticos: accuracy **0,9933**, 150 registros sintéticos y siete clasificados con distribución **2 mejora / 2 estable / 2 declive / 1 volatil**. El modelo se escribió únicamente dentro del contenedor. Se observó un aviso de pandas sobre el tipo de conexión DBAPI, sin fallo del seed. Ejecutar el perfil e2e no implicó levantar ni ejecutar la suite RBAC.

## Huellas de las fuentes verificadas

SHA-256 del contenido del objeto Git, no de una copia de trabajo que pueda cambiar:

| Fuente | SHA-256 |
|---|---|
| `backend/src/services/loginCorreo.service.js` | `c9891431129230c1730611db99a11421a6da437585a085018992154521e928e2` |
| `backend/src/utils/codigoAcceso.util.js` | `38ace9224930249cbf1b24e3a7742e44ddaa249ae115ea3d88a0085f6425eed7` |
| `backend/src/config/db.js` | `e97bbd474fd5a60c487bc967efc27fc1c4c1e7735c0a9ddbd7ab2499fd65a35e` |
| `backend/src/middleware/auth.js` | `b3438855563e877fd722fe5d17eae8d744901db432c97ec47737e608a8c876f1` |
| `db/schema.sql` | `fb4770c04cfd538a549c302bd6a84aacb4c8ef4c46c9286d1a632761af0648d4` |
| `db/migraciones/2026-10-29-codigos-acceso.sql` | `7654df4ac04a4f24f0da2507ba1cba518bc831255a8940c462bfaa14a512ec5c` |
| `db/seed/seed.py` | `c65003d81d0cba62d37a104a5b4aa668ae113295293023872be466d28becdcc9` |

## Cierre

No se modificaron ni repararon fuentes. No se ejecutaron `npm test`, build, `test:rbac`, migraciones sobre bases existentes del proyecto ni cambios de `.env`. La evidencia procede de sondas nuevas contra PostgreSQL real, no de dar por válidos los resultados anteriores.

Los dos contenedores de verificación y el volumen PostgreSQL se retiran al terminar. El informe es el único archivo creado en el host. **Sin commit.**
