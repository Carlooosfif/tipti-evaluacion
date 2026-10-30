# Resultado: base de pruebas mínima (seed `demo`)

Fecha: 2026-10-29. Plan aprobado: [`2026-10-29-seed-plan.md`](2026-10-29-seed-plan.md), con D1, D2, D3, D5 y D6 tal como se recomendaron, y dos cambios: D4 pasa a ser un modelo preentrenado y `dias_activacion_periodo` vale 60.

**Estado:** implementado y verificado, **sin commit** y **sin reconstruir** la base de desarrollo. Queda una decisión pendiente (SD2-02, sección 4).

## 1. Qué hay ahora

### Base de demo (`docker compose --profile dev`)
`db/seed/seed.py` con `SEED_PERFIL=demo` inserta `db/seed/demo.json` tal cual. Ese archivo lo genera `npm run seed:demo` (`backend/scripts/seed-demo.js`) con el motor, las fechas y los catálogos reales; Python no calcula nada.

| Contenido | Detalle |
|---|---|
| Empresa | Marca de Tipti, frecuencia trimestral, **`dias_activacion_periodo = 60`** (configuración de demo: 2026-Q4 se puede activar hasta el 30/11/2026) |
| Dominios | `tipti-evaluacion.com`, más el **correo exacto** de `DEV_ADMIN_CORREO` |
| Cuentas | Superadmin `carlos.ochoa@tipti-evaluacion.com`; admin `admin@tipti-evaluacion.com`; admin personal desde `DEV_ADMIN_CORREO` (tu Gmail, fuera de git); evaluador `evaluador@tipti-evaluacion.com` |
| Formatos | Los 4 de Tipti con su matriz, 6 competencias × 4 ítems, escala y las 24 intervenciones del PDI |
| Personas | El evaluador (formato `ED-5A6`, lo evalúa el admin) y `empleado1..7@tipti-evaluacion.com`, origen `csv`, cédulas ecuatorianas válidas |
| Historia | 5 trimestres **cerrados** (2025-Q3 a 2026-Q3), 35 evaluaciones `lista` con su sello de cierre. Ningún período activo |
| Modelo | **v1 preentrenado** con una cohorte sintética de 150 personas que no está en la base; accuracy 0,9933 en validación cruzada |

Trayectorias (puntaje final, 2025-Q3 → 2026-Q3) y cómo las clasifica el modelo:

| Empleado | Formato / nivel | Serie | Clasificación | Atención |
|---|---|---|---|---|
| empleado1 | ED-1A2 / Operativo | 2,4 · 2,9 · 3,3 · 3,8 · 4,3 | mejora sostenida | sin alerta |
| empleado2 | ED-3A4 / Supervisor | 3,0 · 3,21 · 3,6 · 3,91 · 4,4 | mejora sostenida | sin alerta |
| empleado3 | ED-1A2 / Operativo | 3,6 · 3,42 · 3,6 · 3,6 · 3,6 | estable | sin alerta |
| empleado4 | ED-5A6 / Leader | 4,0 · 4,05 · 4,0 · 4,0 · 4,0 | estable | sin alerta |
| empleado5 | ED-1A2 / Operativo | 4,4 · 3,9 · 3,5 · 3,0 · 2,5 | declive | **prioritaria** (4 períodos) |
| empleado6 | ED-3A4 / Supervisor | 3,8 · 3,5 · 3,1 · 2,8 · 2,4 | declive | **prioritaria** (4 períodos) |
| empleado7 | ED-7A8 / Director | 2,6 · 4,29 · 2,8 · 4,41 · 2,9 | volátil | sin alerta |

Los niveles se ajustaron respecto del plan para tener cohortes de 3 (Operativo) y 2 (Supervisor). El PDI compara con la cohorte del mismo nivel, y con niveles todos distintos ningún empleado tendría brechas. Leader y Director siguen siendo cohortes de una persona: su PDI dice «Sin brechas negativas frente a su cohorte».

Todos los datos cumplen ya las invariantes del lote 1:
- pesos de objetivos enteros que suman exactamente 100;
- metas en orden estricto según el sentido;
- puntajes en [0, 5] calculados por el motor;
- competencias enteras de 1 a 5;
- estado `lista` con puntaje y `fecha_lista`.

