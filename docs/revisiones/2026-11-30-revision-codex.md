# Revisión independiente de seguridad e integridad

Fecha: 2026-11-30. HEAD: `d3f85ba378acf118bb0b0687571320b052202c56`.
Alcance: commits `510835e..HEAD`, incluidos los merges de IA, y cambios sin commitear contra ese HEAD (al inicio no se observó ninguno).

Foco solicitado:

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
> 
> - Lote 2 (F01–F04): `frontend/src/autoguardado.js` y su uso en `FormularioEvaluacion.jsx`. ¿Puede perderse un cambio, aplicarse una respuesta vieja o marcarse lista con datos no guardados? ¿El cleanup al cambiar de evaluación envía lo pendiente con el id correcto?
> - Merge de IA: migración `2026-11-09-ia-recomendaciones.sql` frente a `schema.sql`, privilegios de `analytics_ro`, triggers del plan, circuito de fallos del LLM y ausencia de datos personales en la llamada a Azure.
> - A06 (`analytics/app/modelo.py::combinar_correcciones`, `db.correcciones_admin`): ¿las correcciones antiguas pueden seguir contaminando la serie actual? ¿Los ejemplos `<cedula>@<horizonte>` sesgan la validación cruzada?
> - KAN-103: tarjeta de umbrales en `PanelAdmin.jsx` y su efecto sobre evaluaciones existentes (snapshot).
> - `validacion/` y `deploy/programar-respaldo.ps1`: ¿los scripts funcionan en Windows PowerShell 5.1? ¿La prueba de carga puede escribir en datos que no sean de demo?
> - Umbrales automáticos por cohorte (`analytics/app/atencion.py::contexto_cohortes`) y paridad con `backend/src/utils/atencion.util.js`: ¿hay casos (cohortes chicas, empates, NaN, métodos mezclados con clasificaciones viejas) en que Python y JS den alertas o razones distintas?
> - Cumplimiento de metas (`db.cumplimiento_objetivos`, features nuevas): ¿la fórmula es correcta para objetivos indirectos, metas negativas o cero? ¿Un modelo entrenado antes sigue clasificando (`feature_names_in_`)?
> - Metas sugeridas (`analytics/app/metas.py`, `GET /api/evaluaciones/:id/sugerencias-meta`, `ObjetivosEvaluacion.jsx`): autorización, que nunca cambie una meta sin clic, y casos borde de la proyección.
> - Filtros y exportación del tablero (`Dashboard.jsx`, `reportes.service.js::analiticaXLSX`): ¿el Excel expone a alguien que no debería verlo o datos de personas inactivas?
> - **Además, al final del informe, una sección «Qué falta»**: compara lo construido con el RF-08 y los RNF-01 a RNF-06 del anteproyecto (`docs/` y `CLAUDE.md`) y lista lo que no está implementado o no está verificado.

## Resultado

Crítica: 0; alta: 1; media: 2; baja: 0. Hay riesgos de pérdida de cambios y resultados analíticos incorrectos, además de una salvaguarda insuficiente para la carga.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia |
|---|---|---|---|
| C-01 | Alta | Se puede editar mientras se marca lista y perder la edición | Inferido del flujo y estados de interfaz |
| C-02 | Media | Los objetivos con meta cero desaparecen del cumplimiento | Inferido de la consulta SQL |
| C-03 | Media | La carga escribe en cualquier base servida localmente | Inferido de las condiciones de autorización |

## C-01 — Edición concurrente con el cierre

- **Ubicación:** `frontend/src/pages/FormularioEvaluacion.jsx:176`, `:188`, `:357`, `:403`.
- **Reproducción inferida:** con una evaluación completa, pulsar «Marcar como revisada y lista» y, mientras está pendiente el POST, modificar observaciones o un resultado. `marcando` deshabilita el botón, pero no los campos. Tras resolverse `vaciar()`, el POST puede cerrar la evaluación antes de que el nuevo debounce envíe su PATCH; `cargar()` puede sustituir el estado visible por los datos anteriores. No se ejecutó una prueba de navegador ni se afirma una intercalación observada.
- **Impacto:** un cambio introducido puede no formar parte de la evaluación cerrada; el PATCH posterior puede ser rechazado por el cambio de estado.
- **Corrección propuesta:** bloquear los campos antes de vaciar y hasta terminar el cierre; verificar que no haya revisiones nuevas antes del POST y conservar lo no enviado ante fallo.

## C-02 — Se excluyen objetivos con meta cero

