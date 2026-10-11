## 2026-09-19 — Corrección posterior al cierre (H8)
**Commit:** <hash>  **Sección del documento:** 7.1 (diseño), 7.3 (pruebas)

### Problema
Una evaluación de un período cerrado se podía reabrir y reescribir: ni `reabrir`
ni `guardarParcial` miraban el estado del período. No era un bug, era una
decisión que nunca se tomó, y toca el patrón snapshot, que es el argumento
central del proyecto. El agravante concreto: el PDF es un documento firmable, así
que un resultado corregido producía un PDF indistinguible del que alguien ya
había firmado.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Postura | Permitir, como corrección auditada y marcada | Prohibir habría contradicho la decisión de H5 (un cierre no puede ser una trampa sin salida) y dejado sin salida un reclamo formal legítimo |
| Qué dispara la marca | El **sello de cierre** grabado en la evaluación, no `config_periodo.estado` | Desde H5 el período cerrado se puede reabrir: un predicado basado en su estado lo puede apagar el propio corrector. El sello no |
| Qué se sella | Solo las que estaban `lista`, y solo la primera vez (`cerrada_en IS NULL`) | Una sin terminar nunca fue un resultado; y sin el `IS NULL`, reabrir y volver a cerrar reescribiría el puntaje oficial con el ya corregido, borrando la prueba |
| Visibilidad | Bandera persistente en la fila + aviso ámbar en el PDF + tres columnas en el consolidado | Quien mire el PDF debe saberlo sin consultar la bitácora. El ámbar no se deriva del color de marca: es una advertencia, no decoración |
| Valores registrados | `puntaje_al_cierre` como ancla fija, más `puntaje_anterior`/`puntaje_nuevo` por corrección en bitácora | Saber que "hubo una corrección" no dice si fue de 4,0 a 3,9 o de 2,0 a 5,0 |
| Motivo | Se captura en `reabrir` (ya obligatorio) y se persiste en la fila | Toda edición pasa por reabrir, así que ninguna corrección puede quedar sin motivo |
| Analítica | Entra en el histórico, marcada; **no** es feature del modelo | Excluirla distorsionaría la tendencia en silencio; cambiar el vector de entrada del clasificador es otra decisión |

### Alternativas descartadas
- **Prohibir (período cerrado inmutable):** la más fácil de defender en
  abstracto, pero incompatible con H5. El sistema diría dos cosas a la vez: un
  período cerrado por error se reabre con motivo, pero una evaluación de ese
  período no se corrige nunca. No hay criterio que sostenga las dos.
- **Permitir sin distinción (lo de hoy):** no tiene respuesta para "¿cómo sabe
  alguien que este resultado cambió?".
- **Comprobar `periodo.estado` al editar:** es la forma natural de escribir C y
  es evadible. Reabrir el período, editar y volver a cerrar no dejaría marca, y
  sería la vía limpia para reescribir el pasado, a un clic.

### Contrapartidas asumidas
Siete columnas nuevas y tres CHECK en `evaluaciones`; obliga a su propio
`down -v`. No se agrupó nada más porque no hay nada pendiente que necesite
esquema. Un resultado corregido queda marcado para siempre, incluso si la
corrección fue a favor del colaborador: se asume, porque la marca describe el
documento, no juzga la corrección.

### Hallazgos no buscados
- **El generador de datos de muestra no sellaba nada:** crea períodos cerrados
  con un INSERT directo, sin pasar por `cerrar()`, así que sus 1168 evaluaciones
  históricas quedaban sin sello y se podrían haber reescrito sin marca. Corregido
  en el propio INSERT: el generador vuelve a reconstruir un estado equivalente al
  que produce el uso real.
- **La flecha `→` del aviso salía como `!` en el PDF:** Helvetica se codifica en
  WinAnsi y no tiene ese glifo. Sustituida por `->`. Se detectó porque la
  verificación extrae el texto real del PDF (inflando los streams y decodificando
  las cadenas hex de pdfkit) en vez de confiar en que "se generó sin error".
