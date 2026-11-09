# Recomendaciones IA: implementación para revisión independiente

Fecha: 9 de noviembre de 2026. Alcance: recorte aprobado del plan del mismo día. Sin commit, integración ni despliegue; ninguna migración sobre desarrollo o `tipti-prod`. La llamada real a Azure queda a cargo del usuario.

## Resultado

Implementadas las tres capas: RF existente con publicación segura de artefactos; MiniLM multilingüe CPU empaquetado/offline para relacionar cursos con competencias y puestos; explicación persistida de Azure o plantilla. El LLM no ordena ni toma decisiones. El análisis es síncrono y los GET leen lo guardado.

Fórmula fija v1 en `analytics/app/recomendador.py` y `ia_configuracion`: meta 4/5, pesos iguales 1/n, umbral semántico 0,30, top 3 y k validado 1..10. Se utilizan las últimas tres evaluaciones trimestrales reales con competencias, selladas y de períodos cerrados en los últimos 24 meses; primero promedio de ítems por competencia/evaluación. El índice conserva el desglose de brecha, peso, urgencia y similitudes. Empates por código estable. La demo produjo **21 recomendaciones para sus siete empleados** a partir del catálogo real de 24 cursos.

Catálogo en pantalla propia, accesible solo al administrador. El CSV entregado está en `backend/src/assets/demo-catalogo-cursos.csv`; ambos botones de descarga envían BOM. La vista previa no escribe y la confirmación recalcula el plan bajo bloqueo, como la carga de personal. Merge por título+proveedor, sin borrar ausentes; un cambio de identidad es alta nueva. Las duraciones vacías del archivo real se conservan como desconocidas. La confirmación calcula embeddings y publica el catálogo completo con bitácora; un fallo conserva el anterior. Se mantienen tablas/relaciones manuales existentes; el ranking nuevo requiere descripción y evidencia semántica, sin atribuir una similitud ficticia a cursos legados.

HITL: explicación estadística simple con confianza de la predicción original, tau/p de Mann-Kendall, pendiente, Z, varianza, descensos y declive acumulado. Corregir requiere motivo ≥20 y Guardar; recalcula atención/razón desde la etiqueta vigente y guarda evento/bitácora en una transacción. Cada curso se aprueba o descarta con motivo y Guardar; solo aprobados forman el plan, con autor y fecha. Hay control de revisión, doble clic idempotente y protección contra duplicados entre corridas. Una nueva corrida conserva el plan aprobado. Las decisiones no modifican evaluaciones ni situación laboral.

## Hallazgos y pendientes

| Hallazgo | Resultado en este alcance |
|---|---|
| A01 | Corregido: archivos RF únicos, ruta y SHA-256 por versión; candidato rechazado no reemplaza el activo; clasificación verifica el artefacto; UI separa entrenar/analizar y respeta aptitud. Algoritmo, features, hiperparámetros y mínimo 100 permanecen iguales. |
| A02 | Parcial acordado: activación de versión con bloqueo y transacción; clasificación completa en una transacción. Pruebas con fallo de INSERT, dos entrenamientos concurrentes y fallo de fila. Pendiente la atomicidad integral de clasificación + recomendaciones y auditoría técnica de todo el ciclo. |
| A03 | Parcial acordado: cero filas produce resultado con cero clasificados y motivo, sin predict. Pendiente retirar/marcar automáticamente clasificaciones antiguas cuando dejan de ser aplicables. |
| A04 | Corregido: listado selecciona un horizonte trimestral reciente por persona. El backend alinea los campos de clasificación del detalle con ese horizonte, conservando la serie y su contrato. Se prueba un horizonte antiguo generado después del reciente. |
| A05 | Corregido: atención y razón usan etiqueta vigente; corregir a estable conserva alertas justificadas por Z; reclasificar conserva el criterio humano y su atención. |
| A06 | **Fuera de alcance:** el entrenamiento todavía puede trasladar una corrección antigua a una serie nueva. Se conserva el comportamiento, sin afirmar vinculación a vector/horizonte. |
| A07 | Corregido: entero 1..10 validado en proxy, FastAPI y función de dominio; parámetros serializados de forma segura. |

Otros pendientes explícitos: cola durable PostgreSQL; pesos/metas editables; Ollama; huellas exhaustivas por corrida; token de confirmación con caducidad. Están en el plan actualizado y en los detalles de bitácora de análisis/correcciones nuevas, además del resultado persistido de cada corrida. Los demás hallazgos de la auditoría permanecen fuera de alcance.

