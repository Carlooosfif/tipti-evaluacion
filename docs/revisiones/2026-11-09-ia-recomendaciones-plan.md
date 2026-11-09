# Plan: recomendaciones de cursos con IA y revisión humana

Fecha del documento: 2026-11-09. Estado: **aprobado con el recorte descrito abajo; implementación en revisión, sin autorización de despliegue**. Objetivo de integración: jueves 12 de noviembre de 2026. Elaborado desde el estado del repositorio leído el 8 de noviembre (America/Bogota).

## Actualización de alcance aprobada por el usuario

**Este apartado prevalece sobre las propuestas originales de las secciones siguientes.** Plan aprobado con recorte para integrar el jueves 12: tres capas; fórmula v1 con meta 4,00 y pesos iguales 1/n fijos, documentados en código y `ia_configuracion`; umbral 0,30; top 3 y validación k=1..10; MiniLM local empaquetado; catálogo CSV con merge título+proveedor, vista previa/confirmación por huella del plan recalculado como la carga existente; Azure con 1 200 tokens de completado, esfuerzo low, plazo 15 s y cero reintentos; plantilla; HITL completo; A01/A04/A05/A07 completos. A02 se limita a activación transaccional y clasificación transaccional; A03 a devolver cero clasificados sin predict. No se declara cerrada toda la consistencia entre clasificación y recomendaciones.

**Pendientes expresamente fuera de alcance:** cola durable PostgreSQL; edición de pesos/metas por competencia; Ollama; huellas exhaustivas por corrida; token de confirmación con vencimiento; A06 (las correcciones antiguas todavía pueden aplicarse a series nuevas). Se registran también en la bitácora de cada análisis y de las correcciones nuevas. En este alcance no se afirma que una corrección esté ligada a su vector original. Las corridas guardan versión RF, fórmula, catálogo y fecha, además de la evidencia numérica necesaria para mostrar cada recomendación; no construyen el sistema de linaje exhaustivo propuesto inicialmente.

Análisis síncrono, cálculo con presupuesto de 30 s comprobado entre etapas y enriquecimiento LLM con presupuesto compartido de 60 s; proveedor 15 s máximo por intento. Lo no enriquecido conserva plantilla. El proxy corta a los 110 s. No hay cola ni recuperación automática si se interrumpe la corrida. A02 completo y retirada automática de clasificaciones que dejen de tener evidencia (parte restante de A03) quedan pendientes y se informan sin presentar su cierre completo.

Coordinación `feat/historial`: no modificar `historico_evaluaciones`, `tendencia_detalle`, el contrato de `/tendencias/:cedula` ni el bloque del gráfico de Dashboard originalmente en líneas 128–147. Tablas en bloque separado de schema. Sistema trimestral: no agregar pruebas de cambio de frecuencia. El CSV real de 24 cursos se mueve a `backend/src/assets/demo-catalogo-cursos.csv`; se permiten horas vacías como dato desconocido porque el archivo entregado las contiene. Ningún cambio en `db/seed/`, Colaboradores, importadores ni `deploy/`; sin commit ni despliegue. Las mediciones y evidencias finales se registran en `2026-11-09-ia-recomendaciones-resultado.md`.

## 1. Alcance y evidencia

Leídos `CLAUDE.md`, la sección A01–A07 de `docs/revisiones/2026-10-29-auditoria-logica.md`, `analytics/app/{main,db,modelo,features,recomendador,preentreno,periodo}.py`, Dockerfile y requisitos de analytics, el controlador/rutas/permisos del backend, `Dashboard.jsx`, las tablas relevantes de `db/schema.sql`, las instrucciones de migraciones y `docker-compose.prod.yml`.

Hoy el RF usa nueve features estadísticas y 200 árboles, profundidad 6, semilla 42, mínimo 100 registros y accuracy de validación cruzada ≥ 0,80. Se conservarán algoritmo, features, hiperparámetros, weak labeling y umbrales. La demo usa un modelo preentrenado sintético; sus siete empleados no permiten reentrenar. El PDI actual se calcula al consultar, prioriza distancia negativa a la cohorte y usa relaciones manuales curso–competencia. No persiste recomendaciones ni decisiones. La corrección actual escribe inmediatamente, sin motivo, y su auditoría se confirma en otra transacción.

Resultado propuesto: análisis descriptivo y recomendaciones trazables en tres capas, con orden numérico reproducible y decisiones explícitas del administrador. El módulo **nunca decide sobre una persona**, aprueba cursos, modifica evaluaciones, toma decisiones laborales ni interpreta la probabilidad del RF como certeza sobre su desempeño. Aprobar un curso tampoco equivale a completarlo.

En alcance: A01–A07 completos, catálogo CSV propio, embeddings locales, explicaciones opcionales, dashboard, persistencia, RBAC, migración y pruebas. Los demás hallazgos de la auditoría quedan fuera de alcance; los controles de timeout y mensajes necesarios en las rutas modificadas se incorporan como parte de esta funcionalidad, sin declarar cerradas otras familias de hallazgos.

No modificar `Colaboradores.jsx`, carga CSV de personal/historial, `db/seed/`, ni `deploy/`. No ejecutar pilas existentes, migraciones reales ni llamadas reales a Azure. No leer ni escribir claves de `.env.prod`. Sin commit. Este cambio solo crea este plan; ninguna corrección A01–A07 se considera implementada todavía.

## 2. Datos y tres capas

### 2.1 Tendencia existente

