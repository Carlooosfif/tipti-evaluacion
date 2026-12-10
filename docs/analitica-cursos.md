# Cursos y analítica: operación y contrato

El módulo informa tendencias y propone cursos. RRHH corrige clasificaciones y aprueba o descarta cada curso con motivo de 20–1000 caracteres y Guardar. Solo los aprobados forman el plan. No automatiza decisiones laborales.

## Fórmula v1 fija

Meta 4/5 y pesos iguales `1/n` para las competencias del formato. Usar hasta tres evaluaciones trimestrales `lista`, selladas y de períodos cerrados en los últimos 24 meses; promediar primero ítems por competencia y evaluación. En producción excluir `es_muestra`; `ANALYTICS_DEMO=1` permite incluirlos mostrando aviso.

`100 × U × R × Σ[(max(0,4−puntaje)/5) × (1/n) × S]`.

`U = 1 + 0,30 si declive + 0,20 si monitoreo o 0,40 si atención prioritaria`. `S` es coseno curso–competencia y `R` coseno curso–perfil del puesto, ambos con umbral 0,30. Urgencia es común a los cursos de una persona: no cambia su orden interno. Redondear factores a seis decimales; ordenar score descendente y código ascendente. Top 3; k entero 1..10 en API, FastAPI y función de dominio. Configuración fija en `ia_configuracion('v1')` y `recomendador.CONFIG`. El LLM solo redacta; no calcula ni ordena.

Los perfiles de puesto se construyen con cargo, formato, competencias e ítems; no son descripciones funcionales verificadas. Las similitudes no son probabilidades de aprendizaje. Si faltan competencias equivalentes, descripción o un perfil semántico de puesto, no inventar relaciones: reimportar catálogo tras completar configuración y volver a analizar. Se conservan las relaciones manuales antiguas para los otros consumidores; un curso antiguo incompleto no participa del nuevo ranking semántico.

## Catálogo

Pantalla `/cursos` («Cursos de la empresa», desde 2026-12-10), permiso `catalogo_cursos.gestionar`, solo administrador (RRHH). Solo cursos internos; en la analítica de cada persona se sugieren primero (similitud ≥ 0,30 con la competencia a reforzar en su formato) y después Coursera y Udemy. Regla completa en `docs/bitacora-tecnica.md` (2026-12-10). CSV UTF-8 con BOM, separador `;`:

`titulo;proveedor;enlace;descripcion;duracion_horas;idioma`

Duración vacía significa desconocida. Máximo 1 MB/5000 filas. Vista previa no escribe. Confirmación reenvía bytes y `?huella=...`; el servidor recalcula y rechaza 409 si cambió el plan. No token temporal. Merge por título+proveedor normalizados; no borrar ausentes. Título/proveedor distintos son alta nueva. Desactivar o editar cursos no forma parte de este importador. Descargas: plantilla y demo original de 24 cursos en `backend/src/assets/`. Embeddings y relaciones se guardan al confirmar, antes de publicar el lote completo. Un error conserva el catálogo anterior.

MiniLM `paraphrase-multilingual-MiniLM-L12-v2`, revisión `e8f8c211226b894fcb81acc59f3b34ba3efd5f42`, CPU, 384 dimensiones, pesos incluidos en imagen. Sin descargas en ejecución; `HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`. Se conservan cosenos y vectores; descripciones largas se fragmentan en 100 tokens con paso 80 y media normalizada.

## Análisis y explicación

`POST /api/analitica/clasificar`, permiso `analitica.gestionar`, ejecuta sin cola: clasifica y genera recomendaciones persistidas. Presupuesto cooperativo de cálculo 30 s; SQL con timeout 10 s y conexión/bloqueo 5 s; redacción tiene 60 s compartidos. El proxy vence a 110 s. No hay recuperación durable ni promesa de interrupción inmediata de un cálculo nativo en curso. Si se interrumpe entre clasificación y recomendaciones puede quedar clasificación nueva y recomendación anterior: A02 restante pendiente. La página sigue consultando lo guardado; no llama al LLM desde GET. Reentrenar es independiente y mantiene mínimo 100 y accuracy ≥0,80; siete empleados no bastan.