- **Una evaluación en corrección desaparece de la analítica** mientras está
  `reabierta`, por el filtro `estado='lista'` que ya existía. Es comportamiento
  previo y aceptable, pero conviene saberlo.

### Verificación
- npm test: 189/189 (eran 172), 11 suites. npm run build: OK. pytest: 33/33.
- Los tres CHECK rechazados por la base, comprobado con UPDATE directos en psql:
  marca sin cierre, contador sin marca, y marca sin contador.
- 15/15 comprobaciones end-to-end contra la API real, incluida la **evasión por
  el período reabierto** y el re-cierre posterior (el puntaje oficial original se
  conserva y la marca sobrevive).
- Texto real extraído del PDF, con el aviso, los dos puntajes y el motivo.
- Analítica: el punto corregido aparece marcado en la serie (`2026-Q2*`) y sigue
  contando en el histórico.
- Regresión: RBAC 42/42, etiquetas 11/11, integridad H5-H11 11/11 sobre estado
  limpio.

### Resumen completo
[pegar aquí el reporte tal cual]

---

## 2026-09-19 — Renombrado trimestre -> numero_periodo
**Commit:** 81e268d  **Sección del documento:** 7.1 (diseño)

### Problema
Desde la Fase 2 el producto soporta cadencias de anual a mensual, pero
`evaluaciones` seguía llamando `trimestre` al número de período, mientras
`config_periodo` y `formato_periodo_secciones` ya usaban `numero_periodo`. Un
mismo concepto con dos nombres, y el nombre viejo afirmando algo falso: que todo
período es un trimestre. No causaba ningún bug — causaba que cada lectura del
código tuviera que recordar la equivalencia.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Alcance | Columna, índice `ix_eval_cedula_periodo`, restricción única, 8 archivos de backend, 4 de analítica, 5 del frontend | La analítica lee la base directamente: renombrar solo en el backend la habría roto en silencio |
| Compatibilidad | Sin alias. Los tres campos de API y el parámetro de consulta cambian de nombre, y el frontend cambia en el mismo commit | No hay consumidores externos ni versionado de API. Un renombrado que acepta los dos nombres no termina de renombrar nada |
| Alias de `etiquetaDesdeSnapshot` | Retirado junto con la columna | Existía solo porque las dos tablas nombraban distinto el mismo valor |
| La `Q` de las etiquetas | **No se toca** | Para una cadencia trimestral real `2026-Q3` es la etiqueta correcta. El renombrado es de identificadores; nada visible puede moverse |

### Alternativas descartadas
- **Mantener `trimestre` como alias aceptado** en la API y en
  `etiquetaDesdeSnapshot`: evita tocar el frontend, pero deja vivo exactamente
  el problema que el cambio venía a cerrar, ahora además documentado como
  intencional.
- **Un `sed` masivo sobre "trimestre" y "Q"**: habría arrasado con el valor de
  enum `'trimestral'`, con el prefijo `Q` de las etiquetas, con los literales
  `2026-Q3` de los tests, con un secreto de prueba que contiene `lQ2wE7` y con
  un `aria-label` que dice "Quitar objetivo". Por eso el trabajo empezó por un
  inventario clasificado en tres grupos, con un grupo C explícito de
  apariciones legítimas.

### Contrapartidas asumidas
Obliga a su propio `down -v`. Se aceptó por lo mismo que la vez anterior: son
datos de muestra regenerables y el coste solo crece.

### Hallazgos no buscados
- **El generador de datos de muestra no tiene semilla** (`Math.random()` sin
  fijar), así que puntajes y cédulas cambian en cada corrida. Un censo con hash
  de valores no puede coincidir entre reconstrucciones *por diseño*, no por un
  fallo del cambio. La verificación se apoyó en las métricas deterministas más
  una comprobación de invariante.
- **Dos `Q` cableadas** que quedan como deuda: el nombre del PDF en
  `PanelEvaluador.jsx` (`2025Q7_Nombre.pdf` en un ciclo mensual) y el respaldo
  del gráfico en `Dashboard.jsx`. Mismo defecto ya corregido en el XLSX. No se
  arreglaron aquí porque cambiarían algo visible.