Conservar Random Forest y cálculo de features. Separar en el dashboard **Ejecutar análisis** (usa versión activa, clasifica y recomienda) y **Reentrenar** (operación independiente, sujeta al mínimo actual). Si el entrenamiento no es apto, mostrarlo y conservar el modelo activo; no clasificar automáticamente con el candidato rechazado. Una ausencia de modelo o historia insuficiente se muestra como estado de datos, sin inventar tendencia. Sin tendencia disponible, se puede recomendar por brechas reales usando urgencia neutral y una advertencia.

Los análisis fijan fecha de corte, versión del RF, huella de los datos, versión de features, fórmula, catálogo, embeddings y configuración. No agregar embeddings ni estadísticas nuevas al vector del RF. Los cambios posteriores generan otro análisis y no reescriben resultados ya revisados.

### 2.2 Comprensión semántica local

Modelo propuesto: `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`, multilingüe, vectores de 384 dimensiones. Ejecutar en CPU dentro de analytics, con un solo proceso que carga el modelo una vez; PyTorch exclusivamente CPU. Descargar **solo durante la construcción**, fijar revisión exacta y hashes, empaquetar pesos/tokenizador/licencia en `/opt/embedding-model`. `HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`, carga con `local_files_only=True`, sin código remoto. Prueba específica con salida de red denegada. El proveedor LLM puede tener red; el componente de embeddings nunca la utiliza.

Texto de curso: título + descripción. Texto de competencia: nombre + ítems descriptivos de su formato. Texto de puesto: cargo + nombre del formato + competencias e ítems pertinentes, sin nombres ni identificadores de colaboradores. Si no existe descripción funcional del cargo, mostrar que el perfil es una aproximación derivada del formato, sin inventar funciones. Conservar cargo/formato como claves de perfil, nunca inferir el puesto de una persona por similitud.

Normalizar vectores L2. Calcular coseno curso–competencia y curso–perfil de puesto; guardar valor original [-1,1], versión/hash de ambos textos y del modelo, fecha y valor utilizado para ordenar. `S=max(0,coseno)`, no una probabilidad ni un porcentaje de aprendizaje. Umbral inicial configurable y versionado: 0,30 en ambas relaciones. Es una hipótesis de selección que RRHH debe validar con ejemplos del catálogo; no se presenta como umbral científicamente calibrado. Mostrar «similitud semántica 0,67» y no «67 % de efectividad».

Cada importación calcula embeddings de cursos nuevos/modificados y las relaciones con competencias/puestos. Cambios de perfil o modelo invalidan la caché por hash y crean una versión nueva. Procesamiento por lotes; descripciones largas se segmentan según el límite del tokenizador (este modelo trunca entradas cortas por defecto), se promedian los vectores de fragmentos y se normaliza otra vez. Versionar longitud, solapamiento y agregación; evitar truncar silenciosamente la descripción. Persistir vectores en `REAL[]` con dimensión validada y puntajes en tablas relacionales: no hace falta pgvector para un catálogo pequeño. Con 1 000 cursos los vectores crudos ocupan aproximadamente 1,54 MB, aparte de índices y metadatos.

Si faltan pesos locales o falla el cálculo, la importación no publica una versión semántica incompleta: queda fallida/reintentable y el catálogo anterior sigue operativo. La página puede seguir leyendo resultados anteriores. Las intervenciones antiguas sin descripción conservan su relación manual y su consulta compatible; no se les atribuye una similitud ficticia ni se mezclan en el nuevo ranking semántico hasta completar datos.

### 2.3 Explicación redactada

Proveedor seleccionado por `LLM_PROVIDER=azure_openai|ollama|ninguno`. Valor por defecto `azure_openai`; si falta configuración, falla o devuelve contenido inválido, generar plantilla y registrar motivo técnico sanitizado. La ausencia de clave LLM no impide arrancar ni consultar el módulo.

Una llamada por persona con hasta tres cursos ya seleccionados, no una por curso. Prompt con alias efímeros (`curso_1`, `competencia_1`, `puesto_1`), números calculados y etiquetas de evidencia autorizadas. Sin nombre, cédula, correo, áreas identificables, motivos escritos por humanos ni comentarios de evaluaciones. Los títulos de cursos y perfiles se sustituyen localmente al mostrar la respuesta. No enviar descripciones libres del CSV: el LLM no necesita reinterpretar el catálogo y así tampoco recibe instrucciones incrustadas en él.

Solo puede redactar por qué la brecha y el peso justifican la prioridad, cómo la similitud vincula el curso con la competencia y el puesto, y qué urgencia aporta la tendencia. Prohibir beneficios garantizados, diagnósticos, juicios personales, fuentes externas y nuevos cálculos. No pedir cadena de pensamiento. Contrato estructurado: por curso, dos frases breves y referencias a campos de evidencia, sin campo de score/orden/decisión. Validar alias, referencias y números permitidos, longitud y ausencia de afirmaciones ajenas a la evidencia. Preferir que el modelo redacte conectores y use marcadores que el servidor sustituye por cifras exactas; si el contenido no cumple, usar plantilla. La validación estructural no prueba por sí sola la veracidad del lenguaje: incluir revisión manual de ejemplos como aceptación.

El LLM jamás recibe capacidad de escritura de decisiones ni modifica scores. El ranking y la plantilla se publican primero; las explicaciones se enriquecen después y se guardan con proveedor, deployment/modelo, versión de prompt, hash de entrada, tokens, fecha y estado (`llm`, `plantilla`, `pendiente`). Las consultas GET solo leen resultados persistidos: cero llamadas a modelos al abrir una ficha. Reiniciar analytics no pierde el trabajo pendiente.

## 3. Fórmula propuesta y reproducibilidad

