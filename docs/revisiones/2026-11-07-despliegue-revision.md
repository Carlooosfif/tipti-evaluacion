# Revisión independiente — despliegue Windows + Cloudflare Tunnel

- **Fecha:** 2026-11-07.
- **Alcance:** rama `feat/despliegue` (cambios sin commitear sobre `4927918`),
  implementada por Codex. Revisado contra
  [el plan](2026-11-07-despliegue-plan.md), [el resultado](2026-11-07-despliegue-resultado.md)
  y `CLAUDE.md`. Archivos leídos completos: `docker-compose.prod.yml`, `deploy/*`
  (runner, cargador demo, scripts PowerShell, Dockerfiles, pruebas), los cinco
  `.dockerignore`, `.gitignore`, `.env.prod.example`, la parte nueva de
  `docs/despliegue.md`, y como dependencias `backend/src/config/validar.js` y
  `env.js`, el final de `db/schema.sql` (roles), las migraciones y el
  adaptador de la fuente corporativa.
- **Decisión que se aplicó:** FP-04 de
  `docs/revisiones/2026-11-07-fases-periodo.md` (otra carpeta): el runner debe
  negarse, antes de aplicar nada, a adoptar una base con datos y sin
  `deploy_control`, explicando el procedimiento soportado.
- **Restricciones respetadas:** sin cambios en `backend/src`, `frontend/src` ni
  `db/` (`git status` sobre ellos: vacío). No se levantaron la pila de
  desarrollo ni `tipti-prod-prueba`; las pruebas usaron dos proyectos propios y
  desechables (`tipti-prod-revision`, `tipti-prod-revision2`) con `.env` fuera
  del repositorio, sin túnel, y sin otra prueba de PostgreSQL en curso. Sin commit.

## Resultado

**11 hallazgos: 0 críticos, 0 altos, 4 medios y 7 bajos. Los 11 están
corregidos**; uno de ellos (R-11) apareció en mi propia corrección durante el
ensayo y quedó corregido antes de cerrar. Los seis puntos de foco sin defecto
se listan al final con su evidencia.

## Tabla hallazgo → veredicto → corrección → test

