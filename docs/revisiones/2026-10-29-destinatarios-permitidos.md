# Revisión independiente: destinatarios-permitidos

Fecha: 2026-10-29. HEAD: `94da212acea0984a0ec4db5e2dfad152843f0bbb`.

Alcance: cambios sin commitear contra ese HEAD, identificados mediante `git status --short`, `git diff HEAD` y lectura de los archivos nuevos. Se excluyeron expresamente `frontend/src/pages/Dashboard.jsx` y `frontend/package-lock.json`. Se leyeron completos los 14 archivos del foco, además de `CLAUDE.md` y las dependencias necesarias (repositorio de outbox, normalización de errores, configuración e2e y parser de Nodemailer). No se tomaron los comentarios ni los tests como prueba de sus afirmaciones.

## Foco solicitado (literal)

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> SOLO la proteccion SMTP_DESTINATARIOS_PERMITIDOS (cambios sin commitear; ignorar frontend/src/pages/Dashboard.jsx y frontend/package-lock.json, que son de otra tarea). Archivos: backend/src/utils/destinatariosPermitidos.util.js (nuevo), backend/src/config/validar.js (revisarDestinatarios), backend/src/config/env.js, backend/src/services/correo.service.js (permitido y barrera en enviar), backend/src/services/outbox.consumidor.js y backend/src/utils/notificaciones.util.js (motivo destinatario_no_permitido), db/schema.sql y db/migraciones/2026-10-29-outbox-destinatario-no-permitido.sql (CHECK de motivos) y su README, docker-compose.yml, .env.example, docs/despliegue.md, y los tests backend/tests/destinatariosPermitidos.test.js y el test nuevo de backend/tests/outbox.test.js.
> Revisar:
> - interpretacion de la lista: dominios y correos exactos, mayusculas, espacios, entradas invalidas, rechazo de dominios genericos completos (gmail.com, outlook.com, hotmail.com, yahoo.com, icloud.com), y si algun valor deja pasar mas de lo declarado (subdominios, direcciones con varios destinatarios, nombres visibles, caracteres raros, IDN).
> - validacion de arranque: fuera de produccion con SMTP real exige lista; hosts de captura; en produccion la variable prohibida; que el error no deje pasar un caso inseguro y no rompa desarrollo con Mailpit ni el modo consola ni la pila e2e.
> - que todo camino de envio quede cubierto (consumidor de la outbox y cualquier otro llamador de correo.service.enviar), que la cancelacion no se reintente, que la bitacora y los logs no expongan el destinatario, y el orden de los motivos de cancelacion.
> - el CHECK y la migracion: idempotencia sobre base nueva y migrada, DROP + ADD en transaccion, coherencia con MOTIVOS_CANCELACION, efecto sobre filas existentes y sobre la migracion anterior 2026-10-28-outbox-destinatario.sql.
> - la documentacion de Zoho y de como alternar Mailpit / servidor real.
> - si los tests prueban de verdad la proteccion.

## Resultado

**2 hallazgos: 0 críticos, 0 altos, 1 medio y 1 bajo.** La protección cubre los caminos actuales, pero su comparación textual puede autorizar un buzón distinto al que finalmente usa SMTP; además, la prohibición de la variable en producción no verifica su presencia.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| DP-01 | Media | Correos exactos admiten sintaxis que Nodemailer transforma en otro destinatario | Ejecutado: `enviar()` contra SMTP local emitió `RCPT TO:<victim@gmail.com>` aunque ese buzón daba `permitido=false` |
| DP-02 | Baja | Producción acepta la variable definida vacía o con espacios | Ejecutado: `validarConfiguracion()` devuelve cero errores en ambos casos |

## DP-01 — La dirección autorizada y el destinatario SMTP pueden diferir

**Severidad:** media. **Ubicación:** `backend/src/utils/destinatariosPermitidos.util.js:29`; uso en `backend/src/services/correo.service.js:170` y `backend/src/services/correo.service.js:184`.

**Reproducción ejecutada:** desde `backend/`, se pasó a `node` por entrada estándar el siguiente script (en PowerShell: `@' ... '@ | node`). Abre un servidor SMTP desechable en loopback, usa el `enviar()` real y cierra el servidor al terminar. No requiere base ni entrega mensajes a Internet.

