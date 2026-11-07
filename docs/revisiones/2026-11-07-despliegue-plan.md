# Plan de despliegue de producción — tipti-evaluacion.com

Estado: REEMPLAZADO por el alcance Windows + Docker Desktop + Cloudflare Tunnel
solicitado por el usuario para la revisión del sábado 14 de noviembre.
El contenido siguiente queda solo como antecedente; VPS, Caddy, Origin CA,
automatización de respaldos y GitHub Actions quedan fuera de la implementación.
Fecha del documento solicitada: 2026-11-07.
Preparado el 2026-11-06. Este documento no implementa ni ejecuta el despliegue.

## Alcance y restricciones

Preparar un VPS DigitalOcean con Ubuntu LTS y Docker Compose, Cloudflare delante,
HTTPS y acceso por código de correo con Zoho. No hacer commit. No escribir en
`backend/src`, `frontend/src`, `db/schema.sql` ni `db/migraciones/`: otra rama
está cambiándolos. Leerlos para integrar y comprobar compatibilidad sí está permitido.
Antes de implementar, volver a revisar sus versiones; no sobrescribir cambios ajenos.
Esta fase solo añade este plan. La aprobación autorizará la implementación y las
pruebas locales descritas; no presupone acceso al VPS ni credenciales reales.

## Hallazgos de la revisión

- Leídos `CLAUDE.md`, `docs/despliegue.md` y `backend/src/config/validar.js`;
  contrastados con Compose, Dockerfiles, CI, seed, configuración y migraciones.
- El Compose actual es de desarrollo: publica PostgreSQL y el perfil `dev`
  ejecuta un seed que hace DELETE de todas las tablas y desactiva un trigger
  de auditoría. No sirve como base operativa de producción ni como cargador demo.
- `schema.sql` incluye su propia transacción y crea `app_rw` y `analytics_ro`
  con contraseñas conocidas. Las migraciones también incluyen BEGIN/COMMIT:
  envolverlas ingenuamente en otra transacción no garantiza atomicidad del registro.
- Algunas migraciones requieren ausencia de escritores y la de integridad puede
  rechazar datos históricos inválidos. Ante ello se detendrá el despliegue;
  no se borrarán, truncarán ni sanearán datos automáticamente.
- Los cuatro CI (`ci-backend`, `ci-frontend`, `ci-analytics`, `ci-rbac-e2e`)
  usan filtros por rutas: esperar solo un evento `workflow_run` no demuestra
  que todos pasaron para el mismo SHA.
- El frontend ya sirve la SPA y `/api/` mediante Nginx; analytics tiene
  `/salud`, y backend `/api/health`. El modelo vive en un volumen persistente.
- La validación de producción exige SMTP real autenticado con TLS,
  secretos propios, CORS explícito y URL pública HTTPS. Rechaza Mailpit,
  `DATOS_MUESTRA_HABILITADOS` y una lista SMTP de destinatarios no vacía.

## 1. Pila de producción y HTTPS

Crear `docker-compose.prod.yml` independiente del Compose de desarrollo:

| Servicio | Función y exposición |
|---|---|
| db | PostgreSQL 16, volumen propio, healthcheck, sin `ports` |
| migrate | Tarea efímera obligatoria de esquema, roles y migraciones |
| backend | Imagen GHCR, `NODE_ENV=production`, usuario DB `app_rw`, solo red interna |
| analytics | Imagen GHCR, usuario `analytics_ro`, `/salud`, volumen `modelos` |
| frontend | Imagen GHCR, Nginx interno para SPA y API |
| proxy | Caddy, único servicio que publica 80/443 |
| tools | Tareas manuales de cuentas/demo, perfil de operaciones, nunca en `up` ordinario |

Los servicios persistentes llevarán `restart: unless-stopped`, healthchecks y
rotación de logs. Las tareas efímeras llevarán `restart: "no"`: reejecutarlas en
bucle sería incorrecto. No habrá servicio seed ni Mailpit. Separar redes de
entrada y datos; PostgreSQL no tendrá acceso público. Los secretos de migración
no se entregarán al backend o analytics. No montar el socket Docker en contenedores.