| ID | Sev. | Hallazgo | Veredicto | Corrección | Test / evidencia |
|---|---|---|---|---|---|
| R-01 | Media | **FP-04.** El runner adoptaba cualquier base con `config_empresa` y `colaboradores` aunque no tuviera `deploy_control`: creaba el registro y aplicaba **todas** las migraciones como pendientes | Confirmado (ejecutado) | `migrate()` mira el catálogo antes de nada: si la base no está vacía y no existe `deploy_control.migrations`, lanza `MENSAJE_ADOPCION` **antes** de crear roles, esquema o registro. «Vacía» pasa a significar sin objetos en `public` (tablas, funciones, tipos) y sin esquemas propios | `test_existing_data_without_control_is_not_adopted`: base `tipti_test_adopcion` con tablas y una fila → mensaje exacto, sin `deploy_control`, sin `formatos` y la fila intacta, también con `permitir_pendientes` (camino de `update`). **Con el runner mutado sin la comprobación, el test falla** (ERROR: el runner viejo empezó a aplicar SQL). `test_adoption_message_explains_supported_procedure` |
| R-02 | Media | El procedimiento que el mensaje de FP-04 tiene que indicar **no existía**: `restaurar.ps1` solo restauraba en `tipti_restore_*`, y la guía para una «PC nueva» (inicializar la pila y restaurar) dejaba los datos en una base que la app nunca usa | Confirmado (lectura) | `restaurar.ps1 -EnInstalacionVacia`: checksum; exige `TABLE deploy_control migrations` en el índice del dump **antes** de escribir; comando nuevo `preparar-restauracion` del runner (bajo el bloqueo: base vacía, app sin conectar, roles con las claves del `.env` de destino); `pg_restore --single-transaction`; REVOKE TEMPORARY. Guía: sección «Trasladar o recuperar una instalación» | Unitarias: `test_prepare_restore_refuses_database_in_use`, `test_prepare_restore_accepts_only_empty_database` (también rechaza un `ENUM` suelto). **Ensayo real:** respaldo del proyecto 1 (bootstrap + demo) → proyecto 2 con volúmenes y **las cinco claves distintas** → 35 evaluaciones y 12 registros de control → `up` estricto: «11 verificadas, 0 aplicadas», cuatro servicios healthy, `/api/health` y `/api/config-empresa` 200 |
| R-03 | Media | `up`, `bootstrap`, `demo` y un `docker compose up` directo **aplicaban migraciones pendientes sin respaldo**. El plan exige «Respaldo adicional obligatorio antes de migrar», pero solo `update` respaldaba y nada impedía migrar con `up` tras un `git pull` | Confirmado (lectura) | Opción `migrate --sin-pendientes`, comando **por defecto** del servicio `migrate`: inicializa una base vacía o verifica una al día; con pendientes sobre datos, se detiene y pide `update`. Solo `ejecutar.ps1 update` (tras `respaldar.ps1`) pasa `migrate` a secas | `test_pending_migration_rejected_outside_update` (**falla con el runner mutado**: «ValueError not raised»). `test_empty_database_initialises_in_strict_mode` (base nueva: 12 registros, 0 colaboradores, segunda pasada inocua). **CLI:** el servicio por defecto con un SQL de prueba montado → código 1, mensaje «Hay 1 migración(es) pendiente(s)… update», tabla de prueba inexistente, control sigue en 12. `update` real: respaldo + «0 aplicadas» + pila sana |
| R-04 | Media | `bootstrap` con otras `BOOTSTRAP_*` (un `.env` editado) **creaba un segundo superadministrador** o administrador: la colisión solo se buscaba por la cédula y el correo nuevos. El superadmin solo debe existir por esta vía | Confirmado (lectura) | Huella SHA-256 de las identidades en `deploy_control.operations('bootstrap')`. Misma huella: inocuo. Distinta: se niega. Sin huella (bases anteriores): se niega si ya hay cuentas de sistema que no son las pedidas | `test_bootstrap_repeat_is_noop_and_other_identities_rejected`: repetir no cambia el número de cuentas de sistema; con otra cédula de admin → «otras identidades» y el conteo sigue igual. (No se ejecutó con mutación) |
| R-05 | Baja | Los `.ps1` estaban en UTF-8 **sin BOM**: Windows PowerShell 5.1, el `powershell.exe` de Windows 11, los lee como ANSI y los mensajes salían corruptos («invÃ¡lido»). No rompía el análisis: no hay bytes que 5.1 tome por comillas | Confirmado (bytes) | Los cuatro `.ps1`, con BOM UTF-8. La guía indica que funcionan en 5.1 y 7 | Análisis con 5.1.26100: 0 errores en los cuatro. **Todos los ensayos de esta revisión se ejecutaron con `powershell.exe` 5.1** (bootstrap, demo, up, update, down, respaldo, restauración); los mensajes de error salen con tildes correctas |
| R-06 | Baja | `Assert-OutsideRepo` usaba `[IO.Path]::GetFullPath`, que resuelve contra el directorio del **proceso**, no contra la ubicación de PowerShell: `-Destino respaldos` tras un `cd` acababa en otra carpeta y la comprobación «fuera del repo» miraba otra ruta | Confirmado (lectura) | `Resolve-TiptiPath` con `GetUnresolvedProviderPathFromPSPath` | `respaldar.ps1 -Destino rel-respaldos`, ejecutado tras `Set-Location` a otra carpeta: el dump y su `.sha256` quedaron en esa carpeta |
| R-07 | Baja | `respaldar.ps1` renombraba a `.dump` y **después** escribía el `.sha256`: un fallo entre ambos dejaba un respaldo visible que `restaurar.ps1` no acepta | Confirmado (lectura) | Checksum sobre el `.partial`, `.sha256` y luego el renombrado | Tres respaldos de esta revisión, con `.sha256`, aceptados por `restaurar.ps1` (sin prueba de fallo inducido) |
| R-08 | Baja | Con la clave de `app_rw`/`analytics_ro` del `.env` distinta de la del rol, el runner decía solo «error PostgreSQL conexión». Además, esa conexión de comprobación (como `app_rw`) podía seguir en `pg_stat_activity` un instante y disparar «Detener backend» | Confirmado (lectura); la carrera, inferida | Mensaje que nombra la variable y dice que no se rota (sin el texto de libpq). `require_stopped` espera hasta 5 s a que desaparezcan las sesiones | `test_migration_rejected_with_app_connection` sigue pasando (con una conexión real abierta falla tras la espera). El mensaje de clave distinta no tiene test |
| R-09 | Baja | El filtro del runner rechazaba `DELETE` y `TRUNCATE` de nivel superior, pero no `DROP TABLE`/`SCHEMA`/`DATABASE`/`OWNED` | Confirmado (lectura) | Se rechazan también `DROP TABLE/SCHEMA/DATABASE/OWNED/SEQUENCE/MATERIALIZED`; `DROP TRIGGER/INDEX/FUNCTION` siguen admitidos (las migraciones reales los usan). La guía declara el límite: no mira dentro de `DO` ni `ALTER … DROP COLUMN` | `test_destructive_top_level_rejected` (5 casos), `test_drop_of_rebuildable_objects_allowed`; las 11 migraciones reales siguen aplicándose |
| R-10 | Baja | La restauración aislada sin `--single-transaction` dejaba una base `tipti_restore_*` a medias si fallaba | Confirmado (lectura) | `--single-transaction` en los dos modos | Cubierto por el ensayo de R-02 (camino correcto); sin fallo inducido |
| R-11 | Baja | **Encontrado en mi corrección de R-02:** `-EnInstalacionVacia` sobre una base con datos se negaba sin tocar nada, pero **tras detener la app** | Confirmado (ensayo) | Lectura previa del catálogo **antes** de `Stop-TiptiApp`; la comprobación con autoridad sigue en `preparar-restauracion` | Repetido sobre el proyecto 2 en servicio: código 1, «no se restaura encima y la app no se detuvo», los cuatro servicios siguieron healthy; conteos intactos (35/11/3/12/2) |

