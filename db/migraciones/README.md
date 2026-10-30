# Migraciones

Cambios de esquema para **bases que ya existen**, sin borrarlas (`down -v`).

- **`schema.sql` sigue siendo el estado completo** y es lo único que necesita
  una base nueva: el contenedor `db` lo aplica al inicializar el volumen, y la
  pila e2e también. Toda migración se refleja antes en `schema.sql`.
- Nombre: `AAAA-MM-DD-descripcion.sql`. El orden alfabético es el orden de
  aplicación.
- Cada archivo es **idempotente** (`IF NOT EXISTS`, `CREATE OR REPLACE`,
  `DROP ... IF EXISTS`) y va en una transacción: aplicarlo dos veces, o sobre
  una base creada con el `schema.sql` que ya lo incluye, no cambia nada.
- Se aplican a mano, como superusuario. Aún no hay registro de cuáles se
  aplicaron ni un runner automático.

## Aplicar una migración (desarrollo, Docker Compose)

```powershell
docker compose cp db/migraciones/2026-10-27-sesion-generacion.sql db:/tmp/migracion.sql
docker compose exec db psql -v ON_ERROR_STOP=1 -U postgres -d tipti_eval -f /tmp/migracion.sql
```

(Se copia el archivo al contenedor en vez de redirigirlo con `Get-Content |`:
Windows PowerShell 5.1 recodifica lo que entrega a un programa externo y
estropearía las tildes.)

Después, reiniciar el backend si el código nuevo depende del cambio:
`docker compose build backend; docker compose up -d backend` (sin
`--profile dev`, que relanzaría el seed y borraría los datos).

## Registro

| Archivo | Qué hace |
|---|---|
| `2026-10-27-sesion-generacion.sql` | Generación de sesión por cuenta y trigger que la incrementa (revocación de JWT, H1/H2 de la revisión 2026-10-21), con nombres calificados y `search_path` fijo (S1 de la revisión 2026-10-28). Invalida todas las sesiones abiertas una vez. |
| `2026-10-28-revocar-temporary.sql` | Quita `TEMPORARY` sobre la base a `PUBLIC`, `app_rw` y `analytics_ro` (S1 de la revisión 2026-10-28). |
| `2026-10-28-outbox-destinatario.sql` | Outbox: cédula del destinatario, contexto, estado `cancelado` con motivo (H3 de la revisión 2026-10-21). Cancela las pendientes de «evaluación lista» y las sin cuenta. **Aplicar con el backend detenido.** |
| `2026-10-29-catalogo-competencias.sql` | Catálogo de competencias: nombre único por formato (sin distinguir mayúsculas ni espacios) y nombres e ítems no vacíos. **Falla, sin cambiar nada,** si ya hay duplicados o vacíos, y dice cuáles. |
| `2026-10-29-dias-activacion-periodo.sql` | `config_empresa.dias_activacion_periodo` (30 por defecto, 0 a 366): hasta cuántos días después de su inicio se puede activar un período. No toca los períodos existentes. |
| `2026-10-29-origen-csv.sql` | Valor `'csv'` al final de `origen_colaborador` (altas de la carga CSV, a las que no alcanzan las bajas implícitas de la sincronización). No reetiqueta filas. |
| `2026-10-29-outbox-destinatario-no-permitido.sql` | Añade el motivo de cancelación `destinatario_no_permitido` al CHECK de la outbox (fuera de producción, destinatario fuera de `SMTP_DESTINATARIOS_PERMITIDOS`). Reemplaza la restricción en una transacción; la lista solo crece. |
| `2026-10-29-codigos-acceso.sql` | Tabla `codigos_acceso` (login por código de correo, `AUTH_MODE=correo`): hash del código, vencimiento de 10 min, 5 intentos, un vigente por cuenta. Permisos de `app_rw`; `analytics_ro` sin acceso. No toca datos. |