- **La cifra "58/58" de la entrada anterior no es reproducible**; la medición
  real es 42/42. Corregida arriba.

### Verificación
- npm test: 172/172. npm run build: OK. pytest de analítica: 33/33, incluida la
  no-regresión de orden cronológico con la columna ya renombrada.
- Esquema aplicado tras `down -v`: columna, `evaluaciones_anio_numero_periodo_cedula_key`
  e `ix_eval_cedula_periodo` sobre `numero_periodo`; cero apariciones de
  `trimestre` fuera de comentarios históricos.
- Censo antes/después: 11 de 13 métricas de API idénticas (las dos restantes,
  orden de claves JSON y un evaluador que la verificación anterior había
  añadido). A nivel SQL, 9 de 12 idénticas; las 3 distintas son exactamente las
  que dependen del generador sin semilla.
- **Invariante**, más fuerte que el censo: en las 1460 evaluaciones,
  `numero_periodo` coincide con el de su `config_periodo`, sin una sola fila
  desalineada ni fuera de rango.
- Etiquetas visibles: 11/11 comprobaciones: el conjunto exacto
  `2025-Q3 2025-Q4 2026-Q1 2026-Q2 2026-Q3`, los nombres de archivo del PDF y
  del XLSX, `hasta_periodo` y la serie de la analítica. El parámetro viejo
  devuelve 400 nombrando el nuevo.
- Regresión por rol: 42/42. Flujo end-to-end completo: verde.

### Resumen completo
[pegar aquí el reporte tal cual]

---

## 2026-09-19 — Identidad del evaluador por cédula (H5, H6, H7, H9, H10, H11)
**Commit:** dda25d3  **Sección del documento:** 7.1 (diseño), 7.3 (pruebas)

### Problema
La verificación funcional por rol destapó seis hallazgos con una raíz común:
existían dos caminos para la misma operación y solo uno cumplía las reglas
centrales del sistema. El más grave (H7) contradecía una decisión declarada
bloqueada en CLAUDE.md: la pantalla de Usuarios reasignaba evaluador sin pasar
por propagarReasignacion() ni escribir en historial_reasignacion. No se
duplicaba la lógica: se omitía.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Identidad del evaluador | Pasa de correo a cédula, con FK a colaboradores | El correo es mutable; la cédula ya estaba declarada como identificador único en CLAUDE.md. Filtrar por correo contradecía esa regla. Elimina la clase entera de bug, no una instancia. |
| Correos en evaluaciones | Se conservan como snapshot de contacto y visualización | PDF, consolidado y bitácora deben mostrar el correo al que se asignó, no el vigente |
| Un solo camino para reasignar | aplicarEvaluador(client, …) recibe el client del llamador | Permite que usuarios.service lo invoque dentro de su propia transacción; ningún camino puede saltarse propagarReasignacion() |
| Quién puede ser evaluador (H9) | La regla permisiva: evaluador, administrador, superadministrador | Derivada del RBAC, no elegida por preferencia: poder evaluar es poder ejecutar PATCH /evaluaciones/:id, protegido con evaluadorOAdmin. La lista estricta era una cuarta lista paralela que contradecía al enrutador |
| Dominio de correo (H10) | Único origen: config_empresa.dominio_correo, con la variable de entorno solo como respaldo | Coherencia con el posicionamiento multiempresa |
| Cierre de período (H5) | 409 con desglose de pendientes salvo confirmación explícita; reapertura restringida y auditada | Precedente interno: reabrir una evaluación ya existía con motivo y bitácora. Aplicar el mismo patrón a mayor granularidad es consistente; la excepción no lo era |
| Extras aprovechando el rebuild | ON DELETE RESTRICT explícito en formato_codigo; índice único funcional sobre lower(correo) | El primero dejaba la intención sin declarar; el segundo impide registrar Ana@x.com y ana@x.com como usuarios distintos y permite usar el índice en porCorreo |

### Alternativas descartadas
- **Propagar el correo a las evaluaciones** en vez de migrar a cédula: arregla el
  síntoma y deja la causa intacta. El correo seguiría siendo la identidad y el
  próximo caso parecido volvería a romper. Además obligaba a decidir si
  reescribir también las históricas, lo que violaría el patrón snapshot.