Definir «recientes» inicialmente como **las últimas tres evaluaciones reales `lista` con competencias, cerradas y selladas, de los últimos 24 meses**, hasta la fecha de corte. Sin datos suficientes no se exige tres: se usan los disponibles y se indica cantidad/antigüedad. Excluir datos marcados como muestra en producción; la demo puede incluirlos únicamente con etiqueta visible y configuración de demostración registrada. Los resultados corregidos tras cierre entran con su valor corregido y su marca, conforme a CLAUDE.md. No confundir evaluación `lista` en período activo con evaluación cerrada.

Agrupar ítems por competencia dentro de cada evaluación antes de promediar evaluaciones, para no favorecer competencias con más ítems. Normalizar puntajes con la escala real del motor (hoy 0..5). No tomar la media de cohorte como meta: una cohorte con puntajes bajos no debe ocultar necesidades. Conservar comparación con cohorte como contexto separado, con tamaño y período explícitos.

Para persona e y competencia c:

```
P_ec = promedio de sus puntajes por competencia en la ventana, en escala 0..5
T_pc = meta configurada del perfil/formato (propuesta inicial explícita: 4,00)
G_ec = max(0, T_pc - P_ec) / 5
W_pc = peso relativo de c en el formato del puesto, suma de pesos = 1
S_jc = max(0, coseno del curso j y la competencia c)
R_jp = max(0, coseno del curso j y el perfil de puesto p)
U_e  = 1 + 0,30 * I(etiqueta vigente = declive)
         + 0,20 * I(atención vigente = monitoreo)
         + 0,40 * I(atención vigente = atencion_prioritaria)

Score_ej = 100 * U_e * R_jp * suma_c(W_pc * G_ec * S_jc)
```

Solo sumar competencias con brecha positiva y `S_jc ≥ 0,30`; exigir además `R_jp ≥ 0,30`. Atención es exclusiva: máximo U=1,70. Sin clasificación vigente, U=1 y advertencia. No forzar recomendaciones si no hay brechas o candidatos relevantes. `k=3` por defecto, entero en [1,10]. Guardar contribución individual por competencia, todos los factores, umbral y fórmula `v1`. Mostrar score como índice de prioridad, no probabilidad, y desglose «brecha × peso × similitud».

Justificación: el producto exige necesidad real y relevancia tanto de competencia como de puesto; un factor nulo impide recomendar por mera popularidad. Los pesos representan importancia configurada. La tendencia aumenta urgencia, sin reemplazar brechas. **U es común a los cursos de una persona: aumenta prioridad entre necesidades de distintas personas, pero por sí solo no cambia el orden de sus cursos.** No hay tendencia por competencia en el RF actual y no se inventará una. El LLM no participa en la fórmula. Los coeficientes son una propuesta de negocio para aprobación, no parámetros aprendidos ni evidencia causal.

Detalle indispensable de esquema: hoy existe peso de la sección de competencias, **no peso individual por competencia**. Añadir configuración versionada por formato de peso relativo y meta por competencia, editable desde la configuración de formatos con `formatos.gestionar`. Inicializar pesos iguales (1/n) y meta 4,00 de forma explícita, auditar cambios y snapshotearlos en cada análisis; no reinterpretar evaluaciones históricas ni cambiar el motor que las puntúa. No multiplicar por número de ítems. Mostrar «pesos iguales iniciales» hasta que RRHH los configure. Si el formato actual no tiene competencias o cambió sin equivalencia verificable, mostrar carencia de configuración y no adivinar mapeos. El peso de sección se muestra como contexto; el ranking usa pesos relativos dentro de competencias.

Ejemplo numérico, una competencia: P=3, T=4 → G=0,20; W=0,40; S=0,80; R=0,75; declive y monitoreo → U=1,50. Contribución al score=7,20. Se suman las demás contribuciones válidas.

Calcular en CPU con versiones y número de hilos fijados. Cuantizar cosenos y factores a seis decimales antes del cálculo decimal del score, guardar el valor utilizado y desempatar por código estable del curso ascendente. Ordenar con score persistido, no con el texto ni la hora de generación. Mismas entradas/versiones/configuración producen el mismo orden; no se promete igualdad binaria entre modelos o plataformas distintas. Cambiar catálogo, pesos, corrección o fuentes marca el análisis como desactualizado; se genera otra corrida explícita, conservando la anterior.

Punto de extensión de la otra rama: adaptador único de series en analytics con contrato `{origen,id_fuente,periodo_id,orden_cronologico,puntaje,escala,competencias?,cerrada,corregida,huella}`. La rama futura podrá unir su historial importado aquí, sin tocar sus importadores. Deduplicar por persona/período con precedencia del resultado nativo y conflicto visible; nunca promediar duplicados. Un dato importado sin competencias puede ampliar tendencia pero no fabricar brechas. En este alcance el adaptador solo usa las fuentes actuales.

## 4. HITL, estados y transacciones

### Explicación de clasificación

Mostrar predicción original, etiqueta vigente y autor/fecha/motivo si se corrigió. Presentar probabilidad de `predict_proba` como «confianza del clasificador para su predicción original, no certeza ni probabilidad de desempeño futuro», junto con versión, origen sintético si aplica, accuracy y F1 de validación. No adjudicar esa confianza a la etiqueta corregida ni afirmar calibración.

Explicación estadística local determinista: tau de Mann-Kendall (dirección entre −1 y 1), p-value (evidencia estadística; no prueba de causa, con pocos datos limitada), pendiente (puntos por observación, no por mes), Z-score (último resultado frente a cohorte y tamaño), varianza (dispersión en puntos cuadrados), descensos consecutivos y **declive acumulado** (suma de caídas consecutivas al final, en puntos). Este último se calcula para mostrar, sin agregarlo a `FEATURE_COLS`. Con dos puntos aclarar que tau usa signo del cambio y p=1 como respaldo, no un test MK concluyente. Cohorte sin dispersión suficiente: indicar limitación. Mostrar valores y explicación en español sencillo, independientemente del LLM.