Proveedor `LLM_PROVIDER=azure_openai` por defecto; `ninguno` no conecta. Variables en `.env.prod.example`; la clave real se incorpora por el operador únicamente en `.env.prod`. Compose solo la pasa al servicio analytics, no al frontend ni al build. No hace falta una clave para ejecutar pruebas automáticas.

Azure: endpoint `https://carlosochoa-0436-resource.openai.azure.com/`, deployment `gpt-5-mini`, modelo solicitado `gpt-5-mini` versión `2025-08-07`, Estándar global. REST Chat Completions con api-version configurable (propuesta `2024-10-21`), `max_completion_tokens=1200`, `reasoning_effort=low`, sin temperature/top_p/max_tokens. Timeout 15 s, cero reintentos, máximo una llamada por persona con cursos, hasta siete llamadas en demo. Prompt contiene alias y cifras, nunca nombre/cédula/correo ni descripciones libres. Respuesta JSON con marcadores sustituidos por cifras exactas; inválida, incompleta, ausente o fallida => plantilla. Se registra uso del proveedor con reasoning ya incluido en completion_tokens; desconocido si no llega usage. Validación del lenguaje requiere también revisión humana; no es una prueba formal de veracidad semántica.

La referencia de costo para siete personas es USD 0,012775 esperados (6 300 entrada + 5 600 completado, incluyendo 3 500 razonamiento), hasta USD 0,0189 presupuestados (8 400 entrada + 8 400 completado) con tarifa de referencia pública OpenAI 0,25/2 USD por millón. No es tarifa Azure verificada. El usuario realiza la llamada real final y confirma compatibilidad de la api-version, disponibilidad del snapshot y tarifa efectiva. No se ejecutó ninguna llamada Azure real en esta tarea.

## HITL y permisos

Corrección: `POST /api/analitica/correccion`, `analitica.corregir`, body `{id,generado_en,etiqueta_anterior,etiqueta,motivo}`. Actor desde sesión. Conflictos 409, motivo corto 400. Etiqueta vigente recalcula atención/razón; la confianza sigue describiendo la predicción original. Corrección, evento y bitácora se guardan en una transacción. Solo se corrige la clasificación **vigente** (409 si ya no lo es). La explicación estadística es local y muestra tau, p, pendiente, Z, varianza, descensos y declive acumulado, con sus límites.

Decisión: `POST /api/analitica/recomendaciones/:id/decision`, `pdi.decidir`, body `{decision:'aprobado'|'descartado',motivo,revision}`. La revisión es el último id de decisión o 0; responde 409 si cambió. Evento inmutable y proyección del plan en la misma transacción que bitácora. Doble clic idéntico no duplica. Una aprobación activa por persona/curso, incluso entre corridas. Otra corrida conserva el plan aprobado; no reactiva descartes ni altera decisiones anteriores. El backend protege todo aunque se omita la UI. `analitica.ver` permite al rol lectura consultar; evaluador y superadmin no acceden al desempeño.

## Migración y pendientes

Aplicar `db/migraciones/2026-11-09-ia-recomendaciones.sql` con procedimiento revisado; `schema.sql` contiene el mismo bloque independiente. Idempotente, preserva datos y no requiere borrar volúmenes. No se aplicó a desarrollo o producción. Un modelo legado sin ruta/huella verificable requiere regeneración técnica dirigida antes de analizar; no se atribuye el archivo anterior automáticamente a una versión. La publicación nueva usa archivos únicos y verifica SHA-256. No ejecutar seed sobre una base con información a conservar.

Pendientes acordados: cola durable, pesos/metas editables, Ollama, linaje exhaustivo, token temporal de confirmación y A06. **A06 permanece:** una corrección antigua puede etiquetar otra serie en el entrenamiento siguiente; no se ha ligado a vector/horizonte. A02 solo activación y clasificación transaccionales, sin atomicidad integral de ambas fases. A03/CH-02 (revisión 2026-11-09): cada corrida publica la vigencia en `clasificaciones_tendencia.vigente` (índice único parcial, a lo sumo una por persona): retira la anterior y marca solo a quien hoy tiene serie suficiente, en su horizonte actual aunque haya retrocedido. Sin candidatos no llama a predict y deja a todos sin vigente. Listado, ficha, análisis y corrección leen solo la vigente; las demás filas son historial. Los pendientes se guardan en la bitácora de análisis y correcciones. A01/A04/A05/A07 corregidos en este alcance.

