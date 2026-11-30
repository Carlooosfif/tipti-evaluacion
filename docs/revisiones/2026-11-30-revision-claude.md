# Revisión independiente — commits 510835e..HEAD (2026-11-30)

Revisor: Claude (sin participación en el código). Alcance: `git log 510835e..HEAD` (12 commits, incluido el merge de `feat/ia-recomendaciones`), 73 archivos, +4326/−231.
Método: lectura del código y de sus dependencias, ejecución de las suites y scripts propios fuera del repo (`$HOME/tmp-rev/`). En cada hallazgo se indica si la reproducción fue **EJECUTADA** o es **INFERIDA** del código. No hay PostgreSQL ni Docker en la VM: nada de lo que depende del motor se ejecutó.

## Resumen

| Severidad | N.º | IDs |
|---|---|---|
| Crítica | 0 | — |
| Alta | 2 | R-01, R-02 |
| Media | 9 | R-03 a R-11 |
| Baja | 10 | R-12 a R-21 |

## Cifras de las suites (ejecutadas)

- Jest backend, 3 fragmentos con `--testTimeout=30000`: 21 + 20 + 20 = **61 suites, 972 + 466 + 472 = 1 910/1 910 aprobadas**. (La bitácora dice «59 suites»; el número de pruebas coincide.)
- Pytest analytics (`--deselect test_embeddings_offline_reales`): **92 aprobadas, 5 omitidas (requieren PostgreSQL), 1 deseleccionada**.
- esbuild sobre `FormularioEvaluacion.jsx`, `ObjetivosEvaluacion.jsx`, `PanelAdmin.jsx`, `Dashboard.jsx`, `RevisionAnalitica.jsx`, `CatalogoCursos.jsx`, `App.jsx`: compilan sin errores.
- No ejecutado: `npm run test:rbac`, pruebas `*.pg.mjs`, pytest con PostgreSQL, `npm run build`, navegador.

---

## Hallazgos

### R-01 (alta) — A06: la validación cruzada mezcla a la misma persona entre entrenamiento y prueba e infla la accuracy que decide la activación (RF-08)
- **Dónde:** `analytics/app/modelo.py:63-92` (`combinar_correcciones` añade filas `<cedula>@<horizonte>`) y `modelo.py:125-126` (`StratifiedKFold` sin grupos).
- **Reproducción (EJECUTADA, `tmp-rev/cv.py`):** 120 personas con **etiquetas aleatorias**; 40 de ellas con correcciones en dos horizontes anteriores cuyo vector es casi el actual (la serie anterior es un prefijo de la actual). Resultado:
  ```
  filas 200 usadas 80
  personas con filas en train y test del mismo pliegue: 39
  accuracy CV estratificada (etiquetas ALEATORIAS): 0.68
  accuracy CV por grupos (cedula): 0.24
  ```
  Con etiquetas sin señal la CV estratificada reporta 0,68 frente a 0,24 (azar con 4 clases) al agrupar por cédula. La fuga sube la métrica que decide `apto = acc >= 0.80`.
- **Impacto:** un modelo puede activarse por memorizar personas, no por generalizar. Además las filas extra cuentan para el mínimo de 100 registros (`modelo.py:121`): 60 personas con correcciones en dos horizontes ya suman 100+ «registros etiquetados». La bitácora (A06, «Contrapartida») reconoce que «la validación cruzada no agrupa por persona», pero no lo mitiga.
- **Corrección:** `StratifiedGroupKFold` con `groups = índice.split('@')[0]`; contar personas distintas (no filas) para el mínimo de 100; registrar en `metricas` ambas cifras.

### R-02 (alta) — Umbrales por percentil: siempre marca ~30 % de cada cohorte, aunque todos rindan bien
- **Dónde:** `analytics/app/atencion.py:23-52` y `76-86`.
- **Reproducción (EJECUTADA, `tmp-rev/coh.py`):**
  ```
  caso alto rendimiento: {'percentil': 5.0, ...} ('atencion_prioritaria', 'en el 10 % más bajo de su cohorte N1 (n=10), percentil 5')
  percentiles 10 distintos: [5.0, 15.0, 25.0, 35.0, ...]
  ```
  Nueve personas con 4,9/5 y una con 4,8/5: la de 4,8 queda en **atención prioritaria**. Con 10 valores distintos, 1 queda en prioritaria y 2 en monitoreo (el `<= 25` con rango medio incluye el percentil 25,0: 30 %, no 25 %).