### Corrección

Seleccionar etiqueta, escribir motivo de 20 a 1 000 caracteres tras trim y pulsar **Guardar corrección**. Validar también en API y BD. Identidad del actor sale de sesión verificada; nunca del body. `classification_id` y revisión/huella esperada evitan corregir una fila que cambió mientras estaba abierta (409). Guardar en transacción del backend: evento inmutable con antes/después/motivo/vector/horizonte/huella, proyección de etiqueta vigente, atención y razón recalculadas y bitácora append-only. No-op no duplica eventos. No hacer escritura humana en FastAPI seguida de auditoría aparte.

La atención se deriva de **etiqueta vigente + features** con las reglas actuales, tanto al corregir como al reclasificar. Corregir a estable no elimina un outlier Z que por sí solo justifica atención. La explicación distingue señales estadísticas y criterio humano. Marcar recomendaciones dependientes como desactualizadas y ofrecer nuevo análisis; nunca modificar un plan aprobado de forma implícita.

Para el siguiente entrenamiento, aplicar corrección solo al vector/horizonte/huella que vio la persona y a la versión de features correspondiente. En este alcance se reutiliza si coincide exactamente con la entrada actual; si cambia la serie o su contexto de cohorte, no se traslada automáticamente y se indica «requiere nueva revisión». Contar correcciones aplicadas y omitidas con motivo. El mínimo de 100 sigue intacto: corregir en demo no habilita reentrenarla con siete personas.

### Cursos y plan

Cada recomendación empieza `pendiente`. El admin selecciona **Aprobar** o **Descartar**, motivo de 20 a 1 000 caracteres y **Guardar decisión**, con confirmación visible junto al botón. Lectura solo consulta. Guardar decisión, autor/fecha, estado antes/después, snapshot de curso/evidencia y bitácora en una transacción. Al aprobar, insertar idempotentemente la entrada del **Plan de desarrollo individual**; dejar de llamarlo «sugerido». Descartados no forman parte del plan. Mostrar recomendaciones pendientes y plan aprobado en bloques distintos.

Una nueva corrida no elimina aprobaciones ni revive descartes. Conservar historial de decisiones; rectificar exige otra decisión motivada y evento, sin borrar el anterior. Control de revisión/409 y clave de idempotencia contra doble clic/concurrencia. Unicidad por recomendación para no duplicar entradas al aprobar otra vez; identificar cursos ya activos en el plan para evitar aprobar duplicados desde otra corrida. Si el curso se desactiva, conservar snapshot aprobado y avisar; no cambiarlo silenciosamente. Los cambios nunca afectan el estado laboral de la persona.

## 5. Catálogo CSV administrativo

Pantalla propia de catálogo enlazada desde analítica; no reutilizar ni alterar la pantalla de Colaboradores. Contrato exacto, UTF-8 con BOM, separador `;`, campos con comillas según CSV y decimales con punto:

```csv
titulo;proveedor;enlace;descripcion;duracion_horas;idioma
Comunicación de equipo;Ejemplo;https://example.org/curso;Práctica de escucha y comunicación para coordinar tareas del equipo.;2.5;es
```

Este es el único ejemplo mínimo; no sustituye el CSV demo que entregará el usuario. Botones **Descargar plantilla** (solo cabecera) y **Descargar CSV demo** (cabecera y ese ejemplo hasta recibir el real), con BOM y nombre de archivo inequívoco. No modificar seed para añadirlo.

Límites iniciales: 1 MB y 5 000 filas; título 160, proveedor 160, enlace 2 048, descripción 10 000 caracteres; duración finita >0 y ≤10 000 horas; idioma código validado. Campos obligatorios, controles de duplicados, líneas inválidas y CSV mal formado; no aceptar silenciosamente otra codificación. Solo enlaces http/https, sin credenciales ni esquemas ejecutables; nunca descargar el enlace ni hacer scraping. Abrir con `noopener noreferrer`. Escapar correctamente exportaciones y neutralizar fórmulas de hoja de cálculo en campos textuales descargados. Reutilizar lector CSV puro existente cuando sirva, sin cambiar su comportamiento para personal.

Flujo: subir → validar → vista previa con altas/cambios/sin cambios/errores → confirmar explícitamente → calcular embeddings en tarea persistida → publicar catálogo completo y auditar. No escritura de catálogo ni cálculo costoso definitivo al previsualizar. Confirmación ligada a hash del contenido y versión base, usuario, token de un solo uso y vencimiento de 15 min; revalidar y rechazar con 409 si cambió el catálogo. Sin errores parciales ocultos: confirmar solo archivo válido completo. Fallo de embeddings conserva versión publicada anterior y permite reintentar sin duplicar.

Ampliar `catalogo_intervenciones` con proveedor, enlace, duración e idioma y revisión del contenido; conservar id/código/nombre/tipo/activo y `intervencion_competencias`. Importaciones son **merge**, no reemplazo destructivo: identidad por título normalizado + proveedor normalizado, código generado estable independiente del número de fila, índice único para cursos importados y conflictos explícitos. Un cambio de título/proveedor se interpreta como alta y se avisa; editar/desactivar el anterior requiere acción administrativa explícita. No borrar cursos ausentes del archivo. Conservar relaciones manuales existentes; relaciones semánticas van en tablas separadas con origen y versión. Filas antiguas con metadatos incompletos siguen consultables, señaladas como pendientes de completar.

Bitácora: usuario, hash del lote, resumen, ids afectados, antes/después y versión publicada; no almacenar secretos. El procesamiento y su estado no dependen de que la pestaña permanezca abierta.

## 6. Persistencia, permisos y contratos