Elegir **Caddy con certificado Cloudflare Origin CA** para
`tipti-evaluacion.com`, montado junto a su clave como archivos de solo lectura
fuera del repositorio. Es compatible con Full (strict), evita ampliar Caddy con
un módulo DNS y no necesita un token de Cloudflare en el VPS. El certificado
debe estar vigente y cubrir el hostname. Documentar renovación y comprobación
de caducidad: esta elección no proporciona renovación ACME automática.
Origin CA es de confianza para Cloudflare; una conexión directa de navegador
al origen no equivale a probar el acceso público a través de Cloudflare.

Caddy termina TLS y reenvía a Nginx. Restringir entrada al origen a los rangos
publicados por Cloudflare en el firewall de DigitalOcean, con procedimiento
de actualización; SSH solo desde las IP administrativas y del ejecutor autorizado.
La restricción en DigitalOcean evita depender solo de UFW frente a puertos
publicados por Docker. Redirigir HTTP a HTTPS, sin modo Flexible.
Excluir `/api/*` de caché en Cloudflare y comprobar ausencia de caché de sesiones.
Revisar la cadena de cabeceras/IP confiables sin aceptar cabeceras arbitrarias:
si el backend actual no permite recuperar con seguridad la IP del cliente sin
editar `backend/src`, documentar el límite de los rate limiters y usar protección
de acceso en Cloudflare; no alterar el código restringido.

## 2. Inicialización y migraciones automáticas

Crear un runner en `deploy/`, empaquetado en una imagen de operaciones con
los SQL de la misma revisión que las imágenes. No montar los SQL directamente
en `/docker-entrypoint-initdb.d`: el runner será el único responsable.

1. Esperar PostgreSQL sano, tomar un advisory lock de sesión y mantenerlo
   durante toda la ejecución. Usar credencial administrativa solo en esta tarea.
2. Detectar base realmente vacía por catálogo, sin confundir una base parcial
   o existente sin tabla de control con una base nueva. Una base parcial falla.
3. Precrear los roles con contraseñas de producción desde el entorno mediante
   parámetros/escape seguro; así el SQL original no crea claves de desarrollo.
   No imprimir credenciales. Aplicar `schema.sql` solo en base vacía.
4. Crear tabla de control en un esquema operativo protegido, sin permisos de
   escritura de `app_rw`/`analytics_ro`: archivo, SHA-256 y fecha; registrar
   también la inicialización y su hash. El hash de esquema describe su baseline;
   cambios posteriores del esquema completo no obligan a reaplicarlo en bases existentes.
5. Enumerar `db/migraciones/*.sql` por nombre completo ascendente, con locale
   estable. Aplicar las pendientes también sobre el esquema recién creado;
   comprobar que las migraciones existentes soportan ese caso.
6. Conservar intactos los originales. El runner reconocerá únicamente su
   envoltura transaccional exterior conocida y ejecutará el cuerpo y el INSERT
   del control en una misma transacción. Rechazar formas transaccionales no
   soportadas, sin retirar BEGIN/COMMIT con sustituciones globales. Verificarlo
   con fallos inducidos. Usar ejecución que aborte al primer error.
7. Una migración registrada se omite; si cambia su hash, abortar y pedir una
   migración nueva. Una base existente sin historial aplica las migraciones
   idempotentes, sin marcarlas a ciegas. Cualquier incompatibilidad bloquea el arranque.
8. Backend y analytics dependen del éxito del runner. Cada despliegue ejecuta
   explícitamente una tarea nueva del runner, aunque exista un contenedor
   anterior terminado. No confiar solo en `depends_on` para contenedores en ejecución.

Durante actualizaciones: poner mantenimiento en el proxy, detener backend,
analytics y cualquier tarea escritora, respaldar y después migrar. No ejecutar
DELETE, TRUNCATE, DROP de datos, desactivar auditoría ni `down -v`. Si falla una
migración no se abre tráfico ni se inicia la versión nueva. Revalidar permisos
de mínimo privilegio después de aplicar SQL. Una rotación de contraseñas será
una operación explícita, no un efecto lateral de cada arranque.

## 3. Primer arranque explícito

Crear herramientas nuevas bajo `deploy/`, sin importar ni ejecutar `limpiar()`
de `db/seed/seed.py`. Contrato propuesto de comandos, a implementar tras aprobación:

```bash
# Con db y migrate ya completados; archivo privado en el VPS.
docker compose --env-file /opt/tipti/shared/.env.prod -f docker-compose.prod.yml --profile ops run --rm tools bootstrap
docker compose --env-file /opt/tipti/shared/.env.prod -f docker-compose.prod.yml --profile ops run --rm tools demo --confirm-demo
```