```js
const net = require('net');
const server = net.createServer(s => {
  s.write('220 audit ESMTP\r\n');
  let buf = '', data = false;
  s.on('data', b => {
    buf += b;
    while (buf.includes('\r\n')) {
      const i = buf.indexOf('\r\n'), line = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (data) {
        if (line === '.') { data = false; s.write('250 ok\r\n'); }
        continue;
      }
      if (/^RCPT/i.test(line)) console.log(line);
      if (/^EHLO/i.test(line)) s.write('250 audit\r\n');
      else if (/^DATA/i.test(line)) { data = true; s.write('354 continue\r\n'); }
      else if (/^QUIT/i.test(line)) s.end('221 bye\r\n');
      else s.write('250 ok\r\n');
    }
  });
});
server.listen(0, '127.0.0.1', async () => {
  Object.assign(process.env, {
    NODE_ENV: 'development', SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(server.address().port), SMTP_SECURE: 'false',
    SMTP_DESTINATARIOS_PERMITIDOS: 'victim(comment)@gmail.com'
  });
  try {
    const c = require('./src/services/correo.service');
    console.log('permitido literal=', c.permitido('victim(comment)@gmail.com'),
                'permitido real=', c.permitido('victim@gmail.com'));
    console.log(await c.enviar({
      para: 'victim(comment)@gmail.com', asunto: 'audit', cuerpo: 'audit'
    }));
  } catch (e) { console.log(e.code, e.message); }
  finally { server.close(); }
});
```

Salida observada:

```text
permitido literal= true permitido real= false
RCPT TO:<victim@gmail.com>
{ modo: 'smtp' }
```

También se ejecutó `interpretarLista()` sobre `a:b@gmail.com`, `victim(comment)@gmail.com` y `x\u0000@gmail.com`: las tres entradas devolvieron `errores: []`. El parser instalado interpreta `a:b@safe.test` como un grupo cuyo buzón es `b@safe.test`, y elimina NUL de `x\u0000@safe.test`. No se ejecutó entrega SMTP para estas dos variantes; son evidencia del mismo desacuerdo entre parsers.

**Impacto concreto:** una lista de correos supuestamente exactos puede aceptar una entrada y entregar el mensaje a otro buzón textual que la propia lista rechaza. Se necesita una entrada especial en la lista y el destinatario correspondiente; no se demostró evasión de una lista formada exclusivamente por direcciones simples correctas ni envío a otro dominio desde una entrada de dominio. La reproducción prueba la barrera real del servicio; la propagación al consumidor se deduce de que usa la misma función `permitido` sobre `cuenta.correo`.

**Corrección propuesta:** definir y aplicar una sintaxis estricta de dirección simple tanto a las entradas como a los destinatarios, excluyendo comentarios, grupos, escapes y controles. Garantizar que la dirección validada sea exactamente la usada en el sobre SMTP, sin una segunda interpretación más permisiva. Añadir casos negativos para paréntesis, dos puntos y controles, y una prueba que inspeccione el destinatario efectivo del sobre. Los tests actuales de rechazo con Nodemailer simulado no comprueban esa equivalencia.

## DP-02 — La prohibición en producción verifica contenido, no presencia

**Severidad:** baja. **Ubicación:** `backend/src/config/validar.js:174` y `backend/src/config/validar.js:176`; contrato en `docs/despliegue.md:276`.

**Reproducción ejecutada:** se pasó a `node` desde `backend/` un entorno de producción válido y se compararon estos cuatro casos:

```js
const { validarConfiguracion } = require('./src/config/validar');
const base = {
  NODE_ENV: 'production', AUTH_MODE: 'google',
  GOOGLE_CLIENT_ID: '123456789-abcdef.apps.googleusercontent.com',
  JWT_SECRET: 'K7mQp2vR9xL4nT8wY3zB6cF1hJ5sD0gA7eU2iO9kM4pV',
  SERVICE_TOKEN: 'Z3xN8bV5cM2qW7eR4tY1uI6oP9aS0dF3gH8jK5lQ2wE7',
  DATABASE_URL: 'postgresql://app_rw:S3cr3t0Real@db:5432/tipti_eval',
  CORS_ORIGINS: 'https://evaluacion.miempresa.com',
  SMTP_HOST: 'smtp.zoho.com', SMTP_PORT: '587', SMTP_SECURE: 'false',
  SMTP_USER: 'e@miempresa.com', SMTP_PASS: 'x', SMTP_FROM: 'e@miempresa.com',
  APP_URL_PUBLICA: 'https://evaluacion.miempresa.com'
};
for (const valor of [undefined, '', '   ', 'miempresa.com']) {
  const env = { ...base };
  if (valor !== undefined) env.SMTP_DESTINATARIOS_PERMITIDOS = valor;
  console.log(JSON.stringify({
    definida: Object.hasOwn(env, 'SMTP_DESTINATARIOS_PERMITIDOS'), valor,
    errores: validarConfiguracion(env).map(e => e.variable)
  }));
}
```

Salida observada:

```json
{"definida":false,"errores":[]}
{"definida":true,"valor":"","errores":[]}
{"definida":true,"valor":"   ","errores":[]}
{"definida":true,"valor":"miempresa.com","errores":["SMTP_DESTINATARIOS_PERMITIDOS"]}
```

**Impacto concreto:** el arranque acepta una configuración prohibida por el foco y la documentación; una variable residual vacía no se detecta. No se observó limitación de correo ni evasión de permisos por ello: en producción el filtro se desactiva expresamente. Por eso la severidad es baja. El compose también inyecta siempre la variable vacía, de modo que la implementación y su comentario parecen asumir una política distinta a «no puede existir».

**Corrección propuesta:** verificar presencia de la propiedad en producción y omitir la variable del entorno de producción. Añadir pruebas de vacío y espacios. Si el contrato deseado admite vacíos, acordarlo y corregir explícitamente la documentación en vez de afirmar que cualquier definición impide arrancar.

## Lo comprobado sin hallazgos