Cambios previstos (nombres finales pueden ajustarse durante implementación aprobada):

| Área | Persistencia / responsabilidad |
|---|---|
| RF | `modelo_versiones`: ruta inmutable, SHA-256 y estado del artefacto; proyección de activo única |
| Corridas | `analisis_ejecuciones`: corte, hashes, versiones, estado, contadores y error sanitizado; publicación coherente |
| Clasificación | Snapshot de corrida y orden cronológico numérico; conservar compatibilidad de la tabla actual y su unicidad, con histórico nuevo inmutable |
| HITL | `correcciones_clasificacion`: eventos inmutables, motivo, actor, horizonte, vector/huella y versión de features |
| Perfiles | Versiones de pesos/metas por competencia/formato y perfiles semánticos de puesto |
| Catálogo | Extensión de intervenciones + importaciones/versiones; embeddings y relaciones curso–competencia / curso–puesto |
| Recomendaciones | Corrida/persona/curso, ranking, factores y contribuciones, snapshot, explicación persistida/proveedor/uso |
| Decisiones | Eventos de aprobación/descarte y entradas del plan con estado proyectado, autor, fecha, motivo y revisión |
| Trabajo durable | Cola de importación/análisis/explicación con arrendamiento, intentos y clave única; recuperable tras reinicio |

No dar privilegios generales nuevos a `analytics_ro`: SELECT de fuentes de evaluación y configuración; INSERT/UPDATE por columnas solo en sus salidas, embeddings y trabajo técnico. Sin permiso sobre decisiones humanas, plan, evaluaciones ni correcciones. El backend con `app_rw` escribe decisiones y bitácora atómicamente. Revocar a analytics las columnas de corrección humana que hoy puede actualizar. Eventos protegidos con triggers append-only; nuevos triggers/funciones con esquema explícito y `search_path = pg_catalog, public, pg_temp`. No usar `SECURITY DEFINER` para abrir escritura genérica. La activación de un modelo se realiza por un mecanismo estrecho que registra su evento técnico en la misma transacción (función de BD restringida, sin SQL arbitrario), evitando bitácora posterior al commit desde el proxy.

Permisos explícitos en `permisos.js`, sin herencia de roles ni comprobaciones nuevas por nombre de rol:

| Capacidad | Admin | Lectura | Evaluador / Superadmin |
|---|---|---|---|
| `analitica.ver` (existente) | Sí | Sí | No |
| `analitica.gestionar` (entrenar/analizar existente) | Sí | No | No |
| `analitica.corregir` (separar corrección) | Sí | No | No |
| `catalogo_cursos.gestionar` (vista previa, confirmar, descargas) | Sí | No | No |
| `pdi.decidir` (aprobar/descartar/rectificar) | Sí | No | No |
| `formatos.gestionar` (pesos/metas de perfil existente) | Sí | No | No |

Rutas nuevas propuestas bajo `/analitica`: catálogo (listar, plantilla, demo, preview, confirmar, estado de importación); análisis (crear, estado, resultados); decisiones por id de recomendación; plan por persona. Conservar contratos de lectura actuales mediante adaptadores a resultados persistidos, sin LLM en GET. Operaciones largas responden 202 con id; sondeo muestra estado y conserva la última corrida completa. Proxy con timeout, validación de parámetros, serialización segura y error de dominio. FastAPI sigue siendo interno y autenticado con token de servicio; nunca se publica su puerto. Actor humano siempre autenticado por backend, no aceptado de clientes.

`npm run docs:rbac` regenerará la matriz desde permisos y rutas; probar RBAC real para todos los roles y denegación por defecto. El frontend usa capacidades expuestas por el mecanismo del proyecto y el backend siempre vuelve a autorizarlas. Los grants de las tablas nuevas se declaran expresamente en schema y migración: los grants globales existentes no alcanzan automáticamente tablas futuras.

Migración prevista `db/migraciones/2026-11-09-ia-recomendaciones.sql`, transaccional e idempotente, y estado equivalente en `db/schema.sql`. Preservar datos y códigos existentes, preflight de duplicados antes de índices, no saneamiento silencioso. Agregar columnas con compatibilidad y backfill explícito; no falsificar huellas de modelos antiguos. Artefacto heredado: verificar su vínculo con versión activa; si no se puede demostrar, marcar «requiere regeneración», no atribuirle una huella inventada. No modificar seed: adaptar únicamente `preentreno.py` para publicar el mismo RF con el protocolo seguro, manteniendo la entrada que seed ya invoca. Los resultados históricos sin nuevas evidencias siguen accesibles, marcados como legado.

Probar migración dos veces en base anterior con fixtures propios, y también sobre schema nuevo; comparar columnas, constraints, grants e índices. No se requiere borrar volúmenes existentes. Aplicación a producción y cualquier cambio en `deploy/` requieren revisión/aprobación posterior del procedimiento concreto.

## 7. A01–A07: correcciones incluidas y prueba de cierre