### `db/seed/demo-colaboradores.csv`
Contiene el evaluador y los 7 empleados, con el formato de la plantilla de carga.

| Base | Resultado de la vista previa |
|---|---|
| La sembrada | **8 «sin cambios»**: las filas son de origen `csv` y todos los campos coinciden |
| Sin ellos, pero con formatos y dominio | **8 altas**; el evaluador vale aunque llegue en el mismo archivo |
| Sin formatos | 8 filas rechazadas, cada una con su motivo |

Las tres situaciones están probadas con el núcleo real de la carga.

### Otros cambios
- **D1, correos exactos en `dominios_correo`:**
  - una entrada con `@` en medio vale solo para ese correo, en el login, el alta de cuentas, el CSV y la sincronización;
  - un correo exacto de un dominio de Workspace exige `hd` igual a su dominio;
  - el `GET /config-empresa` público y los mensajes de error solo muestran dominios;
  - el superadmin lee la lista completa por el nuevo `GET /config-empresa/dominios`.
- **Dashboard:** muestra la versión activa del modelo (`GET /analitica/modelo`) y, si se entrenó con datos sintéticos, lo advierte con la nota.
- **`analytics/app/modelo.py`:** solo se extrajo `entrenar_con()` del cuerpo de `entrenar()`, que lo llama con los mismos argumentos. Es un cambio mínimo y sin cambio de comportamiento; lo hice así porque el lote 3 lo reescribirá. Desde el Dashboard, «Reentrenar» sobre la demo falla con el mensaje de RF-08 (7 < 100) antes de tocar nada, así que el modelo preentrenado sigue activo.
- **Generador de ~300:** fuera de la interfaz.
  - Su ruta solo se monta con `DATOS_MUESTRA_HABILITADOS=1`, que pone únicamente `docker-compose.e2e.yml`.
  - En producción, esa variable hace fallar el arranque.
  - La e2e sigue usando el generador sobre el perfil `e2e` del seed, que es la base de siempre (`tipti.market`).

## 2. Verificación

| Comprobación | Resultado |
|---|---|
| `npm test` | **1257/1257**, 37 suites (antes 1141). `seedDemo.test.js` aporta 89 |
| `npm run test:rbac` | **529/529** (61 rutas; las dos nuevas cubiertas por la matriz) |
| `npm run build` | Correcto |
| Seed `demo` sobre un PostgreSQL **desechable** | Conteos esperados; 0 violaciones en las consultas de invariantes; modelo v1 0,9933; los 7 clasificados como se preveía; PDI con brechas en las cohortes compartidas; segunda pasada sin diferencias |

## 3. Revisión con Codex (2 rondas)

| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| SD-01 (media): el GET público devolvía `actualizado_por` (correo del último editor) | Confirmado | Proyección explícita de los campos públicos | `dominios.test.js` |
| SD-02 (media): si la carga privada fallaba, el editor guardaba la lista pública y borraba los correos exactos | Confirmado | Sin la lista completa no se edita ni se guarda; reintento; una respuesta tardía no pisa lo editado | Reproducción con el componente real; el frontend no tiene arnés de tests |
| SD-03 (media): la bitácora `editar_dominios` daba a RRHH los correos exactos | Confirmado | Al leer se muestran los dominios y cuántos correos exactos hay, no cuáles; la fila íntegra sigue en la base | `dominios.test.js` |
| SD2-01 (baja): las respuestas de los PUT llevaban `actualizado_por` a `localStorage` | Confirmado | Toda respuesta de configuración va proyectada | `dominios.test.js`; sin tercera ronda (máximo 2) |
| SD2-02 (media): `bitacora.usuario` muestra a RRHH el correo del actor | **Pendiente: decisión de diseño** | — | — |

## 4. Decisión pendiente: SD2-02

**El problema:** si el superadministrador entra con un correo exacto (por ejemplo un Gmail) y edita los dominios, RRHH ve ese correo en la columna «usuario» de la auditoría.

**Mi recomendación es (a).** La garantía de D1 protege la **lista de acceso**, no la identidad de quien actúa, y RRHH audita las acciones de todos por diseño. Además, el caso solo se da con un superadmin que entra por correo exacto, y en una instalación real el superadmin tiene correo corporativo.