`bootstrap` lee cédula, nombre y correo de superadmin y admin de variables
privadas `BOOTSTRAP_SUPERADMIN_*` y `BOOTSTRAP_ADMIN_*`. Crea configuración mínima
válida y ambas cuentas distintas, activas, de origen manual, sin formato de
evaluación; permite sus correos exactos para acceder por correo. No crea
contraseñas de usuario: el acceso requiere recibir el código en Zoho.
Inserciones y auditoría en transacción, sin sobrescribir cuentas existentes;
repetir con los mismos datos es inocuo y las colisiones abortan.

`demo` carga el perfil de `db/seed/demo.json` mediante un cargador no destructivo:
conserva las cuentas bootstrap, valida identidades/configuración, rechaza una
base con datos operativos incompatibles y no sustituye usuarios ni históricos.
Permitir únicamente el estado vacío de dominio más bootstrap, o una repetición
exacta de la carga registrada. Guardar hash/estado de carga para reintentos.
Los datos demo y su configuración deben distinguirse de datos del cliente.
Entrenar usando `analytics.app.preentreno` dentro de su imagen (`app.preentreno`),
en el mismo volumen de modelos, y clasificar a las siete personas. Registrar
origen sintético, métricas y versión; comprobar umbral RF-08 y 35 evaluaciones.
El entrenamiento no es atómico con la inserción: registrar fases y permitir
reanudar solo entrenamiento/clasificación tras un fallo, sin duplicar datos ni
dar la demo por completada antes de verificar el artefacto y sus referencias.
Nunca habilitar el generador HTTP de muestra en producción ni cargar demo desde CI/CD.

## 4. Respaldo y restauración

Scripts en `deploy/` y timer systemd diario a las 03:00 UTC (22:00 de Bogotá
del día anterior). `pg_dump -Fc` usando el cliente PostgreSQL 16 del contenedor,
sin puerto de base publicado. Directorio privado persistente fuera del checkout;
`umask 077`, lock para evitar solapamientos, archivo temporal, verificación de
salida y `pg_restore --list`, checksum y renombrado atómico solo al completar.
Retener respaldos exitosos de los últimos siete días; no eliminar el último
respaldo válido si el nuevo falla. La limpieza solo opera en ese directorio y
sobre nombres propios validados. Respaldo adicional obligatorio antes de migrar.

Respaldar también volumen de modelos, manifiesto de imágenes y configuración
operativa necesaria; guardar secretos/certificados por un canal privado separado.
`pg_dump` no incluye roles globales: restaurar sus credenciales y permisos con
el procedimiento explícito, sin depender de claves de desarrollo. Documentar
copia fuera del VPS con retención de siete días y aviso de fallos; conservar
solo una copia en el disco del VPS no protege frente a perder el servidor.

Restauración probada primero sobre **otra base/volumen aislado y vacío**:
verificar checksum, crear roles, `pg_restore --exit-on-error` conservando
propietarios/ACL, restaurar modelos compatibles, comprobar conteos, controles,
triggers append-only, privilegios y endpoints. No aplicar `schema.sql` sobre
el dump restaurado. Detener escritores antes de una recuperación real; guardar
el estado actual y cambiar a la base restaurada tras validar. No limpiar ni
sobrescribir la base original. Documentar tiempo medido, fecha y resultados;
no declarar el procedimiento probado antes de ejecutarlo.

## 5. GitHub Actions y releases

Añadir `workflow_call` a los cuatro CI conservando sus pruebas y disparadores.
Nuevo workflow en `push` de `main`, sin filtros de ruta, llama a los cuatro
para el mismo SHA mediante `needs`. Solo tras éxito de los cuatro construye
backend, frontend, analytics y operaciones; publica en GHCR con `GITHUB_TOKEN`
y permiso `packages: write`. Sin secretos en build args ni capas. Etiquetas
por SHA y despliegue por digests inmutables, no por `latest`.

El job SSH depende de todas las publicaciones, usa environment `production`
y comprueba rama/repositorio; no despliega PR ni forks. Concurrency evita
despliegues simultáneos, sin cancelar uno que esté migrando; lock adicional
en el VPS. Registrar SHA y manifiesto previo/candidato. Los scripts y SQL
se distribuyen como release de ese mismo SHA, sin `git pull` de una rama móvil.