- **La regla estricta de H9** (solo rol evaluador): con ella, la administradora
  de Desarrollo Organizacional no podría figurar como evaluadora de su equipo
  aunque el sistema sí le permita completar el formulario.
- **Cierre de período definitivo** como corte contable: defendible en integridad,
  pero un cierre accidental de 292 evaluaciones no tendría arreglo desde el
  sistema.
- **Incluir el renombrado trimestre → numero_periodo** en el mismo cambio: se
  pospuso deliberadamente. Es cosmético, no arregla ningún bug, y mezclarlo con
  seis cambios de integridad haría ilegible el diagnóstico si algo fallara. Va
  en su propio commit con su propio -v.

### Contrapartidas asumidas
El cambio obliga a reconstruir la base (down -v). Se aceptó porque son datos de
muestra regenerables y el coste solo crece con el tiempo. Se mitigó capturando
un censo de 12 métricas antes y después.

### Hallazgos no buscados
- **Los recordatorios se enviaban al correo snapshoteado**, es decir a un buzón
  inexistente tras un cambio de correo. Ahora agrupan por cédula y resuelven el
  correo vigente. Principio derivado: el snapshot dice a quién se asignó; para
  escribirle hace falta su correo de hoy.
- **Los dos INSERT de evaluaciones** (activar() y el generador de muestra)
  habrían fallado con las columnas NOT NULL nuevas. Resueltos con JOIN, que de
  paso garantiza que el evaluador asignado exista.
- **Efecto secundario favorable de H6:** al desacoplar identidad de contacto, el
  correo deja de reescribirse nunca por un cambio de correo. El snapshot queda
  más íntegro que antes.

### Verificación
- npm test: 171/171 (eran 146). npm run build: OK.
- Regresión por rol contra la API real: 42/42 con el filtrado ya por cédula.
  (Cifra corregida al volver a medirla: el script imprime 42 comprobaciones —
  31 llamadas, dos de ellas dentro de bucles. El 58 anotado antes no se pudo
  reproducir y no debe citarse en la defensa.)
- Censo de 12 métricas antes/después del rebuild: equivalente (única diferencia,
  el orden de claves de un objeto JSON).
- Verificación en vivo de los seis hallazgos, con estado antes y después.
- Test que compara el predicado de H9 contra el texto del enrutador, para que no
  vuelvan a divergir.


## 2026-09-19 — Renombrado trimestre → numero_periodo
**Commit:** <hash>  **Sección del documento:** 7.1 (diseño), 7.3 (pruebas)

### Problema
Deuda de nomenclatura documentada desde la Fase 2. El producto soporta cadencias
de anual a mensual, pero la columna evaluaciones.trimestre, su índice, su
restricción única y el código de las tres capas seguían presuponiendo trimestres.
config_periodo ya usaba el nombre correcto, lo que obligaba a mantener un alias
en etiquetaDesdeSnapshot() para reconciliar los dos nombres del mismo valor.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Alcance del renombrado | Solo identificadores; las etiquetas visibles no cambian | El identificador no debe presuponer la cadencia; la etiqueta "Q" sí es correcta cuando la cadencia es trimestral |
| Compatibilidad hacia atrás | Sin alias, ni en la API ni en etiquetaDesdeSnapshot() | No hay consumidores externos ni versionado: una SPA y un microservicio del mismo repo, desplegados juntos. Un renombrado que acepta los dos nombres no termina de renombrar nada |
| Frontend | En el mismo commit que el backend | Cambian claves de respuesta de cuatro endpoints; separarlos dejaría el sistema roto entre commits |
| Inventario previo | Clasificación en tres grupos antes de ejecutar | El riesgo de un renombrado masivo es arrasar con las apariciones legítimas |

### Alternativas descartadas
- **Alias de compatibilidad en la API**: habría sido correcto con consumidores
  externos o versionado, pero aquí deja vivo el problema que el cambio cierra.