- **Ejecución:** `npm test -- --runInBand` completó 35 suites y 1080 tests, todos aprobados, sin snapshots. Incluye las pruebas nuevas y las de outbox, configuración y transporte. Este resultado no descarta DP-01 ni DP-02: faltan sus entradas en la suite.
- **Ejecución:** con lista `safe.test,person@gmail.com`, se rechazaron subdominio, sufijo engañoso, dos destinatarios separados por coma y nombre visible; se aceptaron `x@safe.test` y `PERSON@GMAIL.COM`. La suite comprueba normalización de espacios y mayúsculas y rechazo de los cinco dominios genéricos completos; permite correos exactos de esos dominios.
- **Ejecución:** usando escapes Unicode para evitar la recodificación de PowerShell, `t\u00e9st.com` se rechazó y `xn--tst-bma.com` se aceptó como dominio literal. No se encontró ampliación del dominio por IDN en los casos examinados. No se probó una enumeración exhaustiva de Unicode.
- **Ejecución en tests:** SMTP real sin lista aborta incluso al importar `correo.service`; lista inválida aborta aunque se use Mailpit; solo comas equivale a lista vacía. Mailpit y consola arrancan sin lista. Producción rechaza listas no vacías. Los hosts de captura enumerados se reconocen sin distinguir mayúsculas.
- **Lectura y tests ejecutados:** el consumidor recibe el correo vigente, aplica primero inexistencia, inactividad, permiso y vigencia, y después la lista. La nueva prueba cancela sin llamar a `enviar`, elimina el reclamo, audita el motivo sin el correo y vuelve a procesar tras una hora sin reenviar. La base está simulada en esa prueba: no acredita un COMMIT real.
- **Lectura y búsqueda `rg`:** el único llamador de `correo.enviar` en `backend/src` es el consumidor. La barrera de `enviar` precede a consola y transporte. `enviarConPlazo` está exportado para pruebas y no tiene otros llamadores de aplicación; no se afirma que esa función auxiliar aplique por sí sola la lista.
- **Lectura y tests ejecutados:** la cancelación audita clave, tipo, cédula, intentos y motivo; los logs del consumidor usan códigos y contadores. El error de la barrera no contiene la dirección. Las pruebas de errores SMTP y fallo de registro confirman redacción en esos caminos. Esto no constituye una garantía sobre cualquier log de configuración inválida, cuyos mensajes incluyen entradas de la lista.
- **Inferencia por lectura de SQL:** schema y migración contienen exactamente los nueve motivos de `MOTIVOS_CANCELACION` (también contrastados por el test). El motivo nuevo cabe en `VARCHAR(30)` (25 caracteres, comprobados con Node). La migración ejecuta `DROP IF EXISTS` y `ADD` dentro de `BEGIN`/`COMMIT`; preserva todos los motivos anteriores y no actualiza filas. Se deduce que filas válidas bajo el CHECK anterior siguen siendo válidas y que repetir la migración, o aplicarla tras schema nuevo, conserva el CHECK. No se ejecutó PostgreSQL para confirmarlo.
- **Inferencia por lectura:** aplicar primero `2026-10-28-outbox-destinatario.sql` y luego la nueva migración amplía el CHECK. Reaplicar la anterior con el CHECK nuevo ya presente no lo sustituye, porque usa `IF NOT EXISTS`; sus actualizaciones preservan estados históricos. La nueva migración exige que exista la tabla y la columna de la anterior; no sustituye esa migración.
- **Lectura:** el compose transmite la lista; la pila e2e independiente fija SMTP vacío y no transmite la lista. Se deduce que esta protección no cambia su arranque habitual. No se levantaron contenedores.
- **Documentación contrastada:** hosts personal/gratuito y organización de pago, puertos 465/587, alias de la cuenta autenticada y contraseña de aplicación con 2FA coinciden con la [documentación oficial SMTP de Zoho](https://www.zoho.com/mail/help/zoho-smtp.html), consultada durante esta revisión. No se pudo corroborar la entrega histórica que afirma `docs/despliegue.md`; esa afirmación no se usó como evidencia. Cambiar `.env` y recrear backend sin perfil `dev` concuerda con la interpolación del compose y evita invocar el seed del perfil.
- **Arquitectura:** no se identificó contradicción adicional con decisiones bloqueadas de `CLAUDE.md`: se conserva la identidad por cédula, resolución del contacto vigente, auditoría transaccional y envío fuera de transacción. DP-01 sigue siendo un defecto de la nueva barrera de seguridad.

## Validación realizada y límites

Comandos ejecutados: `git status --short`, `git diff HEAD`, `git rev-parse HEAD`; `rg --files` y búsquedas `rg -n` de caminos de envío y ubicaciones; `Get-Content -Encoding utf8` para lectura completa de archivos del foco y dependencias; scripts `node` por stdin para comparación de parsers, lista, producción e IDN; servidor SMTP local y `enviar()` real reproducidos en DP-01; consulta web de la documentación oficial de Zoho.

Resultados de comprobaciones generales:

| Comando | Resultado |
|---|---|
| `cd backend; npm test -- --runInBand` | Código 0; 35/35 suites, 1080/1080 tests, 0 snapshots; 42,687 s reportados por Jest |
| `cd frontend; npm run build` | Código 1; 2 errores de esbuild: acceso denegado al directorio ancestro y resolución de `vite.config.js`; no acredita defecto del cambio SMTP |
| `docker version --format '{{.Server.Version}}'` | Acceso denegado a configuración Docker y API `docker_engine`; servidor no accesible |

No se ejecutó `npm run test:rbac`, ni se modificó la base de desarrollo, ni se aplicaron migraciones. Idempotencia, rollback de DDL, validación de filas existentes y compatibilidad entre migraciones se revisaron por lectura, no contra PostgreSQL. No se verificó entrega con credenciales de Zoho, STARTTLS externo ni recepción en buzones. Los casos de parser y la conversación SMTP local se ejecutaron sin crear scripts o datos temporales en disco; el servidor se cerró al finalizar. `npm test` genera sus artefactos habituales de cobertura; no se editaron fuentes, pruebas, configuración ni datos. El único archivo de revisión escrito deliberadamente es este informe. El estado Git al terminar las comprobaciones conservaba los mismos cambios iniciales, antes de añadir este informe.
