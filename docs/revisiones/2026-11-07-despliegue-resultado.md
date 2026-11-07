# Resultado — Docker Desktop y Cloudflare Tunnel

Alcance vigente: PC Windows, Docker Compose, túnel remoto de Cloudflare y Zoho
TLS implícito en `smtppro.zoho.com:465`. Reemplaza el plan VPS anterior. Sin commit.
Pruebas ejecutadas el 2026-11-06, zona America/Bogota, después de reanudar Docker
Desktop. Motor Docker 29.8.0; Docker Compose v5.5.1. No se publicó el túnel.

## Implementación

- `docker-compose.prod.yml`: proyecto `tipti-prod`, DB sin puertos, migración
  previa, backend de producción con login por correo, analytics, frontend y
  cloudflared optativo mediante perfil `tunnel`. Único binding al host:
  `127.0.0.1:${FRONTEND_PORT}:80`. Sin Mailpit ni seed automático.
- `deploy/operaciones.py`: inicialización solo en base vacía, roles con
  claves privadas, control de migraciones por SHA-256, transacción conjunta
  de SQL y registro, bloqueo consultivo y rechazo de conexiones de la app.
- `deploy/ejecutar.ps1`: construcción, parada de escritores, migración nueva
  en cada operación y arranque condicionado al éxito. Acciones explícitas
  bootstrap/demo, actualización con respaldo obligatorio y apagado sin borrar volúmenes.
- `deploy/demo_loader.py`: inserción aditiva desde `demo.json`, conservación
  de las cuentas bootstrap, rechazo de dominio ocupado y entrenamiento mediante
  el módulo analítico, sin importar ni llamar a `seed.py`.
- Respaldo/restauración PowerShell con cliente PostgreSQL del contenedor,
  copia binaria, checksum y restauración exclusivamente a una base nueva aislada.
- Plantilla privada sin valores reales, exclusiones de git/build y guía Windows
  en `docs/despliegue.md`. No se añadieron VPS, proxy TLS ni workflows CI/CD.

## Verificaciones ejecutadas

| Verificación | Resultado real |
|---|---|
| `npm.cmd test -- --runInBand` en backend | 49 suites, **1.535 pruebas aprobadas**, 0 fallos; 43,087 s |
| Cobertura backend | 84,89 % sentencias; 80,38 % ramas; 91,19 % funciones; 87,32 % líneas |
| `npm.cmd run build` en frontend | **854 módulos**, éxito en 2,48 s; aviso de bundle JS de 655,78 kB (gzip 188,49 kB) |
| Parseo de todos los `.ps1` con el parser PowerShell | Sin errores de sintaxis |
| `docker compose ... config --quiet` | Configuración válida con `.env.prod.test` |
| `git diff --check` | Sin errores de espacios |
| Construcción de imágenes | Backend, frontend, analytics, migrate, tools y cloudflared: todas construidas correctamente |
| cloudflared sin conectar | Binario **2026.10.7**, probado con `--version`; perfil tunnel desactivado durante los ensayos |
| Runner SQL | **10/10 pruebas aprobadas**, 0,141 s: 5 de parser y 5 de integración |
| Inicialización vacía | **11 migraciones aplicadas**, **12 registros de control** contando schema.sql; **0 cuentas y 0 evaluaciones** antes de bootstrap |
| Arranque | DB, analytics, backend y frontend **healthy**; backend `production`, acceso `correo` |
| HTTP local | **200** en `/` (419 bytes), `/api/health` (11 bytes), `/api/config-empresa` (330 bytes) |
| Exposición de puertos | DB/backend/analytics sin binding al host; solo frontend en **127.0.0.1:54343** |
| Reinicio de servicios persistentes | `unless-stopped` comprobado mediante inspección de los cuatro contenedores locales |

El entorno de prueba está en `.env.prod.test` (ignorado), con claves aleatorias,
cuentas `example.invalid`, puerto local libre detectado **54343**, proyecto
`tipti-prod-prueba` y túnel desactivado. No contiene credenciales reales Zoho ni
token de Cloudflare; no demuestra entrega de correo ni publicación del dominio.

## Bootstrap, demo y persistencia

Se ejecutaron los comandos PowerShell documentados, usando `-EnvFile
.env.prod.test -Project tipti-prod-prueba`. Bootstrap creó las dos cuentas
privadas de prueba; demo cargó el perfil manteniendo esas cuentas.

| Dato medido | Resultado |
|---|---|
| Cuentas de sistema | **2**, superadministrador y administrador |
| Total colaboradores | **11**, incluidos los registros auxiliares del perfil demo |
| Formatos | **4** |
| Períodos | **5** |
| Evaluaciones | **35** |
| Versiones de modelo | **1**, activa, origen `sintetico_preentrenado` |
| Entrenamiento | **150 registros sintéticos**, accuracy **0,9933** |
| Archivo de modelo | **355.129 bytes**, persistido en volumen `modelos` |
| Clasificaciones | **7**: 2 mejora sostenida, 2 estables, 2 declive, 1 volátil |
| Atención | 2 prioritarias, 0 monitoreo, 5 sin alerta |
| Bitácora | **3 eventos**: dos cuentas bootstrap y carga demo |
| Control de migraciones | **12 registros**, sin nuevas aplicaciones al repetir |

