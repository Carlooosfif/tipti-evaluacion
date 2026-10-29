# Revisión independiente: destinatarios-permitidos-verificacion

Fecha: **2026-10-29**. HEAD: `94da212acea0984a0ec4db5e2dfad152843f0bbb`.

Alcance: cambios sin commitear contra ese HEAD, exclusivamente las correcciones de DP-01 y DP-02. Se identificaron con `git status --short`, `git diff HEAD` y lectura de los archivos nuevos pertinentes. Se excluyeron expresamente los dos archivos de frontend y no se repitió la revisión del resto de la tarea original.

## Foco solicitado (literal)

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> SEGUNDA PASADA: verificar SOLO las correcciones de los hallazgos DP-01 y DP-02 de docs/revisiones/2026-10-29-destinatarios-permitidos.md (ignorar frontend/src/pages/Dashboard.jsx y frontend/package-lock.json, de otra tarea). No re-revisar el resto.
> - DP-01: backend/src/utils/destinatariosPermitidos.util.js (correoSimple: parte local y dominio estrictos, aplicada a las entradas de la lista y al destinatario). Comprobar si alguna entrada o destinatario aceptado puede producir en el sobre SMTP de nodemailer una direccion distinta de la comprobada (comentarios, grupos, comillas, escapes, controles, Unicode, longitudes, mayusculas), y si el test nuevo con servidor SMTP local en backend/tests/destinatariosPermitidos.test.js prueba de verdad la equivalencia con el RCPT TO.
> - DP-02: backend/src/config/validar.js (revisarDestinatarios en produccion), docker-compose.yml, .env.example y docs/despliegue.md: el contrato pasa a ser "en produccion debe estar vacia" (no "ausente", porque el compose la inyecta siempre). Comprobar coherencia entre codigo, compose, documentacion y tests, y que un valor no vacio en produccion siga abortando.

## Resultado

**1 hallazgo: 0 críticos, 0 altos, 1 medio, 0 bajos.** DP-01 queda parcialmente corregido: se bloquean las sintaxis originales, pero Unicode todavía permite desacuerdo entre la dirección comprobada y el sobre SMTP. DP-02 cumple el contrato nuevo en los casos ejecutados.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| DPV-01 (residual de DP-01) | Media | Convertir Unicode a minúsculas antes de validarlo autoriza un destinatario distinto | Ejecutado: lista `k@gmail.com`, `permitido("\u212a@gmail.com")=true` y `RCPT TO:<K@gmail.com>` con Nodemailer real |

## DPV-01 — Unicode elude la sintaxis ASCII antes del envío

**Severidad:** media.

**Ubicación:** `backend/src/utils/destinatariosPermitidos.util.js:76`; mismo problema en las entradas, línea 48. El servicio entrega el original a Nodemailer en `backend/src/services/correo.service.js:184`. La comprobación del test está en `backend/tests/destinatariosPermitidos.test.js:250`.

**Reproducción ejecutada:** desde `backend/`, este script se pasó por stdin a `node` mediante un here-string de PowerShell (`@' ... '@ | node`). No escribe archivos ni consulta la base; cierra el servidor al terminar.

```js
const net = require('net');
const server = net.createServer(s => {
  s.write('220 audit ESMTP\r\n');
  let buf = '', data = false;
  s.on('data', b => {
    buf += b;
    while (buf.includes('\r\n')) {
      const i = buf.indexOf('\r\n'), l = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (data) {
        if (l === '.') { data = false; s.write('250 ok\r\n'); }
        continue;
      }
      if (/^RCPT/i.test(l)) console.log(l);
      if (/^EHLO/i.test(l)) s.write('250-audit\r\n250 SMTPUTF8\r\n');
      else if (/^DATA/i.test(l)) { data = true; s.write('354 go\r\n'); }
      else if (/^QUIT/i.test(l)) s.end('221 bye\r\n');
      else s.write('250 ok\r\n');
    }
  });
});
server.listen(0, '127.0.0.1', async () => {
  Object.assign(process.env, {
    NODE_ENV: 'development', SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(server.address().port), SMTP_SECURE: 'false',
    SMTP_DESTINATARIOS_PERMITIDOS: 'k@gmail.com'
  });
  try {
    const c = require('./src/services/correo.service');
    for (const para of ['k@gmail.com', '\u212a@gmail.com']) {
      console.log(JSON.stringify({ para, permitido: c.permitido(para) }));
      console.log(await c.enviar({ para, asunto: 'audit', cuerpo: 'audit' }));
    }
  } catch (e) { console.log(e.code, e.message); }
  finally { server.close(); }
});
```