| Hallazgo | Corrección prevista | Evidencia de aceptación |
|---|---|---|
| A01: rechazado sobrescribe activo | Artefactos inmutables por versión y hash; candidato validado antes de activar; cargar ruta de la versión activa; UI respeta aptitud | Entrenamiento rechazado conserva bytes/hash/id activos y sus predicciones |
| A02: activación y clasificación parciales | Preparar archivo temporal, fsync/renombrado atómico en mismo volumen y publicar antes de activar; cambio de activo en una transacción bajo bloqueo consultivo; índice de activo único. Clasificaciones y ranking de toda la corrida se publican atómicamente; LLM fuera de transacción | Fallos entre archivo/activación/filas no publican parcial; dos entrenamientos concurrentes dejan un activo coherente. Un archivo huérfano es aceptable, una fila activa sin archivo no |
| A03: cero filas | Salida válida con cero clasificados y razón, sin predict; corrida actual sin clasificación aplicable marca las anteriores como históricas | Cero evaluaciones, una observación y cambio de frecuencia no causan error de sklearn ni dejan clasificaciones obsoletas como actuales |
| A04: listado duplica personas | Listado de última corrida publicada y una clasificación por persona; ordenar por horizonte numérico y desempate estable, no etiqueta textual ni `generado_en`; historial aparte | Dos períodos de una persona cuentan una vez; lista/detalle/KPI coinciden aun al regenerar un horizonte antiguo |
| A05: corrección no cambia atención | Función única de atención/razón desde etiqueta vigente y features; corrección transaccional; conservar predicción original | Ambos sentidos de corrección, outlier Z y reclasificación mantienen razón/atención/procedencia coherentes |
| A06: etiqueta vieja sobre serie nueva | Vincular corrección a vector/horizonte/huella y versión; usarla solo si coincide; no etiquetar automáticamente serie extendida | Cambio de período, dato corregido o cohorte invalida reutilización; vector igual sí alimenta entrenamiento y queda contado |
| A07: k inválido | Validar entero 1..10 en proxy, FastAPI y función pura; no truncar ni reinterpretar | Negativo, 0, 11, enorme, decimal, texto e inyección de query rechazados; 1,3,10 válidos |

Entrenamiento puede realizar cómputo largo fuera de transacción; serializar publicación y verificar versión esperada bajo bloqueo. Clasificación fija versión/hash al empezar y usa esa misma hasta terminar aunque otro proceso active una nueva; informa esa versión, no la consulta de nuevo para atribuir resultados. Corrida toma snapshot consistente de fuentes/configuración. Las correcciones concurrentes se detectan al publicar y no se pisan. No mantener transacciones ni bloqueos abiertos durante HTTP al proveedor.

## 8. Proveedores, variables y producción (solo diseño)

Azure solicitado: endpoint `https://carlosochoa-0436-resource.openai.azure.com/`, deployment `gpt-5-mini`, modelo `gpt-5-mini`, versión `2025-08-07`, modalidad Estándar global. No sustituir el modelo. Usar adaptador HTTP pequeño, con tests de contrato simulados; no es necesario agregar SDK pesado.

Propuesta de contrato Azure Chat Completions versionado: ruta `/openai/deployments/{deployment}/chat/completions?api-version=2024-10-21`, cabecera `api-key`, `max_completion_tokens=1200` **incluye razonamiento y texto**, `reasoning_effort=low`, sin `temperature`, `top_p` ni `max_tokens`. Compatibilidad exacta de esa versión Azure con el deployment y formato estructurado se verificará antes de implementar contra documentación oficial de Microsoft; la documentación OpenAI citada abajo no demuestra el contrato Azure. Si se requiere otra versión Azure, fijarla y documentarla antes de la prueba final, sin cambiar deployment/modelo. Un 400 no dispara una cascada de reintentos con parámetros arbitrarios. Meta de salida visible: máximo 3 explicaciones de dos frases, alrededor de 300 tokens en total; el límite total bajo puede agotarse en razonamiento y dar salida vacía: usar plantilla si ocurre.

Timeout total por llamada 15 s, conexión 3 s; sin reintento automático Azure para limitar costo. Un trabajo por persona, concurrencia máxima 2, presupuesto temporal de corrida 60 s para enriquecimiento: lo restante conserva plantilla. Circuito de fallos para no repetir llamadas a un proveedor caído en la misma corrida. Lecturas y publicación del ranking no esperan estas llamadas. Al finalizar o vencer el trabajo, cada recomendación conserva explicación utilizable. Misma huella/versiones reutiliza explicación guardada y no vuelve a pagar; reintento manual explícito crea intento trazable.

Ollama: servicio opcional, modelo propuesto `qwen2.5:3b` cuantizado pequeño, descargado/preparado antes de ejecución y fijado por digest. Llamada local con `stream=false`, contexto limitado y máximo de salida; disponibilidad comprobada con plazo corto. Si no está levantado o el modelo no existe, saltar sin descargar y usar plantilla. Puede configurarse como principal o como fallback opcional de Azure (`LLM_FALLBACK_PROVIDER=ollama`); por defecto fallback es `ninguno` para evitar arrancar infraestructura adicional. Nunca volver de Ollama a Azure de forma implícita. Con `ninguno` no se intenta ninguna conexión.

Variables nuevas propuestas, sin valores secretos en repositorio:

```dotenv
LLM_PROVIDER=azure_openai
LLM_FALLBACK_PROVIDER=ninguno
AZURE_OPENAI_ENDPOINT=https://carlosochoa-0436-resource.openai.azure.com/
AZURE_OPENAI_DEPLOYMENT=gpt-5-mini
AZURE_OPENAI_API_VERSION=2024-10-21
AZURE_OPENAI_API_KEY=
LLM_MAX_COMPLETION_TOKENS=1200
LLM_TIMEOUT_SECONDS=15
LLM_REASONING_EFFORT=low
OLLAMA_BASE_URL=http://ollama:11434
OLLAMA_MODEL=qwen2.5:3b
EMBEDDINGS_MODEL_PATH=/opt/embedding-model
HF_HUB_OFFLINE=1
TRANSFORMERS_OFFLINE=1
```

Modelo/revisión semántica, ventana, metas, pesos y umbrales quedan versionados como configuración/evidencia, no ocultos en el prompt. La clave real la pone el usuario en `.env.prod`; no se imprime, no llega a frontend/build args ni se guarda en bitácora. Logs del proveedor solo estado, latencia y uso, sin headers ni payloads personales.