## Puntos del foco sin defecto

| Punto | Evidencia |
|---|---|
| Puertos | Único `ports`: `127.0.0.1:${FRONTEND_PORT}:80`. En el proyecto 2 en marcha, `db` 5432, `backend` 4000 y `analytics` 8000 sin enlace al host. Métricas de cloudflared en `:2000`, solo dentro de la red `web` |
| Secretos en git | `.gitignore` ignora `.env.*` salvo las dos plantillas; `git ls-files` solo tiene `.env.example`. `.env.prod.example` sin valores. Las cadenas hex de `deploy/.test/demo.log` son digests de imágenes base, no secretos (y la carpeta está ignorada) |
| Secretos en capas | Ningún Dockerfile copia `.env`; los cinco `.dockerignore` lo excluyen; el Dockerfile de operaciones copia solo rutas concretas. El único build arg (`VITE_GOOGLE_CLIENT_ID`) es público y no se pasa en esta pila |
| Secretos en logs | El runner imprime solo `pgcode` en errores de PostgreSQL; el mensaje nuevo de R-08 omite el texto de libpq. Ningún script ejecuta `compose config`. **Límite asumido:** las claves y el token del túnel van como variables de entorno y se ven con `docker inspect` (es el modelo de configuración de Compose) |
| `validar.js` no se elude | Corre al importar `config/env.js`. Compose fija `NODE_ENV=production`, `AUTH_MODE=correo`, Zoho 465 con TLS, `SMTP_DESTINATARIOS_PERMITIDOS` y `DATOS_MUESTRA_HABILITADOS` vacías; el `.env.prod` solo se interpola, nunca se inyecta entero, así que no puede colar `NODE_TLS_REJECT_UNAUTHORIZED` ni otro `NODE_ENV`. `FUENTE_CORPORATIVA_PATH` inexistente hace que la sincronización responda 503 (`sincronizacion.service.js:57`): nunca hay bajas implícitas masivas |
| Runner sin borrados, fallo que bloquea la app | Sin `DELETE`/`TRUNCATE`/`DROP` en su código. Cada migración y su registro van en una transacción. `backend` y `analytics` dependen de `service_completed_successfully` y `ejecutar.ps1` corta en el primer código distinto de 0 (`Invoke-DockerChecked`). `test_failed_migration_has_no_effect_or_control_row` sigue pasando |
| Bootstrap y demo nunca automáticos | `tools` solo existe en el perfil `ops` y solo se invoca con `run`; `demo` exige `--confirm-demo`. Repetidos en base nueva: bootstrap «sin sobrescrituras», demo 35 evaluaciones y 7 clasificaciones; la huella de demo ya impedía duplicar |
| Respaldo y restauración, base en uso | `pg_dump` solo lee. La restauración aislada crea una base nueva (falla si existe). La de instalación solo escribe en una base vacía y con la app parada (R-02, R-11) |