Salida observada:

```text
{"para":"k@gmail.com","permitido":true}
RCPT TO:<k@gmail.com>
{ modo: 'smtp' }
{"para":"K@gmail.com","permitido":true}
RCPT TO:<K@gmail.com>
{ modo: 'smtp' }
```

También se ejecutó `interpretarLista('\u212a@gmail.com')`: devuelve cero errores. Con una lista de dominio `safe.test`, `destinatarioPermitido('\u212a@safe.test', ...)` devuelve `true`; el compositor real conserva `K@safe.test` en el sobre. Estos últimos son ensayos del parser/compositor, no conversaciones SMTP adicionales.

**Causa comprobada por lectura y ejecución:** `toLowerCase()` convierte U+212A (signo Kelvin) en `k` antes de llamar a `correoSimple`. El original no cumple la expresión ASCII, pero el normalizado sí. `enviar` pasa el original como `to`; Nodemailer conserva Unicode en la parte local (`node_modules/nodemailer/lib/mime-node/index.js`, `_normalizeAddress`). No es una diferencia ordinaria entre mayúsculas ASCII: se autoriza un carácter expresamente ajeno a la sintaxis simple declarada.

**Impacto concreto:** una lista exacta formada únicamente por ASCII permite emitir un sobre con una parte local Unicode no declarada. Se comprobó aceptación por el SMTP desechable, no entrega a Gmail ni existencia de ese buzón. Si el receptor distingue esas partes locales, puede entregar a otro buzón; si no las admite, el envío puede fallar después de haber superado la barrera. No se demostró cambio a un dominio ajeno. En producción el filtro no se aplica; el defecto afecta a la protección de los envíos de prueba.

**Evaluación del test nuevo:** sí utiliza Nodemailer real, un socket local y captura comandos efectivos; sus dos envíos y tres rechazos están comprobados. Sin embargo, reduce a minúsculas todo el `RCPT TO` antes de compararlo y solo ejercita destinatarios ASCII. Esa comparación también transforma `K` en `k` y podría ocultar este caso si se añadiese sin cambiar la aserción. Acredita los casos actuales, no equivalencia general.

**Corrección propuesta:** rechazar caracteres fuera del alfabeto ASCII admitido antes de cualquier conversión a minúsculas, tanto en la lista como en el destinatario. Mantener una única representación validada para la comparación y el sobre. Añadir negativos para U+212A en ambos caminos y una prueba SMTP que conserve la parte local al verificar el comando; si se compara sin distinguir mayúsculas por contrato, restringir primero explícitamente a ASCII. No se ha aplicado ninguna corrección en esta revisión.

## Lo comprobado sin hallazgos