Cambios a proponer en `docker-compose.prod.yml` tras aprobación: pasar variables a analytics; empaquetar modelo local en su imagen; conservar volumen de artefactos RF; añadir worker de tareas dentro del único proceso de analytics (sin Celery/Redis ni servicio obligatorio adicional), con arrendamiento de trabajos en PostgreSQL. Ollama en perfil opcional `llm-local`, volumen propio de modelos, red interna `datos` y sin puerto al host; no usar `depends_on` obligatorio. El servicio analytics actual ya está en una red no marcada `internal`; validar resolución/TLS/salida Azure sin abrir puertos entrantes. No modificar redes globales ni scripts de despliegue como efecto lateral. Si la imagen de herramientas necesita publicar el preentreno con el protocolo nuevo, preparar un cambio concreto de `deploy/` para aprobación separada antes de editarlo.

## 9. Tokens y costo para siete empleados

**Estimación presupuestaria, no medición.** Aún no hay catálogo real ni llamadas reales autorizadas. Presupuesto máximo tres cursos por empleado: hasta 21 recomendaciones, **7 llamadas agrupadas**. Quien no tenga candidatos no consume llamada.

| Escenario, sin caché | Entrada | Texto visible | Razonamiento | Total tokens | Costo orientativo USD |
|---|---:|---:|---:|---:|---:|
| Esperado: por empleado 900 entrada, 300 texto, 500 razonamiento | 6 300 | 2 100 | 3 500 | 11 900 | 0,012775 |
| Techo de salida: 7 × 1 200 completado; entrada objetivo ≤1 200 por llamada | ≤8 400 | Parte de los 8 400 | Parte de los 8 400 | ≤16 800 | ≤0,0189 |
| Misma corrida reutilizada / proveedor ninguno | 0 nuevos | 0 nuevos | 0 nuevos | 0 nuevos | 0 |

Tarifa de referencia pública OpenAI para este modelo: USD 0,25 / millón de entrada y USD 2 / millón de salida, **razonamiento incluido en salida**. Fórmula esperado: `6300/1e6*0.25 + (2100+3500)/1e6*2 = 0.012775 USD`. Techo: `8400/1e6*0.25 + 8400/1e6*2 = 0.0189 USD`. No sumar reasoning otra vez a `completion_tokens`: ya está incluido. No presupuestar descuento de caché ni Batch. El techo supone control local del tamaño de prompt y siete intentos como máximo; un timeout puede haber consumido tokens aunque no devuelva usage, y se registra como consumo desconocido.

Estos precios son referencia de OpenAI, **no una cotización verificada del recurso Azure ni de su contrato/moneda/impuestos**. Tarifa efectiva Azure queda pendiente de comprobación en la cuenta por el usuario; permitir configurar precios de entrada/salida para el reporte. Ollama no cobra tokens a proveedor, pero consume cómputo y memoria local. Embeddings locales no consumen tokens facturables externos.

Guardar por intento `prompt_tokens`, `completion_tokens`, `completion_tokens_details.reasoning_tokens`, modelo y latencia; derivar texto visible cuando el proveedor permita distinguirlo, mantener «desconocido» si omite desglose. La prueba real final del usuario reemplazará esta estimación por consumo medido de los siete empleados y costo con tarifa Azure confirmada. No se promete una cantidad exacta de reasoning antes de ejecutar.