## Verificación

| Comprobación | Resultado |
|---|---|
| Suite del runner (`deploy/test_operaciones.py`, en la imagen de operaciones, PostgreSQL 16 aislado) | **18/18** en 6,3 s (eran 10: +8 nuevas) |
| Mutación: runner sin la negativa de FP-04 ni el modo estricto | Los 2 tests correspondientes **fallan** (1 ERROR, 1 FAIL) |
| `npm test` (backend) | 49 suites, **1535/1535** |
| `npm run build` (frontend) | 854 módulos, correcto |
| Análisis de los `.ps1` con Windows PowerShell 5.1.26100 | 0 errores |
| Ensayo extremo a extremo con `powershell.exe` 5.1 | bootstrap → demo → respaldo → restauración `-EnInstalacionVacia` en otro proyecto con otras claves → `up` (200/200) → negativa de restaurar encima sin parar la app → `update` → `down` |

Limpieza: se borraron solo los volúmenes de los dos proyectos desechables
propios (`tipti-prod-revision*`). `tipti-prod-prueba_pgdata` y `_modelos` siguen
intactos. Sus imágenes construidas quedan en Docker Desktop.

## Contrapartidas

- **«Con datos» se interpreta como «con cualquier objeto».** Una base con el
  esquema y sin filas también se rechaza: el runner no sabe de qué versión es
  ese esquema, y la base nueva de verdad (vacía) sigue inicializándose sola.
- **Una base que nunca tuvo el runner no se traslada** (p. ej. la de
  desarrollo): su respaldo no trae `deploy_control`, y `restaurar.ps1` lo
  rechaza antes de escribir. Se instala en base vacía y se carga.
- **`up` puede fallar ahora** si se actualiza el código y se usa `up` en vez de
  `update`. Es lo buscado: el mensaje dice qué ejecutar.
- La restauración en instalación libera el bloqueo del runner entre
  `preparar-restauracion` y `pg_restore`. Si otra operación se colara ahí, el
  `pg_restore` de una sola transacción fallaría sin dejar datos a medias.

## Pendiente

- Según `CLAUDE.md`, antes del commit: una pasada de `scripts/revisar-con-codex.ps1`
  que verifique solo estas correcciones, la entrada en `docs/bitacora-tecnica.md`
  y tu aprobación. Toqué transacciones del runner: lo ejecuté contra
  PostgreSQL 16 real, pero si quieres la verificación manual en la app de Codex,
  lo que hay que reproducir es R-01 (base con filas sin `deploy_control`) y R-02
  (restaurar y luego `up`).
- `2026-11-07-fases-periodo.sql` sigue sin estar en este checkout. Al llegar,
  repetir la suite y un `update` sobre una base con la demo cargada.
- Copiar el volumen de modelos sigue siendo manual (documentado); el traslado
  de R-02 restaura la base, no el `.joblib`.