- **Reemplazo automático (sed)**: imposible. El inventario destapó `lQ2wE7`
  dentro de un secreto de prueba, el aria-label "Quitar objetivo" y cientos de
  hashes con Q en los lockfiles.
- **Renombrar también los literales 2026-Q3 de los tests**: esos datos son
  trimestrales de verdad, y son precisamente la red que verifica que las
  etiquetas no cambian. Renombrarlos habría destruido la comprobación del
  requisito.

### Contrapartidas asumidas
Rompe compatibilidad en cuatro contratos internos (query params y claves de
respuesta de evaluaciones, consolidado, bitácora y tendencias). Aceptado por ser
todos internos y desplegarse juntos. Obliga a reconstruir con -v.

### Hallazgos no buscados
- **Dos apariciones de Q cableada sobreviven**: el nombre del PDF en
  PanelEvaluador.jsx (un ciclo mensual se descargaría como 2025Q7_Nombre.pdf) y
  el respaldo del gráfico en Dashboard.jsx. Mismo defecto ya corregido en el
  XLSX. No se tocan aquí porque cambiarían lo visible; van con la deuda de
  frecuencia del frontend.
- **Corrección de una cifra propia**: la regresión por rol del commit anterior
  figuraba como 58/58 en esta bitácora. Al medirla da 42/42 (31 llamadas, dos
  dentro de bucles) y no se pudo reproducir el 58. Corregido, porque una cifra
  que no se sostiene es un mal sitio donde recibir una pregunta del tribunal.

### Verificación
- npm test: 172/172 · npm run build: OK · pytest analítica: 33/33, incluida la
  no-regresión de orden cronológico.
- 11/11 comprobaciones de etiquetas visibles: listado de períodos, nombre del
  XLSX, nombre del PDF, hasta_periodo de analítica y serie del gráfico — todas
  idénticas.
- Prueba de integridad concluyente sobre el censo: en las 1460 evaluaciones,
  numero_periodo coincide con el de su config_periodo (0 desalineadas, 0 con año
  desalineado, 0 fuera de rango). Se sustituyó el censo por hash porque el
  generador usa Math.random() sin semilla y tres métricas no podían coincidir
  por diseño.
- Regresión por rol: 42/42 · flujo end-to-end completo en verde.

## 2026-09-19 — H8: corrección de evaluaciones tras el cierre del período
**Commit:** <hash>  **Sección del documento:** 7.1 (diseño), 7.5 (implicaciones éticas), 7.3 (pruebas)

### Problema
Ni reabrir ni guardarParcial miraban el estado del período: una evaluación de un
período cerrado se reabría y se reescribía sin dejar constancia. No era un bug,
era una decisión de diseño nunca tomada, sobre el argumento central del proyecto.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Postura | Permitir la corrección, pero auditada y marcada | Los reclamos formales llegan tarde; prohibir dejaría sin salida un caso legítimo |
| Disparador de la marca | Sello sobre la evaluación al cerrar (cerrada_en, puntaje_al_cierre), no lectura del estado del período al editar | periodo.estado es mutable por el propio corrector; un predicado de integridad no puede apoyarse en algo que el sujeto de la restricción puede cambiar |
| Re-cierre | El sello no se reescribe (cerrada_en IS NULL como condición) | Sin eso, volver a cerrar sobrescribiría puntaje_al_cierre con el valor corregido: la forma de hacer desaparecer la prueba |
| Qué se sella | Solo las que estaban en estado lista | Una evaluación sin terminar nunca produjo un resultado oficial; completarla después es completarla, no reescribir el pasado. Marcarla sería una acusación falsa contra el evaluador |
| Visibilidad | Aviso en la cabecera del PDF, antes de cualquier puntaje, con puntaje al cierre, actual, fecha, autor y motivo | Quien tenga una copia firmada del original debe verlo de un vistazo. El color de advertencia no se deriva del color de marca: es una advertencia, no decoración |
| Integridad | Tres CHECK en base, verificados con UPDATE directos en psql | Estados inválidos estructuralmente imposibles |
| Analítica | El punto entra en el histórico y viaja marcado; no se añade como feature del modelo | Excluirlo distorsionaría la tendencia en silencio; cambiar el vector de entrada del clasificador es otra decisión |