El análisis tiene presupuesto cooperativo de cálculo de 30 s (comprobado entre etapas/filas), SQL con límite de 10 s y conexión/bloqueo de 5 s. La redacción comparte 60 s; cada llamada tiene límite de 15 s incluyendo lectura progresiva del cuerpo, sin reintentos. Lo que no alcanza conserva plantilla. El proxy vence a 110 s. Un cálculo nativo ya iniciado no se interrumpe instantáneamente; no hay cola ni recuperación durable tras reinicio. Una interrupción entre clasificación y recomendaciones puede dejar fases de fechas distintas: no se declara A02 completo.

## Pruebas ejecutadas

| Verificación | Resultado |
|---|---|
| `npm test -- --runInBand` en backend | **51 suites / 1 734 pruebas pasan** |
| `npm run build` en frontend | Pasa; advertencia de Vite por bundle de ~680 kB, sin error de compilación |
| `npm run docs:rbac` | Matriz regenerada desde permisos y rutas; test de sincronización pasa |
| `npm run test:rbac` | **674/674** comprobaciones: 355 de matriz en 74 rutas y 319 de reglas; ninguna de 578 respuestas expone `google_sub` |
| Pytest features + recomendaciones + publicación RF | **37 pasan**, en contenedor `--network none` con modelo real local |
| Pytest RF contra PostgreSQL desechable | **3 pasan**: fallo de activación, entrenamientos concurrentes, rollback de clasificación en lote |
| Flujo HTTP/SQL adicional sobre demo limpia | **35 comprobaciones pasan**: 24 cursos/384 dimensiones, 21 recomendaciones/7 empleados, plan solo aprobado, conservación tras nueva corrida, correcciones/atención, conflictos, append-only, permisos y rollback cuando falla bitácora |
| Migración | Aplicada dos veces sobre esquema nuevo y dos veces sobre esquema anterior; columnas, constraints, índices y permisos equivalentes |
| Coordinación con `feat/historial` | Comparación de fuente contra HEAD confirma intactos `historico_evaluaciones`, `tendencia_detalle` y bloque del gráfico de Dashboard |

La API Azure se simuló con un servidor HTTP local real dentro de las pruebas: path de deployment/api-version, serialización, parámetros de razonamiento, respuesta válida/incompleta/JSON inválido, 400/401/429/5xx, timeout antes del cuerpo y cuerpo lento, máximo de un intento, uso de reasoning incluido en completado, `ninguno` sin conexión, ausencia de PII y ranking intacto. El proveedor puede producir texto lingüísticamente inadecuado aunque cumpla estructura: la revisión humana sigue siendo necesaria. No se llamó al recurso Azure real, no se leyó su clave y no se validaron disponibilidad del snapshot, precio de cuenta ni compatibilidad real de la api-version. Referencia de parámetros: [documentación Microsoft de modelos de razonamiento](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/reasoning).

No se ejecutó validación visual de navegador; la interfaz se verificó mediante build y recorridos de API/BD. Las pruebas existentes emiten la advertencia conocida de pandas sobre conexión DBAPI2; no invalida los resultados. No se añadieron pruebas de cambio de frecuencia.

Evidencias locales de esta ejecución en `docs/revisiones/registros/` (directorio ignorado): `ia-backend-tests-final.log`, `ia-rbac-final.log`, `ia-pg-final.log`, `ia-migracion-final.log`, `ia-image-final.log`. Las pruebas reproducibles están en `analytics/tests/test_{recomendaciones,modelo_publicacion,modelo_pg}.py` y `backend/tests/{ia.test.js,e2e/ia.pg.mjs,e2e/ia.migracion.pg.mjs}`. Operación y pasos de reproducción en [analitica-cursos.md](../analitica-cursos.md).

## Recursos medidos

Docker Linux x86-64 / Python 3.12, CPU, un proceso Uvicorn, modelo `paraphrase-multilingual-MiniLM-L12-v2` revisión `e8f8c211226b894fcb81acc59f3b34ba3efd5f42`. Misma base Python y dependencias analíticas anteriores para la comparación. Las cifras corresponden al catálogo de 24 cursos y demo de siete empleados; no son una prueba de carga del catálogo máximo.