Referencias consultadas mediante OpenAI Docs: [modelo y precio GPT-5 mini](https://developers.openai.com/api/docs/models/gpt-5-mini), [límite de completado](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create), [facturación de razonamiento](https://developers.openai.com/api/docs/guides/reasoning). La disponibilidad efectiva del snapshot solicitado en Azure se comprobará en la prueba del usuario; no se deduce de la disponibilidad del endpoint público OpenAI.

## 10. Imagen, RAM y límites operativos

Estimaciones incrementales sobre el sistema actual, **no mediciones**; dependen de plataforma y versión. Medir imagen sin comprimir con `docker image inspect` y pico RSS con `docker stats` en pruebas de CPU, importación y análisis. Publicar resultado antes de integrar.

| Pieza | Disco/imagen adicional estimada | RAM adicional estimada | Notas |
|---|---:|---:|---|
| RF y seguridad A01–A07 | <5 MB de código; artefactos por versión en volumen, ~1–20 MB/version como presupuesto | 0–100 MB; entrenamiento conserva su consumo actual | Mantener versiones referenciadas; no GC automático inicial |
| Embeddings MiniLM + PyTorch CPU + tokenizer | ~0,9–1,8 GB de imagen total añadido, de ellos ~0,45–0,50 GB pesos | ~0,7–1,3 GB residente; pico ~1,5 GB en lotes | Sin CUDA; batch pequeño y un proceso; objetivo reservar 2 GB para analytics, validar pico conjunto con RF |
| Cliente Azure / plantillas / cola | <10 MB si se usa HTTP ligero | <30 MB | Red únicamente al explicar; proveedor remoto no añade pesos locales |
| Persistencia/ranking/dashboard | <10 MB de código; datos crecen por corridas | ~10–50 MB con catálogo demo | Vectores 384 float32; relaciones crecen cursos × perfiles/competencias |
| Ollama opcional | ~0,5–1,5 GB imagen runtime + ~1,9–2,5 GB modelo en volumen | ~3–5 GB cargado, pico dependiente de contexto | Cero incremento si perfil apagado; presupuestar host con ≥8 GB para pila + Ollama, medir antes de habilitar |

Evitar instalar ruedas CUDA accidentalmente. Si se excede el presupuesto semántico, evaluar ONNX/quantización como decisión documentada posterior, con validación de scores; no cambiar de modelo en silencio. El modelo propuesto publica 384 dimensiones y uso multilingüe: [ficha del autor](https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2). Los rangos de RAM/disco son presupuestos de ingeniería, no cifras garantizadas por esa ficha. La versión/digest de Ollama y su tamaño se verificarán al preparar el perfil opcional.

## 11. Pruebas y criterios de aceptación

Solo después de aprobar el plan:

1. Unitarias Python: fórmula y contribuciones, desempates, ausencia de brechas/cursos, muestras, antigüedad, falta de competencias/tendencia, coherencia atención, huellas HITL, k, features y compatibilidad RF. Tests de A01–A07 con fallos inyectados y concurrencia real en PostgreSQL cuando corresponda.
2. Embeddings: relaciones persistidas reproducibles con revisión fija, invalidación por hash, fragmentación de texto y ejecución **sin internet** con el modelo empaquetado. Una prueba con modelo real local; no limitar todo a mocks. No exigir como verdad de negocio una asociación no revisada por RRHH.
3. API LLM íntegramente simulada: éxito, 400 por parámetros, 401, 429, 5xx, timeout, truncamiento/solo reasoning, JSON inválido, contenido sin evidencia, usage ausente, Ollama apagado y `ninguno`. Verificar ausencia de PII en body/logs, conteo sin duplicar razonamiento, cache, máximo de intentos y ranking idéntico con todos los proveedores. **Ninguna llamada real a Azure** en pruebas automáticas.
4. CSV: BOM/separador/tildes/comillas, validación, duplicados, límites, identidad estable, no-op, preview caducado/ajeno, cambio concurrente, doble confirmación, fallo de embeddings y publicación completa; bytes de ambas descargas. Fixtures propios fuera de `db/seed/`.
5. HITL/BD: motivo mínimo, no-op, actor de sesión, decisiones simultáneas, rollback al fallar bitácora, plan solo aprobado, conservación tras nueva corrida y desactivación de cursos. Intentos directos de UPDATE/DELETE de eventos deben fallar; analytics no puede aprobar ni escribir evaluaciones.
6. Dashboard: explicación simple y confianza del modelo, formulario + Guardar, errores junto al botón, pendientes separados de plan, carga/202 y fallos sin bloquear, navegación por id/revisión, siete personas sin duplicaciones. Verificación dirigida de interfaz y build.
7. PostgreSQL 16 desechable: proyecto/contenedor/red/volumen con nombre exclusivo `tipti-ia-reco-test-<id>`. Elegir un puerto libre del host (candidato 55441, comprobar antes); excluir **5432, 4098, 4099 y 55439**. Bind `127.0.0.1`; 5432 puede existir solo como puerto interno del contenedor aislado. DSN de pruebas obligatorio, validar host/puerto/nombre/etiquetas antes de migrar o limpiar; abortar ante DSN ajeno. Sin conexiones a dev ni `tipti-prod`, sin reutilizar volúmenes. Instalar schema/fixtures propios; migrar dos veces y comparar contra schema limpio. Eliminar solo recursos identificados de esa pila; ningún `down -v` global ni `docker prune`.
8. Verificación exigida: `npm test` backend, `npm run build` frontend, `npm run docs:rbac` y `npm run test:rbac` con pila desechable configurada y verificada para respetar los puertos prohibidos; tests analytics. Si un verificador exige regenerar seed, se informa el conflicto y se conserva `db/seed/` intacto conforme a la restricción del usuario. No ejecutar comandos de seed ni perfiles dev.

Aceptación funcional: mismos datos producen mismo orden; brecha/peso/tendencia/similitud visibles; toda explicación se lee guardada y tiene plantilla disponible; ninguna decisión automática; una corrección válida alimenta el siguiente entrenamiento solo en su alcance; todo curso aprobado aparece en plan con autor/fecha/motivo; denegación real por rol; A01–A07 con evidencia reproducible; migración preserva datos y es idempotente. Se documentan resultados, recursos medidos y limitaciones pendientes antes de integrar.

## 12. Secuencia hasta el jueves 12

| Día | Entrega prevista tras aprobación |
|---|---|
| Lunes 9 | Acordar fórmula/configuración; schema+migración+RBAC; A01–A04 y protocolo de publicación; base de pruebas aislada |
| Martes 10 | A05–A07 y corrección auditada; catálogo CSV, tareas durables y embeddings locales; comparación determinista |
| Miércoles 11 | Ranking persistido, proveedores simulados y plantilla; decisiones/plan/dashboard; integración y pruebas de fallos |
| Jueves 12 | Suite completa y revisión de evidencia, medición de RAM/imagen, prueba Azure real a cargo del usuario e integración aprobada |

Dependencias: aprobación de este plan, CSV demo definitivo (el ejemplo mínimo permite avanzar), revisión RRHH de metas/pesos y ejemplos semánticos, clave configurada por el usuario para su prueba final, y coordinación del contrato de series con la otra rama. La integración no se confunde con desplegar: no se hará deploy ni commit en esta tarea. La prueba real y tarifa Azure no se sustituyen por mocks. Si el plan se aprueba tarde o la validación final revela incompatibilidad, comunicar el impacto al plazo; mantener plantilla como ruta operativa, sin declarar validado Azure.

Decisiones propuestas para aprobación conjunta: meta inicial 4/5 y pesos iguales configurables; ventana 3 evaluaciones/24 meses; umbral semántico 0,30; fórmula y urgencias anteriores; top 3 con límite 10; siete llamadas como máximo y 1 200 tokens de completado por llamada; Ollama opcional apagado por defecto. Aprobar el plan autoriza desarrollar este alcance; cualquier edición de `deploy/` conserva su aprobación separada.