### Alternativas descartadas
- **Prohibir la corrección (postura A)**: contradice la decisión tomada en H5,
  donde se rechazó el mismo razonamiento para el cierre de período. El sistema
  diría dos cosas incompatibles sin criterio que las una. El principio del
  proyecto no es "lo cerrado es inmutable" sino "la irreversibilidad no es
  integridad; la trazabilidad sí".
- **Permitir sin distinción (lo vigente)**: el PDF es un documento firmable. Si
  se imprime, se firma y luego se corrige, el PDF nuevo es indistinguible del
  firmado. No es una laguna de auditoría, es un documento que miente.
- **Definir la corrección por el estado actual del período**: evadible por el
  segundo camino que H5 abrió — reabrir el período, editar por la vía normal,
  volver a cerrar. Quedaría como la vía limpia para reescribir el pasado sin
  marca, a un clic.

### Contrapartidas asumidas
Siete columnas nuevas y tres CHECK en evaluaciones; obliga a reconstruir con -v.
No se agrupó nada más: las deudas pendientes se cierran con cambios de consulta
y de render, no de tabla.

### Hallazgos no buscados
- **El generador de datos de muestra no sellaba nada**: creaba períodos cerrados
  con INSERT directo sin pasar por cerrar(), dejando 1168 evaluaciones históricas
  reescribibles sin marca. Habría invalidado cualquier demostración del
  mecanismo. Corregido: 1168/1168 selladas.
- **La flecha → salía como ! en el PDF**: Helvetica se codifica en WinAnsi y no
  tiene ese glifo. Apareció porque la verificación extrae el texto real del PDF
  en lugar de comprobar solo que se generó sin error.
- **El re-sellado como vía de borrado de la prueba**, descrito arriba.

### Nota de método
El test central verifica una propiedad arquitectónica, no un resultado:
`expect(sqlDe(client)).not.toMatch(/config_periodo/)` comprueba que el servicio
no consulta el estado del período. Si alguien lo "arregla" leyéndolo, el test
falla aunque el comportamiento observable siga siendo correcto, porque habría
reintroducido la evadibilidad.

### Verificación
- npm test: 189/189 en 11 suites (eran 172) · npm run build: OK · pytest: 33/33
- 15/15 comprobaciones end-to-end contra la API real, incluida la evasión por
  reapertura de período y el intento de re-sellado.
- Regresión sobre estado limpio: RBAC 42/42, etiquetas 11/11, integridad
  H5-H11 11/11.
- Los tres CHECK verificados con UPDATE directos en psql.


## 2026-09-19 — Descarga de PDF por colaborador y deudas de nomenclatura en frontend
**Commit:** 23870d4  **Sección del documento:** 7.1 (diseño), 7.4 (resultados)

### Problema
La tarjeta de PDF individual en Reportes pedía el ID interno de la evaluación.
Para obtenerlo había que ir a otra pantalla, buscar a la persona y volver —
momento en el que ya se podría haber descargado allí. El campo filtraba el
modelo de datos a la interfaz y no resolvía nada que no se hiciera mejor en otro
sitio. En paralelo, cinco puntos del frontend etiquetaban períodos históricos
con la frecuencia vigente de la empresa o con una Q cableada.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Selección del colaborador | Búsqueda por nombre o cédula con normalización de tildes; el ID se resuelve por debajo | 292 colaboradores hacen inusable un desplegable plano; sin normalizar, "cardenas" no encuentra a Cárdenas, y son los apellidos más frecuentes |
| Caso sin evaluación en el período | Se informa en qué períodos sí la tiene, con descarga por cada uno; si no tiene ninguna, se explica la causa (falta formato o evaluador) | Antes era un 404 opaco al pulsar Descargar |
| JOIN a config_periodo en backend | Incluidos en este commit | Son aditivos y existen solo para alimentar los arreglos de render; en su propio commit no habrían cambiado nada observable |
| Regla de nomenclatura en el cliente | etiquetaDesdeSnapshot() en frontend/src/periodos.js, gemelo del de periodo.util.js | La regla vive en un solo sitio también en el cliente |
| Criterio documentado | Si una pantalla muestra algo que ya ocurrió, la frecuencia sale del registro; configEmpresa() solo para construir selectores de períodos futuros | Aplicación al frontend de la regla ya fijada en el backend |