- **Impacto:** la salida principal del RF-08 («atención prioritaria») y el Excel exportado señalan a personas sin ningún problema absoluto; se lee como una «curva forzada». Es difícil de defender ante el tribunal si no hay un piso absoluto. La bitácora lo reconoce como contrapartida, pero la interfaz no lo matiza.
- **Corrección:** exigir una condición absoluta además del percentil (p. ej. `ultimo < meta de la escala` o `zscore <= -1`), usar `<` en vez de `<=` para que monitoreo sea ≤ 25 % real y documentar el criterio en la Sección de IA.

### R-03 (media) — Cumplimiento de metas invertido con metas negativas de sentido directo
- **Dónde:** `analytics/app/db.py` (`cumplimiento_objetivos`, `CASE ... ELSE d.resultado_alcanzado / d.cumplimiento_meta`).
- **Reproducción (EJECUTADA, réplica del CASE en `tmp-rev/cump.py`):** directa, meta −100: resultado −50 (supera) → 0,5; resultado −150 (peor) → 1,5. Indirecta, meta −5, resultado −10 → 2. El motor (`motor.service.js:57`) sí acepta metas negativas ordenadas (`min < meta < supera`).
- **Impacto:** feature del modelo y alerta de «cumplimiento bajo el mínimo» al revés para objetivos como «reducir pérdida».
- **Corrección:** calcular el cumplimiento con los umbrales del propio objetivo (o el puntaje 0–5 del motor normalizado) o excluir metas ≤ 0 y documentarlo.

### R-04 (media) — `cumplimiento_metas` toma el último período CON objetivos, no el último período evaluado
- **Dónde:** `analytics/app/features.py:64-72`.
- **Reproducción (EJECUTADA, `tmp-rev/cump.py`):** serie 2024-Q1..2025-Q2, objetivos solo en 2024-Q1 con 50 %:
  `cumplimiento usado: 0.5 n: 1.0 -> ('monitoreo', 'cumplimiento de metas 50 % (mínimo 80 %)')`.
- **Impacto:** alerta de monitoreo «en su último período» (texto de `RevisionAnalitica.jsx:25`) basada en un dato de hace años.
- **Corrección:** usar el cumplimiento solo si su `orden_periodo` coincide con el último de la serie de puntajes; si no, neutro y `cumplimiento_n = 0`.

### R-05 (media) — Autoguardado: al cambiar de evaluación, un PATCH fallido se pierde sin aviso
- **Dónde:** `frontend/src/pages/FormularioEvaluacion.jsx` (cleanup del efecto: `actual.vaciar().catch(() => {}); actual.cerrar();`) y `frontend/src/autoguardado.js:43-48`.
- **Reproducción (EJECUTADA, `tmp-rev/ag-test.mjs` con el módulo real):**
  ```
  E1 enviados 1 errores notificados 0 pendiente() true
  E2 intentos en 500ms 1 pendiente true
  ```
  El envío del cleanup sale con el id correcto (bien), pero si falla, `cerrado` suprime `alError`, la cola queda descartada y `beforeunload` ya mira la cola nueva. E2: tras un error de red no hay reintento automático hasta la siguiente edición.
- **Impacto:** pérdida silenciosa del último cambio (RNF-06, «persistencia del avance»).
- **Corrección:** no cerrar la notificación de error en el cleanup (aviso global o bloquear la navegación con `useBlocker`), y reintentar con backoff mientras haya pendiente.

### R-06 (media) — Autoguardado: un valor rechazado por la validación local queda en pantalla, nunca se envía y el error desaparece con la siguiente edición
- **Dónde:** `FormularioEvaluacion.jsx` `programarGuardado` (el `catch` hace `return` sin encolar) y `mutar` (el `setEv` ya aplicó el valor).
- **Reproducción (INFERIDA del código):** escribir `99999999999` en «Resultado alcanzado» → `numero()` lanza → se muestra el error y no se encola; luego cambiar una competencia → `setErrorValidacion(null)`, estado «sincronizado». «Marcar como revisada y lista» vacía la cola (sin el resultado) y el backend valida el valor anterior.
- **Impacto:** se puede marcar lista una evaluación con un dato distinto del que se ve (F02 cubre lo encolado, no lo rechazado).
- **Corrección:** guardar los campos inválidos en un estado `invalidos` y bloquear «Marcar lista» mientras no esté vacío; no limpiar el error de otra sección.