## Verificación aislada

`npm test`, `npm run docs:rbac` en backend; `npm run build` en frontend. `test:rbac` con `E2E_PUERTO_DB=55441`, `E2E_PUERTO=55442`. Nunca puertos de host 5432,4098,4099,55439.

Pruebas adicionales: construir `tipti-ia-reco-analytics:test` con `analytics/Dockerfile`; construir `tipti-ia-reco-tests:test` con `analytics/Dockerfile.test`. Pytest de features, recomendaciones y publicación en contenedor sin red y con analytics montado en `/source`. La API Azure simulada es un servidor HTTP local dentro de las pruebas: permite verificar serialización, parámetros, fallos, timeout y ausencia de reintentos. Se omitió buscar un mock de propietario en Postman por no haber sesión autenticada; no se publica ni modifica un workspace externo.

Para integración, comprobar libres 55443/55444 y ausencia de proyecto previo, levantar `docker-compose.ia-test.yml`, cargar `fixtures` **una sola vez** en esa base vacía y ejecutar `node backend/tests/e2e/ia.pg.mjs` y `ia.migracion.pg.mjs`. Pytest `test_modelo_pg.py` requiere DSN `IA_TEST_DATABASE` y `ANALYTICS_DATABASE_URL` de esa pila; aborta si la base no es `tipti_ia_reco_test`. El script de migración crea y elimina solo `tipti_ia_reco_migracion_test` dentro del mismo PostgreSQL desechable y se niega a sobrescribirla. Limpiar exclusivamente el compose IA tras recoger evidencia; no tocar pilas ajenas.

## Cursos sugeridos por persona (2026-12-09; reemplaza la pantalla de catálogo)

Ya no hay pestaña «Cursos» ni catálogo intermedio. Al abrir una persona en Analítica, la pantalla pide `GET /api/analitica/tendencias/:cedula/cursos` (permiso `analitica.ver`), que llama a `GET /cursos/persona/{cedula}` del microservicio:

1. **Brechas** (`recomendador.brechas_persona`): promedio por competencia de sus últimas 3 evaluaciones cerradas de los últimos 24 meses, solo competencias de su formato actual, frente a la meta 4. Se toman las 3 con mayor brecha.
2. **Búsqueda** (`busqueda_cursos.buscar`), hasta 3 cursos por fuente y competencia:
   - **Coursera:** por la misma búsqueda web que Udemy. La búsqueda por palabra de su API pública (`courses.v1?q=search`) respondió 405 en producción el 2026-12-09.
   - **Udemy:** su API de afiliados se cerró el 1 de enero de 2025; se usa la búsqueda web de Azure OpenAI (`/openai/v1/responses`, herramienta `web_search`). Solo cuentan las URL que llegan como `url_citation`; el texto del modelo se ignora. Requiere `AZURE_OPENAI_API_KEY` y la búsqueda web habilitada en el recurso (tiene costo).
3. **Verificación:** dominio y ruta de curso (`coursera.org/learn|specializations|professional-certificates/<slug>`, `udemy.com/course/<slug>/`), sin parámetros de rastreo ni duplicados. Una fuente caída no detiene a la otra: va en `avisos`.
4. **Caché** de 12 horas por fuente y competencia (en memoria del microservicio): quien comparte brecha con otra persona ya consultada recibe la respuesta al instante. Presupuesto de 45 s (por debajo del límite de Nginx).

Cada curso se muestra con su razón («Brecha de X en «competencia»: promedio Y frente a la meta 4…»). Solo se sugiere: no hay aprobación ni plan de desarrollo registrado. Privacidad: a internet solo viaja el nombre de la competencia. Pruebas: `analytics/tests/test_busqueda_cursos.py`, `backend/tests/buscarCursos.test.js`. Las llamadas reales a Coursera y Azure no se probaron desde el entorno de desarrollo (sin salida a esos dominios).

El flujo anterior por catálogo (importador CSV, recomendaciones con fórmula v1, aprobación y plan) sigue en el backend para conservar el historial auditado, pero ya no tiene pantalla.