### Deudas cerradas
- PanelEvaluador.jsx:156 — Q cableada en el nombre del PDF
- Dashboard.jsx:115 — Q cableada como respaldo del gráfico
- Auditoria.jsx:77 — frecuencia vigente en períodos históricos
- FormularioEvaluacion.jsx:102 — lo mismo en la cabecera de la evaluación
- PanelEvaluador.jsx (etiqueta de fila y filtro de período) — no estaba en la
  lista; mismo bug en la misma pantalla ya intervenida

### Hallazgos no buscados
**db/seed/seed.py borra la base en cada `docker compose --profile dev up -d`**,
no solo con --build. Empieza con un DELETE FROM de todas las tablas, desactivando
el trigger append-only de la bitácora para poder vaciarla. Medido:
1460 filas → `up -d backend` → 1460 → `--profile dev up -d` → 0.
Comando seguro para recargar un servicio sin perder el estado:
`docker compose up -d backend`, sin perfil. En producción no aplica, porque sin
perfil el servicio seed no se levanta.
**Riesgo para la defensa:** preparar datos de demo y reiniciar con el comando
habitual los borra sin aviso.

### Verificación
- npm test: 189/189 · npm run build: OK
- 10/10 comprobaciones del flujo nuevo contra la API real: frecuencia presente en
  las 1460 evaluaciones y en el detalle, null en las 20 filas de bitácora sin
  evaluación, búsqueda sin tildes, resolución del ID y los dos casos de "no tiene"
- Regresión: RBAC 42/42, etiquetas 11/11, integridad 12/12
- No toca el esquema
## 2026-10-11 — Verificación de RF-06 (PDF individual)
**Commit:** sin cambios de código (verificado sobre 23870d4)

- Reporte inicial: el PDF individual "pedía un código". Causa: el entorno local
  ejecutaba imágenes Docker anteriores a 23870d4. Tras `docker compose up --build`
  la descarga funciona según lo diseñado en 23870d4.
- Hallazgo no buscado: no hay garantía de que el entorno en ejecución corresponda
  al commit actual. Se resolverá en la fase de despliegue (imágenes construidas
  desde el commit en CI).

  
## 2026-10-11 — Verificación de RF-06 y normalización de finales de línea
**Commit:** ver abajo (sin cambios de código funcional)

### RF-06: PDF individual
- Reporte inicial: la descarga del PDF individual "pedía un código". Causa: el
  entorno local ejecutaba imágenes Docker anteriores a 23870d4. Tras
  `docker compose up -d --build` la descarga funciona según lo diseñado en 23870d4.
- Hallazgo no buscado: nada garantiza que el entorno en ejecución corresponda al
  commit actual. Se resolverá en la fase de despliegue construyendo las imágenes
  desde el commit en CI.

### Finales de línea
- Problema: en Windows (core.autocrlf) aparecían archivos modificados sin cambios
  reales (backend/src/config/db.js, validar.js), con riesgo de commitear ruido o
  de descartar cambios reales por confusión.
- Decisión: `.gitattributes` con `* text=auto eol=lf`; excepciones CRLF para
  scripts de Windows (.ps1, .bat) y binarios declarados (png, jpg, pdf, xlsx).
- Alternativas descartadas: `core.autocrlf` por máquina. Depende de la configuración
  de cada desarrollador y no viaja con el repositorio.
- Contrapartida: ninguna práctica. `git add --renormalize .` no modificó archivos,
  porque el índice ya estaba en LF; el problema estaba solo en la copia de trabajo.
- Hallazgo no buscado: `Out-File -Encoding utf8NoBOM` no existe en Windows
  PowerShell 5.1. Los scripts de despliegue deben evitar depender de PowerShell 7.