### R-07 (media) — A06: el vector «que la persona vio» se reescribe en cada análisis
- **Dónde:** `analytics/app/modelo.py:233-249` (`ON CONFLICT ... DO UPDATE SET features = EXCLUDED.features, etiqueta_modelo = ...`), sin condición sobre `etiqueta_corregida`.
- **Reproducción (INFERIDA):** corregir una clasificación del horizonte H; ejecutar otro análisis antes de que cambie el horizonte → `features` (incluidos percentil y cumplimiento) y `etiqueta_modelo` de la fila corregida se sustituyen. Cuando H pasa a ser anterior, `combinar_correcciones` entrena con el último vector calculado, no con el de la corrección; `ia_correcciones` no guarda el vector.
- **Impacto:** el ejemplo humano de entrenamiento no es reproducible ni auditable, contra lo que afirma la bitácora («el vector guardado es lo que la persona efectivamente vio»).
- **Corrección:** guardar el vector en `ia_correcciones` (columna `features JSONB`) y que `correcciones_admin` lo lea de ahí.

### R-08 (media) — Brechas del análisis asumen frecuencia trimestral (contradice la decisión «analítica adaptativa»)
- **Dónde:** `analytics/app/recomendador.py:82` y `87` (`ORDER BY e.anio DESC, e.numero_periodo DESC` y `make_date(e.anio, e.numero_periodo*3, 1)`).
- **Reproducción (INFERIDA):** con un período mensual con `numero_periodo` ≥ 5 (`schema.sql:184` lo permite hasta 12), `make_date(2024, 15, 1)` da `date field value out of range` en PostgreSQL y aborta todo `/clasificar`. Con semestrales la ventana de 24 meses y el orden son erróneos.
- **Impacto:** CLAUDE.md («La analítica es adaptativa a la frecuencia del ciclo… soporta frecuencias mixtas») y la decisión trimestral («el soporte interno se conserva a propósito») quedan contradichos.
- **Corrección:** usar `periodo.orden_cronologico`/`periodos_por_anio` del `config_periodo` (fin de período = `make_date(anio, numero_periodo * 12 / periodos_por_anio, 1)`).

### R-09 (media) — Metas sugeridas filtran resultados históricos que el evaluador no puede ver
- **Dónde:** `backend/src/controllers/analitica.controller.js` (`sugerenciasMeta`) + `analytics/app/db.py::historial_objetivos` + `metas.py:60` (el fundamento lista los resultados).
- **Reproducción (INFERIDA):** el evaluador solo ve evaluaciones donde es `cedula_evaluador_actual` (`evaluaciones.controller.js:25-28`). Si recibe a una persona reasignada, el fundamento «Tus últimos 3 resultados fueron …» muestra resultados de evaluaciones cerradas de otros evaluadores. Tampoco se exige estado `definicion_objetivos`.
- **Lo que está bien:** el rol `lectura` no llega (permiso `evaluaciones.editar` = admin y evaluador) y otro evaluador recibe 403 (código y `sugerenciasMeta.test.js`). La meta nunca cambia sin clic (`ObjetivosEvaluacion.jsx`, solo `onClick` de «Usar sugerencia»).
- **Corrección:** limitar el historial a evaluaciones con `cedula_evaluador_actual` = quien pide (o mostrar solo la meta sugerida sin los valores) y exigir la fase de definición.

### R-10 (media) — La prueba de carga puede escribir en una instalación real y deja huella permanente en la bitácora
- **Dónde:** `validacion/carga/carga.js:72-77`, `ejecutar-carga.ps1:19-21`.
- **Reproducción (INFERIDA):** el uso documentado admite `-BaseUrl https://tipti-evaluacion.com`; con `-EvalId`, 5 VU × 3 min / 1,2 s ≈ 750 PATCH que sobrescriben `observaciones` y cada uno inserta una fila `editar` en la bitácora append-only (`evaluaciones.service.js:343-347`), imborrable. Ningún control comprueba que la base sea la demo.
- **Corrección:** abortar si `GET /config-empresa` no indica demo (o exigir `-SoyDemo`), y no aceptar `-EvalId` con un `BaseUrl` público.