| Medición real | Valor |
|---|---:|
| Imagen analytics final (`docker image inspect .Size`, sin comprimir) | **2 965 152 398 bytes ≈ 2,76 GiB** |
| Imagen base con requisitos analíticos anteriores | 700 263 878 bytes ≈ 0,65 GiB |
| Incremento de imagen (MiniLM/dependencias/código) | **2 264 888 520 bytes ≈ 2,11 GiB** |
| Pesos/tokenizador/configuración empaquetados, `du -sh` | 472 MiB |
| PyTorch CPU instalado, `du -sh` | 711 MiB |
| Transformers instalado, `du -sh` | 115 MiB |
| Analytics en reposo antes de cargar MiniLM (`docker stats`) | 117,1 MiB |
| Analytics tras importar y analizar (`docker stats`) | **655,1 MiB** |
| Diferencia observado cargado–reposo | ~538 MiB |
| Pico del contenedor durante ese flujo, `memory.peak` | **719 519 744 bytes ≈ 686,2 MiB** |
| Proceso de referencia importando RF, `ru_maxrss` | 162 752 KiB ≈ 158,9 MiB |
| Proceso de referencia importando analytics + vector MiniLM, `ru_maxrss` | 842 220 KiB ≈ 822,5 MiB |

RSS del proceso, estadísticas Docker y pico cgroup contabilizan memoria compartida/caché de manera diferente; no se comparan como si fueran la misma métrica. No hay servidor LLM local ni RAM de Ollama. El cliente Azure/plantilla es código en el proceso existente, sin otra biblioteca o contenedor obligatorio; su memoria HTTP transitoria se ejercita en las pruebas simuladas, sin medir inferencia remota. Los valores medidos de imagen superan el presupuesto inicial estimado del plan: se reportan los reales. Reservar inicialmente 2 GiB para analytics y medir otra vez con el volumen real antes de producción.

Imagen final medida: `sha256:293d18eca7c186507246e65807f0c28bc7f6b01b53bacc76b49d9e59cd70e741`. Las dependencias semánticas están separadas en `requirements-semantic.txt`: las herramientas de `deploy/` siguen utilizando solo los requisitos analíticos anteriores. No se editó `deploy/`.

## Datos, configuración y revisión final

**Se modificó `db/schema.sql`** con un bloque IA independiente y se añadió la migración idempotente `2026-11-09-ia-recomendaciones.sql`. Para una base existente se usa la migración, sin borrar volúmenes. El cambio no exige ejecutar seed ni reconstruir con `-v` una base con datos. Un RF legado sin ruta/huella verificable requiere regeneración técnica dirigida; no se confía automáticamente en un archivo que pudo haber sido sobrescrito por A01. Los permisos humanos nuevos son `analitica.corregir`, `catalogo_cursos.gestionar` y `pdi.decidir`, solo admin; `analytics_ro` no puede corregir, aprobar ni escribir evaluaciones.

`docker-compose.prod.yml` pasa a analytics las variables opcionales Azure; `.env.prod.example` documenta nombres sin clave. No se cambió `.env.prod` real. Endpoint/deployment por defecto los solicitados; api-version configurable con propuesta `2024-10-21`, 1 200 tokens de completado incluyendo razonamiento, esfuerzo low, sin temperature ni max_tokens. El usuario hace la prueba real al final. Estimación para siete empleados: 11 900 tokens totales esperados, de ellos 3 500 de razonamiento; USD 0,012775 de referencia, techo presupuestado USD 0,0189 con precio público OpenAI, **no tarifa Azure verificada**. El desglose real se guarda en cada análisis cuando el proveedor lo devuelve; si un timeout no devuelve usage, el consumo se marca desconocido.

Pruebas en proyectos exclusivos `tipti-rbac-e2e` (host 55441/55442) y `tipti-ia-reco-test` (host 55443/55444). PostgreSQL interno 5432 solo dentro de sus contenedores; no se publicaron ni usaron los puertos de host prohibidos. Se comprobó el nombre de BD antes de escribir; solo esas pilas/volúmenes se retiraron. No se tocó ninguna pila de desarrollo, producción ni el contenedor Jenkins ya existente.

`Colaboradores.jsx`, importadores CSV de personal/historial y `db/seed/` permanecen intactos. El código reservado de la otra rama mantiene el punto de integración de historial. No se aplicó ninguna decisión sobre personas ni se aprobaron cursos fuera de las bases desechables. Listo para revisión independiente; los pendientes anteriores permanecen abiertos de forma deliberada.