Repetir bootstrap y demo no cambió los conteos: **11 colaboradores, 35
evaluaciones, 1 modelo, 3 eventos y 12 registros de control**. No se reentrenó
una demo ya completada. `update` construyó, respaldó, ejecutó un runner nuevo
(11 migraciones verificadas, 0 pendientes) y arrancó sano con **11/35/1/7/3/12**
en colaboradores/evaluaciones/modelos/clasificaciones/bitácora/control.
Se ensayó el procedimiento de actualización con la misma revisión reconstruida;
no se atribuye a esta prueba la ejecución de una migración futura ausente.

También se ejecutó `down` sin `-v`, seguido de `up -d --wait` completo (incluido
el servicio migrate con sus dependencias). Tras recrear, permanecieron los
conteos **11/35/1/7/3/12**, el modelo de **355.129 bytes** y HTTP health **200**.
Se comprobó dentro del backend: `NODE_ENV=production`, `AUTH_MODE=correo`,
SMTP `smtppro.zoho.com:465`, TLS `true` y usuario DB `app_rw`.

Al terminar se apagó la pila de prueba con el script documentado. Se conservaron
los volúmenes `tipti-prod-prueba_pgdata` y `tipti-prod-prueba_modelos` para poder
retomar o inspeccionar. La pila de desarrollo siguió activa, con sus cinco
contenedores originales reportando **Up 2 days**. No quedó ningún túnel iniciado.

## Fallos y seguridad del orden de arranque

Las diez pruebas de `deploy/test_operaciones.py` verificaron preservación de
bloques DO y comentarios, SQL sin envoltura, rechazo de transacciones internas
e incompletas y de DELETE/TRUNCATE directos; rollback de una migración fallida
sin fila de control, hash alterado, exclusión de otro runner, rechazo de
conexiones de aplicación y reaplicación inocua.

Además se hizo un ensayo de Compose real con un fixture SQL separado de los
archivos restringidos: `CREATE TABLE public.prueba_gate` seguido de división
por cero. **Compose devolvió código 1**, únicamente **db** quedó activa y el
backend no se inició. La tabla temporal de ensayo **no existía** después del
rollback y hubo **0 registros** de éxito para la migración fallida. El fixture
no se incorporó al historial real; se retiró su contenedor y la pila recuperó
el arranque normal sin borrar datos.

## Respaldo y restauración probados

`deploy/respaldar.ps1` creó un dump de **115.653 bytes** y su checksum en
`C:\Users\Carlos\AppData\Local\Temp\tipti-prod-prueba-respaldos`, fuera del repo.
Primer archivo: `tipti-20261107-042043-fa617625.dump` (timestamp UTC del nombre).
`update` generó después otro respaldo válido del mismo tamaño.

`deploy/restaurar.ps1` restauró el primer archivo a **tipti_restore_ensayo** en
**3,092 segundos**, sin cambiar el destino de conexión de la aplicación.
La comparación posterior verificó **conteos y hashes iguales en las 21 tablas**
de `public` y `deploy_control`, incluyendo **35 evaluaciones, 3 eventos de
bitácora y 12 registros de control**. Se comprobaron también:

- `trg_bitacora_no_delete` y `trg_bitacora_no_update` habilitados (`O`).
- `app_rw` sin USAGE en `deploy_control` ni TEMPORARY en la base restaurada.
- `analytics_ro` sin INSERT sobre evaluaciones ni SELECT sobre códigos de acceso.

Este ensayo valida restauración de DB dentro del PostgreSQL aislado y los
roles ya creados. El dump no incluye contraseñas de roles globales ni el archivo
joblib: el volumen de modelos se comprobó por separado. La guía describe su
copia adicional para recuperar en otra PC. No se hizo un cambio de producción
a la base restaurada ni se ensayó entrega SMTP con credenciales ficticias.

## Límites externos

`2026-11-07-fases-periodo.sql` todavía no existe en este checkout. La selección
automática de `*.sql` y la parada previa de la app cubren su integración, pero
no se certifica un SQL que aún no está disponible. Repetir pruebas al recibirlo.

## Restricciones preservadas

No se editaron `backend/src`, `frontend/src`, `db/schema.sql`, `db/migraciones`
ni `db/seed`: se compararon SHA-256 de **110 archivos protegidos**, con **0
modificados**. No se modificó el Compose de desarrollo ni se operaron sus
contenedores o volúmenes. No se añadieron secretos a los archivos versionables.
No hay commit. Los respaldos temporales y el entorno de prueba quedan privados;
los logs/fixtures locales de `deploy/.test/` están ignorados y excluidos del build.