- **Ubicación:** `analytics/app/db.py:110`.
- **Reproducción inferida:** una evaluación cerrada con objetivo indirecto de meta 0 y resultado 5 no satisface `cumplimiento_meta <> 0` y se excluye. Si es el único objetivo, no hay fila de cumplimiento y `features.py::_cumplimiento` devuelve el neutro 1 y `cumplimiento_n=0`. Si hay otros, se calcula solamente sobre ellos. No se ejecutó la consulta contra PostgreSQL.
- **Impacto:** una meta de cero incumplida deja de influir en el modelo y la alerta; el agregado no representa todos los objetivos ponderados.
- **Corrección propuesta:** definir una regla de dominio para meta cero, aplicarla coherentemente con el motor y expresar por separado casos no calculables; no descartarlos silenciosamente.

## C-03 — La prueba de carga puede sobrescribir datos reales locales

- **Ubicación:** `validacion/carga/carga.js:29`, `:75`; `validacion/carga/ejecutar-carga.ps1:15`.
- **Reproducción inferida:** apuntar `BASE_URL` a `http://localhost:18080` o `http://host.docker.internal:18080` con `EVAL_ID` de una evaluación real y token autorizado. Ambas comprobaciones consideran local la URL y no exigen confirmación de escritura; `guardar()` reemplaza `observaciones` repetidamente. No se ejecutó contra ninguna base.
- **Impacto:** se pierden observaciones y se generan entradas permanentes de auditoría en una instalación real local. La dirección de red no acredita que la base sea demo.
- **Corrección propuesta:** exigir habilitación explícita para toda escritura y validar mediante un marcador fiable que el entorno y la evaluación son desechables; usar datos creados específicamente para el ensayo.

## Lo comprobado sin hallazgos

Las siguientes observaciones son de lectura, no pruebas integradas:

- El cleanup captura el `id` de la instancia al crear `enviar` y descarta aplicaciones tras `cerrar`; no usa el id nuevo para su PATCH. La cola acumula secciones, serializa peticiones y `vaciar` espera las pendientes; esto no cubre C-01.
- A06 compara el horizonte actual y añade los anteriores como filas propias; `personas_de` agrupa por cédula y `StratifiedGroupKFold` mantiene ese grupo unido. No se midió la validez estadística de las etiquetas.
- El XLSX analítico exige `ct.vigente AND c.activo_app`; la ruta exige `reportes.exportar`. No se ejecutó RBAC ni se verificaron todas las combinaciones de permisos.
- El payload de Azure construido en `explicaciones.py` contiene marcadores de curso y cifras, sin cédula ni nombre; el fallo de transporte produce plantilla y abre el circuito del lote. Esto no verifica el tráfico real ni la configuración del proveedor.
- La ruta de sugerencias comprueba evaluación asignada o permiso de ver todas, y restringe el historial por evaluador. No se hizo prueba de extremo a extremo de autorización o interfaz.
- En clasificación se seleccionan `feature_names_in_` cuando existe, permitiendo por diseño usar columnas de un modelo anterior. No se cargó un artefacto antiguo.

## Validación realizada y límites

Se ejecutaron `git log --oneline 510835e..HEAD` (14 entradas, incluidos dos merges), `git rev-parse HEAD`, `git status --short`, `git diff 510835e HEAD` y listado de archivos (77). Se leyeron los archivos tocados y se inspeccionaron selectivamente dependencias; no se ejecutaron migraciones ni se alteró la base. Se intentaron `npm test -- --runInBand` y `npm run build`: ambos terminaron con código 1 antes de iniciar porque la política de PowerShell bloqueó `npm.ps1`; no hay cifra de pruebas aprobadas ni build validado. No se ejecutaron Docker, PostgreSQL, k6, ZAP, Azure ni navegadores. No se verificó empíricamente la equivalencia completa migración/schema, privilegios y triggers, paridad Python/JS en todos los bordes, snapshot de umbrales, ni compatibilidad de scripts con Windows PowerShell 5.1. La lectura no demuestra ausencia de otros defectos.

## Qué falta

- **RF-08:** validar con datos y etiquetas humanas independientes la calidad del modelo, el tiempo de análisis y el comportamiento integrado de filtros, exportación y recomendaciones; comprobar migraciones y casos límite indicados arriba.
- **RNF-01:** ejecutar ZAP autenticado y RBAC completo, y verificar privilegios reales de PostgreSQL y el tráfico de Azure.
- **RNF-02:** realizar las sesiones con al menos cinco evaluadores y medir tiempos y errores.
- **RNF-03:** medir percentiles de carga con una base desechable y corregir C-03 antes del ensayo de escritura.
- **RNF-04:** medir cobertura actual de módulos críticos; no se pudo ejecutar la suite.
- **RNF-05:** comprobar navegadores y apertura del XLSX en Excel y Google Sheets; el build no se validó.
- **RNF-06:** resolver C-01 y verificar persistencia, programación diaria de respaldos, recuperación en menos de una hora y disponibilidad del 99 %. La tarea programada depende de una sesión iniciada según el propio script.