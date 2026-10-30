# Sistema web de evaluación de desempeño con módulo analítico de IA — Tipti S.A.

Proyecto Capstone (TITA7912) · Universidad de Las Américas
Implementación de la **Alternativa B** del anteproyecto: arquitectura modular con
microservicio analítico (React + Node/Express + Python/FastAPI + PostgreSQL,
orquestada con Docker Compose).

## Arranque rápido

```bash
cp .env.example .env
docker compose --profile dev up --build
```

Abrir **http://localhost:8080**. Con `AUTH_MODE=correo` (el de `.env.example`)
se escribe el correo y se entra con el código de 6 dígitos que llega por correo:
con `SMTP_HOST=mailpit` se lee en **http://127.0.0.1:8025**; con un SMTP real
(Zoho), en el buzón, siempre que esté en `SMTP_DESTINATARIOS_PERMITIDOS`.
Cuentas de la base de demo:

| Rol | Correo |
|---|---|
| Superadministrador (Sistemas) | `carlos.ochoa@tipti-evaluacion.com` |
| Administrador (RRHH) | `admin@tipti-evaluacion.com` |
| Evaluador | `evaluador@tipti-evaluacion.com` |
| Administrador personal (opcional) | el de `DEV_ADMIN_CORREO` en `.env` |

El perfil `dev` **borra la base** y siembra la **base de pruebas mínima**
(`db/seed/demo.json`, generado con `npm run seed:demo` en `backend`):

- los 4 formatos de Tipti con su matriz, competencias e intervenciones;
- el evaluador y 7 empleados (`empleado1..7@tipti-evaluacion.com`);
- 5 trimestres **cerrados** (2025-Q3 a 2026-Q3), 35 evaluaciones con
  trayectorias variadas: 2 en mejora, 2 estables, 2 en declive y 1 irregular;
- sin período activo, con 60 días para activar un período (configuración de
  demo: permite activar 2026-Q4 durante noviembre);
- un **modelo preentrenado** con una cohorte sintética de 150 personas que no
  está en la base (entrenar exige 100 registros; RF-08). El Dashboard lo
  advierte.

`db/seed/demo-colaboradores.csv` es el mismo evaluador y los 7 empleados en el
formato de la carga CSV: sobre la base sembrada da «sin cambios»; sobre una
base sin ellos, 8 altas. Sin el perfil `dev`, el sistema arranca con la base
vacía lista para datos reales. «Generar datos de muestra» ya no está en la
interfaz: solo lo usa la e2e.

## Arquitectura (contenedores)

```
navegador ──► frontend (Nginx :8080)
                 │  sirve la SPA React
                 └─ /api ──► backend (Node/Express :4000)  [rol BD: app_rw]
                               │            │
                               │            └─ /analitica/* ──► analytics
                               ▼                (FastAPI :8000)
                            PostgreSQL 16       [rol BD: analytics_ro,
                            (db :5432)           solo lectura del dominio]
```

Decisiones estructurales (defendibles ante tribunal):

- **Motor dirigido por metadatos**: formatos, ponderaciones, escalas y
  catálogos viven en tablas de configuración; agregar un formato o editar un
  peso es una operación de datos con historial versionado (RNF-04).
- **Snapshot por evaluación**: cada evaluación copia los pesos vigentes al
  instanciarse; editar la configuración jamás altera resultados históricos.
- **Bitácora append-only**: triggers de BD rechazan UPDATE/DELETE (RF-07).
- **Separación de privilegios**: el "solo lectura" del microservicio es un rol
  de PostgreSQL verificable, no una convención de código.
- **El frontend nunca toca el microservicio**: el backend proxya `/api/analitica/*`
  con token de servicio, RBAC y bitácora (topología del RF-08).

## Mapa de requerimientos → código

| RF | Implementación principal |
|---|---|
| RF-01 Crear evaluaciones | `backend/src/services/periodos.service.js` (activar: generación masiva idempotente con snapshot) |
| RF-02 Editar/cerrar/reabrir | `backend/src/services/evaluaciones.service.js` + motor de recálculo |
| RF-03 Sincronizar base maestra | `backend/src/services/sincronizacion.service.js` (adaptador de fuente; propaga reasignaciones solo al período activo) |
| RF-04 Control de acceso | `middleware/auth.js` + `middleware/rbac.js` + filtrado de filas en repositorios |
| RF-05 Períodos | `periodos.service.js` + recordatorios (`notificaciones.controller.js`) |
| RF-06 Reportes | `services/reportes.service.js` (PDF pdfkit + consolidado CSV con BOM) |
| RF-07 Trazabilidad | tabla `bitacora` (append-only) + `historial_reasignacion` |
| RF-08 Analítica | `analytics/app/` — features (`features.py`), Random Forest + HITL (`modelo.py`), PDI (`recomendador.py`) |
| Ponderaciones editables | `repositories/config.repo.js` (edición versionada) + trigger de suma=100 en BD + editor en `PanelAdmin.jsx` |

Motor de cálculo: `backend/src/services/motor.service.js` — replica la lógica de
los archivos fuente (escala por rangos, promedio ponderado de objetivos, media
de medias por competencia, final ponderado con pesos snapshot).

## Pruebas

```bash
# Backend (Jest): motor de cálculo + RBAC — 20 pruebas
cd backend && npm test

# Microservicio (pytest): features y weak labeling — 13 pruebas, cobertura 96%
cd analytics && python -m pytest tests/ --cov=app.features
```

CI/CD por componente en `.github/workflows/` (`ci-backend`, `ci-analytics`,
`ci-frontend`): cada workflow se dispara solo con cambios en su componente,
ejecuta pruebas/build y verifica la construcción de la imagen Docker.

## Flujo analítico (RF-08)

1. **Entrenar** (`POST /api/analitica/entrenar`): features estadísticos
   (regresión, Mann-Kendall, Z-score, varianza, declives) → etiquetas por
   *weak labeling* ∪ correcciones humanas → Random Forest con validación
   cruzada 5-fold. Solo se activa si accuracy ≥ 0.80; toda versión queda en
   `modelo_versiones` con métricas e hiperparámetros.
2. **Clasificar**: tendencia por colaborador + nivel de atención con razón
   explícita, persistidos en `clasificaciones_tendencia`.
3. **Corregir** (dashboard → *human-in-the-loop*): la corrección de la
   administradora se vuelve verdad de referencia del siguiente reentrenamiento.

## Estructura del repositorio

```
backend/     Node/Express en capas (routes → controllers → services → repositories)
frontend/    SPA React (Vite) + Nginx; tema Tipti en src/theme.css
analytics/   FastAPI + scikit-learn + pymannkendall; pruebas en tests/
db/          schema.sql, seed sintético determinista y fuente corporativa simulada
.github/     Workflows de CI por componente
```

## Producción (notas)

- `AUTH_MODE=google` habilita OAuth 2.0 restringido a `@tipti.market`
  (estructura documentada en `services/auth.service.js`).
- `FUENTE_CORPORATIVA_URL` conmuta el adaptador de sincronización al PostgreSQL
  corporativo con credenciales de solo lectura.
- Variables sensibles vía `.env`/secretos del orquestador; ver `.env.example`.