### R-11 (media) — El respaldo diario solo corre con la sesión de Windows abierta
- **Dónde:** `deploy/programar-respaldo.ps1:10-16`.
- **Reproducción (INFERIDA, no hay Windows):** `Register-ScheduledTask` sin `-Principal`/`-User` registra la tarea en modo interactivo («solo cuando el usuario haya iniciado sesión»); `-WakeToRun` despierta el equipo pero no ejecuta sin sesión. Docker Desktop además arranca con la sesión. Puede exigir consola elevada según la política local (no verificado).
- **Impacto:** RNF-06 («respaldo diario») no queda garantizado.
- **Corrección:** `New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType S4U -RunLevel Highest` (o documentar que la PC debe quedar con sesión iniciada) y comprobar el resultado (`LastTaskResult`) en la evidencia.

### R-12 (baja) — Paridad Python/JS: textos distintos y caídas distintas en casos borde
- **Dónde:** `analytics/app/atencion.py:69-95` vs `backend/src/utils/atencion.util.js:9-31`.
- **Reproducción (EJECUTADA, `tmp-rev/par.py` + `par.js`, 17 casos):**
  ```
  DIFF z_redondeo2 (z=-1.125, fijo) | py="z=-1.12" | js="z=-1.13"
  DIFF explicit_null_pct | py=monitoreo (toma el snapshot) | js=sin_alerta
  DIFF percentil_none | py=TypeError | js=atencion_prioritaria "percentil 0"
  DIFF cohorte_n_ausente | py=KeyError | js=atencion_prioritaria "(n=NaN)"
  DIFF zscore_none | py=TypeError | js=sin_alerta
  DIFF cohorte_none | "None" vs "null"
  ```
  Las demás 11 coinciden (clasificación vieja sin `metodo`, cadenas, `pct` vacío, booleanos, redondeos de percentil y cumplimiento). El primero es alcanzable: `zscore` se guarda con 4 decimales y valores como −1,125 son exactos en binario; Python redondea a par y `toFixed` hacia arriba, en contra de lo que afirma la bitácora («redondeo .5 hacia arriba en ambos»). Con la demo (< 10 personas, método «fijo») el texto tras una corrección cambia. Los demás no son alcanzables hoy (los llamadores pasan siempre el mínimo y `contexto_cohortes` siempre rellena), pero el JS convierte un dato faltante en «atención prioritaria».
- **Corrección:** formatear z con `_r(z*100)/100` en ambos; en JS, `null`/`NaN` en percentil → caer a «fijo» o lanzar; añadir estos casos a `atencion-paridad.json`.

### R-13 (baja) — Lista `PENDIENTES` y comentario de migración desactualizados (A06)
- `backend/src/services/ia.service.js:5-6` y `analytics/app/recomendador.py:11-12` siguen listando «A06: correccion antigua en serie nueva», que se copia en cada entrada de bitácora (`corregir_clasificacion`, `analisis_recomendaciones`) y en `ia_analisis.resultado`. `db/migraciones/2026-11-09-ia-recomendaciones.sql:1` dice «sin … A06». La auditoría registra un pendiente ya resuelto.

### R-14 (baja) — Recurso personal de Azure como valor por defecto
- `analytics/app/explicaciones.py:37`, `docker-compose.prod.yml` y `.env.prod.example` traen `https://carlosochoa-0436-resource.openai.azure.com/` por defecto. Una instalación de Tipti con clave propia y sin `AZURE_OPENAI_ENDPOINT` enviaría su clave a ese host. Dejar el endpoint vacío y tratarlo como «sin_configuracion».

### R-15 (baja) — CLAUDE.md dice que `analytics_ro` es de «solo lectura»
- `CLAUDE.md:98` frente a los INSERT/UPDATE de `schema.sql:1262-1269` y del bloque IA (INSERT en `ia_analisis`, `ia_recomendaciones`, columnas de `clasificaciones_tendencia` y `modelo_versiones`; UPDATE `vigente`, `features`…). El comentario de `schema.sql:1240` sí lo explica; la decisión bloqueada debería decir «solo lectura del dominio + escritura de sus salidas».

### R-16 (baja) — `pct_minimo_meta` de la alerta analítica no respeta el snapshot
- `modelo.py:198` usa la configuración vigente para juzgar el cumplimiento de evaluaciones pasadas, mientras la tarjeta de KAN-103 (`PanelAdmin.jsx`) dice que «las existentes conservan los suyos» y cada evaluación guarda su `pct_minimo_meta`. Usar el de cada evaluación o decir en la tarjeta que la alerta analítica usa el valor vigente.