Secretos GitHub: `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_SSH_KNOWN_HOSTS`
y, si GHCR es privado, credencial de lectura `GHCR_READ_TOKEN` de alcance mínimo
con usuario correspondiente. Verificar host SSH fijado fuera de banda, nunca
`StrictHostKeyChecking=no`. El `.env.prod` y la clave Origin CA permanecen
en `/opt/tipti/shared`, fuera de git y releases; no escribirlos a logs.
El acceso al daemon Docker es privilegiado: usuario dedicado y clave exclusiva.

Secuencia remota: validar configuración sin volcar secretos, descargar/verificar
imágenes, mantenimiento, detener escritores, backup, runner nuevo, arrancar,
esperar salud y verificar SPA/API/analytics por HTTPS; solo entonces marcar
release activa. Si falla, conservar evidencia y el respaldo; no anunciar éxito.
El primer aprovisionamiento, bootstrap y demo son pasos manuales separados.

## 6. Guía operativa que se añadirá a docs/despliegue.md

Preservar las notas vigentes de autenticación y auditoría, distinguiendo el
despliegue nuevo de las instrucciones antiguas para desarrollo.

1. DigitalOcean: crear Ubuntu LTS soportado (propuesta inicial 2 vCPU/4 GiB,
   ajustar con medición del entrenamiento), IP estable, clave SSH, usuario
   operativo, actualizaciones, Docker Engine y plugin Compose oficiales.
   Confirmar salida SMTP 465 desde el VPS: si el proveedor la bloquea, resolver
   antes de abrir servicio; no cambiar silenciosamente el transporte solicitado.
2. Firewall: SSH restringido, 80/443 solo Cloudflare, ningún puerto DB/backend/
   analytics. Directorios de releases, shared y backups con permisos privados.
3. Cloudflare: delegar nameservers del dominio, A del apex a la IP del VPS con
   proxy activo; AAAA solo si IPv6 funciona. Emitir Origin CA para el hostname,
   instalar clave/certificado, activar Full (strict), HTTPS y regla de no caché
   de API. MX de correo solo DNS, SPF/DKIM/DMARC según Zoho sin duplicar SPF.
4. Preparar entorno privado, descargar release, migrar, ejecutar bootstrap,
   decidir y ejecutar explícitamente demo, abrir tráfico y probar ambos roles.
5. Instalar timer de backups, realizar ensayo de restauración, registrar
   resultados y configurar secretos GitHub. Publicar pasos de actualización,
   renovación de certificado, diagnóstico y rollback.

Variables documentadas, sin valores reales:

| Grupo | Variables / configuración |
|---|---|
| Identidad pública | `APP_DOMAIN=tipti-evaluacion.com`, `APP_URL_PUBLICA=https://tipti-evaluacion.com`, `CORS_ORIGINS=https://tipti-evaluacion.com` |
| Ejecución | `NODE_ENV=production`, `AUTH_MODE=correo`; referencias/digests de imágenes y nombre estable del proyecto |
| DB | `POSTGRES_DB`, `POSTGRES_PASSWORD`, `APP_RW_PASSWORD`, `ANALYTICS_RO_PASSWORD`; URLs internas construidas con credenciales correspondientes |
| Aplicación | `JWT_SECRET`, `SERVICE_TOKEN`; `ANALYTICS_URL=http://analytics:8000` |
| Zoho | `SMTP_HOST=smtppro.zoho.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (cuenta o alias autorizado) |
| Exclusiones | `SMTP_DESTINATARIOS_PERMITIDOS` y `DATOS_MUESTRA_HABILITADOS` vacías/ausentes; no `NODE_TLS_REJECT_UNAUTHORIZED=0`, no secretos de ejemplo |
| Bootstrap | `BOOTSTRAP_SUPERADMIN_CEDULA/NOMBRE/CORREO`, `BOOTSTRAP_ADMIN_CEDULA/NOMBRE/CORREO` |
| Operación | Rutas de certificado/clave y backups, horario/retención, opciones de logs |
| Plazos | SMTP total 60 s, reclamo 120 s, SQL 10 s; reclamo >= 2×SMTP y > SMTP + 2×SQL + 2 |

Generar cada secreto de aplicación y DB independientemente con
`openssl rand -hex 32` (64 caracteres y alfabeto seguro en URLs); alternativa
`openssl rand -base64 48` con codificación correcta si se usa en una URL.
La contraseña SMTP se obtiene de Zoho (de aplicación cuando corresponda),
no de OpenSSL. Documentar escape de `$`, comillas y saltos en archivos Compose,
permisos `0600`, `.gitignore`/`.dockerignore` y no mostrar `compose config`
expandido en logs. La plantilla solo tendrá nombres y marcadores sin credenciales.

Rollback: conservar manifiesto y digests de la última release sana. Restaurar
imágenes anteriores solo si son compatibles con el esquema ya migrado; no
revertir SQL automáticamente. Si el esquema es incompatible, mantener
mantenimiento y restaurar backup previo en otra base junto a los modelos
correspondientes; explicar pérdida de escrituras posteriores al respaldo y
requerir decisión operativa antes del cambio. Guardar la base fallida para
investigar, sin `down -v`, DELETE ni limpieza destructiva.

## 7. Validación posterior a la aprobación

No levantar la pila ni crear herramientas en esta fase de plan. En implementación:

- Preparar `.env` local de prueba ignorado y proyecto/volúmenes independientes;
  detectar puertos libres y proponer `127.0.0.1:18080`/`127.0.0.1:18443` solo
  si lo están. Nunca publicar 5432, 4098 o 4099; PostgreSQL sigue solo interno.
- Override local únicamente para TLS de prueba confiado por el cliente y
  bindings loopback. Mantener `NODE_ENV=production`, `AUTH_MODE=correo` y Zoho
  465. Secretos aleatorios locales permiten probar arranque, migraciones y salud;
  no demuestran entrega SMTP. La entrega real exige una credencial Zoho privada
  y buzones controlados; registrar esta comprobación separadamente si no están
  disponibles. No usar Mailpit ni eludir validar.js. No cargar contactos reales.
- Base vacía: esquema + migraciones antes de backend, ninguna cuenta/demo
  automática. Reinicio y segundo despliegue conservan datos/control sin duplicados.
- Base existente: fixture histórica compatible, preservación de filas/auditoría;
  fallo inducido no registra éxito, bloquea backend y revierte la migración;
  cambio de hash y dos runners simultáneos se detectan correctamente.
- Bootstrap repetible, colisiones rechazadas, demo repetible y reanudación tras
  fallo de entrenamiento. Verificar artefacto, versión activa, métricas y siete
  clasificaciones. Arranque ordinario nunca invoca estas operaciones.
- Backup y restauración real aislada; conteos, ACL, triggers, salud y modelos.
  Simular archivos de edades distintas para comprobar retención y fallo de dump.
- Comprobar TLS/SPA/API, ausencia de puertos públicos internos, secretos faltantes
  rechazados y mantenimiento ante errores; validar workflows y dependencia de CI.
- Ejecutar `npm test` en backend y `npm run build` en frontend, exigidos por
  `CLAUDE.md`, más pruebas relevantes del runner/operaciones. No ejecutar comandos
  destructivos sobre las pilas de desarrollo ni producción. Guardar evidencia
  sanitizada y distinguir pruebas locales de verificaciones reales del VPS/Cloudflare.

## Archivos previstos para la implementación

`docker-compose.prod.yml`, override local de prueba, `deploy/` (Caddyfile,
Dockerfile de operaciones, runner, bootstrap/demo, backup/restore/deploy y timer),
plantilla de entorno sin secretos, ajustes necesarios de ignore, cuatro workflows
CI para reutilización, nuevo workflow de publicación/despliegue y ampliación de
`docs/despliegue.md`. Pruebas de operaciones fuera de los directorios restringidos.
No modificar el seed destructivo existente: simplemente no será invocado.

Si las versiones de SQL de la otra rama resultan incompatibles con el runner o
contienen operaciones destructivas, detener esa integración y comunicar el caso,
sin modificar archivos restringidos ni ejecutar el SQL problemático.

## Referencias verificadas para las decisiones

- [Cloudflare Full (strict)](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/full-strict/): admite CA pública u Origin CA, con vigencia y hostname correctos.
- [Caddy TLS](https://caddyserver.com/docs/caddyfile/directives/tls): configuración de certificados y claves propios; el desafío DNS requiere un módulo de proveedor.
- [GitHub: reutilizar workflows](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows): `workflow_call` permite reutilizar los CI y establecer dependencias explícitas antes de publicar/desplegar.

**Aprobación pendiente:** implementar este alcance después de la revisión del usuario.