- **DP-01, sintaxis original:** ejecución independiente del utilitario y del compositor para comentarios, grupos, comillas, barra inversa, NUL, CRLF interno, puntos consecutivos y puntos inicial/final: los 9 casos se rechazan como entradas y destinatarios. Se verificaron también etiquetas con guion inicial/final, subdominio ajeno a la entrada exacta y dominio con `é`: los dos primeros y el Unicode dan errores; el subdominio es una entrada válida por sí misma pero no coincide con `safe.test`. El compositor confirma que varias de las sintaxis rechazadas sí habrían cambiado la dirección.
- **Longitudes y mayúsculas, ejecución:** parte local de 65 caracteres rechazada; 64 aceptada y conservada en el sobre del compositor. `A_B%+C-D@SAFE.TEST` se acepta y genera `A_B%+C-D@safe.test`, coherente con el contrato de comparación sin distinguir mayúsculas. Los dominios no tienen límites de etiqueta/longitud total: se aceptaron uno con etiqueta de 64 caracteres y otro de 260 caracteres; el compositor los conservó exactamente. No se observó transformación de destinatario por longitud y no se eleva esta aceptación a un hallazgo independiente de seguridad; no se probó entrega de esos dominios.
- **Test SMTP del repositorio, ejecutado:** dos direcciones simples producen los dos `RCPT TO` esperados y tres variantes con comentarios/grupos se rechazan sin añadir destinatarios al servidor. Pasó con Nodemailer real; no se aceptó el comentario del test como sustituto de su ejecución.
- **DP-02, ejecución de arranque real:** seis procesos Node independientes importaron `./src/config/env` con entorno de producción válido y cada variante de la lista. Ausente, `''` y `'   '` terminaron con código 0 e imprimieron `ARRANCO`. `'miempresa.com'`, `',x'` y `','` terminaron con código 1 sin imprimir `ARRANCO`. El script usó `spawnSync(process.execPath, ['-e', "require('./src/config/env');console.log('ARRANCO')"], { env, encoding: 'utf8' })`, pasando el entorno válido del test de producción y sustituyendo únicamente la lista. No se conectó a SMTP externo ni a PostgreSQL. Las aserciones de Jest confirman además que el error de validación corresponde a `SMTP_DESTINATARIOS_PERMITIDOS` para lista válida e inválida no vacías.
- **DP-02, coherencia por lectura completa:** `validar.js` rechaza contenido tras `trim()` en producción; `env.js` valida antes de exportar configuración. Compose interpola siempre `${SMTP_DESTINATARIOS_PERMITIDOS:-}`. `.env.example` exige vacía y dice que con valor falla; `docs/despliegue.md` explica expresamente vacía frente a ausente. Las aserciones nuevas prueban vacío y espacios. Quedan el comentario del utilitario (línea 70) y el título del test (línea 122) con la expresión antigua «no puede existir»: son textos desactualizados, no una contradicción operativa del contrato nuevo.
- **Arquitectura, inferencia por lectura:** no se identificó contradicción con las decisiones bloqueadas de `CLAUDE.md` dentro de estas dos correcciones. La validación se mantiene centralizada y el rechazo de configuración se produce al importar, antes del arranque del servicio. No se volvió a evaluar la arquitectura de las demás modificaciones.

## Validación realizada y límites

Se ejecutaron `git status --short`, `git diff HEAD`, `git rev-parse HEAD`, búsquedas `rg`, y lecturas completas con `Get-Content -Encoding utf8` del utilitario, su test, `validar.js`, Compose, `.env.example`, `docs/despliegue.md`, `correo.service.js`, `env.js`, `CLAUDE.md` y el informe previo. Se consultó además el normalizador de direcciones instalado de Nodemailer y `backend/package.json`.

El inventario inicial tenía **13 archivos modificados y 4 nuevos**: los dos frontend excluidos; `.env.example`, `env.js`, `validar.js`, `correo.service.js`, `outbox.consumidor.js`, `notificaciones.util.js`, `outbox.test.js`, README de migraciones, schema, Compose y despliegue; nuevos utilitario, test, migración e informe previo. Se examinó el diff para delimitar las correcciones. La lectura y evaluación completas se limitaron a los archivos pertinentes de esta segunda pasada y sus dependencias; no se reabrió la revisión del SQL, consumidor ni resto de outbox.

| Comando/prueba | Resultado |
|---|---|
| Desde `backend/`: `npm test -- --runInBand --coverage=false destinatariosPermitidos.test.js` | Código 0; 1/1 suite, 55/55 tests; 0 snapshots; 0,512 s de Jest |
| Desde `backend/`: `npm test -- --runInBand --coverage=false config.validar.test.js` | Código 0; 1/1 suite, 49/49 tests; 0 snapshots; 0,444 s de Jest |
| Script SMTP independiente por stdin | Dos envíos aceptados; dos `RCPT TO` capturados; desacuerdo Unicode reproducido |
| Script de arranque con seis procesos independientes | Tres importaciones permitidas y tres abortadas |
| Script utilitario/compositor de 19 entradas y dos dominios largos adicionales | Resultados descritos arriba; discrepancia Unicode y conservación de las direcciones largas |

**Total Jest: 104/104 tests, 2/2 suites.** Se desactivó cobertura para evitar generar artefactos dentro del repositorio. No se ejecutó la suite completa, build de frontend ni `test:rbac`: esta segunda pasada se restringe a dos correcciones de backend/configuración. No se levantó Docker, no se aplicaron migraciones ni se cambió la base de desarrollo. La interpolación y comportamiento de Compose se infieren del YAML, no de un contenedor ejecutado. No se verificaron SMTP externo, TLS ni entrega final a buzones. Unicode se probó con casos concretos, no con una enumeración exhaustiva.

Los scripts se ejecutaron por stdin, sin temporales en disco; el servidor SMTP se cerró al finalizar. El estado Git después de las ejecuciones conservaba los mismos 17 archivos iniciales. El único archivo creado deliberadamente por la revisión es este informe.