| Opción | Qué implica |
|---|---|
| **(a)** Aceptarlo y documentarlo | La auditoría identifica al actor por su cuenta, como en el resto del sistema. Se corrige la redacción de `CLAUDE.md` y `docs/despliegue.md` para no prometer más de lo que se hace |
| (b) Ocultar el correo del actor a RRHH cuando sea un correo exacto | RRHH vería la cédula o el rol en su lugar. Cambia cómo se muestra la auditoría y obliga a revisar el filtro por usuario, que podría servir para adivinar correos |

## 5. Para reconstruir (cuando lo autorices)

```powershell
docker compose --profile dev down -v
docker compose --profile dev up --build
```

- **Borra la base de desarrollo actual,** incluidos los cambios que hicimos a mano: correos `@tipti-evaluacion.com`, reparación de evaluados y la migración de la outbox ya aplicada. El seed nuevo reproduce lo que vale la pena de esos cambios. **También borra el volumen de modelos.**
- **Duración:** el servicio `seed` siembra la base y entrena el modelo en unos segundos. Se ve en `docker compose logs seed`.
- **Correo:** `.env` ya tiene `SMTP_DESTINATARIOS_PERMITIDOS=tipti-evaluacion.com`, que cubre todas las cuentas sembradas salvo tu Gmail. Si quieres avisos en el Gmail, añádelo como correo exacto.

## 6. Verificación manual en PostgreSQL (la tarea toca `seed.py` y los compose)

1. **Seed `demo` sobre una base nueva, dos veces seguidas.**
   - Conteos: 4 cuentas con `DEV_ADMIN_CORREO`, 4 formatos, 8 personas, 5 períodos cerrados y 35 evaluaciones.
   - Las consultas de invariantes (pesos, metas, puntajes, `lista`, sello, snapshot) deben dar 0.
   - `dominios_correo` debe ser exactamente `{tipti-evaluacion.com, <tu Gmail>}`.
2. **Con el `schema.sql` del lote 1 ya integrado:** el mismo seed no debe violar ninguno de sus CHECK nuevos.
3. **Perfil `e2e`:** igual que antes (`tipti.market`, `admin.do@`, `superadmin@`), y la ruta del generador solo existe en esa pila.
4. **Modelo:** una única versión activa con `origen = 'sintetico_preentrenado'` y 7 clasificaciones, y ninguna fila de la cohorte sintética en `colaboradores` ni en `evaluaciones` (no deben existir cédulas `SINT%`).
5. **CSV real:** vista previa y confirmación de `demo-colaboradores.csv` sobre la base sembrada (8 sin cambios, nada escrito salvo su bitácora) y sobre una base sin esas 8 personas (8 altas).
6. **Login:**
   - con el Gmail exacto, se entra;
   - con otro Gmail, 403, y el mensaje no muestra tu correo;
   - `GET /api/config-empresa` sin sesión no contiene ningún correo.

## 7. Archivos

- **Nuevos:**
  - `backend/scripts/seed-demo.js`
  - `backend/tests/seedDemo.test.js`
  - `db/seed/demo.json`
  - `db/seed/demo-colaboradores.csv`
  - `analytics/app/preentreno.py`
  - los informes de Codex `2026-10-29-seed-demo.md` y `-2.md`
- **Modificados:**
  - `db/seed/seed.py`
  - `docker-compose.yml` y `docker-compose.e2e.yml`
  - `backend/src/utils/dominios.util.js` y sus usos (`auth.service`, `empresa.service`, `usuarios.service`, `cargaColaboradores.util`)
  - `bitacora.repo.js`
  - `env.js`, `validar.js` y `routes/index.js`
  - `analitica.controller.js` y `empresa.controller.js`
  - `datosMuestra.service.js` y `config.repo.js` (solo se exportan los catálogos)
  - `analytics/app/main.py` y `modelo.py`
  - `ConfiguracionNegocio.jsx`, `Dashboard.jsx` y `PanelAdmin.jsx`
  - los tests de dominios, login, arranque, rutas y permisos
  - documentación: `README.md`, `CLAUDE.md`, `docs/despliegue.md`, `.env.example`, `docs/matriz-rbac.md` (regenerada) y la bitácora técnica
- **Sin cambios:** `schema.sql` y migraciones.