### R-17 (baja) — Metas sugeridas: casos borde
- **EJECUTADO (`tmp-rev/metas.py`):** indirecta con historial −5, −6, −7 y meta −6 → sugiere **0** (el piso de 0 se aplica después del acotado ±25 %, queda fuera de [−7,5; −4,5]). `normalizar("NPS ≥ 8") == normalizar("NPS ≤ 8") == "nps 8"`: objetivos opuestos comparten historia. El «±25 % de la meta anterior» usa la meta actual de la evaluación si ya existe (texto engañoso). Con un dato: `None` (correcto); meta 0: sin acotar (correcto).
- **Corrección:** acotar después del piso; normalizar sin descartar símbolos (`unicodedata` + quitar solo marcas combinantes, como en el JS).

### R-18 (baja) — Respuesta «vigente» recorta el comentario del objetivo mientras se escribe
- `FormularioEvaluacion.jsx` (`alAplicar` vigente: `objetivos: r.objetivos`) + `texto()` hace `trim`. Escribir «Cumplió », pausar 1,2 s: el servidor devuelve «Cumplió» y el siguiente carácter queda pegado. Preexistente, pero F03 era el lugar para resolverlo: conservar `comentario` local y tomar del servidor solo `puntaje`/`puntaje_ponderado`. (INFERIDO.)

### R-19 (baja) — Análisis no atómico
- `recomendador.py:73-129`: `clasificar_todos` publica vigencias en su transacción; si después falla el presupuesto o el INSERT de `ia_analisis`, las clasificaciones quedan publicadas sin análisis ni bitácora. Si el backend corta a los 110 s (`analitica.controller.js`), el análisis puede terminar sin la entrada `analisis_recomendaciones`. (INFERIDO.)

### R-20 (baja) — Las features de cumplimiento no tienen señal con weak labeling
- `features.py:150-163`: las etiquetas débiles no usan `cumplimiento_*`; sin correcciones HITL el RF no puede aprender de ellas, y en la cohorte sintética el cumplimiento se genera desde el puntaje (`preentreno.py:74-81`), así que la importancia 0,07 que cita la bitácora es un artefacto. Además, la accuracy 1,00 mide cuánto reproduce el RF las reglas que generaron sus etiquetas. Debe decirse así en la tesis.

### R-21 (baja) — Guía de RNF con cifras no verificables en esta revisión
- `docs/validacion/README.md` declara «RBAC ✔ 711/711» y «backend 87,6 % de líneas»; no se pudieron ejecutar aquí (RBAC requiere PostgreSQL; la cobertura de `analytics` no se informa). ZAP baseline corre sin autenticar: solo ve el login y los recursos estáticos.

---

## Comprobado y correcto (con evidencia)

- **Migración IA = bloque de `schema.sql`:** `diff` del bloque tras `=== IA RECOMENDACIONES` contra la migración → `IDENTICO`. Idempotencia por lectura: `IF NOT EXISTS`, `ON CONFLICT DO NOTHING`, triggers con guardas, vigencia inicial solo al crear la columna.
- **Privilegios:** `analytics_ro` inserta solo columnas de salida en `clasificaciones_tendencia` (`REVOKE INSERT` + `GRANT INSERT (...)`), ya no tiene UPDATE de `etiqueta_corregida/corregido_*`; las tablas `ia_*` de eventos son inmutables por trigger; `app_rw` no recibe UPDATE/DELETE sobre ellas (el `GRANT ... ON ALL TABLES` corre antes de crearlas).
- **Triggers del plan + `decidir`:** descartar una recomendación antigua no borra la aprobación sostenida por otra (`ia.service.js:70-72` solo borra si `existente.decision_id === anterior.id`); el trigger diferido cubre el caso inverso.
- **Azure sin datos personales (EJECUTADO, `tmp-rev/llm.py` con servidor HTTP local):** el cuerpo enviado es `[{"curso":"curso_1","brecha":1.2,"peso":0.25,"similitud":0.61,"puesto":0.7,"urgencia":1.4}]`; ni cédula, ni nombre, ni competencia, ni puesto. La competencia y el puesto se insertan localmente. `str.format` con texto del LLM está acotado: el conjunto de marcadores debe ser exactamente el permitido, así que `{brecha.__class__}` o `{brecha:>1e9}` se rechazan.
- **Circuito del LLM (EJECUTADO):** con HTTP 500 → `['fallo_proveedor', 'circuito_abierto', 'circuito_abierto']`.
- **Modelo anterior a la mejora B (EJECUTADO, `tmp-rev/viejo.py`):** un RF entrenado con 9 columnas (DataFrame) predice con `X[feature_names_in_]`. Solo fallaría un artefacto entrenado con arrays sin nombres; en el repo todos los entrenamientos usan DataFrame. `main.py`, `explicaciones.py` y `recomendador.py` no usan `FEATURE_COLS`.
- **Autoguardado (EJECUTADO, E3):** con dos `vaciar()` concurrentes y una edición en vuelo, la primera respuesta llega con `vigente=false` y la segunda con `true`; un solo PATCH a la vez; el cleanup envía con el id de su propia cola. La app no usa `StrictMode` (grep) y `mutar` ya no programa dentro del actualizador.
- **Exportación analítica:** solo `reportes.exportar` (administrador), filtra `vigente AND activo_app`; ExcelJS escribe cadenas, no fórmulas (sin inyección CSV/fórmula). Filtros del tablero en cliente sobre datos ya autorizados para `analitica.ver`.
- **KAN-103:** mismo endpoint y rangos que el servidor (`umbralesPanel.test.js`), solo administrador (`ciclo.configurar`).
- **Catálogo:** `enlace` solo `http/https`, sin credenciales (`catalogoCursos.service.js:22`), así que el `<a href>` de `RevisionAnalitica.jsx` no admite `javascript:`.
- **PowerShell 5.1:** los tres `.ps1` nuevos están en UTF-8 **con BOM** (`file`), necesario para las tildes en 5.1; `[Parameter(Mandatory)]` y los cmdlets de ScheduledTasks existen desde 3.0/Windows 8. ZAP baseline es pasivo.

---

## Qué falta (frente a RF-08 y RNF-01 a RNF-06)

| Requisito | Construido | No implementado o no verificado |
|---|---|---|
| **RF-08** Analítica con IA | RF + weak labeling + HITL con motivo; umbrales por cohorte; cumplimiento de metas; recomendaciones de cursos con revisión humana; filtros por área, nivel, tendencia y atención; Excel; metas sugeridas | Validación sin fuga entre personas (R-01); accuracy medida contra etiquetas humanas reales (hoy mide reproducción de reglas, R-20); análisis de 292 personas en < 30 s no medido (la demo tiene 7); pytest con PostgreSQL y `*.pg.mjs` no ejecutados en esta revisión; criterio de alerta absoluta (R-02); soporte de frecuencias no trimestrales en brechas (R-08) |
| **RNF-01** Seguridad | RBAC por permisos, privilegios de BD, sin PII al LLM | ZAP no ejecutado (y sin autenticación cubre poco); `test:rbac` no ejecutado aquí; filtración de historial en sugerencias (R-09) |
| **RNF-02** Usabilidad | Protocolo y SUS definidos | Sin sesiones con ≥ 5 evaluadores; sin datos |
| **RNF-03** Rendimiento | Script k6 | No ejecutado; un único token de admin no representa a 25 evaluadores; sin salvaguarda de base demo (R-10) |
| **RNF-04** Mantenibilidad | Cobertura declarada del backend 87,6 % | Cobertura no medida en esta revisión; sin cifra para `analytics` ni para el frontend (solo `autoguardado.js` se prueba desde Jest) |
| **RNF-05** Compatibilidad | Lista de chequeo | Ningún navegador probado; `npm run build` pendiente; Excel en Google Sheets sin evidencia |
| **RNF-06** Fiabilidad | Cola de autoguardado, script de respaldo, guía de UptimeRobot y restauración | Pérdida silenciosa al salir con error (R-05) y valores rechazados (R-06); respaldo depende de la sesión abierta (R-11); 99 % de disponibilidad y recuperación < 1 h sin evidencia en esta revisión |

---

## Estado tras las correcciones (2026-11-30)

| ID | Estado |
|---|---|
| R-01, R-02, R-03, R-04, R-05, R-06, R-07, R-08, R-09, R-10, R-11, R-12, R-13, R-15, R-16, R-17, R-18 | Corregidos, con prueba donde es ejecutable sin PostgreSQL |
| R-14 | Documentado: la instalación actual depende del valor por defecto; se cambia al entregar |
| R-19, R-20, R-21 | Documentados como limitación (bitácora y tesis) |

Detalle en `docs/bitacora-tecnica.md`, entrada «Correcciones de la revisión independiente».
