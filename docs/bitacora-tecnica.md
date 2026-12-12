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

## 2026-10-11 — Verificación de RF-06 y normalización de finales de línea
**Commit:** 99a8c54 (sin cambios de código funcional)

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

## 2026-10-11 — Separación de funciones entre superadmin y admin (RBAC por permisos)
**Commit:** 7d9bd60  **Sección del documento:** 7.1 (diseño), 7.3 (pruebas), 7.4 (resultados)

### Problema
El superadmin era superconjunto del admin, pero no por una regla: la cadena
'superadministrador' estaba copiada en cinco grupos de roles del enrutador, dos
servicios, un repositorio y el menú. En consecuencia, el superadmin podía editar
y reabrir evaluaciones, figurar como evaluador y aparecer en el buscador de
colaboradores. El dominio permitido era un único valor que se editaba junto con la
marca, con la misma acción de bitácora y sin validación propia.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Reparto de funciones | Superadmin (Sistemas): marca, dominios de acceso, cuentas de administrador y diagnóstico. Admin (RRHH): toda la operación, incluida la gestión de evaluadores y la auditoría. Ninguno hereda del otro | Separación de funciones y mínimo privilegio: quien configura la instalación no opera ni lee evaluaciones |
| Mecanismo de autorización | Permisos con nombre en `config/permisos.js`; las rutas declaran `permitir('x')` o `publica('motivo')`; los servicios preguntan `puede(user, 'x')` | Cada concesión es una decisión visible en un solo sitio. Denegado por defecto: un permiso inexistente tumba el arranque y un test falla si una ruta no declara nada |
| Fuente de verdad de la matriz | `permisos.js`; `docs/matriz-rbac.md` se genera (`npm run docs:rbac`) desde él y desde el enrutador real, y un test falla si no coinciden | Un documento escrito a mano se desincroniza; parsear Markdown como fuente sería frágil |
| Gestión de cuentas | Un solo núcleo con dos políticas: `/usuarios` (admin → evaluador, lectura) y `/administradores` (superadmin → administrador). El rol actual y el de destino deben estar en la política de quien actúa | Nadie crea ni asigna el rol superadmin por la API; el superadmin no puede degradar un admin a evaluador |
| Derivar en vez de duplicar | `ROLES_QUE_PUEDEN_EVALUAR` se deriva del permiso `evaluaciones.editar`; la visibilidad de evaluaciones pasa a denegada por defecto (capacidad `verTodas`) | Antes regía "si no es evaluador, ve todas" |
| Dominios de acceso | `config_empresa.dominios_correo TEXT[]` con CHECK de cardinalidad ≥ 1; endpoint propio `PUT /config-empresa/dominios`; coincidencia exacta tras la arroba | Cubre filiales y migraciones de dominio; `evil-tipti.market` no pasa por `tipti.market` |
| Protecciones al guardar dominios | Rechaza una lista que excluya al superadmin que la guarda; avisa, sin bloquear, de las cuentas activas que quedan fuera; bitácora `editar_dominios` con lista anterior y nueva | Evita el autobloqueo y la exclusión silenciosa de las cuentas de RRHH |
| `GET /health/detalle` | Permiso `infra.diagnostico`, solo superadmin; incluye la base conectada | Es diagnóstico de infraestructura, no operación de RRHH |
| Autodesactivación | Rechazada con 400 | Segunda línea de defensa: ya era imposible por construcción |
| Frontend | Menú del superadmin: "Configuración del negocio" y "Administradores"; página de inicio por rol; pantalla nueva de administradores | Ningún rol aterriza en una pantalla que le respondería 403 |

### Alternativas descartadas
- **Mantener el superconjunto:** concentraba en Sistemas la capacidad de modificar
  evaluaciones de personas; no es defendible ante una pregunta de integridad.
- **Seguir con grupos de roles (`requireRole`):** la herencia implícita fue justo
  la vía por la que se coló el superconjunto en servicios y repositorios.
- **Un solo dominio:** habría obligado a otro cambio de esquema ante una filial o
  una migración de dominio.

### Contrapartidas
- Un admin no puede pasar a evaluador: el superadmin lo desactiva como admin y el
  caso se gestiona aparte. Limitación documentada en la matriz.
- Quitar un dominio no revoca las sesiones abiertas.
- Obligó a reconstruir con `-v` (cambian `db/schema.sql` y `db/seed/seed.py`).

### Verificación
- `npm test`: 475/475 en 16 suites (antes 189), con barrida HTTP de cada ruta ×
  cada rol sin permiso (403) y sin token (401).
- `npm run test:rbac` (nuevo, e2e): 305/305 sobre una pila Docker desechable
  (`docker-compose.e2e.yml`). Se niega a correr si el puerto está ocupado o si el
  backend no está conectado a `tipti_eval_e2e` (ambas salvaguardas verificadas) y
  destruye la pila al terminar. Añadido al CI (`ci-rbac-e2e`).
- `pytest` analítica 33/33; `npm run build` OK.

### Hallazgos no buscados
- **Las 42 comprobaciones RBAC que se venían reportando no estaban en el
  repositorio:** vivían en un script temporal ya borrado, así que no eran evidencia
  reproducible. Quedan sustituidas por la suite e2e generada desde la matriz.
- La sincronización aborta entera con 500 si la fuente trae un correo que ya
  pertenece a otra cédula. Pendiente; la e2e lo informa como defecto conocido.
- `/auth/me` comparte el limitador de login con clave IP + correo vacío. Pendiente.

## 2026-10-12 — A-01: login con Google verificado
**Commit:** 41db394  **Sección del documento:** 7.1 (diseño), 7.3 (pruebas), 7.4 (resultados)

### Problema
La revisión independiente del backend (`docs/revision-codex-backend.md`, hallazgo
A-01) detectó que `POST /api/auth/google` respondía 501. En producción, donde el
login de desarrollo no existe, nadie podía iniciar sesión: todo el sistema
funcionaba únicamente con `dev-login`.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Verificación del token | `google-auth-library` (firma, audiencia, emisor, vencimiento) y recomprobación de `aud`, `iss` y `exp` sobre el payload | Las garantías viven en nuestro código y se pueden probar, no solo dentro de la librería |
| Condiciones de acceso | `email_verified`; dominio en `dominios_correo` con coincidencia exacta; claim `hd` igual al dominio del correo, salvo en gmail.com; cuenta local activa y con rol | El login nunca crea cuentas: el alta sigue siendo una decisión de RRHH o de Sistemas |
| Códigos de respuesta | 401 si el token no prueba la identidad; 403 si la identidad es válida pero no tiene acceso, con el mismo mensaje para cuenta inexistente, inactiva o sin rol; 503 ante un fallo de red con Google o sin `GOOGLE_CLIENT_ID` | No revela si una cuenta existe; una caída de Google no cierra la sesión del usuario |
| Registro de errores | Diagnóstico en el log del servidor con el token saneado | Varios mensajes de la librería incluyen el JWT completo |
| Certificados de Google | Timeout explícito de 4 s y un reintento acotado | Sin timeout, un Google lento colgaba el login |
| Emisión de sesión | El mismo `emitirSesion()` del login de desarrollo | Un solo camino de emisión de sesiones |
| Limitador de intentos | En `/auth/google`, la clave es el correo del token y se ignora el del cuerpo | Antes, todos los logins con Google de una oficina habrían compartido contador |
| Configuración | `GOOGLE_CLIENT_ID` normalizado una sola vez y usado como audiencia; en producción el arranque falla si no tiene formato de client ID; se pasa como build arg al frontend junto con `AUTH_MODE` | Vite fija esos valores al construir |
| Frontend | Botón de Google Identity Services; el login de desarrollo solo se compila fuera de `AUTH_MODE=google`; `api.js` ya no redirige ante un 401 sin sesión | El bundle de producción no contiene `dev-login` (verificado) y un login fallido muestra su error |

### Alternativas descartadas
- **Flujo de código de autorización con callback en el servidor:** más piezas
  (redirect, `state`, secreto de cliente) sin beneficio, porque el sistema solo
  necesita la identidad del usuario, no acceso a APIs de Google en su nombre.
- **Alta automática en el primer login:** cualquiera del dominio entraría sin que
  RRHH lo hubiera dado de alta.

### Contrapartidas
- Quitar un dominio no revoca sesiones abiertas (documentado en la matriz).
- Cambiar `GOOGLE_CLIENT_ID` obliga a reconstruir el frontend.
- La identidad se resuelve por correo, sin vincular el `sub` de Google; queda como
  mejora y se aborda en la tarea de endurecimiento de OAuth.
- Obligó a reconstruir con `-v` (cambia `db/seed/seed.py`, que crea la cuenta de
  `DEV_ADMIN_CORREO` solo en el perfil dev).

### Verificación
- `npm test`: 533/533 en 18 suites; `npm run test:rbac`: 305/305; `npm run build` OK.
- Login real con Google probado en el navegador.
- Incluye las correcciones de una segunda revisión de Codex sobre esta
  implementación: claim `hd`, clave del limitador solo desde el token, 503 frente a
  401 con log saneado, timeout y reintentos acotados, y normalización única del
  client ID.

### Hallazgos no buscados
- Los mensajes de error de `google-auth-library` incluyen el JWT completo: loguearlos
  tal cual habría dejado credenciales en los logs del servidor.

## 2026-10-21 — M-15: correo transaccional con patrón outbox
**Commit:** 4768f68  **Sección del documento:** 7.1 (diseño), 7.3 (pruebas), 7.4 (resultados)

### Problema
Los correos del proceso (inicio de período, recordatorios y evaluación lista) no
se enviaban o no tenían garantía de entrega. El evento `notificar_lanzamiento`
existía, pero no notificaba a nadie. Enviar dentro de la petición acopla la
operación de negocio a la disponibilidad del servidor SMTP: si el correo falla,
¿se revierte la activación del período?

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Patrón | Outbox transaccional: la operación de negocio encola el correo en `notificaciones_outbox` con el mismo client de su transacción | Si la operación se revierte, el correo no existe; si se confirma, el correo queda garantizado |
| Consumo | Reclamo con `UPDATE … FOR UPDATE SKIP LOCKED`, envío fuera de toda transacción, resultado en otra transacción corta | No se mantiene una transacción abierta durante una llamada de red |
| Fallos | Reintentos con espera exponencial (30, 60, 120 s…, máximo 1 h, 5 intentos); al agotarlos, `fallido` | Una caída temporal del SMTP se absorbe sin intervención |
| Filas atascadas | Plazo de reclamo de 120 s y token de reclamo | Una fila en `enviando` se recupera, y un consumidor tardío no puede pisar el resultado de otro |
| Duplicados | Clave de idempotencia por evento y destinatario; Message-ID derivado de la clave | Reactivar un período no repite avisos; un reenvío es reconocible por el receptor |
| Modo consola | Estado `simulado` y evento `correo_simulado`, nunca `correo_enviado` | La auditoría no puede afirmar un envío que no ocurrió |
| Producción | Sin `SMTP_HOST`, el backend no arranca | Falla visible en vez de correos perdidos en silencio |
| Desarrollo | Mailpit solo en el perfil `dev`, puerto 1025 sin publicar e interfaz en 127.0.0.1:8025 | Captura local sin exponer el servicio |

### Alternativas descartadas
- **Envío síncrono en la petición:** acopla la disponibilidad de negocio al SMTP y
  obliga a elegir entre perder el correo o revertir la operación.
- **Cola externa (Redis/BullMQ):** añade un servicio más que operar y no resuelve la
  atomicidad con PostgreSQL. La outbox la obtiene gratis por compartir la transacción.

### Contrapartidas
- La garantía es **al menos una vez**: si el proceso muere después de enviar y antes
  de registrarlo, el correo se reenvía con el mismo Message-ID.
- Latencia de hasta 10 s (intervalo del consumidor) entre el evento y el envío.
- `socketTimeout` mide inactividad, no duración total: un servidor que envíe bytes
  muy lentamente puede superar el peor caso calculado. Lo mitigan el token de
  reclamo y el Message-ID estable. Se descartó `Promise.race`, que no cancela el
  envío en curso.

### Verificación
- `npm test`: 560/560 con Docker activo (23 tests de outbox y 1 de plazos de transporte).
- Productores ejecutados contra PostgreSQL real como `app_rw`, dentro de una
  transacción revertida: activar un período nuevo genera 292 evaluaciones y 16
  lanzamientos; reactivar no repite avisos; el recordatorio encola 16 en un lote;
  marcar lista avisa a los 2 administradores activos, excepto a quien la marcó.
- Prueba manual en Mailpit: SMTP detenido → filas en `pendiente` con `intentos=1` y
  error de conexión; SMTP restaurado → todas en `enviado` tras el backoff; un solo
  correo por destinatario, sin duplicados. Capturas en anexos.

### Hallazgos no buscados
- `nodemailer` tiene un cuarto plazo, `dnsTimeout` (30 s por defecto), que no estaba
  fijado: el peor caso real era 70 s y no 40 s. Se fijó en 5 s y los cuatro plazos
  quedaron en la constante `TIEMPOS_SMTP` (peor caso 45 s frente a 120 s de reclamo),
  con un test que lo verifica y un aviso de arranque si el plazo de reclamo se baja.
- La emulación en memoria de los tests no detectó un error de tipos en
  `registrarError` que PostgreSQL real sí detectó. Hace falta un job de CI con
  PostgreSQL real para los repositorios.
- Con la base apagada, los tests de `seguridad.test.js` pasaron igualmente porque
  aceptan un 500 como resultado válido; además dejan el pool abierto y causan el
  aviso de Jest "worker failed to exit gracefully". Se corrige en la tarea de
  endurecimiento de OAuth.
- Reconfirmado el hallazgo del 2026-09-19: `docker compose --profile dev up -d`
  vuelve a ejecutar el seed y borra los datos. Junto con los cambios de esquema vía
  `-v`, es un bloqueante de producción: requiere migraciones versionadas y seed solo
  en desarrollo.

## 2026-10-21 — Endurecimiento de OAuth (segunda revisión independiente)
**Commit:** (este)  **Sección del documento:** 7.1 (diseño), 7.3 (pruebas), 7.4 (resultados)

### Problema
Una segunda revisión independiente, centrada solo en A-01 (commit `41db394`), dejó
cinco hallazgos (R2-1 a R2-5) que no figuraban en `docs/revision-codex-backend.md`.
El de fondo: la cuenta local se resolvía únicamente por correo, así que un correo
corporativo reasignado a otra persona heredaba la cuenta de quien lo tuvo antes. El
propio código y la matriz RBAC lo declaraban como "mejora futura". Antes de corregir
nada, cada hallazgo se confirmó o se refutó contra el código de `41db394`. El detalle
y la evidencia de cada uno están en el anexo de ese documento.

### Veredictos
| # | Hallazgo | Veredicto | Corrección |
|---|---|---|---|
| R2-1 | El correo verificado no garantiza la identidad corporativa actual | **Parcialmente confirmado:** `hd` ya se comprobaba, pero faltaba el vínculo con `sub` | `hd` presente y perteneciente a `dominios_correo`; vínculo con `sub`; desvinculación por superadmin |
| R2-2 | Evasión del limitador rotando un correo arbitrario | **Refutado el vector citado** (el `correo` del cuerpo ya se ignoraba); **confirmado el de fondo** (la clave salía de un token sin verificar) | Verificar → limitar → autorizar; clave `sub:<sub>` verificado o `ip:<ip>`; se elimina `tokenGoogle.util.js` |
| R2-3 | Fallos de red de Google presentados como credenciales inválidas | **Refutado:** ya respondía 503 | Ninguna en el código; prueba nueva con un error de red real de la librería |
| R2-4 | Descarga de certificados sin plazo y sin compartir | **Refutado el plazo** (4 s y un reintento sí se aplican en gaxios 6.7.1); **confirmada la concurrencia** | `ClienteGoogle` comparte la descarga en curso |
| R2-5 | La validación acepta espacios que luego rompen la audiencia | **Refutado:** el client ID se normaliza una sola vez y ese valor es la audiencia | Ninguna |

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Ancla de identidad | El `sub` de Google. El primer login fija `colaboradores.google_sub` (`UPDATE … WHERE google_sub IS NULL`, columna `UNIQUE` y NULLABLE); los siguientes exigen que coincida | El `sub` es inmutable y el correo no: un correo reasignado ya no hereda la cuenta |
| Exención de `hd` | Solo `gmail.com`, y solo si figura en `dominios_correo`. `docs/despliegue.md` restringe su uso a demostraciones: una instalación de cliente no debe incluirlo | Las cuentas propiedad de Google nunca traen `hd`; con el vínculo por `sub`, la exención deja de ser una puerta abierta |
| `hd` ausente o `sub` discrepante | **403**, auditado (`login_google_sub_discrepante`, `login_google_sub_en_otra_cuenta`) con una huella SHA-256 truncada del `sub`, nunca el `sub` en claro. Un token sin `sub` da 401 | La identidad está probada y lo que falta es acceso: se respeta la convención 401/403 de A-01 |
| Desvinculación | `POST /api/identidad/:cedula/desvincular-google`, permiso `identidad.desvincular` (solo superadmin), motivo de ≥ 10 caracteres; 404 si no existe, 409 si no tiene vínculo; `FOR UPDATE`, NULL y bitácora en una sola transacción | Cambiar quién entra al sistema es función de Sistemas; queda trazado y con motivo |
| Un solo camino de escritura | Ningún otro camino escribe `google_sub`; un test recorre `src/` y falla si aparece otro | La gestión de cuentas y la sincronización no deben poder fijar ni borrar el vínculo |
| `google_sub` nunca en respuestas | Toda fila completa de `colaboradores` sale por `cuentaPublica()`, que lo cambia por `vinculado_google` (boolean); el listado lo calcula en SQL | La pantalla solo necesita saber si hay vínculo; exponer el `sub` permitiría correlacionar cuentas |
| Primer vínculo atómico (H4) | Bloquear y releer la cuenta, vincular y auditar en una transacción; auditar solo si esta operación creó el vínculo; sesión después del COMMIT | Ya no puede quedar un vínculo sin el evento que lo explica |
| Logs sin datos personales (H5) | Se elimina `sanear()`; el log de un rechazo es `{evento, peticion, codigo}` con un código de una lista cerrada; `ultimo_error` del outbox guarda `smtp:<CÓDIGO>[:<status>]` | La librería mete en sus mensajes el payload decodificado (correo, nombre, `sub`), no solo el JWT |

### Alternativas descartadas
- **Runbook SQL para desvincular:** habría sido una escritura manual en la base de
  producción, con la auditoría también escrita a mano y sin comprobación de rol ni
  de motivo.
- **Lista de correos exactos exentos de `hd`:** una segunda configuración de acceso
  paralela a `dominios_correo`, que se desincroniza; el vínculo por `sub` ya cubre
  el riesgo que justificaba la lista.
- **401 para `hd` ausente:** rompe la convención 401/403 del login, porque el token
  sí prueba la identidad.

### Contrapartidas
- **Confianza en el primer uso:** quien entre primero con un correo queda vinculado,
  también en la ventana que sigue a una desvinculación.
- **Desvincular no cierra las sesiones abiertas:** un JWT anterior sigue valiendo
  hasta que caduca (H1 de la revisión posterior, pendiente).
- **Sin pantalla de desvinculación:** de momento es solo endpoint, con el
  procedimiento documentado en `docs/despliegue.md`. Pendiente de Fase 5.
- Cambia `db/schema.sql` (columna `google_sub`); en la base existente se aplicó un
  `ALTER` puntual. Sin migraciones versionadas, cada base ya creada necesita ese
  `ALTER` manual; bloqueante conocido para producción.

### Verificación
- `npm test`: 677/677 en 23 suites, sin el aviso de Jest «A worker process has
  failed to exit gracefully».
- `npm run test:rbac`, sobre la pila desechable: 326/326 comprobaciones. De ellas,
  270 son de la matriz de 57 rutas y 56 de reglas, incluidas 12 de H4 contra
  PostgreSQL real. Ninguna respuesta de la pila real expone `google_sub`.
- `npm run docs:rbac`: matriz regenerada.
- **Prueba de mutación de `cuentaPublica`:** con la función desactivada, fallan 6
  pruebas. La barrida de `respuestas.google_sub.test.js` detecta la fuga de verdad;
  no pasa en vacío.
- **H4 contra PostgreSQL real** (`tests/e2e/vinculo.pg.mjs`), sobre las tablas reales
  de la base desechable, con triggers, `UNIQUE` y bitácora append-only, como `app_rw`:
  - (A) con un CHECK temporal que rechaza `vincular_google`, el login falla con
    `23514`, sin sesión, con `google_sub` en NULL y 0 eventos; el reintento sin el
    CHECK deja exactamente 1 evento;
  - (B) tres logins simultáneos con el mismo `sub` dejan un solo evento;
  - (C) con dos `sub` distintos simultáneos, entra uno y el otro recibe 403.
- Criptografía real para H5 (`auth.certificados.test.js`): un token caducado y bien
  firmado da 401, y su log no contiene el correo, el `sub` ni el nombre. Como
  control, el mismo token vigente se acepta.

### Revisión independiente posterior (Codex, 2026-10-21)
Informe en `docs/revisiones/2026-10-21-outbox-oauth.md`, sobre esta copia de trabajo
y el commit `4768f68` (M-15). **7 hallazgos: 3 altos y 4 medios.** Se corrigieron
H4 y H5 aquí, antes del commit (detalle en el anexo del informe). El resto queda
pendiente, cada uno como tarea propia:
- **H1 (alto):** desvincular, desactivar o quitar el rol no invalida el JWT, y
  restaurar el acceso revive las sesiones anteriores. Requiere una generación de
  sesión por cédula.
- **H2 (alto):** una lectura en curso puede volver a cachear el estado antiguo
  después de invalidar la caché. La sincronización invalida antes del COMMIT.
- **H3 (alto):** el outbox envía a `fila.para` sin volver a comprobar el estado, el
  rol ni el contacto vigente del destinatario.
- **H6 (medio):** SMTP no exige TLS: permite autenticarse y transmitir en claro.
- **H7 (medio):** no hay un plazo total por envío; un SMTP que gotea puede detener
  la cola.

**Lección de proceso:** M-15 se commiteó sin revisión independiente, y H3 y H7 se
originan en ese commit (`4768f68`). H6 tenía antecedente en el transporte anterior y,
como dice el informe, no se atribuye solo al outbox. Desde ahora, cada cambio
sensible se revisa de forma independiente antes del commit, no después.

### Hallazgos no buscados
- **Causa real del aviso de Jest:** `seguridad.test.js` abría conexiones reales a
  PostgreSQL desde el login de desarrollo y nunca cerraba el pool. El aviso aparecía
  en el 100 % de las corridas completas y desaparecía al quitar esa suite. Importar
  `index.js` no lo provocaba, porque el consumidor del outbox solo arranca con
  `require.main`. Ahora la consulta se simula y cada aserción exige el código exacto
  (401 o 429), en vez de «distinto de 429», que con la base caída aceptaba un 500.
- **Afirmaciones falsas corregidas:**
  - `CLAUDE.md` decía que la clave del limitador era el correo del token sin
    verificar (era justo el defecto de R2-2) y que la de `/auth/me` era IP + correo
    del cuerpo (en realidad es IP + cuenta, vacía fuera del login de desarrollo).
    También citaba 475 tests.
  - El generador de la matriz (`scripts/generar-matriz-rbac.js`) presentaba el
    vínculo por `sub` como mejora no implementada. Como `docs/matriz-rbac.md` se
    genera, el error estaba en el script y no en el documento.
- **Incidente de codificación en PowerShell 5.1:** en la prueba de mutación,
  `Get-Content -Raw` leyó como ANSI un archivo UTF-8 sin BOM
  (`identidadGoogle.util.js`), y al reescribirlo destrozó las tildes y añadió un BOM.
  Se reescribió el archivo, se quitó el BOM para igualarlo al resto del proyecto y
  se comprobó que quedaban 0 caracteres corruptos. Para editar archivos en este
  entorno, hay que usar las herramientas de edición o Node, no los cmdlets de
  contenido de PowerShell 5.1.
- **Reactivar una cuenta revive los tokens vigentes:** la sesión va ligada a la
  cédula. Un JWT emitido antes de una desactivación vuelve a funcionar si la cuenta
  se reactiva antes de su `exp`. Está documentado en `docs/despliegue.md`
  (mantenerla desactivada durante `JWT_EXPIRES` o rotar `JWT_SECRET`), la revisión
  posterior lo confirmó ejecutándolo y su solución de fondo es la de H1.

## 2026-10-28 — Revocación de sesiones: generación por cuenta y caché coherente (H1/H2)
**Commit:** (este)  **Sección del documento:** 7.1 (diseño), 7.3 (pruebas), 7.4 (resultados)

### Problema
Dos hallazgos altos de la revisión independiente del 2026-10-21
(`docs/revisiones/2026-10-21-outbox-oauth.md`):
- **H1.** El JWT solo identificaba la cédula. `requireAuth` leía el estado vivo
  (`activo_app`, `rol`), pero no comparaba nada del token con la base. Con un mismo
  token, la revisión obtuvo `200 → 401 → 200 → 200 → 200 → 401 → 200 → 200` a lo largo
  de activa → desactivada → reactivada → desvinculada → otro sub → rol quitado → rol
  restaurado → correo cambiado. Reactivar, devolver el rol o vincular otra cuenta de
  Google resucitaba la sesión, y una promoción le concedía el permiso nuevo al
  portador del token viejo.
- **H2.** `sesion.service::estadoActual` hacía `cache.set` al volver del `await` sin
  comprobar si mientras tanto hubo una invalidación: una lectura que empezó antes de
  una baja la volvía a cachear como activa hasta el TTL. Además, la sincronización
  invalidaba **dentro** de su transacción, antes del COMMIT.

Se hizo primero el diagnóstico y el plan (archivo:línea de la emisión, del middleware,
de la caché y de los nueve caminos que escriben `activo_app`, `rol`, `correo` o
`google_sub`) y se implementó tras su aprobación.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Versión de sesión | `colaboradores.sesion_generacion INTEGER NOT NULL`, en el JWT como claim `gen`; `requireAuth` exige `Number.isInteger(gen)` y la igualdad estricta con la vigente | Revocar un token es cambiar algo que el token no puede cambiar. `INTEGER` y no `BIGINT`: `pg` devuelve `BIGINT` como cadena y la comparación con el número del JWT fallaría siempre |
| Valor inicial | **Secuencia global** `seq_sesion_generacion` (`AS integer`), no `DEFAULT 0` | Con `DEFAULT 0`, borrar y recrear la misma cédula devolvía la generación a 0 y revivía el token (fila «borrar y recrear» del informe). Con la secuencia, una generación nunca se reutiliza |
| Quién incrementa | **Trigger** `trg_colaboradores_revocar_sesiones` (`BEFORE INSERT OR UPDATE`), no código en cada servicio | Atómico por construcción (misma sentencia que el cambio). Cubre los nueve caminos, los futuros y un `UPDATE` en psql. El `ELSE` fuerza conservar el valor anterior: «nunca disminuye» lo garantiza el motor. Mismo principio que la bitácora append-only |
| Qué revoca | Baja (`activo_app` TRUE→FALSE), cualquier cambio de rol (también ascender o quitarlo), cambio de correo, `google_sub` que cambia cuando ya tenía valor | Reactivar no incrementa (la baja ya lo hizo). El primer vínculo NULL→sub no revoca: no hay sesión ajena que cortar |
| Tokens sin `gen` | 401 | Denegado por defecto. Las fixtures de las pruebas no traían la generación en ningún lado, y `undefined === undefined` las dejaba pasar: de ahí el `Number.isInteger` |
| Carrera de H2 | Versión por cédula en memoria (más una época para `invalidarTodo`). Si cambió durante la lectura: no se cachea y se relee **una** vez | La relectura empezó después de un `invalidar()`, que va tras el COMMIT: ya ve ese cambio. Si vuelve a cambiar, se usa sin cachear. Las entradas de versión no se borran (borrarlas reiniciaría a 0); hay como mucho una por cuenta |
| Generación en caché | Un token de generación más **vieja** se rechaza sin ir a la base; uno **más nueva** que la cacheada fuerza una relectura | Tras un cambio en psql (incrementa sin invalidar), quien vuelve a entrar trae una generación salida de la base: la atrasada es la caché. Seguro porque la secuencia solo crece |
| Invalidación tras el COMMIT | La sincronización junta las cédulas en un `Set` y las invalida en un `finally` cuando `db.tx` termina | Invalidar de más tras un fallo solo cuesta una consulta; invalidar dentro dejaba la ventana de H2. Los otros tres productores ya invalidaban después |
| Endpoint «cerrar todas mis sesiones» | Fuera | Exigía un permiso nuevo (cambio de RBAC). Con H1, desactivar y reactivar revoca al instante y sin esperar `JWT_EXPIRES` |
| Qué ve el usuario | 401 con un único mensaje, «Tu sesión ya no es válida. Vuelve a iniciar sesión.», sin `detalle`, igual para una sesión revocada, caducada o con firma inválida; el frontend vuelve al login con ese mismo aviso (tras S3 de la revisión; ver abajo) | Las descargas de PDF/Excel tenían su propio `fetch` y una sesión revocada solo mostraba «No se pudo generar el PDF»; ahora comparten la regla de `api.js` (`descargarAutenticado`) |
| Nombres en el DDL (S1) | La función usa `pg_catalog.nextval('public.seq_sesion_generacion'::regclass)` y fija `SET search_path = pg_catalog, public, pg_temp`; todo el DDL de la tarea va calificado con esquema; `TEMPORARY` revocado a `PUBLIC`, `app_rw` y `analytics_ro` | Un nombre sin esquema se resolvía por el `search_path` de quien ejecuta, y `app_rw` interponía su propia secuencia en `pg_temp`. Tres barreras independientes; la primera basta por sí sola |
| Exposición | `sesion_generacion` no sale en `usuario` ni en ninguna fila de respuesta (`cuentaPublica` la quita) | No es secreta, pero ninguna pantalla la necesita |
| Migraciones | Se abre `db/migraciones/` con `AAAA-MM-DD-descripcion.sql` idempotentes y un README; `schema.sql` sigue siendo el estado completo | Es la primera vez que una base existente necesita algo más que un `ALTER` suelto. Sin runner automático, por decisión |

### Alternativas descartadas
- **Incremento en el código de cada servicio:** cuatro caminos a mantener y ninguno
  que cubra psql; se puede olvidar en el quinto.
- **`sesiones_validas_desde TIMESTAMPTZ` comparado con el `iat`:** también resistía a
  recrear la fila, pero depende de dos relojes (base y backend) y de la granularidad
  de segundos del `iat`. Un contador es exacto.
- **Bucle de relecturas en H2:** innecesario por el argumento de arriba; una basta.
- **Revocar al quitar un dominio:** no se pidió y cambia la semántica documentada
  (los dominios deciden quién *entra*).

### Contrapartidas
- **Al desplegar, todas las sesiones abiertas caen una vez** (tokens sin `gen`) y
  ven el aviso neutral de sesión no válida.
- **Sin `TEMPORARY` para los roles de la aplicación:** cualquier herramienta futura
  conectada como `app_rw` o `analytics_ro` que necesite tablas temporales fallará.
  Hoy ninguna las usa (comprobado en el código y ejecutando la analítica en la e2e).
- **Ascender a alguien le cierra la sesión.** Es lo que pide H1, pero la persona
  ascendida tiene que volver a entrar.
- **Una sincronización que cambie correos en masa** desconecta a todas esas personas.
- **Cambios en psql:** hasta `SESION_CACHE_SEGUNDOS` (15 s) de margen antes de que el
  backend lo note; pasado ese margen, no revive.
- **Una sola réplica:** la caché y las versiones viven en la memoria del proceso.
- **La regla vive en SQL:** las pruebas con base simulada no la ven. Por eso la
  prueba decisiva va contra PostgreSQL real, y un test comprueba que el trigger de
  `schema.sql` y el de su migración son idénticos.
- **Cambia `db/schema.sql`** (secuencia, columna, función, trigger y `REVOKE
  TEMPORARY`). La base de desarrollo se migró sin `-v`; una base nueva lo toma de
  `schema.sql`.

### Verificación
Cifras finales, tras las correcciones de la revisión: `npm test` **712/712 en 24
suites** y `npm run test:rbac` **380/380** (270 de matriz y 110 de reglas). El
detalle de lo añadido por la revisión está en su sección, abajo. Primera entrega,
antes de la revisión:
- `npm test`: **706/706 en 24 suites** (antes, 677 en 23). Hay 29 pruebas nuevas:
  - `sesion.test.js` (34; antes 15): la secuencia del informe con un mismo JWT
    (`200, 401 ×7`), cada acción por separado, promoción, primer vínculo que no
    revoca, motivo en el 401, tokens sin `gen` o con `gen` como cadena, la
    generación en caché en los dos sentidos y la carrera de H2 con promesas
    controladas (relectura, doble invalidación, `invalidarTodo`, otra cédula).
  - `revocacion.test.js` (10, nuevo): invalidación después del COMMIT en los cuatro
    productores (en la sincronización también tras un ROLLBACK), `gen` desde la fila
    releída bajo bloqueo en el login con Google, `cuentaPublica`, ningún código de
    `src/` escribe `sesion_generacion`, y trigger idéntico en esquema y migración.
- **Pruebas de mutación:** con el `sesion.service.js` anterior fallan 5 de 34 (H2 y
  token más nuevo que la caché); con el `sincronizacion.service.js` anterior fallan
  los 2 tests de orden de la sincronización. No pasan en vacío.
- `npm run test:rbac`, sobre la pila desechable: **367/367** (270 de matriz sobre 57
  rutas y 97 de reglas; antes, 326). Las 41 nuevas, en `tests/e2e/revocacion.pg.mjs`:
  - **Secuencia del informe por HTTP** contra el backend real, con un mismo JWT:
    `activa:200 desactivada:401 reactivada:401 desvinculada:401 otro sub:401 rol
    quitado:401 rol restaurado:401 rol cambiado:401 correo cambiado:401`. En cada
    estado válido, un login nuevo sí entra. El rol NULL y los `sub` se fijaron por
    SQL de superusuario, así que el trigger quedó probado también fuera del backend.
    Además, tras los cambios en SQL, el login nuevo entró aunque la caché del
    backend estuviera atrasada. Un cambio de cargo no revocó.
  - **Atomicidad:** dentro de la transacción (`app_rw`), baja e incremento juntos;
    otra conexión no ve ninguno antes del COMMIT; tras un ROLLBACK, ninguno. El
    servicio real de desvinculación, con un CHECK temporal que hace fallar su
    bitácora, da `23514` sin desvincular ni incrementar; el reintento hace las dos
    cosas. `app_rw` no puede bajar ni fijar la generación. Un INSERT ignora el valor
    que se le dé, y borrar y recrear la misma cédula da una generación nueva
    (607 → 608).
  - Las cuatro sesiones de `T` siguen vivas antes de los diferidos.
- `npm run build` (frontend): correcto.
- `npm run docs:rbac`: regenerada. Solo cambia el texto de las notas; ningún permiso.
- **Base de desarrollo**, migrada con `db/migraciones/2026-10-27-sesion-generacion.sql`
  dos veces: la primera numera 295 filas con 295 generaciones distintas; la segunda
  no cambia nada. Backend y frontend reconstruidos sin `--profile dev`. Prueba de
  humo: el login emite `gen`, el token entra (200) y un token sin `gen` recibe 401.

### Hallazgos no buscados
- **Riesgo de los diferidos de `test:rbac`:** desde H1, la sincronización revoca
  sesiones. Se revisó el orden y no hace falta reordenar: la sincronización es la
  última petición con un token de `T`. Se añadió una comprobación de que esas
  sesiones siguen vivas justo antes. Hoy la sincronización aborta con el 500
  conocido (correo duplicado), así que en la e2e no llega a revocar nada.
- **Afirmaciones falsas corregidas:**
  - El comentario de `sesion.service.js` decía que todos los productores invalidaban
    «dentro de su propia transacción»: tres lo hacían después y la sincronización
    dentro, que era justo lo incorrecto.
  - El de `middleware/auth.js` decía que el filtrado del evaluador va por correo; va
    por cédula.
  - `docs/despliegue.md` y el generador de la matriz decían que desvincular no
    revoca, y recomendaban esperar `JWT_EXPIRES` antes de reactivar.
- **El login de desarrollo leía la cuenta sin bloqueo** y podía firmar un token justo
  después de una baja. Ya no importa: el token nace con la generación leída y es
  rechazado en su primera petición.
- **Fallo intermitente reproducido en `auth.google.test.js`:** anterior a esta
  tarea, causado por el patrón `abc` frente al UUID aleatorio. El fallo observado
  en `auth.rutas.test.js` no se reprodujo en 45 corridas; un timeout en frío sigue
  siendo una hipótesis, no una causa confirmada.
- **PowerShell 5.1 y migraciones:** redirigir un `.sql` con `Get-Content |` a `psql`
  lo recodifica y estropea las tildes. El README de migraciones usa
  `docker compose cp` + `psql -f`.

### Revisión independiente (Codex, 2026-10-28)
Informe en `docs/revisiones/2026-10-28-sesiones.md`, sobre esta copia de trabajo.
**3 hallazgos: 1 alto y 2 bajos.** Los tres se corrigieron antes del commit; el
detalle está en el anexo del informe.

| ID | Hallazgo | Veredicto | Corrección |
|---|---|---|---|
| S1 (alto) | `app_rw` creaba `pg_temp.seq_sesion_generacion`, le hacía `setval` a una generación vieja y el trigger la usaba: un JWT revocado revivía (`200 → 401 → 200`) | **Confirmado**, ejecutándolo: con la función anterior la e2e nueva obtiene exactamente `200,401,200` | Secuencia calificada y como `regclass` en las dos ramas y en el DEFAULT; `search_path` fijo con `pg_temp` explícito y al final; DDL calificado; `REVOKE TEMPORARY` en `schema.sql` y en la migración nueva `2026-10-28-revocar-temporary.sql` |
| S2 (bajo) | Un `null` cacheado rechazaba hasta el TTL una sesión nueva de una cuenta creada o recreada después | **Confirmado** | Con un JWT que trae generación entera y un `null` en caché, se relee. Se invalida también tras las altas (sincronización y alta manual) |
| S3 (bajo) | El aviso distinguía revocación de caducidad y revelaba que hubo un cambio sobre la cuenta | **Confirmado** | Un único mensaje en el backend y el frontend; sin `detalle.motivo` |

**Verificación de las correcciones.**
- **S1 contra PostgreSQL real** (`revocacion.pg.mjs`, 12 comprobaciones nuevas):
  - Catálogo: la función tiene `search_path=pg_catalog, public, pg_temp`, y la
    secuencia calificada en las dos ramas; el DEFAULT depende de la secuencia
    pública (`pg_depend`); ni `app_rw` ni `analytics_ro` tienen `TEMPORARY`.
  - **Barrera 1:** `CREATE TEMP SEQUENCE` como `app_rw` falla con `42501`.
  - **Barrera 2**, probada por separado: se concede `TEMPORARY` a `app_rw` solo
    durante la prueba y se reproduce la secuencia SQL exacta del informe en una
    conexión `app_rw`. La generación no retrocede (610 → 611 → 612), un INSERT
    tampoco usa la secuencia temporal (que queda sin consumir), y el JWT original,
    comprobado con `requireAuth` y `sesion.service` reales, da `200,401,401`.
- **Mutación de S1:** con la función anterior en `schema.sql` (nombre sin esquema y
  sin `search_path`), `test:rbac` da 375/380 y la prueba obtiene `200,401,200`. Esa
  corrida destapó que el chequeo del INSERT pasaba con el mutante (611 > 610): se
  endureció a «mayor que todas las generaciones vistas» y se volvió a ejecutar.
- **S2:** `null cacheado → fila creada → JWT nuevo → acceso`, el token viejo de la
  cuenta recreada sigue rechazado, y un token sin `gen` no fuerza la relectura.
  Con la condición anterior, la primera falla. Invalidación tras las altas, en
  `revocacion.test.js`.
- **S3:** revocada, caducada y con firma ajena dan el mismo mensaje y `detalle`
  nulo (unitaria y e2e por HTTP).
- **Migraciones en la base de desarrollo**, cada una dos veces: la de 2026-10-27
  (versión corregida) deja `search_path` fijado y la secuencia calificada sin
  renumerar (295 filas, máximo 295, igual antes y después). La de 2026-10-28 deja
  a `app_rw` y `analytics_ro` sin `TEMPORARY`. Con eso, la base de desarrollo, que
  había aplicado la versión vulnerable, queda corregida.
- **Sin `TEMPORARY` todo sigue funcionando:** en la e2e, entrenar y clasificar
  (analítica como `analytics_ro`) pasan sin 5xx. En desarrollo, bitácora,
  colaboradores y tendencias responden 200.

**Qué quedó pendiente.** Las decisiones que el informe deja abiertas y que no forman
parte de esta corrección:
- retirar un dominio no revoca sesiones;
- una suspensión en Google no se consulta;
- cambios hechos en psql tienen la ventana del TTL;
- una sola réplica;
- una petición ya en curso puede autorizarse con la lectura de antes de una
  segunda invalidación (no se garantiza linealizabilidad).

H3, H6 y H7 de la revisión del 2026-10-21 siguen pendientes.

**Hallazgo no buscado:** en Git Bash, `docker compose exec ... -f /tmp/m.sql`
falla porque MSYS convierte `/tmp/...` en una ruta de Windows. Hace falta
`MSYS_NO_PATHCONV=1`. En PowerShell, como indica el README de migraciones, no
pasa.

## 2026-10-28 — Dos tests intermitentes: patrón hexadecimal y timeout en frío
**Commit:** (este)  **Sección del documento:** 7.3 (pruebas)

### Problema
Dos fallos esporádicos en la suite, ninguno del código de producción. Se
diagnosticaron antes de tocar nada: `auth.rutas.test.js` 30 veces aislado y la
suite completa 10 veces en paralelo, más 5 con la caché de Jest vaciada.
- **`auth.google.test.js` (reproducido, 1 de 10 corridas):** los 10 casos de H5
  usaban un id de petición aleatorio (UUID), que va al log. El patrón prohibido
  incluía `abc`, tomado de los mensajes de ejemplo (`"kid":"abc"`), y `abc` es
  hexadecimal. Falló con `peticion: "abcc882b-…"`. Medido con 2 millones de
  `crypto.randomUUID()`: 0,58 % por caso, ~5,7 % por corrida. Venía de `a084d43`.
- **`auth.rutas.test.js` (no reproducido en 45 corridas):** falló una vez y la suite
  tardó 14,1 s, frente a ~2,2 s habituales. El primer test carga toda la app en
  frío (`isolateModules` + `require('../src/index')`): 1.380 ms bajo carga paralela
  normal, contra el timeout de 5 s de Jest. Hipótesis: con la máquina cargada lo
  superó. No hay estado compartido de limitador (cada test monta limitadores
  nuevos) ni pasa por la caché de sesión.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Id de petición en los casos de H5 | Fijo (`pet-h5`), llamando a `verificarIdentidadGoogle` | Elimina el dato aleatorio del log; los 10 casos fallan en la verificación, que es lo que se prueba |
| Qué se vigila en el log | El log completo con `toEqual({evento, peticion, codigo})`, más los campos reales del payload (`ana.perez@tipti.market`, `998877665544`, `Ana Pérez`) y el token | Más fuerte que antes: un log exacto no admite ningún otro dato. Se quita `abc` del patrón |
| Primer test de `auth.rutas` | Timeout explícito de 30 s (`CARGA_EN_FRIO_MS`) solo en ese test | Paga la carga en frío; los demás tardan ~150 ms y conservan los 5 s por defecto, que siguen detectando un cuelgue real |

### Alternativas descartadas
- **Subir el timeout global de Jest:** escondería cuelgues reales en toda la suite.
- **Precargar la app en un `beforeAll`:** `isolateModules` exige un módulo nuevo por
  entorno; precargar uno no quitaría el coste del primero.

### Contrapartidas
- El fallo de `auth.rutas` no se reprodujo: el timeout ataca la causa más plausible,
  no una causa confirmada. Si reaparece con este margen, la hipótesis es falsa.

### Verificación
- La suite completa en paralelo (16 workers), 10 veces seguidas: **10/10 en verde**,
  712/712 en cada una. Antes del cambio: 9/10.
- Los dos archivos aislados: 82/82.

## 2026-10-28 — Endurecimiento de la outbox: destinatario vigente, TLS y plazo total (H3, H6, H7)
**Commit:** (este)  **Sección del documento:** 7.1 (diseño), 7.3 (pruebas), 7.4 (resultados)

### Problema
Los tres hallazgos pendientes de la revisión del 2026-10-21
(`docs/revisiones/2026-10-21-outbox-oauth.md`), con los que se cierra:
- **H3 (alto).** La fila de la outbox solo guardaba `para`. El consumidor enviaba a
  ese correo sin volver a mirar la cuenta: con el SMTP caído, un aviso con nombre y
  **puntaje** podía salir después hacia un administrador desactivado, degradado o
  hacia su buzón anterior.
- **H6 (medio).** El transporte no fijaba ninguna política de TLS. nodemailer solo
  usa STARTTLS si el servidor lo anuncia, así que un servidor (o un intermediario)
  que no lo anunciara recibía AUTH y el mensaje en claro.
- **H7 (medio).** Los plazos de nodemailer son por fase y `socketTimeout` es de
  inactividad: un SMTP que gotea bytes mantenía el envío vivo sin límite, y el
  consumidor, secuencial, quedaba ocupado.
- **Extra.** El manejador global registraba el error completo de un 500, con el
  detalle de PostgreSQL, que cita valores de la fila.

Se hizo primero el diagnóstico y el plan (archivo:línea, productores y qué permite
nodemailer 9.0.3) y se implementó tras su aprobación, con cuatro decisiones del
usuario: comprobar también si el aviso sigue aplicando; bitácora del correo sin
correo ni asunto; `APP_URL_PUBLICA`; cancelar en la migración las pendientes de
evaluación lista. Se pidió además `statement_timeout` en el consumidor y un test de
que un host que no responde al conectar también se corta.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Identidad del destinatario | `cedula_destinatario` (FK, `ON DELETE RESTRICT`) y `contexto` (`evaluacion_id` o `periodo_id`). CHECK: lo que puede enviarse los tiene | Es la regla del proyecto: el evaluador se identifica por cédula y el correo es contacto. El CHECK hace imposible una fila que el consumidor no sepa revalidar |
| Revalidación | Entre el reclamo y el envío: cuenta actual + `puede({ rol }, PERMISO_POR_TIPO[tipo])` + ¿sigue aplicando? Si no, `cancelado` con motivo | `PERMISO_POR_TIPO` es el mismo mapa con el que los productores eligen destinatarios (`rolesCon`): un único sitio decide quién recibe cada aviso |
| ¿Sigue aplicando? | Lista: la evaluación sigue `lista`. Lanzamiento: aún tiene asignaciones y el período sigue activo. Recordatorio: aún tiene pendientes y el período sigue activo | Evita recordar lo ya hecho o avisar de algo que se reabrió (decisión 4 del usuario) |
| Correo vigente | Se envía al de la cuenta HOY; `para` guarda la dirección usada | Un cambio de correo ya no manda el aviso al buzón anterior |
| Plantillas | Sin puntajes ni correo del autor; nombre y enlace a `APP_URL_PUBLICA` | Un correo se reenvía y se archiva; el detalle se ve con sesión y permisos |
| Bitácora del correo | Cédula, tipo, clave, intentos (y motivo o error) | Auditar no exige repartir buzones ni el nombre del evaluado (decisión 6) |
| TLS | En producción, el CÓDIGO impone TLS implícito (`SMTP_SECURE=true`, 465) o `requireTLS` (587), con certificado verificado y TLS ≥ 1.2. El arranque falla con configuración incoherente | Aunque se saltara la validación, el transporte de producción no habla en claro |
| Plazo total | Un transporte por envío con `getSocket` propio: abrimos el socket (DNS incluido) y al vencer lo **destruimos** | nodemailer 9.0.3 no acepta `AbortSignal` ni expone la conexión; `getSocket` es su gancho público. Cerrar el socket cierra también el TLS de encima |
| Relación de plazos | Reclamo ≥ 2 × plazo total y `statement_timeout` < reclamo, exigido al arrancar en **todos** los entornos | Es una invariante, no un secreto. Antes era un aviso en consola |
| `statement_timeout` | `set_config(…, true)` al inicio de cada transacción del consumidor (10 s); el reclamo, también en transacción. **Reemplazado** tras la revisión (O1): pool propio con plazo absoluto por operación, ver «Revisión independiente» abajo | Local a la transacción: no altera las conexiones del pool que usan las peticiones |
| Lote | Deja de reclamar filas nuevas pasado 4 × el plazo total; un error de base en una fila no tumba el lote | El bucle vuelve a estar libre en un tiempo conocido |
| Errores 500 | Id de petición generado por el servidor (`X-Request-Id`); log con código cerrado, id, método y patrón de ruta; stack solo fuera de producción | Mismo criterio que H5: un código cerrado no puede filtrar nada |

### Alternativas descartadas
- **`Promise.race` contra `sendMail`:** abandona la espera y deja el envío vivo; es
  justo lo que el informe descartaba. La mutación lo confirma: sin destruir el
  socket, los 6 tests de H7 fallan y la suite ni termina.
- **Usar `SMTPConnection` directamente:** daba control del socket, pero obligaba a
  reimplementar la composición del mensaje y el flujo de autenticación.
- **Bloquear la fila de `colaboradores` durante el envío:** cerraría la carrera
  entre revalidar y enviar, a costa de mantener una transacción abierta durante una
  conversación SMTP. Se documenta como límite: la autorización corresponde al
  instante de la revalidación.
- **Reescribir el cuerpo de las pendientes antiguas en la migración:** exigía
  reconstruir la etiqueta del período en SQL. Cancelarlas con su evento es explícito
  y no deja salir el puntaje.

### Contrapartidas
- **Un aviso puede no salir nunca** si la situación cambia antes del envío. Es lo
  buscado, y queda trazado.
- **La autorización corresponde al instante de la revalidación.** Un cambio de la
  cuenta confirmado después (durante la consulta de vigencia, su COMMIT o la
  conversación SMTP, hasta el plazo total del envío) no detiene ese envío. La
  revisión independiente lo reprodujo; ver su sección abajo.
- **La migración exige detener el backend** mientras corre.
- **Configurar producción exige más variables** (`SMTP_SECURE`, `SMTP_FROM`,
  `APP_URL_PUBLICA`). Cada una tiene su mensaje de arranque.
- Los mensajes de la ruta en el log de un 500 son el patrón relativo a `/api`:
  Express ya ha restaurado `baseUrl` cuando llega al manejador.
- **Se versiona un certificado y su clave privada de prueba**
  (`tests/fixtures/smtp-tls`). Son autofirmados y solo para el servidor local de los
  tests; ningún código de `src/` los usa.
- **Cambia `db/schema.sql`** (outbox: columnas y tres CHECK con nombre). La base de
  desarrollo se migró sin `-v`.

### Verificación
- `npm test`: **776/776 en 25 suites** (antes, 712 en 24), sin avisos de procesos
  que no terminan. Nuevas o reescritas:
  - `outbox.test.js`: productores con cédula, contexto y plantilla sin puntaje;
    `motivoCancelacion` contra cada rol de `config/permisos.js`; correo vigente;
    cinco motivos de cancelación sin envío; bitácora sin correo ni asunto;
    `statement_timeout` en todas las transacciones; lote cortado; error de base que
    no tumba el lote.
  - `correo.transporte.test.js`, con SMTP y TLS locales reales:
    - H6: sin STARTTLS, en producción el servidor no recibe AUTH ni MAIL (control:
      en desarrollo sí); certificado autofirmado rechazado (control: con su CA,
      entrega).
    - H7, con plazo de 1,2 s: goteo en claro y sobre TLS, DNS que no responde,
      servidor que no saluda e IP no enrutable. Todos cortan en ~1,2–1,3 s y el
      servidor ve el cierre.
    - Consumidor real: la fila que gotea vuelve a pendiente y la siguiente sale.
  - `config.validar.test.js`: combinaciones de TLS y plazos.
  - `errores.test.js`: log del 500 sin mensaje ni stack en producción; stack en
    desarrollo; id generado por el servidor.
- **Mutación de H7:** sin `socket.destroy`, fallan 6 tests: los 5 de corte
  (3,2–3,5 s, sin cierre en el servidor) y el del consumidor (8 s).
- `npm run test:rbac`: **400/400** (270 de matriz y 130 de reglas; antes, 380).
  `tests/e2e/outbox.pg.mjs` contra PostgreSQL real:
  - cuatro CHECK que dan 23514;
  - seis avisos cuyas cuentas cambian después de encolar, con el resultado esperado
    en cada uno (correo vigente, `sin_permiso`, `cuenta_inactiva`,
    `sin_pendientes`, `ya_no_lista`, lista que sale);
  - cuatro eventos `correo_cancelado` y ninguno con correo o asunto;
  - `statement_timeout`: 57014 a los 303 ms con la fila bloqueada, y la conexión del
    pool sigue en 0;
  - las 3 migraciones sobre una base nueva no cambian nada.
- `npm run build` (frontend): correcto.
- **Desarrollo:** migración aplicada dos veces con el backend detenido (150 filas
  con cédula y contexto en la primera, 0 cambios en la segunda). Prueba de humo
  real: un recordatorio a 16 evaluadores sale por **Mailpit** con el transporte de
  socket propio. El cuerpo lleva el enlace, sin datos de la evaluación.

### Hallazgos no buscados
- **El socket plano tras STARTTLS o TLS implícito:** nodemailer retira sus
  manejadores al hacer el handshake. Destruirlo con un error sin nadie escuchando
  habría sido una excepción no capturada que tumbaría el proceso. Se añadió un
  manejador permanente. Lo cubre el test de goteo sobre TLS.
- **Con un socket propio, nodemailer no aplica su `connectionTimeout`:** se aplica
  en el `getSocket`, con el mismo valor.
- **El primer intento de la mutación de H7 dejó el árbol con el archivo mutado**
  mientras Jest seguía colgado (sin `--forceExit`). Se detuvo, se restauró desde la
  copia y se comprobó. La segunda corrida usó `trap` para restaurar pasara lo que
  pasara. Que la suite no terminara ya era evidencia: sin el cierre, el envío quedaba
  vivo.
- **La IP no enrutable** (`10.255.255.1`) en esta máquina no devuelve error: el SYN
  queda sin respuesta y lo corta el plazo (1,21 s). En otra red podría fallar al
  instante; el test acepta ambos y solo exige terminar dentro del plazo.
- **El consumidor de la pila e2e compite con el de la prueba:** las filas se encolan
  y se aplazan en la misma transacción hasta aplicar los cambios de cuenta, para que
  el resultado no dependa de quién llega antes.

### Revisión independiente (Codex, 2026-10-28)
Informe en `docs/revisiones/2026-10-28-outbox.md`. **3 hallazgos de severidad
media**, todos reproducidos. Además reprodujo la carrera residual de H3, que ya
estaba documentada. Los tres se corrigieron antes del commit; el detalle está en el
anexo del informe.

| ID | Hallazgo | Veredicto | Corrección |
|---|---|---|---|
| O1 | `statement_timeout` no acotaba la espera de conexión, el establecimiento de la sesión ni una respuesta que no llega (tampoco la de COMMIT/ROLLBACK): el consumidor podía quedar ocupado | **Confirmado** | Pool propio `config/dbOutbox.js` con plazo absoluto por operación: `connectionTimeoutMillis`, `query_timeout`, `statement_timeout` y un reloj que destruye el socket. Las conexiones que no terminan en COMMIT no vuelven al pool. `recuperarAgotados` en una sentencia. El arranque exige `envío + 2 × SQL + 2 s < reclamo` |
| O2 | La migración cancelaba también los avisos de lista nuevos | **Confirmado** | Solo procesa filas legadas (`cedula_destinatario IS NULL` al ejecutarse) |
| O3 | El relleno por correo podía atribuir el aviso de A a B tras reasignar el buzón | **Confirmado** | La cédula sale de la clave de idempotencia, validando estructura y existencia; si no se puede reconstruir, `sin_destinatario` con su evento |
| Carrera | Un cambio de cuenta después de la revalidación no detiene ese envío | **Límite asumido** | Sin cambio de código. Documentación: «la autorización corresponde al instante de la revalidación» (se quitó «milisegundos») |

**Hallazgo durante la corrección de O1: un `error` sin manejador tumbaba el
proceso.**
- **Cómo apareció:** la e2e contra PostgreSQL real se cayó. El servidor canceló la
  sentencia (57014), se envió el ROLLBACK y el reloj destruyó el socket con el
  ROLLBACK en vuelo.
- **Por qué:** mientras una conexión está prestada, `pg-pool` le quita su manejador
  de `error`, y `pg` emite `error` al cerrarse el socket antes de que el `finally`
  la libere.
- **Medido en un proceso Node aparte:** cayó en 2 de 10 ejecuciones. Dentro de Jest
  la excepción no hacía fallar ninguna prueba: las unitarias pasaban igual sin el
  arreglo.
- **Corrección:** un manejador propio por préstamo, que solo se retira si la
  conexión vuelve sana al pool.
- **Regresión:** el escenario 30 veces en paralelo en un proceso hijo. Sin el
  manejador falló 3 de 3 corridas; con él pasa.
- **Lección:** una prueba que depende de que un evento tumbe el proceso no se
  puede hacer dentro de Jest. Se hace en un proceso real.

**Verificación de las correcciones.**
- `npm test`: **790/790 en 26 suites**. Nuevo, `outbox.db.test.js`:
  - servidor TCP mudo y un falso PostgreSQL que calla tras el saludo, colgado en
    BEGIN, sentencia, COMMIT y ROLLBACK: todo termina en ~320 ms (plazo de 300) con
    la conexión destruida y fuera del pool;
  - el bucle real sigue intentándolo en cada tick;
  - la regresión del proceso que caía.
- **Mutación de O1:** sin la destrucción por el reloj y devolviendo la conexión al
  pool, fallan las pruebas de conexión establecida.
- `npm run test:rbac`: **420/420** (270 de matriz y 150 de reglas). Nuevo:
  - pool saturado (falla a los 305 ms; el bucle real hizo 3 ticks fallidos y 8
    correctos al liberar);
  - fila bloqueada (310 ms);
  - `statement_timeout` solo en el pool de la cola;
  - las 18 comprobaciones de O2/O3 sobre filas legadas: atribución por clave, A y no
    B, correo cambiado, destinatario inactivo, claves inválidas, histórica intacta,
    aviso nuevo intacto, reaplicación sin cambios y despacho posterior.
- `npm run build` (frontend): correcto.
- **Desarrollo:**
  - la base ya había aplicado la versión anterior de la migración: sus 166 filas
    tienen la misma cédula que su clave, ninguna mal atribuida;
  - la versión corregida, aplicada dos veces con el backend detenido, no cambió la
    huella de la tabla;
  - prueba de humo: 16 recordatorios enviados por Mailpit con el pool propio.

**Quedan, por decisión:** la política de concurrencia descrita; la garantía «al
menos una vez»; y que los mensajes personalizados de período son texto libre que
escribe el administrador.

## 2026-10-29 — Bug: «al agregar una competencia a un formato, no se guarda»
**Commit:** (este)  **Sección del documento:** 7.3 (pruebas), 7.4 (resultados)

### Problema
Reporte: al agregar una competencia desde la pantalla de formatos y guardar, no se
guardaba. Se diagnosticó primero, sin corregir, y la corrección se aplicó tras su
aprobación.

**El guardado válido sí funcionaba**, por la interfaz y por la API (PUT 200,
6 → 7 competencias, persistente tras recargar). Lo que el usuario vivía como «no se
guarda» eran rechazos y fusiones silenciosas, que nunca veía:
- **El aviso estaba fuera de la vista.** El editor escribía el resultado en el aviso
  general de la página, que se pinta arriba del todo (y = 152), mientras el usuario
  estaba junto al editor (y ≈ 5 700). No veía ni el éxito ni el error.
- **Una fila en blanco rechazaba todo.** «Agregar competencia» crea una fila vacía.
  Si quedaba alguna, el backend respondía 400 y **no se guardaba nada**, tampoco la
  competencia válida. El editor seguía mostrando la lista como si estuviera guardada
  y, al recargar, desaparecía.
- **Un nombre repetido se guardaba pero no se veía.** La tabla solo impedía repetir
  el orden; el GET agrupaba por nombre y fundía las dos competencias en una. Al
  activar un período, el `ON CONFLICT DO NOTHING` de `detalle_competencias`
  descartaba en silencio los ítems de la segunda.
- **Otros casos:** un nombre de más de 80 caracteres daba un 500; ítems vacíos y
  nombres de solo espacios se guardaban; quitar la última competencia, o todos los
  ítems de una, daba un 400 igual de invisible.
- **Hallazgo durante la corrección:** reactivar un período ya activo copiaba el
  catálogo **vigente** a las evaluaciones en curso, contra la regla de snapshot.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Identidad de una competencia | Nombre único por formato: índice `(formato_id, lower(btrim(competencia)))` y CHECK de no vacío en nombres e ítems | Así la lee el editor y así la copia la activación; el estado inválido pasa a ser imposible |
| Migración | `2026-10-29-catalogo-competencias.sql`, idempotente. Si hay duplicados o vacíos, **falla con la lista** y no cambia nada | Decidir qué competencia sobra es del administrador, no de un script |
| Regla de validación | `utils/catalogoCompetencias.util.js`, pura: recorta, y para vacío, duplicado y nombre de más de 80 caracteres responde 400 con `{indice, campo, item?, motivo, duplicado_de?}` | Una sola regla; el detalle permite señalar el campo exacto |
| Nunca un 500 | Si la base rechaza igualmente (23505/23514/22001, p. ej. en una carrera), se traduce a 400 `rechazo_base` | Pedido explícito |
| Catálogo vacío | Sigue sin permitirse (400 `vacio_lista`) | Decisión del usuario |
| Todo o nada | El reemplazo sigue en una transacción | Un catálogo a medias sería peor que ninguno |
| Activación | El detalle se genera solo para las evaluaciones creadas en esa activación (`RETURNING id`), **sin** `ON CONFLICT` | Con el índice no hay conflicto posible en una evaluación nueva; si apareciera uno, la activación falla en vez de perder ítems. De paso, reactivar ya no altera evaluaciones en curso |
| Frontend | Aviso junto al botón (`role="alert"`); validación previa con el espejo `frontend/src/competencias.js`, que marca todos los campos con `aria-invalid` y su motivo; recarga del catálogo desde el servidor tras guardar | El usuario ve el resultado donde actúa, y lo que ve es lo guardado |
| Mismo arreglo en los vecinos | Editor de la matriz de períodos y editor de cada formato: aviso dentro de su tarjeta | Tenían el mismo defecto de visibilidad |
| Detalle de error con forma de objeto | `textoError()`: solo se pinta el detalle si es texto | Pintar un objeto en React fallaría |

### Alternativas descartadas
- **Borrar o renombrar duplicados en la migración:** perdería datos o tomaría una
  decisión que no le corresponde.
- **Guardar las filas válidas y descartar las vacías en silencio:** es justo la
  clase de defecto que se está corrigiendo.
- **Desplazar la página hasta el aviso general:** saca al usuario del editor.
- **Mantener el `ON CONFLICT` «por si acaso»:** es lo que ocultaba la pérdida.

### Contrapartidas
- **Si una base tuviera duplicados**, la migración no se aplica hasta que el
  administrador los resuelva.
- **El espejo del frontend** puede desincronizarse del backend. Si pasa, el backend
  responde 400 con el mismo detalle y el editor lo señala igual.
- **Una evaluación creada antes de que su formato tuviera catálogo** ya no recibe
  competencias al reactivar el período. Es lo coherente con el snapshot.
- **Cambia `db/schema.sql`** (índice y dos CHECK). La base de desarrollo se migró
  sin `-v`.

### Verificación
- `npm test`: **811/811 en 27 suites** (antes, 790 en 26). Nuevo,
  `catalogoCompetencias.test.js` (21 pruebas):
  - la regla, con los nueve casos (incluidos el duplicado con otras mayúsculas y
    espacios y el límite exacto de 80 caracteres);
  - el controlador: el catálogo llega recortado; 400 con detalle sin tocar la base;
    rechazo de la base → 400; otro error no se disfraza; 404;
  - la activación: detalle solo para los ids recién creados y sin `ON CONFLICT`;
    reactivar sin evaluaciones nuevas no inserta detalle.
- `npm run test:rbac`: **435/435** (165 de reglas). Nuevo, `competencias.pg.mjs`
  contra PostgreSQL real:
  - el índice y los dos CHECK rechazan duplicado y vacíos como `app_rw`;
  - la API responde 400 con el detalle exacto en cinco casos sin cambiar el
    catálogo, y el caso válido se guarda recortado;
  - reactivar el período tras añadir una competencia: 7008 filas de detalle antes y
    después, ninguna de la competencia nueva (6 evaluaciones del formato usan
    competencias);
  - la migración es idempotente; con un duplicado, un nombre vacío y un ítem vacío
    **falla y los nombra** sin cambiar nada; corregidos los datos, se aplica.
- `npm run build` (frontend): correcto.
- **Desarrollo:** migración aplicada dos veces (no había duplicados ni vacíos);
  backend y frontend reconstruidos.
- **Navegador real** (Chrome sin ventana, script fuera del repo):
  - una fila en blanco no envía ningún PUT, el aviso aparece junto al botón y dentro
    de la vista, y se marcan los dos campos;
  - un nombre repetido queda marcado («igual que la competencia 1»);
  - el caso válido hace PUT 200 y GET, y persiste tras recargar;
  - la matriz y el formato muestran su aviso junto a su botón.
  - Los catálogos de desarrollo quedaron como estaban (6 por formato).

### Cómo reproducir el diagnóstico (el script no está en el repo, por decisión)
1. **Contra la API**, con un token de administrador (`POST /api/auth/dev-login`):
   1. `GET /api/formatos/<código>/competencias`;
   2. reenviarlo con `PUT` añadiendo una competencia `{competencia: '', items: ['']}`
      → 400, y nada guardado;
   3. añadiendo un nombre repetido → 200, pero el GET lo muestra fundido.
2. **Por la interfaz**, con un navegador automatizado (se usó `puppeteer-core`
   apuntando al Chrome instalado, instalado en una carpeta temporal):
   1. iniciar sesión en `/` con el login de desarrollo e ir a `/admin`;
   2. en la tarjeta «Catálogo de competencias — <código>», pulsar «Editar catálogo»,
      «Agregar competencia» dos veces, rellenar solo la primera y pulsar «Guardar»;
   3. registrar la petición (`page.on('request'/'response')`), comparar la posición
      del aviso (`getBoundingClientRect` + `scrollY`) con la zona visible, y
      recargar para contar las competencias.
3. **Al terminar**, restaurar el catálogo con un `PUT` del original. Los eventos
   `editar_catalogo_competencias` quedan en la bitácora, que es append-only.

### Hallazgos no buscados
- **Reactivar un período alteraba evaluaciones en curso** (ver Problema). Corregido
  como parte de la misma decisión.
- **Los editores de la matriz y de cada formato** tenían el mismo defecto de
  visibilidad y además podían intentar pintar un detalle de error con forma de
  objeto.
- **El diagnóstico dejó eventos en la bitácora:** 14 `editar_catalogo_competencias`
  del diagnóstico y algunos más de la verificación, con los catálogos restaurados.
  Es append-only y no se pueden quitar.

### Revisión independiente automática (Codex CLI), primer uso
Desde esta tarea, la revisión independiente es un paso del proceso (ver
«Convenciones de trabajo» en `CLAUDE.md`):
- **Plantilla:** prompt fijo en `docs/revisiones/PLANTILLA-REVISION.md`, con un bloque
  `{{FOCO}}` por tarea.
- **Script:** `scripts/revisar-con-codex.ps1 -Tema <t> -Foco <f>`. Arma el prompt, lo
  pasa a `codex exec --sandbox workspace-write` por la entrada estándar en UTF-8,
  guarda el prompt y la salida en `docs/revisiones/registros/`, y falla si Codex
  tocó algo más que su informe.
- **Dos ajustes de PowerShell 5.1** encontrados al estrenarlo:
  - el script va en UTF-8 **con** BOM (sin él, 5.1 lo lee como ANSI);
  - durante la llamada se relaja `ErrorActionPreference`. Con `Stop` y `2>&1`, cada
    línea que Codex escribe por stderr cortaba el script; el primer intento falló así.
- **Límite del entorno de Codex:** no puede usar Docker ni PostgreSQL. Lo que
  depende de la base lo verifica la e2e de `test:rbac`, no Codex.

**Primera ronda** (`docs/revisiones/2026-10-28-competencias.md`): 3 hallazgos, 2
medios y 1 bajo.
**Segunda ronda**, que solo verifica las correcciones
(`docs/revisiones/2026-10-28-competencias-verificacion.md`): C1, C2 y C3 corregidos
en lo que pudo comprobar, y 1 hallazgo medio residual de C2 (V1).

| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| C1 (media): la base usaba `btrim()` a secas (solo el espacio) y JavaScript `trim()`; tabuladores, NBSP, etc. pasaban los CHECK y el índice | Confirmado | `public.recortar_blancos()` con la lista **explícita** de `String.trim()` (25 caracteres), usada por los CHECK, el índice y el diagnóstico de la migración. La misma lista en el backend y en el frontend. La migración **recrea** CHECK e índice, así que corrige una base con la versión anterior | Unitario: los 25 blancos (nombre e ítem), duplicados con tabulador, NBSP o salto de línea, y la lista idéntica en los 4 archivos. e2e: 8 rechazos 23514 y 2 rechazos 23505 de la base; la migración actualiza una base con `btrim` a secas y es idempotente; diagnostica nombres de tabuladores y duplicados con NBSP |
| C2 (media): durante PUT + recarga los campos seguían editables y la recarga borraba lo escrito, mostrando «guardado» | Confirmado | `<fieldset disabled>` en los tres editores mientras dura la operación, con el botón «Guardando…» | Navegador real con el PUT retrasado 1,5 s: catálogo y matriz bloqueados; la edición durante la espera no entra; valor intacto y aviso tras terminar |
| C3 (baja): un NUL pasaba la validación y la base lo rechazaba con 500 | Confirmado | Rechazo previo (`caracter_invalido`, con su campo) en el backend y el frontend; `22021` traducido a 400 como red de seguridad | Unitario: NUL en el nombre y en un ítem; `22021` → 400. e2e: PUT con NUL → 400 con el campo |
| V1 (media, segunda ronda): guardar un formato, u otra matriz, recargaba la lista y la matriz descartaba los pesos sin guardar | Confirmado (Codex lo reprodujo: 60/40 → 100/0) | La matriz local solo se rehace cuando cambia el **contenido** de la matriz del servidor, no la identidad del objeto | Navegador real: guardar el formato con el PUT retenido conserva el borrador; guardar la matriz de otro formato, también; no se envía el borrador. **No pasó por una tercera ronda de Codex** (máximo 2) |

**Hallazgo propio durante las correcciones:** el diagnóstico de la migración contaba
dos nombres en blanco como una «competencia repetida «»», además de como «sin
nombre». Ahora los vacíos solo salen como «sin nombre». Lo detectó la e2e.

**Verificación final:** `npm test` **845/845 en 27 suites**; `npm run test:rbac`
**450/450** (180 de reglas); build correcto. Base de desarrollo: migración corregida
aplicada dos veces (las restricciones pasan de `btrim` a `recortar_blancos`) y
catálogos intactos (6 por formato). La verificación de V1 guardó sin cambios el
formato ED-5A6 y la matriz de ED-3A4: añade una versión idéntica al historial de
ponderaciones y sus eventos de bitácora.

## 2026-10-29 — Regla de negocio: plazo para activar un período
**Commit:** (este)  **Sección del documento:** 4 (requerimientos, RF-01/RF-05), 7.3 (pruebas)

### Problema
Un período se podía activar —generar sus evaluaciones— en cualquier momento,
también meses después de empezar, y volver a activar uno ya activo generaba
evaluaciones para quien se hubiera incorporado mientras tanto, sin límite. La
regla pedida: **un período solo se activa hasta su fecha de inicio + 30 días**,
configurable, con el día contado en Ecuador. Se diagnosticó primero y se
implementó tras la aprobación del plan.

Diagnóstico relevante:
- `crear` guardaba las fechas que mandara el cliente. En la base de desarrollo, 5
  de 10 períodos tenían una `fecha_inicio` que no correspondía a su número
  (2027-Q1..Q4 con 2026-10-01; 2028-Q1 con 2026-07-20). Una regla basada en esa
  columna habría sido arbitraria.
- `activar` solo rechazaba un período cerrado; se podía relanzar sobre uno activo.
- `reabrir` no genera evaluaciones: solo devuelve a edición las existentes.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Fuente del inicio | Se **deriva** de `(anio, numero_periodo, periodos_por_anio)`: `fechaInicioPeriodo()`/`fechaFinPeriodo()` en `periodo.util.js` | La columna `fecha_inicio` se tecleaba a mano y no es fiable. Describir el período se hace con su snapshot de cadencia |
| Fechas al crear | Se derivan siempre; el formulario ya no las pide y el backend ignora las del cliente. Las filas existentes **no se reescriben** | Decisión 1 del usuario. Reescribir historia no es necesario: la regla no lee la columna |
| Días | `config_empresa.dias_activacion_periodo SMALLINT NOT NULL DEFAULT 30 CHECK (0..366)`, editable por el administrador junto a la frecuencia (mismo `PUT /config-empresa/frecuencia`, permiso `ciclo.configurar`) | Es configuración del ciclo, no de la marca. Sin endpoint nuevo: la matriz RBAC no cambia |
| Días vigentes o snapshot | **Vigentes** | Activar es decidir sobre el presente |
| «Hoy» | `config/zona.js`: constante `America/Guayaquil` con `Intl.DateTimeFormat` | Decisión 3 del usuario. El contenedor corre en UTC: de 19:00 a 24:00 de Ecuador, el día del servidor ya es el siguiente |
| Una sola regla | `ventanaActivacion(periodo, dias, hoy)` pura; `crear`, `activar` y `listar` la llaman. La interfaz consume `activable_hasta`/`activable` de `GET /periodos` y no tiene espejo | Sin una segunda copia que pueda desincronizarse |
| Período ya activo con plazo vencido | `activar` responde 409 igual | Decisión 2 del usuario. **Consecuencia: quien se incorpore después del plazo entra en el período siguiente** |
| Crear un período vencido | 409 con el mismo mensaje, sin insertar | Nacería sin poder activarse nunca |
| Reabrir | No la mira | No genera evaluaciones; un cierre accidental no puede quedar sin salida (criterio de H5) |
| Mensaje | «El período 2026-Q4 solo podía activarse hasta el 31/10/2026.» sin `detalle` | La interfaz pinta el `detalle` como JSON junto al mensaje; la fecha ya va en el texto |
| Validación de días | Número o cadena de dígitos, entero de 0 a 366; `null` y `''` → 400 | `Number(null)` y `Number('')` valen 0: un campo vacío habría cerrado la ventana sin que nadie lo pidiera |
| Año en curso al cambiar la frecuencia | `zona.hoy()` en vez de `new Date().getFullYear()` | Mismo motivo que «hoy»: el 31/12 por la noche el servidor ya está en el año siguiente |

### Alternativas descartadas
- **Usar la columna `fecha_inicio`:** arbitraria en filas antiguas (ver Problema).
- **Reescribir las fechas existentes en la migración:** cambiaría historia sin
  necesidad.
- **Zona horaria configurable en `config_empresa`:** una instalación por empresa y
  una sola zona hoy; se dejó como constante por decisión del usuario.
- **Calcular la ventana también en el frontend:** un espejo más que mantener.
- **Snapshotear los días en el período:** el plazo es una política vigente, no un
  dato del pasado.
- **Permitir reactivar un período activo vencido «solo para altas»:** contradice
  la regla; las altas tardías van al período siguiente.

### Contrapartidas
- **Altas tardías:** quien llegue después del plazo no tendrá evaluación en el
  período en curso. Es la regla pedida, no un efecto secundario.
- **Bajar los días puede vencer ventanas abiertas** de inmediato (y subirlos,
  reabrirlas). Es coherente con usar el valor vigente; el cambio queda en bitácora
  (`editar_dias_activacion_periodo`, con el anterior y el nuevo).
- **La zona es fija.** Otra instalación en otra zona requiere cambiar la
  constante.
- **Cambia `db/schema.sql`** (columna nueva). Migración
  `2026-10-29-dias-activacion-periodo.sql`, idempotente; la base de desarrollo se
  migró sin `-v`.

### Verificación
- `npm test`: **896/896 en 29 suites** (antes, 845 en 27). Nuevos:
  - `periodos.ventana.test.js` (33): límite exacto (día 30 sí, 31 no), futuro,
    pasado lejano, días 0 y ausentes, cruce de año, fechas de las seis
    frecuencias y bisiesto, medianoche en Guayaquil (`04:59:59Z` del 1/11 es
    31/10; `05:00Z`, 1/11) con la TZ del proceso cambiada a cuatro zonas; en el
    servicio, activar en el límite, vencido, ya activo y vencido, días vigentes,
    cadencia snapshoteada, reabrir vencido sin consultar la regla, crear con fechas
    del cliente ignoradas y vencido, año y número inválidos → 400, y `listar`.
  - `empresa.ciclo.test.js` (18): días válidos e inválidos (incluidos `null` y
    `''`), año en curso de Guayaquil el 31/12, ambos campos a la vez, y la
    atomicidad de VA-02.
  - `outbox.test.js` y `catalogoCompetencias.test.js` fijan «hoy» dentro de la
    ventana de su período (dependían de la fecha real).
- `npm run test:rbac`: **473/473** (antes 450). La preparación crea el siguiente
  período en plazo (avanza si el siguiente al último ya venció). Nuevo,
  `ventana.pg.mjs`, contra PostgreSQL real:
  - `GET /periodos` trae la ventana de todos;
  - crear 2001-Q1 con fechas de 2099 → 409 con el mensaje exacto y sin fila;
  - activar una fila vencida insertada a mano con `fecha_inicio` de 2099 → 409,
    sigue en configuración y sin evaluaciones;
  - reabrir un período cerrado y vencido → 200; reactivarlo → 409 sin evaluaciones
    nuevas; el período de la preparación queda activo otra vez;
  - días: cinco valores inválidos → 400; 366 mueve la ventana al 02/07/2003; la
    base rechaza 367, -1 y NULL como `app_rw`; bitácora con anterior y nuevo;
  - migración: dos veces sin cambios; sin la columna, la crea con 30 y el mismo
    CHECK;
  - VA-01/VA-02 (ver la revisión): 14 activaciones concurrentes terminan con 200
    en ~450 ms; con un trigger temporal que hace fallar la bitácora, 500 y los
    días siguen en 30; dos cambios concurrentes dejan una cadena coherente
    (30→50, 50→40).
- `npm run build` (frontend): correcto.
- **Desarrollo:** migración aplicada dos veces (la segunda, `NOTICE … skipping`);
  backend y frontend reconstruidos sin `--profile dev`.
- **Navegador real** (Chrome sin ventana, script fuera del repo): el formulario ya
  no tiene campos de fecha; la columna «Activable hasta» muestra «—» en los
  cerrados; crear 2025-Q1 muestra el mensaje de la regla, visible; 2026-Q4 se crea
  con «31/10/2026» y botón «Activar»; con 0 días pasa a «vencido el 01/10/2026» y
  «Plazo de activación vencido», sin botón; con 30 vuelve. El PUT solo envía el
  campo que cambió. Al terminar se borró el 2026-Q4 de prueba y los días quedaron
  en 30 (los eventos de bitácora permanecen: es append-only).

### Hallazgos no buscados
- **Las fechas guardadas no correspondían al período** en la mitad de las filas de
  desarrollo (ver Problema). No se corrigen: la regla ya no las lee.
- **El «año en curso» del bloqueo de frecuencia** usaba el reloj del servidor.
  Corregido con la misma zona.
- **Dos tests dependían de la fecha real** (`outbox.test.js`,
  `catalogoCompetencias.test.js`): activaban 2026-Q3 y 2026-Q2, que hoy ya están
  vencidos.
- **Un error 409 con `detalle` se pintaba como JSON** junto al mensaje en
  `PanelAdmin.jsx::accion`; lo detectó la verificación en navegador.
- **El script de revisión, invocado con un `powershell -File` hijo**, partía el
  foco multilínea en argumentos sueltos y falló en el primer intento. El
  script se invoca en el mismo proceso (`& .\scripts\revisar-con-codex.ps1`).
  Además, editar `CLAUDE.md` y la bitácora mientras Codex corría hizo saltar su
  salvaguarda de «archivos fuera del informe»; el registro confirma que Codex
  solo escribió su informe. No se edita nada durante una revisión.

### Revisión independiente (Codex CLI)
**Primera ronda** (`docs/revisiones/2026-10-28-ventana-activacion.md`): 2
hallazgos, 1 alto y 1 medio. **Segunda ronda**, que solo verifica las
correcciones (`docs/revisiones/2026-10-28-ventana-activacion-verificacion.md`):
VA-01 y VA-02 resueltos en lo que pudo comprobar, y 1 hallazgo medio nuevo en la
prueba (VAV-01).

| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| VA-01 (alta): `activar` retenía su client con el período bloqueado y pedía **otra** conexión al pool para leer los días; con el pool lleno de activaciones, ninguna terminaba | **Confirmado sobre PostgreSQL real**: con el defecto reintroducido, las 14 activaciones concurrentes de la e2e quedan colgadas (14 × `TimeoutError` a los 30 s) | `empresaRepo.obtener(client, { bloqueo: 'FOR SHARE' })` dentro de la transacción. El `FOR SHARE` hace esperar a un cambio de días hasta que la activación confirma. Orden de bloqueo `config_periodo` → `config_empresa`; `actualizarCiclo` solo bloquea la empresa: sin ciclo. `bloqueo` admite solo las dos cadenas exactas | Unitario: activar lee con su client y `FOR SHARE` y nunca llama a `db.query`. e2e: 14 activaciones concurrentes → 200 en ~450 ms |
| VA-02 (media): UPDATE de días y bitácora en sentencias sueltas; si la bitácora fallaba, el cambio quedaba sin rastro, y dos ediciones concurrentes podían registrar el mismo «anterior» | Confirmado | `actualizarCiclo` en `db.tx`, con `FOR UPDATE` sobre la fila, UPDATE y bitácora por el mismo client | Unitario: obtener con `FOR UPDATE`, actualizar con el client, error propagado, 404. e2e: trigger que hace fallar la bitácora → 500 y días intactos; dos cambios concurrentes → cadena coherente |
| VAV-01 (media, segunda ronda): si VA-01 volviera, la prueba e2e esperaba sin límite y no llegaba a destruir la pila | Confirmado | `api()` acepta `plazo` (`AbortSignal.timeout`); el módulo pone 30 s a todas sus peticiones, **aborta** si las activaciones no terminan, y restaura con 5 s | La corrida con el defecto reintroducido: falla, aborta a los 30 s y destruye la pila en 68 s en total (sin contenedores residuales). **No pasó por una tercera ronda de Codex** (máximo 2) |

**Verificación manual en PostgreSQL** (app de Codex,
`docs/revisiones/2026-10-28-periodos-pg.md`): **conforme en los 5 puntos**, sobre
PostgreSQL 16.15 desechable con el backend real y sin dobles:
1. migración idempotente (volcados idénticos) y creación con 30 desde el esquema
   anterior; 367 y -1 → 23514, NULL → 23502;
2. 20 activaciones concurrentes → 200 en 344 ms; una activación espera a un
   `FOR UPDATE` abierto en psql y responde 200 tras su COMMIT;
3. ambos órdenes forzados entre activar y el PUT de días: espera real, decisión
   con el valor confirmado y 0 interbloqueos;
4. fallo inducido de la bitácora → 500 con la fila intacta; dos PUT solapados →
   30→40→50;
5. 2002-Q3 con `fecha_inicio` de 2099 → 409, sigue en configuración, sin
   evaluaciones.

### Registros de Codex simplificados (incluido en este commit)
- `docs/revisiones/registros/` deja de versionarse entera (también los
  `.prompt.md`; los dos que había se sacaron del índice con `git rm --cached`) y
  el script la **vacía antes de cada ejecución**: solo queda el prompt y el log de
  la última.
- Para no perder trazabilidad, la plantilla pide ahora que el informe copie en su
  cabecera el **foco** que se le pidió. Cambio de plantilla pedido explícitamente
  por el usuario.
- Se borraron los registros antiguos; queda el de
  `2026-10-28-ventana-activacion-verificacion`. Los informes de esta tarea son
  anteriores al cambio y no llevan el foco en la cabecera: está en esta entrada
  (puntos revisados) y en los propios informes, que lo resumen en su alcance.

## 2026-10-29 — Carga CSV de colaboradores con vista previa, y núcleo compartido con la sincronización
**Commit:** (este)  **Sección del documento:** 4 (RF-03), 7.3 (pruebas), 7.4 (resultados)

### Problema
El administrador (RRHH) necesitaba cargar la base de colaboradores desde un CSV,
viendo antes exactamente qué iba a pasar, en lugar de depender de «Generar datos
de muestra». Se pidió reutilizar el núcleo de la sincronización (RF-03). El
diagnóstico mostró que no se podía, porque la sincronización decidía y escribía
en el mismo bucle, con sus propios INSERT/UPDATE de formato y evaluador:
- **D1.** Sus reasignaciones nunca llegaban al período activo: llamaba a
  `propagarReasignacion` sin las cédulas, y la función comparaba `null` con
  `null` y salía sin hacer nada.
- **D2.** Un correo que en la réplica ya era de otra cédula abortaba toda la
  sincronización con un 500. Era el defecto conocido; en la fuente de Tipti lo
  provoca la fila `1710001123`, con `admin.do@tipti.market`, que localmente es de
  `MADMIN0001`.
- **D3.** La fuente podía conceder cualquier rol, también administrador y
  superadministrador.
- **D4.** No validaba ni el formato (un formato inexistente daba un 500 por la
  FK) ni el evaluador.

`docs/modelo-datos-tipti.md`, citado en el pedido, no existe: las columnas salen
de la fuente corporativa, del generador de muestras y del esquema.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Núcleo compartido | Decidir: `utils/cargaColaboradores.util.js::planificar()`, puro. Escribir: `services/replica.service.js::aplicarPlan()`. La sincronización y el CSV usan los dos | Un solo camino con las mismas garantías; D1-D4 se corrigen en ambos |
| Escritura de formato y evaluador | Por `aplicarFormato` y `aplicarEvaluador`, en una segunda pasada, después de las personas | Sus validaciones, su propagación por cédula y su bitácora; además, un evaluador dado de alta en el mismo archivo ya existe cuando se asigna |
| Rechazo | Por fila completa, con fila, columna, valor y motivo, también en la sincronización (decisión 4) | Nunca un 500 por un dato, y nunca media fila aplicada |
| Validación contra el estado proyectado | Se itera hasta que nada cambia | Un evaluador nuevo en el mismo archivo es válido; rechazar a alguien invalida en cascada a quien lo tenía de evaluador |
| Rol | Solo `evaluador`, `lectura` o vacío, en CSV y sincronización (decisión 1). Las cuentas manuales y las de administración no se tocan, tampoco por bajas implícitas | Separación de funciones: RRHH no gestiona cuentas de administración |
| Cédula | De 5 a 15 letras o dígitos. Un dígito verificador ecuatoriano inválido es solo un aviso, igual que «parece que Excel quitó el 0» (decisión 2) | Hay pasaportes de extranjeros |
| Bajas | Ausencia en el CSV ≠ baja; `activo = no` sí. `activo = si` reactiva en el CSV y no en la sincronización (decisión 3) | Pedido; la sincronización conserva su comportamiento |
| Confirmación | Huella SHA-256 del plan (incluye el SHA-256 del archivo), sin estado en el servidor. Al confirmar, bajo bloqueo, se recalcula el plan y se compara | Compara lo que va a pasar, no marcas de tiempo; sin tabla nueva ni caducidades. No se firma porque no da poder: se aplica siempre el plan recalculado |
| Bloqueo | `SET LOCAL lock_timeout = '5s'`; luego períodos (FOR SHARE) y luego `LOCK TABLE colaboradores IN EXCLUSIVE MODE`. 55P03/40P01 → 409 «Hay otra operación en curso…» | Ajuste pedido. EXCLUSIVE y no SHARE ROW EXCLUSIVE, porque este último no choca con los FOR UPDATE de otras transacciones. Períodos primero: es el orden de `activar` |
| Vista previa | Transacción REPEATABLE READ, READ ONLY | Una foto coherente que no puede escribir |
| Formato del archivo | Sin dependencias: BOM, UTF-8 estricto o Windows-1252, `;` o `,`, RFC 4180 estricto, 1 MB / 5 000 filas, cabeceras tolerantes y columna desconocida = archivo rechazado | Lo que exporta Excel en Windows; una errata en la cabecera no puede pasar por «columna ausente» |
| `propagarReasignacion` | El evaluador anterior se toma de cada evaluación (CTE con `FOR UPDATE OF e`) | Hallazgo durante la e2e (ver abajo) |
| Datos de muestra | La ruta solo se monta fuera de producción; la tarjeta solo se ve fuera del modo `google` | Pedido |
| Permiso | `colaboradores.cargar` (solo administrador); `docs/matriz-rbac.md` regenerada | Pedido |

### Alternativas descartadas
- **Un camino paralelo para el CSV:** habría duplicado las reglas y dejado D1-D4
  en la sincronización.
- **Guardar la vista previa en el servidor (tabla + id):** necesita caducidad y
  limpieza, y no detecta mejor los cambios.
- **Una versión global de la tabla para invalidar la vista previa:** cualquier
  cambio ajeno obligaría a repetirla.
- **Una dependencia para leer CSV:** `TextDecoder` (ICU completo en la imagen) y
  un parser de unas 50 líneas con tests bastan.
- **Corregir solo el campo inválido y aplicar el resto de la fila:** el
  resultado sería distinto de lo que dice el archivo.

### Contrapartidas
- **La sincronización cambia de comportamiento:**
  - una fila inválida ya no se aplica en parte, aunque traiga `activo_app: false`;
  - `fecha_ingreso` también se actualiza en las modificaciones;
  - `jefe_reporte` ya no se lee de la fuente: lo deriva `aplicarEvaluador`;
  - una baja explícita puede ir acompañada de otros cambios;
  - las reasignaciones ahora sí llegan al período activo, y cada una deja su
    entrada `asignar_evaluador` en la bitácora.
- **Mientras se confirma una carga o corre una sincronización,** el resto de
  escrituras sobre colaboradores, y la activación, el cierre o la reapertura de
  períodos, esperan (como mucho 5 s, y si no, 409). Las lecturas no esperan.
- ~~Las filas creadas por CSV llevan `origen = 'sincronizado'`.~~ Corregido
  antes del commit: ver «Ajuste: origen `csv`» al final de esta entrada.
- **El rol no se puede quitar por carga** (un vacío conserva): se degrada desde
  Usuarios.
- **Un intercambio de correos entre dos personas** se rechaza: hay que hacerlo
  en dos cargas.
- **Efecto retroactivo de D1 (punto 5, fuera de esta tarea):** en desarrollo no
  hay ningún período activo, así que hoy hay **0** evaluaciones activas cuyo
  evaluador no coincida con el vigente. En la e2e, que sí tiene período activo,
  aparecieron 3, todas causadas por cambios de correo de evaluadores en otras
  pruebas.

### Verificación
- **`npm test`: 1025/1025 en 34 suites** (antes, 896 en 29). Nuevos:
  - `csv.util.test.js` (22), con tres archivos reales en `tests/fixtures/csv/`:
    - dos exportados por **Excel 16 por COM** desde un libro con tildes, ñ, un 0
      inicial y un campo con `;` y `,`: «CSV» (Windows-1252, `,` porque es el
      separador de lista de este equipo) y «CSV UTF-8» (con BOM);
    - uno escrito a mano como lo exporta Excel en español: `;`, Windows-1252,
      CRLF, un campo con salto de línea y `;;;;` al final. No se cambió la
      configuración regional (decisión 6).

    `.gitattributes` los marca binarios: con `eol=lf`, git habría reescrito los
    CRLF.
  - `cargaColaboradores.util.test.js` (62): cabeceras, interpretación por fila,
    fusión, bajas, rechazos, proyección y cascada, avisos y huella.
  - `cargaColaboradores.service.test.js` (19): base simulada en memoria con
    ROLLBACK real y los núcleos reales de Asignaciones. Cubre:
    - vista previa de solo lectura;
    - en la confirmación, el orden de bloqueo, las dos pasadas, la bitácora, la
      invalidación después del COMMIT y los 409 (huella, archivo distinto,
      55P03, 40P01);
    - el rollback cuando falla la bitácora;
    - D1, D2 (también sin rol de por medio) y D3 en la sincronización.
  - `cargaColaboradores.rutas.test.js` (8): el cuerpo llega en bytes, 413, 400,
    la huella viaja por la URL, la plantilla, y datos de muestra ausentes en
    producción.
  - `propagarReasignacion.test.js` (3).
  - Ajustes: `revocacion.test.js` (consultas del contexto, cédulas de 5
    caracteres) e `integridad.test.js` (contrato nuevo de la cédula anterior).
- **`npm run test:rbac`: 508/508** (antes 473). Nuevo, `carga.pg.mjs`, contra
  PostgreSQL real:
  - la plantilla lleva BOM;
  - la vista previa de un Windows-1252 con `;` acierta en el resumen y en las
    tildes, y **no escribe** (colaboradores, bitácora sin la de usuario
    `sistema`, historial y md5 de las filas idénticos);
  - una huella ajena → 409; un cambio concurrente → 409 «repite la vista
    previa»; con un trigger que hace fallar la bitácora → 500 y **nada
    aplicado**;
  - con una fila bloqueada por otra transacción → **409 en 5 020 ms**;
  - al confirmar: altas con evaluador del mismo archivo, la reasignación llega
    al período activo con historial por cédula (D1), la baja se aplica, la fila
    con correo de otra cédula se rechaza (D2) y queda el evento con el SHA-256;
  - un evaluado con correo de evaluador huérfano → 200 y el historial correcto;
  - carga y Asignaciones a la vez, y carga y **activación del período** a la vez
    (generando de verdad una evaluación): 200/200, sin 500 ni interbloqueo.

  La sincronización deja de figurar como defecto conocido y ahora se comprueba:
  200, y la fila `1710001123` rechazada con su motivo.
- **`npm run build`** (frontend): correcto.
- **Desarrollo:** backend y frontend reconstruidos sin `--profile dev`. Sin
  cambios de esquema.
- **Navegador real** (Chrome sin ventana, script fuera del repo):
  - se subió el fixture con `;`;
  - la vista previa mostró «3 filas, Windows-1252, separador «;»», las tildes,
    la ñ y el salto de línea bien, el aviso del 0 inicial y el botón «Confirmar
    carga (3 cambios)»;
  - la confirmación aplicó, con el aviso junto al botón y dentro de la vista;
  - las 3 filas de prueba se borraron después (quedan sus eventos en la
    bitácora, que es append-only).

### Hallazgos no buscados
- **`propagarReasignacion` daba 500 si el correo del evaluador anterior ya no
  era de nadie.** Pasa cuando un evaluador cambia de correo: sus evaluados
  conservan el viejo en `colaboradores.correo_evaluador`, la cédula anterior
  salía NULL y `historial_reasignacion.cedula_anterior` es NOT NULL. Afectaba a
  Asignaciones, a la sincronización y a la carga. Lo destapó la e2e, con datos
  que dejan otros módulos. Ahora el anterior se toma de cada evaluación.
- **El script de revisión de Codex nunca le pasó bien las tildes.** En Windows
  PowerShell 5.1, `$OutputEncoding` asignado dentro de un script no se aplica al
  canalizar a un programa externo: hay que usar el global. Se comprobó desde el
  ámbito de un script: antes `espec?ficamente`, ahora `específicamente`. Codex
  confirmó en la segunda ronda que el prompt le llegó con tildes. Los prompts
  anteriores se entendieron igual, pero con caracteres perdidos.
- **El consumidor de correos escribe en la bitácora en segundo plano** (usuario
  `sistema`). Un «nada escrito» que cuente toda la bitácora es intermitente; la
  e2e la excluye.
- **`fetch().text()` quita el BOM**: la e2e lee los bytes para comprobar el de
  la plantilla.

### Revisión independiente (Codex CLI)
**Primera ronda** (`docs/revisiones/2026-10-28-carga-csv.md`): 5 hallazgos, 2
altos y 3 medios. **Segunda ronda**, que solo verifica las correcciones
(`docs/revisiones/2026-10-28-carga-csv-verificacion.md`): las cinco corregidas, y
1 hallazgo medio residual (CSV-V01).

| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| CSV-01 (alta): las bajas implícitas alcanzaban cuentas de administración de origen sincronizado | Confirmado (heredado) | Quedan excluidos administrador y superadministrador, además de las manuales | Unitario: ninguno de los dos entra en las bajas |
| CSV-02 (media): se aceptaba como evaluador a quien la misma sincronización iba a dar de baja | Confirmado | Las bajas implícitas se calculan antes de validar y entran inactivas en el estado proyectado | Unitario: rechazo; Codex comprobó además la cascada |
| CSV-03 (alta): la huella no fijaba la cédula del evaluador | Confirmado | Cédula y nombre del evaluador en el plan (y en la huella). Al aplicar se comprueba que el núcleo resolvió el mismo correo | Unitario: cambiar el titular del correo cambia la huella; Codex: confirmar → 409 sin escrituras |
| CSV-04 (media): `"Ana"Maria` se leía como `AnaMaria` | Confirmado | Tras una comilla de cierre solo vale un separador o un fin de fila; si no, 400 con fila y campo | Unitario, con los casos válidos |
| CSV-05 (media): las celdas fuera de las columnas se perdían | Confirmado | Un dato fuera de las columnas, o bajo un título vacío, rechaza la fila; las celdas sobrantes vacías se toleran | Unitario; Codex: integración por la vista previa |
| CSV-V01 (media, segunda ronda): la huella no fijaba qué evaluaciones activas se reasignan | Confirmado | El plan lleva la lista exacta (id, período y evaluador anterior). Los períodos se bloquean (FOR SHARE) antes de `colaboradores`, en el orden de `activar`. Si la propagación no mueve exactamente esas, se revierte todo | Unitario: cambiar una evaluación activa por otra cambia la huella. e2e: carga + activación simultáneas sin interbloqueo. **No pasó por una tercera ronda de Codex** (máximo 2) |
### Ajuste: origen `csv` (pedido antes del commit)
**Problema.** Las altas por CSV llevaban `origen = 'sincronizado'`. En una
instalación que combinara las dos vías, la siguiente sincronización habría dado
de baja implícita a todo el que vino solo por CSV, porque la fuente no lo trae.

| Decisión | Resuelto como | Por qué |
|---|---|---|
| Valor nuevo | `origen_colaborador` = `('manual', 'sincronizado', 'csv')`, con `csv` al final, en `schema.sql` y en la migración idempotente `db/migraciones/2026-10-29-origen-csv.sql` (`ADD VALUE IF NOT EXISTS`) | `ADD VALUE` añade al final. Con el mismo orden, una base nueva y una migrada tienen el enum idéntico |
| Origen de un alta | Cada operación lo declara: `planificar()` exige `origen` y no tiene valor por defecto (`csv` en la carga, `sincronizado` en RF-03). `aplicarPlan` lo escribe desde el plan | Si un camino nuevo olvida el origen, el planificador lanza un error. Antes había un `'sincronizado'` cableado en el INSERT |
| Bajas implícitas | Solo filas `sincronizado`, por lista blanca, en el plan y otra vez en el `WHERE` del UPDATE, que además exige `rowCount = 1` o revierte todo | Ni `csv` ni `manual` vinieron de la fuente, así que su ausencia en ella no dice nada |
| Transición | Una fila `csv` que la fuente trae, **y que se acepta**, pasa a `sincronizado`, aunque no cambie nada más. Es un cambio `origen` del plan, así que entra en la acción, la huella, los eventos y la bitácora, y cuenta en `resumen.pasan_a_sincronizado` | Desde ese momento la fuente es su verdad, también para darla de baja |
| Casos sin transición | Si la fila de la fuente se rechaza, sigue `csv`. Un CSV sobre una fila `sincronizado` no cambia su origen | Una fila rechazada no se acepta de la fuente. Un CSV no saca a nadie de ella |
| Reetiquetado | Ninguno | La carga CSV no se publicó con el origen viejo. Si una base de pruebas tuviera filas así, el evento `cargar_colaboradores_csv` dice cuáles fueron alta |

**Alternativas descartadas.**
- Excluir `csv` con «todo menos manual»: un valor futuro del enum quedaría expuesto a bajas por defecto.
- Una columna booleana aparte: dos fuentes de verdad para lo mismo.
- Que un CSV convierta en `csv` una fila sincronizada: la sacaría de la fuente en silencio.

**Contrapartidas.**
- Una fila `csv` que la fuente nunca trae solo se da de baja con `activo = no` o desde Asignaciones/Usuarios.
- Los **datos de muestra** siguen tomando el DEFAULT `sincronizado`, así que la sincronización los da de baja implícita. En la e2e fueron 249. No es un comportamiento nuevo: es de antes y queda pendiente de decidir aparte (ver la revisión).

**Verificación.**
- **`npm test`: 1034/1034 en 34 suites** (antes 1025):
  - `cargaColaboradores.util.test.js` suma 7 casos de origen: obligatorio, alta por cada vía, bajas, transición, rechazo sin transición, sentido inverso y huella;
  - `cargaColaboradores.service.test.js` suma 2:
    - cargar por CSV y sincronizar: el ausente sigue activo y `csv`; el presente pasa a `sincronizado` con el evento `campos: ['origen']`; y una segunda sincronización sin él lo da de baja;
    - una baja implícita que no encuentra su fila revierte todo.
- **`npm run test:rbac`: 513/513** (antes 508). La parte H corre alrededor de la sincronización **real** de los diferidos:
  - migración aplicada dos veces sobre la base nueva, enum `{manual,sincronizado,csv}`;
  - las altas del CSV siguen activas y `csv`;
  - una persona de la fuente dada de alta como `csv` pasa a `sincronizado`;
  - las 249 bajas implícitas son todas `sincronizado`.
- **Base de desarrollo (migrada):** antes `{manual,sincronizado}`. La migración aplicada dos veces da `{manual,sincronizado,csv}`; la segunda vez, con el aviso `enum label "csv" already exists, skipping`.
- **`npm run build`**: correcto.

**Revisión independiente (Codex, una ronda, `docs/revisiones/2026-10-29-origen-csv.md`).**
- **0 hallazgos.** Codex ejecutó 36 casos propios del planificador y 5 del escritor.
- Sin Docker, no verificó la migración sobre un enum viejo ni los bloqueos reales; los cubren la e2e y la base de desarrollo de arriba.
- Señaló como **heredado, no defecto del ajuste**, que los datos de muestra toman `sincronizado`.
- El script marcó «Codex cambió `CLAUDE.md` y la bitácora». Era un **falso positivo**: esos archivos los edité yo mientras corría la revisión, y el registro de Codex no tiene ninguna escritura suya.
### Ajuste: las bajas implícitas excluyen los datos de muestra (decisión del 2026-10-29)
**Problema.** «Generar datos de muestra» inserta sin `origen`, así que esas filas toman el DEFAULT `sincronizado`. La siguiente sincronización las daba de baja implícita: en la e2e, 249 de golpe.

| Decisión | Resuelto como | Por qué |
|---|---|---|
| Regla | Las bajas implícitas excluyen `es_muestra = true`. Se aplica en el planificador (`c.es_muestra !== true`) y en la escritura (`AND NOT es_muestra` en el `WHERE`, con `rowCount = 1` o se revierte todo), igual que la regla de origen | Los datos de muestra no vienen de la fuente; su ausencia en ella no es una baja |
| Contexto | `leerContexto` lee `es_muestra` | El planificador la necesita |
| Baja explícita | Sigue alcanzando a una fila de muestra (`activo_app: false` en la fuente) | La regla protege de la ausencia, no de una orden |

**Alternativa descartada.** Dar a los datos de muestra `origen = 'manual'`: la carga y la sincronización los rechazarían («se gestiona desde Usuarios»), y además mezclaría dos conceptos.

**Contrapartida.** Los datos de muestra ya no desaparecen al sincronizar: conviven con los de la fuente hasta que se desactivan a mano.

**Verificación.**
- **`npm test`: 1037/1037** (antes 1034). Se añadió 1 caso unitario: excluido por ausencia, pero la baja explícita sí lo alcanza. Y 2 de servicio:
  - muestra + sincronizar: las de muestra siguen activas, y la de la fuente se da de baja;
  - un plan que pidiera dar de baja a una de muestra: `rowCount` 0 y se revierte todo.
- **`npm run test:rbac`: 515/515** (antes 513). La e2e genera los datos de muestra por HTTP y los sincroniza con la fuente real: los **291** de muestra activos siguen activos, ninguno figura entre las bajas implícitas, y el total de bajas implícitas pasó de 249 a **0**.

**Revisión independiente (Codex, una ronda, `docs/revisiones/2026-10-29-bajas-muestra.md`).** 1 hallazgo medio, **pendiente de decisión**:

| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| BM-01 (media): una fila de muestra que la fuente trae y se acepta sigue con `es_muestra = true`; si después desaparece de la fuente, la exclusión la mantiene activa para siempre | Confirmado (reproducido por Codex con el planificador y el escritor reales sobre un cliente simulado) | **Pendiente de decisión:** (a) al aceptarla, pasarla a `es_muestra = false`, igual que `csv` → `sincronizado`; o (b) rechazar en la sincronización una fila de la fuente que coincida con una de muestra | — |

Observación de Codex, no contada como hallazgo: con `es_muestra` NULL, el planificador planificaría la baja y el `WHERE` no la haría (`NOT NULL` es desconocido). No se puede dar porque la columna es `NOT NULL`, y aun así la discrepancia acabaría en un rollback, no en una escritura indebida.
### Verificación manual en PostgreSQL (`docs/revisiones/2026-10-28-carga-csv-pg.md`)
- **Puntos 1–6 conformes,** sobre PostgreSQL 16.15 desechable, con el servidor Express real y `app_rw`:
  - orden de bloqueo en ambos sentidos, sin interbloqueo;
  - `lock_timeout` → 409 en unos 5 020 ms;
  - atomicidad ante el fallo final de la bitácora;
  - huellas obsoletas → 409;
  - propagación con evaluador huérfano y concurrente;
  - fuente de Tipti con `1710001123` rechazada.
- **CPG-01 (media):** las altas por CSV se daban de baja al sincronizar. Lo corrigió el ajuste del origen `csv`.
- **En la segunda pasada, conformes:**
  - la migración, dos veces, sobre una base nueva y sobre la de HEAD;
  - un alta CSV ausente de la fuente sigue activa y `csv`;
  - un alta CSV presente en la fuente pasa a `sincronizado`;
  - una fila de muestra queda fuera de las bajas implícitas, y la de control sí se da de baja.
- **Queda pendiente BM-01** (muestra adoptada por la fuente), a la espera de decisión.
---

## 2026-10-29 — Correo: en desarrollo solo se envía a destinatarios permitidos; documenta Zoho

### Problema
Para probar la entrega real con Zoho, el `.env` de desarrollo apunta a un SMTP real. Pero la base de desarrollo tiene 294 colaboradores activos con correos del dominio **real** de la empresa (`@tipti.market`): cualquier aviso de la outbox (activar un período, marcar evaluaciones, recordatorios) les habría llegado de verdad. Se comprobó antes con un contenedor de un solo uso: Zoho (`smtppro.zoho.com:465`, TLS implícito y verificado) aceptó dos correos de prueba.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Variable | `SMTP_DESTINATARIOS_PERMITIDOS`: dominios (exactos, sin subdominios) o correos exactos, separados por coma, sin distinguir mayúsculas | Pedido |
| Dominios genéricos | `gmail.com`, `outlook.com`, `hotmail.com`, `yahoo.com` e `icloud.com` completos se rechazan al arrancar; de ellos, solo correos exactos | Pedido: un dominio genérico abriría el envío a millones de buzones ajenos |
| Arranque | Fuera de producción, con un `SMTP_HOST` que no sea de captura (`mailpit`, `localhost`, `127.0.0.1`, `::1`), la lista es **obligatoria**; una lista inválida aborta siempre. En producción debe estar **vacía**: con valor, aborta | Seguro por defecto: un `.env` con Zoho no puede escribir a cualquiera. En producción nadie puede limitar por error los avisos reales |
| Destinatario no permitido | El consumidor lo cancela (`cancelado`, motivo `destinatario_no_permitido`, evento `correo_cancelado` sin correo) y no se reintenta. `correo.service.enviar()` lo rechaza además como última barrera (`EDESTINO_NO_PERMITIDO`, sin la dirección en el error) | Es la política, no un fallo de envío. Ningún otro camino puede saltársela |
| Orden de los motivos | La lista va **después** de cuenta, permiso y vigencia | Una cuenta inactiva sigue figurando como `cuenta_inactiva` |
| Esquema | Motivo nuevo en el CHECK `notificaciones_outbox_cancelacion_check`, en `schema.sql` y en la migración `2026-10-29-outbox-destinatario-no-permitido.sql` (DROP IF EXISTS + ADD en una transacción; la lista solo crece) | Lista cerrada de motivos en la base; un test exige que el CHECK, la migración y `MOTIVOS_CANCELACION` coincidan |
| Sintaxis | Solo direcciones simples: ASCII, letras, dígitos y `. _ % + -` en la parte local, y dominio de etiquetas simples, comprobado sobre el texto **original** | DP-01 y DPV-01 (abajo) |

### Alternativas descartadas
- **Que el compose use Mailpit por defecto:** en producción, olvidar `SMTP_HOST` daría un error de puerto/TLS que confunde, en vez de «falta SMTP_HOST».
- **Exigir que la variable no exista en producción:** el compose la pasa siempre, vacía si el `.env` no la define, así que rompería el despliegue (DP-02).
- **Registrar el aviso como `fallido`:** se reintentaría y ensuciaría los fallos reales.

### Contrapartidas
- Fuera de producción, una dirección con caracteres fuera de la sintaxis simple (p. ej. un apóstrofo) no recibe nada aunque su dominio esté en la lista. Es lo conservador.
- Un aviso cancelado por la lista no se recupera al cambiar la lista: hay que volver a generarlo.

### Verificación
- **`npm test`: 1099/1099 en 35 suites** (antes 1037). `destinatariosPermitidos.test.js` cubre:
  - la lista, con sus rechazos;
  - el arranque en desarrollo, en producción y con Mailpit;
  - la cancelación;
  - el CHECK frente al código;
  - la barrera sin abrir conexión;
  - un **servidor SMTP local con nodemailer real** que comprueba que el `RCPT TO` es exactamente la dirección permitida y que las variantes reinterpretables no salen.

  En `outbox.test.js` se añadió el caso de cancelación sin envío ni reintento, con bitácora sin el correo.
- **`npm run test:rbac`: 515/515.**
- **`npm run build`**: correcto.
- **Base de desarrollo:** la migración aplicada dos veces. El CHECK pasó de no admitir el motivo a admitirlo, y sigue habiendo una única restricción con ese nombre.
- **Backend de desarrollo** recreado sin `--profile dev`, con `SMTP_DESTINATARIOS_PERMITIDOS=tipti-evaluacion.com`. Arrancó sano, con el correo en modo `smtp`. Dentro del contenedor, `evaluador@` y `admin@tipti-evaluacion.com` están permitidos; `@tipti.market` y la cuenta de Gmail del desarrollador, no.
- **Cuentas de prueba** cambiadas por la API, todo con su evento en la bitácora (`editar_dominios`, `editar_administrador`, `editar_usuario`):
  - el superadministrador añadió `tipti-evaluacion.com` a los dominios de acceso, sin lo cual la API rechazaba el correo;
  - `MADMIN0001` pasó a `admin@tipti-evaluacion.com`;
  - el evaluador de muestra `1710001719` (26 evaluados) pasó a `evaluador@tipti-evaluacion.com`.

### Revisión independiente (Codex CLI)
- **Primera ronda** (`docs/revisiones/2026-10-29-destinatarios-permitidos.md`): 2 hallazgos.
- **Segunda ronda**, solo de las correcciones (`…-verificacion.md`): DP-02 conforme y un residual de DP-01.

| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| DP-01 (media): `victim(comment)@gmail.com` pasaba la lista y nodemailer enviaba a `victim@gmail.com` (también grupos y controles) | Confirmado (reproducido con SMTP local) | Sintaxis simple estricta en la lista y en el destinatario | Casos negativos y servidor SMTP local que compara el `RCPT TO` |
| DP-02 (baja): en producción, la variable vacía o con espacios no abortaba, contra lo documentado | Confirmado | El contrato pasa a «vacía» (el compose la inyecta siempre); con valor aborta. Documentación alineada | Vacía y espacios arrancan; `,x` aborta |
| DPV-01 (media, segunda ronda): `toLowerCase()` convertía U+212A (signo Kelvin) en `k` antes de validar; con `k@gmail.com` permitido, salía `RCPT TO:<K@gmail.com>` | Confirmado | Se valida el texto original, solo ASCII, y después se pasa a minúsculas. El destinatario no se recorta ni se normaliza antes | Kelvin y otros Unicode rechazados en la lista y en el destinatario. El test SMTP compara la parte local **exacta** e intenta el ataque de Codex. **Sin tercera ronda** (máximo 2) |

### Hallazgos no buscados
- **Exclusión silenciosa al activar un período (defecto latente, sin corregir).**
  - Qué pasa: cuando un evaluador cambia de correo, sus evaluados conservan el anterior en `colaboradores.correo_evaluador`. `periodos.service.js::activar()` resuelve el evaluador con un `JOIN` por ese correo, así que esas personas **no generan evaluación**. El aviso de no evaluables solo cuenta `correo_evaluador IS NULL`, de modo que tampoco aparecen ahí, aunque el comentario del código afirma lo contrario.
  - Cuándo se dispara: con el paso 1 de esta tarea, los 26 evaluados de `1710001719` quedaron en ese estado.
  - Pendiente de decisión.
---

## 2026-10-29 — El evaluador cambia de correo: sus evaluados lo siguen, y «evaluador no válido» como motivo de no evaluable

### Problema
`colaboradores.correo_evaluador` señala al evaluador **por su correo**. Cuando el evaluador cambiaba de correo, sus evaluados seguían apuntando al anterior y pasaban dos cosas:
- `activar()` no les generaba evaluación, porque une por ese correo;
- el aviso de no evaluables tampoco los nombraba, porque solo contaba `correo_evaluador IS NULL`, aunque su comentario decía lo contrario.

Además, si otra cuenta recibía después el correo viejo, heredaba a esos evaluados. Se manifestó al cambiar el correo de `1710001719`: sus 26 evaluados quedaron fuera.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Capa 1: seguir el cambio | `asignaciones.service::seguirCambioDeCorreo`, en la misma transacción y después de escribir el correo. Cada evaluado pasa por `aplicarEvaluador`, con bitácora y propagación al período activo, más un resumen `seguir_cambio_correo_evaluador` | Pedido; un solo núcleo para todos los caminos |
| Quién lo llama | `usuarios.service::actualizar` (usuarios y administradores) y `replica.service::aplicarPlan` (CSV y sincronización, paso 2b, después de las asignaciones explícitas del archivo) | Son los únicos caminos que reescriben el correo de una cuenta existente (punto 4) |
| Cuenta que ya no puede evaluar | El puntero la sigue igual, sin `aplicarEvaluador`, con su bitácora; esos evaluados quedan como «evaluador no válido» | `aplicarEvaluador` la rechazaría y el cambio de correo fallaría por algo ajeno. Dejar el puntero en el correo viejo permitiría que otro lo heredara |
| Réplica: plan y huella | El plan fija `evaluados_siguen` y `evaluaciones_por_seguimiento`, con aviso en la vista previa. Al aplicar, si se arrastra a otros o se mueven otras evaluaciones, se revierte todo | Igual que CSV-V01 y CE-02: confirmar no puede hacer más que lo visto |
| Capa 2: motivo nuevo | `evaluador_no_valido`: el correo no es de una cuenta activa con permiso de evaluar, o es el de la propia persona. Precedencia sin formato > formato inactivo > sin evaluador > evaluador no válido. La función pura falla cerrada | Pedido; nadie queda fuera sin aparecer en el aviso |
| Una sola condición SQL | `colaboradores.repo.js::condicionEvaluadorValido`. La usan el JOIN del INSERT de `activar()`, el aviso (negada) y la pantalla de Asignaciones (`evaluador_valido`) | El INSERT y el aviso son complementos exactos por construcción |
| Concurrencia (CE-01, CE-04) | Un cambio de correo en Usuarios toma `replica.bloquearColaboradores` (períodos y luego la tabla, con `lock_timeout` → 409) antes de escribir, y relee el correo bajo bloqueo | Dos cambios seguidos dejaban a los evaluados en el correo intermedio; dos evaluadores mutuos podían interbloquearse |

### Alternativas descartadas
- **Guardar la cédula del evaluador en la asignación futura:** elimina la herencia por correo de raíz, pero cambia el esquema y todos los consumidores de `correo_evaluador`. Queda como opción para CE-03.
- **Que el cambio de contacto nunca reasigne el período activo:** contradice el pedido («por aplicarEvaluador, con propagación»). Se optó por declararlo en el plan (CE-02).

### Contrapartidas
- **Cambio de comportamiento en `activar()`:** un evaluador **inactivo o sin permiso** ya no genera evaluaciones que nadie podía hacer; esas personas se informan como «evaluador no válido».
- **Autoevaluación:** quien se tenía a sí mismo como evaluador también queda fuera; `aplicarEvaluador` ya lo prohibía.
- **Usuarios:** un cambio de correo serializa con la carga y la sincronización, y espera como mucho 5 s; si no, 409.

### Verificación
- **`npm test`: 1122/1122 en 36 suites** (antes 1099):
  - `seguirCorreoEvaluador.test.js` (12): el núcleo, los dos llamadores de Usuarios, el bloqueo antes de escribir con relectura, y los 409;
  - casos nuevos del plan y de la réplica: lista y huella, asignación explícita, fila rechazada, CE-02 y la invariante;
  - la regla pura con el motivo nuevo;
  - los mocks de `colaboradores.repo` ganan la condición nueva.
- **`npm run test:rbac`: 520/520** (antes 515). `evaluador.pg.mjs`, contra PostgreSQL real:
  - cambiar por la API el correo de un evaluador con 15 evaluados: los 15 lo siguen y queda la bitácora;
  - un evaluado nuevo de ese evaluador recibe su evaluación al activar, evaluada por él por cédula;
  - un correo huérfano no genera evaluación y aparece nombrado como «evaluador no válido» en la respuesta, en la bitácora y en Asignaciones. Fueron 2: el de la prueba y un huérfano que dejaron otras pruebas.
- **`npm run build`**: correcto.
- **Reparación de desarrollo (punto 3):** los 26 evaluados de `1710001719` pasaron de `xavier.torres287@tipti.market` a `evaluador@tipti-evaluacion.com` con el núcleo nuevo. Quedaron 26 `asignar_evaluador`, el resumen y un `reparar_evaluados_correo`. Después no queda ningún evaluador no válido en la base de desarrollo.
- Sin cambios de `schema.sql` ni de `seed.py`.

### Revisión independiente (Codex CLI)
- **Primera ronda** (`docs/revisiones/2026-10-29-correo-evaluador.md`): 4 hallazgos, 2 altos y 2 medios.
- **Segunda ronda**, solo de las correcciones (`…-verificacion.md`): sin hallazgos.

| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| CE-01 (media): el correo anterior se leía fuera de la transacción; dos cambios seguidos dejaban a los evaluados en el intermedio | Confirmado | Bloqueo de la carga CSV y relectura bajo bloqueo | Unitario: usa el correo releído y bloquea antes de escribir |
| CE-02 (alta): el seguimiento podía mover evaluaciones activas que no estaban en el plan ni en la huella, y el resumen contaba 0 | Confirmado | `evaluaciones_por_seguimiento` en el plan y en la huella, con aviso; invariante y suma | Unitario (huella, aviso, casos sin movimiento) y servicio (se mueve y cuenta 1) |
| CE-03 (alta): un alta o un correo destino hereda punteros huérfanos sin asignación explícita | Confirmado | Decidido: opción (a), ver «Ajuste CE-03» abajo | Ver abajo |
| CE-04 (media): interbloqueo entre dos evaluadores mutuos que cambian de correo a la vez | Confirmado (inferido) | El mismo bloqueo de tabla que CE-01: los cambios de correo se serializan | Unitario: orden de bloqueo y 55P03/40P01 → 409. **Sin prueba de concurrencia en PostgreSQL** |

### Hallazgos no buscados
- **El INSERT de `activar()` generaba evaluaciones para evaluadores inactivos o sin permiso** (unía solo por correo). Nadie podía completarlas. Queda corregido por la misma condición.
### Ajuste CE-03: nadie ocupa un correo con evaluados huérfanos (decisión 2026-10-29, opción a)
**Problema.** Un evaluado «huérfano» tiene en `correo_evaluador` un correo que no es de ninguna cuenta. Si una cuenta ocupaba ese correo (alta o cambio de correo), pasaba a evaluarlo sin que nadie lo decidiera, porque la evaluabilidad se resuelve por correo.

| Decisión | Resuelto como | Por qué |
|---|---|---|
| Regla | Ocupar un correo con huérfanos se **rechaza**. En Usuarios y Administradores, crear o cambiar el correo da 400 con `detalle.evaluados_huerfanos`. En CSV y sincronización, la fila se rechaza con la lista. En ambos casos se indica reasignarlos primero desde Asignaciones | Decisión (a) |
| Una sola regla | Texto: `evaluabilidad.util.js::mensajeEvaluadosHuerfanos`. Consulta: `asignaciones.service::evaluadosHuerfanosDe` / `rechazarSiHuerfanos`. Planificador: dentro del bucle de validación, para respetar las cascadas | Un solo mensaje y una sola definición |
| Exención en la réplica | Solo exime asignarle al huérfano **otro** evaluador en una fila válida del archivo. Repetir el mismo correo huérfano no cuenta | La fuente corporativa repite el evaluador de todos en cada sincronización: si repetirlo eximiera, la regla no protegería nada |
| Alta manual (HC-01) | Va en una transacción, bajo el mismo bloqueo (`replica.bloquearColaboradores`), y lee, comprueba e inserta con el client de esa transacción (`porCorreo` y `crear` aceptan `cliente`) | En autocommit, un cambio de correo simultáneo podía dejar un evaluado nuevo apuntando al correo viejo, y otra alta podía heredarlo |
| Datos de muestra (HC-02) | El generador comprueba sus correos **antes** de escribir nada; si alguno tiene huérfanos, 409 | No es transaccional: no puede quedar a medias |

**Deuda planificada (opción c): guardar la CÉDULA del evaluador en la asignación futura.**
- **Por qué es la solución de fondo:** `colaboradores.correo_evaluador` señala a la persona por su contacto. Las tres defensas de hoy existen solo por eso:
  - seguir el cambio de correo;
  - «evaluador no válido»;
  - rechazar la ocupación de correos huérfanos.
- **Qué cambia con ella:** con `cedula_evaluador` (FK a `colaboradores`), la identidad no dependería del contacto, como ya ocurre en `evaluaciones` e `historial_reasignacion`, y esas defensas sobrarían.
- **Por qué no ahora:** cambia el esquema y a todos los consumidores de `correo_evaluador`: activación, Asignaciones, CSV, sincronización, la fuente corporativa (que identifica al evaluador por correo) y el frontend.

Queda registrada en `CLAUDE.md`.

**Verificación.**
- **`npm test`: 1135/1135 en 36 suites.** Se añadieron:
  - casos CE-03 del planificador: alta, cambio de correo y sincronización, exención, repetición que no exime, cascada;
  - el servicio con CSV y sincronización;
  - Usuarios y Administradores al crear y al cambiar el correo, con la comprobación bajo el bloqueo y nada escrito;
  - HC-01: el alta transaccional y con el client de la transacción;
  - HC-02: el generador, 409 sin escribir.

  Se ajustaron `revocacion.test.js` (la invalidación ahora va después del COMMIT del alta) y `cuentas.test.js` (el alta recibe el client).
- **`npm run test:rbac`** (cifra en la sección «Verificación final» de abajo). La parte E de `evaluador.pg.mjs` prueba los tres caminos contra PostgreSQL real con un huérfano real:
  - crear en Usuarios y en Administradores da 400 con la lista y no se crea nada;
  - cambiar un correo hacia el huérfano da 400 y el correo no cambia;
  - un alta por CSV deja la fila rechazada, nombrando al huérfano.
- **Dos pruebas e2e ajustadas.**
  - **Migración de la outbox.** Su preparación renombraba cuentas por SQL y creaba otra con el correo viejo, al que aún apuntaba un evaluado: exactamente lo que CE-03 prohíbe. Ahora, al renombrar por SQL, también mueve los punteros, como hace la aplicación desde hoy.
  - **«Datos de muestra + sincronizar».** HC-02 cambió el orden de consumo de los aleatorios del generador, y una cédula de muestra coincidió con una de la fuente, que la trae inactiva: eso es una baja **explícita**, que la regla permite. La comprobación ahora se limita a los de muestra que la fuente no trae.

**Revisión independiente (Codex, una ronda, `docs/revisiones/2026-10-29-huerfanos-ce03.md`).** Al terminar, el script avisó de que Codex había cambiado `backend/tests/e2e/outbox.pg.mjs`. Era un **falso positivo**: ese archivo lo edité yo mientras corría la revisión, y el registro de Codex no tiene ninguna escritura suya.

| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| HC-01 (alta): carrera en el alta manual. Comprobaba, leía al evaluador y luego insertaba en autocommit, así que podía crear un huérfano nuevo y que otra alta lo heredara | Confirmado (reproducido con servicios reales y pausas deterministas) | Alta en transacción bajo el bloqueo común, con el client de la transacción | Unitario: orden de bloqueo, client y comprobación dentro. **Sin segunda ronda de Codex** (pedida una) y **sin prueba de concurrencia en PostgreSQL** |
| HC-02 (baja): el generador de datos de muestra ocupaba correos sin comprobar huérfanos | Confirmado | Comprobación previa, 409 sin escribir nada | Unitario. **Sin segunda ronda** |
### Verificación final de la tarea
- **`npm test`: 1135/1135 en 36 suites.**
- **`npm run test:rbac`: 523/523.** La parte H comprueba que los 242 de muestra que la fuente no trae siguen activos.
- **`npm run build`**: correcto.
- **Base de desarrollo:** sin evaluadores no válidos; los 26 evaluados de `1710001719` están reparados.
- **Esquema:** esta tarea no toca `schema.sql` ni `seed.py`. Sigue pendiente aplicar en otras bases la migración `2026-10-29-outbox-destinatario-no-permitido.sql`, de la tarea de destinatarios permitidos; la de desarrollo ya la tiene.
## 2026-10-29 — BM-01: un dato de muestra que trae la fuente deja de ser muestra

### Problema
Las bajas implícitas de la sincronización excluyen `es_muestra = true`: su ausencia en la fuente no dice nada. Pero una fila de muestra cuya cédula **sí** trae la fuente, y que la sincronización acepta, conservaba `es_muestra = true`. Desde ese momento es de la fuente, y si la fuente dejaba de traerla nunca se habría dado de baja.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Transición | Al aceptar la fila, la sincronización la pasa a `es_muestra = false`, igual que `csv → sincronizado`. Es un cambio `es_muestra` del plan: entra en la acción (`sin_cambios` pasa a `modificacion`), en la vista previa (`cambios`), en la huella y en `resumen.dejan_de_ser_muestra` | Desde la adopción la fuente es su verdad, también para darla de baja |
| Solo la sincronización | La carga CSV no la cambia, como tampoco cambia el origen. Una fila rechazada sigue siendo muestra | Un CSV no prueba que la persona esté en la fuente |
| Escritura | `replica.aplicarPlan` añade `es_muestra = FALSE` al UPDATE solo si el plan lo dice (`aplicar.deja_de_ser_muestra`) | El plan decide y la escritura no improvisa |
| Bitácora | `resumen.dejan_de_ser_muestra`, el evento `modificacion` con el campo `es_muestra` y, **entera**, la lista `dejan_de_ser_muestra` con las cédulas (también en la respuesta) | Los eventos se recortan a 50 (BM-R01): la lista completa garantiza que la bitácora diga quiénes fueron |
| Evaluaciones | No se tocan: las que el generador creó siguen con `evaluaciones.es_muestra = true` | Son puntajes sintéticos; reetiquetarlos los presentaría como reales |

### Alternativas descartadas
- **Rechazar la fila de muestra que trae la fuente:** dejaría a una persona real fuera de la sincronización hasta que alguien borrara a mano el dato de muestra.
- **Guardar todos los eventos en la bitácora:** cambiaba un recorte que ya existía y que no es de esta tarea; la lista dedicada resuelve lo que BM-01 necesita.

### Contrapartidas
- Una persona adoptada conserva sus evaluaciones de muestra en el histórico, marcadas como tales.

### Verificación
- **`npm test`: 1141/1141 en 36 suites.** Planificador: transición, acción, contador, huella, que sin la marca vuelve a ser baja implícita, y que el rechazo, el CSV y las demás filas no la llevan. Servicio: escritura, evento, bitácora y respuesta, y una segunda sincronización que ya no la trae y la da de baja. BM-R01: más de 50 eventos con la adopción fuera de ellos y su cédula en la lista.
- **`npm run test:rbac`: 524/524.** Nuevo en la parte H: una persona de la fuente insertada como muestra queda, tras sincronizar sobre PostgreSQL real, con `es_muestra = false`, cumple el predicado de las bajas implícitas, y su cédula figura en el evento, el resumen y `bitacora.detalle.dejan_de_ser_muestra`.
- **`npm run build`:** correcto (sin cambios de frontend).
- Sin cambios en `schema.sql`, `seed.py` ni migraciones.

### Revisión independiente (Codex, `docs/revisiones/2026-10-29-muestra-adoptada-bm01.md` y `-2.md`)
| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| BM-R01 (media): la bitácora recorta los eventos a 50, así que una adopción podía quedar sin identidad en la auditoría | Confirmado (reproducido con 51 eventos) | Lista completa `dejan_de_ser_muestra` en el detalle de la bitácora y en la respuesta | Servicio (52 eventos, la adopción fuera de los 50) y e2e (cédula en el detalle) |

Segunda pasada: sin hallazgos. Un script suyo con 54 adopciones, 5 fuera de los 50 eventos y 2 rechazos comprobó que la lista coincide exactamente con los UPDATE escritos.

### Hallazgos no buscados
- El recorte de eventos a 50 en la bitácora de la sincronización ya existía y sigue igual para el resto de eventos; solo las rechazadas y ahora las adopciones van enteras.

## 2026-10-29 — Base de pruebas mínima (seed `demo`), correos exactos de acceso y modelo preentrenado

### Problema
El desarrollo arrancaba casi vacío, y los datos venían de «Generar datos de muestra»: 292 colaboradores y evaluaciones aleatorias que además violaban las invariantes que añadirá el lote 1 de la auditoría (pesos 33,33 × 3, puntajes 5,01, competencias con decimales). Para las pruebas en vivo hacía falta una base pequeña, conocida y válida, con historia suficiente para la analítica. Y el Gmail del administrador solo podía entrar abriendo `gmail.com` entero.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Fuente de los datos | `backend/scripts/seed-demo.js` genera `db/seed/demo.json` y el CSV con el motor, las fechas (`periodo.util`) y los catálogos reales; `seed.py` solo inserta | Los puntajes «calculados por el motor» lo son de verdad, sin copiar la fórmula a Python |
| Pesos | Enteros que suman 100 (40/30/30, 50/30/20, 40/40/20 y 60/20/20) | Con pesos enteros, puntaje × peso / 100 es exacto a 2 decimales: el motor actual y el del lote 1 dan el mismo resultado |
| Trayectorias | El script elige puntajes enteros de objetivos y competencias que se acercan a la serie buscada; un test exige la etiqueta prevista con las reglas de `features.py` | 2 mejora, 2 estables, 2 declive y 1 irregular, comprobados y no supuestos |
| Cohortes | Niveles compartidos: Operativo 3, Supervisor 2 | El PDI y el Z-score comparan con el mismo nivel; con niveles distintos no habría brechas |
| Perfiles | `SEED_PERFIL` obligatorio: `demo` (desarrollo) o `e2e` (la base de siempre) | La e2e no cambia; un seed sin perfil no borra nada |
| D1, correos exactos | Una entrada de `dominios_correo` con `@` en medio admite solo ese correo, en login, alta, CSV y sincronización. Lo público y los mensajes muestran solo los dominios | Un Gmail entra sin abrir `gmail.com` |
| D2 | El Gmail sigue en `DEV_ADMIN_CORREO`, en `.env` | No queda en git |
| D3 | El evaluador tiene `ED-5A6` y lo evalúa el administrador, sin historia | No aparece como «sin formato» en cada activación |
| D4, modelo | Cohorte sintética determinista de 150 personas, solo en memoria; origen `sintetico_preentrenado` con nota; el Dashboard lo muestra (`GET /analitica/modelo`) | RF-08 exige 100 registros y no se baja el umbral |
| `modelo.py` | Solo se extrae `entrenar_con()` del cuerpo de `entrenar()`; `entrenar()` lo llama con los mismos argumentos | El lote 3 lo reescribirá; cambio mínimo y sin cambio de comportamiento |
| Días de activación | 60, documentado como configuración de demo | Activar 2026-Q4 en vivo durante noviembre |
| Generador | Fuera de la interfaz; la ruta solo con `DATOS_MUESTRA_HABILITADOS=1` (pila e2e); en producción el arranque falla | La e2e lo sigue usando para poblar su base |

### Alternativas descartadas
- **Calcular los puntajes en Python:** duplicaba el motor.
- **Abrir `gmail.com`:** el CSV y la sincronización aceptarían cualquier Gmail.
- **Bajar el umbral de RF-08:** cambia una regla del documento.
- **Insertar la cohorte sintética en la base:** contaminaría reportes y analítica con 150 personas inexistentes.

### Contrapartidas
- Los cohortes de una persona (Leader, Director) no tienen brechas en el PDI.
- La primera pasada del seed y las siguientes dejan el mismo contenido, pero la secuencia de `modelo_versiones` no se reinicia (v1, v2…).
- Si el preentrenamiento fallara, los datos ya quedaron confirmados: el seed no es atómico con el modelo.

### Verificación
- **`npm test`: 1257/1257 en 37 suites** (eran 1141). Nuevos:
  - `seedDemo.test.js` (89): archivos iguales a lo que genera el script, puntajes del motor, invariantes del lote 1, fechas, trayectorias y el CSV con la carga real (8 «sin cambios» sobre la base sembrada, 8 altas sin ellos, 8 rechazos sin formatos);
  - D1 en `dominios.test.js` y `auth.google.test.js`; el arranque con `DATOS_MUESTRA_HABILITADOS` en producción.
- **`npm run test:rbac`:** ver «Verificación final».
- **`npm run build`:** correcto.
- **Seed real sobre un PostgreSQL desechable** (no el de desarrollo):
  - 4 cuentas, 4 formatos, 7 empleados, 5 períodos cerrados y 35 evaluaciones;
  - cero violaciones en las consultas de invariantes;
  - modelo v1 con accuracy 0,9933 (150 registros sintéticos);
  - los 7 clasificados como previsto (2 mejora, 2 estable, 2 declive con atención prioritaria, 1 volátil);
  - PDI con brechas en las cohortes compartidas;
  - una segunda pasada deja la base igual.

### Revisión independiente (Codex, `docs/revisiones/2026-10-29-seed-demo.md` y `-2.md`)
| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| SD-01 (media): el GET público devolvía `actualizado_por` | Confirmado | Proyección explícita de campos públicos | `dominios.test.js` |
| SD-02 (media): el editor podía guardar la lista pública recortada y borrar los correos exactos | Confirmado | Sin la lista completa no se edita ni se guarda; reintento; una respuesta tardía no pisa | Reproducción con el componente real (no hay arnés de tests en el frontend) |
| SD-03 (media): la bitácora daba a RRHH los correos exactos de `editar_dominios` | Confirmado | Redacción en la lectura: dominios y cuántos correos | `dominios.test.js` |
| SD2-01 (baja): las respuestas de los PUT llevaban `actualizado_por` a `localStorage` | Confirmado | Toda respuesta de configuración va proyectada | `dominios.test.js`. **Sin tercera ronda** (máximo 2) |
| SD2-02 (media): `bitacora.usuario` muestra a RRHH el correo del actor, aunque sea un correo exacto | Confirmado; **aceptado** por decisión del usuario (opción a) | Sin cambio de código: se documenta que se protege la lista de acceso, no la identidad del actor, que RRHH audita por diseño | — |

### Hallazgos no buscados
- El PDI compara con la cohorte del mismo nivel: con niveles todos distintos, una base pequeña nunca muestra brechas.
- `String.replace` con un reemplazo de texto interpreta `$'` (el resto del archivo): una edición del SQL con `'@([^@]*)$'` corrompió `empresa.service.js` y se rehízo con reemplazo por función.

### Verificación final de la tarea
- **`npm test`: 1257/1257 en 37 suites.**
- **`npm run test:rbac`: 529/529** (290 de matriz sobre 61 rutas: `GET /config-empresa/dominios` solo superadmin y `GET /analitica/modelo` con `analitica.ver`), con el perfil `e2e` del seed y el generador habilitado solo en esa pila.
- **`npm run build`:** correcto.
- **Esquema:** sin cambios en `schema.sql` ni migraciones. **Sí cambia `seed.py`**: la base de desarrollo se reconstruye con `-v` (pendiente de que el usuario lo autorice).

## 2026-10-30 — Login por código de correo, configurable por instalación

### Problema
El único acceso real era Google. En desarrollo se entraba con un login simulado (correo sin credencial), que además se mostraba en la interfaz. La demo necesita entrar con los buzones de `tipti-evaluacion.com`, y cada instalación debe poder elegir su método.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Método por instalación | `AUTH_MODE` = `google` o `correo` en todos los entornos. Solo se montan las rutas del elegido; con `NODE_ENV=test`, las tres | Una puerta que no se usa no existe |
| Login simulado | Solo con `NODE_ENV=test` (Jest y la pila e2e). Fuera de test, `AUTH_MODE=dev` tumba el arranque con un mensaje que dice qué hacer | En desarrollo se entra como en producción |
| Método en la interfaz (L3) | `metodo_acceso` en `GET /config-empresa`; se retira `VITE_AUTH_MODE` | Frontend y backend no pueden discrepar |
| Envío (L1) | Directo por `correo.service`, en segundo plano tras el COMMIT; **no** por la outbox | La outbox guarda el cuerpo del mensaje (el código quedaría en claro), tarda hasta 10 s y sus reintentos no sirven para un código de 10 min |
| El código | HMAC-SHA256 de cédula, correo y código, con clave derivada de `JWT_SECRET` por HKDF (L2). Vence a los 10 min y admite 5 intentos (ambos con CHECK), sirve una vez, hay uno vigente por cuenta (índice único parcial) y se compara con `timingSafeEqual` | Con un millón de valores posibles, un hash sin clave se rompe sin conexión |
| Sin enumeración | `solicitar` responde 202 igual antes de mirar la base. `verificar` da el mismo 401, ejecuta las mismas 7 sentencias y tarda al menos 300 ms en todos los caminos, con un bloqueo consultivo por el correo enviado | Ni el cuerpo, ni el estado, ni el tiempo distinguen cuentas |
| Límites (L5) | Solicitar: 5 por hora por correo enviado y 20 cada 15 min por IP. Verificar: 10 cada 15 min por correo y 30 por IP. El limitador por IP y cuenta ya no se aplica a `/correo/*` | Iguales exista o no la cuenta, y sin un contador compartido por toda una oficina |
| Bitácora (L6) | `codigo_acceso_solicitado`, `codigo_acceso_enviado`, `codigo_acceso_no_enviado`, `login_correo` y `login_correo_fallido` con su motivo. Nunca el código; sin evento para correos sin cuenta | Auditable sin llenar la auditoría de correos ajenos |
| Arranque | En producción, `google` o `correo`. Con `correo`, un SMTP real (no de captura), autenticado y con el TLS de `revisarSmtp` | Sin correo real nadie podría entrar |

### Alternativas descartadas
- **Outbox con despacho inmediato:** guardaría el código en claro.
- **Secreto propio para el HMAC:** un secreto más que gestionar; la derivación por HKDF ya separa las claves.
- **Mantener `FOR UPDATE` sobre la cuenta:** su espera delataba las cuentas existentes (LC2-01).

### Contrapartidas
- Sin reintentos de envío: si el SMTP falla, se pide otro código a los 60 s.
- Limitadores en memoria (por proceso), como los existentes.
- Cambiar de método no revoca las sesiones abiertas.
- Cada verificación tarda al menos 300 ms.

### Verificación
- **`npm test`: 1309/1309 en 39 suites.** Son nuevos `codigoAcceso.util.test.js` y `loginCorreo.test.js`. Este usa una base simulada con la tabla y el reloj, y cubre:
  - la respuesta idéntica;
  - el hash;
  - el reenvío, los intentos y el vencimiento;
  - la revalidación de la cuenta y el correo ligado al código;
  - los límites por HTTP;
  - las mismas sentencias en todos los caminos;
  - el tiempo mínimo y el error `55P03`.

  Además cambian los tests de rutas, arranque y permisos.
- **`npm run test:rbac`: 543/543** (63 rutas). `e2e/correo.pg.mjs`, contra PostgreSQL real, comprueba:
  - el flujo completo;
  - el índice de un código vigente (23505);
  - que un código no se reutiliza, que se agota a los 5 intentos y que vence;
  - que tres verificaciones simultáneas dan una sola sesión;
  - que un código que vence mientras se espera el bloqueo no entra;
  - que, con la tabla de colaboradores bloqueada, verificar no espera;
  - que `analytics_ro` no tiene acceso (42501);
  - que la respuesta HTTP es idéntica para una cuenta activa, una inexistente y una inactiva.
- **`npm run build`:** correcto.
- **Migración `2026-10-29-codigos-acceso.sql`:** aplicada dos veces sobre una base creada con el `schema.sql` de `HEAD`, sin error. Quedan 6 constraints y 2 índices; `app_rw` tiene SELECT, INSERT, UPDATE y DELETE, y `analytics_ro` no tiene permisos.

### Revisión independiente (Codex, `docs/revisiones/2026-10-29-login-correo.md` y `2026-10-30-login-correo.md`)
| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| LC-01 (media): verificar hacía 2 consultas sin cuenta y 4 con cuenta | Confirmado | Las mismas 7 sentencias en todos los caminos y un mínimo de 300 ms | Unitario (sentencias idénticas en 6 caminos; tiempo mínimo) |
| LC-02 (media): el vencimiento usaba `now()`, la hora de inicio de la transacción | Confirmado | `clock_timestamp()` tras los bloqueos, y otra vez al consumir; `lock_timeout` de 5 s | Unitario y **e2e real** (vence durante la espera: 401) |
| LC-03 (media): un `AUTH_MODE` con espacios pasaba el arranque sin montar ninguna ruta | Confirmado | Se normaliza una sola vez, en `env.js` | `auth.rutas.test.js` |
| LC2-01 (media): con la fila de la cuenta bloqueada, la espera superaba el mínimo y delataba la cuenta | Confirmado | Bloqueo consultivo por el correo enviado; la cuenta se lee sin bloquearla | Unitario (ninguna sentencia `FOR UPDATE` sobre colaboradores) y **e2e real** (con la tabla bloqueada, verificar no espera). **Sin tercera ronda** (máximo 2) |
| LC2-02 (media): con `" google "` se saltaba la exigencia del client ID | Confirmado | La validación usa el modo normalizado | `config.validar.test.js`. **Sin tercera ronda** |

### Hallazgos no buscados
- **`42P08` de PostgreSQL:** si el mismo parámetro se usa como valor de una columna y en una comparación, PostgreSQL deduce tipos distintos. La base simulada de Jest no podía verlo; lo encontró la e2e, y se resolvió con tipos explícitos.
- **La e2e de sincronización es intermitente.** El generador de muestra, que es aleatorio, a veces produce un evaluador que la fuente simulada trae inactivo o con el correo de otra persona, y la sincronización rechaza en cascada a sus evaluados. Pasó en 2 de 5 corridas, sin relación con esta tarea. Se añadió un diagnóstico que imprime los rechazos raíz. La solución de fondo, un generador con semilla en la e2e, queda pendiente.
- **`.env` de desarrollo:** tiene `AUTH_MODE=dev`. Al reconstruir, el arranque fallará con un mensaje que pide `AUTH_MODE=correo`.

### Verificación final de la tarea
- `npm test` 1309/1309; `npm run test:rbac` 543/543; `npm run build` correcto.
- **Cambia `db/schema.sql`** (tabla `codigos_acceso`) y hay una migración nueva. Las bases existentes necesitan `2026-10-29-codigos-acceso.sql`; la de desarrollo se reconstruye con `-v`, pendiente de aprobación.

## 2026-10-30 — Generador de muestra determinista en la pila e2e

### Problema
La comprobación de la sincronización de la e2e fallaba de forma intermitente: en 2 de 5 corridas. El generador de muestra (292 colaboradores aleatorios) a veces producía un evaluador que chocaba con uno de la fuente simulada (inactivo, o con el correo de otra persona), y la sincronización rechazaba en cascada a sus evaluados.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Semilla | `DATOS_MUESTRA_SEMILLA` (entero). Con ella, todo el azar del generador sale de `mulberry32`, que se reinicia en cada `generar()`; sin ella, sigue siendo `Math.random` | Mismos datos en cada corrida |
| Dónde | Solo `docker-compose.e2e.yml` (`20261030`). El generador ya solo existe en esa pila (`DATOS_MUESTRA_HABILITADOS`) | No cambia nada fuera de la e2e |

### Alternativas descartadas
- **Filtrar los choques en la prueba:** ocultaría el caso en vez de fijarlo.

### Contrapartidas
- La e2e ya no explora datos distintos en cada corrida. Para explorar otros, basta con cambiar la semilla.

### Verificación
- **`npm test`: 1311/1311 en 40 suites.** Nuevo `datosMuestra.semilla.test.js`: con la misma semilla, la misma lista de 292 correos dos veces; con otra semilla, otra lista; sin semilla, `Math.random`.
- **`npm run test:rbac` tres veces seguidas: 543/543, 543/543 y 543/543.**
- Sin cambios de esquema ni de seed.


## 2026-10-29 — LOTE 1: integridad de cálculos, captura y cierre

Commit: '(este)' pendiente; **sin commit por instrucción del usuario**. Revisión independiente pendiente por otro agente antes de integrar.

### Problema
M01–M08, B01, B04 y D04 de la auditoría lógica: pesos inválidos y redondeos producían resultados fuera de escala; faltaban controles de metas/tipos/textos, agrupamientos seguros, congelación de pendientes y coherencia SQL del snapshot.

### Decisiones tomadas

| Decisión | Resuelto como | Por qué |
|---|---|---|
| Pesos | Cada objetivo finito en (0,100], suma exacta de 10.000 centésimas para lista; borrador no supera 100 | Evitar ponderaciones inválidas sin tolerancias divergentes |
| Decimales | Normalización previa, mitades alejándose de cero, contribuciones con cuatro decimales y redondeo por agregado; final desde secciones internas | Persistir y calcular sobre los mismos valores, sin 5,01 por suma de redondeos |
| Metas/textos | Orden estricto por sentido, nulos en borrador, negativos válidos y límites aprobados | Rechazar datos inválidos sin prohibir resultados negativos legítimos |
| Cierre | Período antes de evaluación, pendientes cerradas congeladas; H8 conserva sello y traza | Serializar cierre/escritura y mantener correcciones autorizadas |
| Booleanos | JSON estricto en API/servicios/repositorio; confirmar solo con true | Evitar que strings activen estados o confirmen cierres |
| Base | CHECK, FK compuesta y migración transaccional idempotente que lista violaciones y aborta | Reforzar invariantes sin saneamiento silencioso de históricos |
| Verificación | PostgreSQL desechable en 127.0.0.1:55439; revisión externa pendiente | Respetar aislamiento de la base compartida y el proceso solicitado |

### Alternativas descartadas
- Clamp para ocultar puntajes inválidos; tolerancia de medio punto porcentual; sumar contribuciones redondeadas a dos decimales.
- Bloquear correcciones selladas H8 por el estado del período.
- Sanear datos legados automáticamente, destruir volúmenes del proyecto o ejecutar el revisor automático, prohibido expresamente en esta tarea.

### Contrapartidas
- Los datos legados incompatibles impiden migrar y exigen resolución explícita; no se recalculan resultados oficiales.
- El espejo frontend se conserva mediante pruebas de paridad. Los borradores permiten suma incompleta, pero cada objetivo debe tener texto y peso válido para guardarse.
- F01–F04 (autosave) siguen fuera de alcance. Pendientes de navegador y concurrencia ampliada constan en el informe.

### Verificación
- npm.cmd test -- --runInBand: **39 suites, 1.223/1.223 tests**, salida 0, con cobertura (29,507 s).
- npm.cmd run build: aprobado, **851 módulos**, salida 0 (2,58 s); avisos existentes de CJS y bundle grande.
- node backend/tests/e2e/lote1.pg.cjs: **29 comprobaciones** reales en PostgreSQL desechable, salida 0. Esquema nuevo, migración de esquema anterior con datos, idempotencia, lista de violaciones/rollback, guardado estable y cierre/escritura serializados.
- HTTP Express/Supertest con base simulada y pruebas de paridad FE/BE; no equivalen a navegación ni a autenticación de extremo a extremo.
- git diff --check correcto. No se ejecutó test:rbac ni scripts/revisar-con-codex.ps1. No se cambió main ni se aplicó la migración a la base compartida.
- **schema.sql modificado**, seed.py sin cambios; se incluye db/migraciones/2026-10-29-lote1-integridad.sql para conservar bases existentes.

### Hallazgos no buscados
- El generador repartía 33,33 tres veces (99,99); el último objetivo ahora recibe el residuo y su final usa el motor común.
- JSON con literales NaN/Infinity llegaba como error de parsing: se traduce a 400 sin exponer el cuerpo. El tratamiento general de B03 sigue fuera de alcance.
- Revisión independiente sin ejecutar por instrucción expresa; sin veredicto aún. Tabla hallazgo → corrección → test y cambios por archivo en docs/revisiones/2026-10-29-lote1-resultado.md.

### Correcciones tras la revisión independiente del LOTE 1

Se leyó completo `2026-10-29-lote1-revision.md`. Por instrucción del usuario se corrigieron R1–R10 en la misma rama, sin ejecutar el revisor automático ni test:rbac y **sin commit**.

| Decisión | Resuelto como | Por qué |
|---|---|---|
| R3 | Final desde subtotales redondeados/persistidos | El documento debe cuadrar: 1,15/2,54 con 80/20 da 1,43 |
| R1/R2 | Período → colaboradores → evaluación al marcar lista; período activo FOR SHARE antes de reasignar; SQLSTATE 40P01/55P03 → 409 reintentable en evaluaciones | Evitar el ciclo de outbox con réplica y conservar el evaluador histórico al cerrar |
| R5/R6 | Configuración validada antes de generar períodos; nombre y peso restante antes de añadir un objetivo | Evitar 500 por configuración incompleta y filas nuevas inválidas que bloquean el guardado |
| R4/R7–R10 | Diagnóstico/decisiones de migración, H8 en ambos estados, estilo coherente, CHECK junto a su tabla, ponderado a cuatro decimales y mensaje único | Hacer operables y explicables las reglas sin alterar silenciosamente datos históricos |

Verificación: **1.232/1.232 tests, 40 suites**, con cobertura; build **852 módulos**; arnés PostgreSQL aislado en 55439: **35 comprobaciones**, incluidas las sondas reales R1/R2 (cero reasignadas tras el cierre) y equivalencia de constraints esquema/migración. Tabla R1–R10 → corrección → prueba en «Correcciones tras la revisión» de `docs/revisiones/2026-10-29-lote1-resultado.md`.

Pendientes: verificación independiente de las correcciones, navegador/PDF visual, estrés concurrente y diagnóstico operativo de datos reales. No se aplicó la migración a la base compartida ni se alteró su contenido. No se hicieron nuevas revisiones automáticas; el informe original sigue siendo el del otro agente.

## 2026-10-30 — LOTE 1, tercera entrega: main, bloqueo de asignaciones y formulario inline

Commit: '(este)' pendiente, **sin commit por instrucción expresa**. Sin revisor automático ni test:rbac.

### Problema
La segunda ronda encontró R2-a (formato bloqueaba colaboradores antes del período frente a reactivación), R6-a/R6-b (diálogos nativos y errores de alta ocultos) y un resto de R10. Main añadió seed de demo, login por correo y después el generador determinista.

### Decisiones tomadas

| Decisión | Resuelto como | Por qué |
|---|---|---|
| Integración | Avance rápido a 281c9dd y luego 1f51743, guardando/reaplicando cambios locales; catálogos/escala/login/azar de main y validaciones del lote conservados | Integrar ambos trabajos sin crear un commit ni perder código local |
| R2-a | Bloquear período activo antes de cualquier fila en ambos núcleos y masivas; Usuarios lo toma al inicio de la transacción si toca asignaciones; activar traduce 40P01/55P03 a 409 | Mantener un orden común y evitar el ciclo P3b |
| R6-a/b | Alta inline con nombre, peso restante y error propio junto al botón; reapertura inline sin diálogos nativos | Validación visible y accesible, sin filas nuevas inválidas |
| R10 | Texto único de motivo de reapertura de período | Mismo resultado para vacío, espacios, nulos o tipo no admitido |
| Demo | Regenerar con motor actual y cargar el JSON sin alterar valores en PostgreSQL aislado | Verificar integridad y trayectorias con datos persistidos |

### Alternativas descartadas
- Sobrescribir uno de los lados del merge, commitear para poder fusionar o ejecutar test:rbac.
- Mantener window.prompt, mezclar errores de alta con el estado del autosave o cambiar trayectorias del seed para pasar tests.

### Contrapartidas
El alta es local hasta Añadir; Cancelar no guarda cambios. Las validaciones del navegador se probaron con API simulada. La carga Node del JSON prueba esquema/datos, no el entrenamiento Python del seed.

### Verificación
- **1.409/1.409 tests, 44 suites**, con cobertura; incluye seedDemo y login por correo.
- Build: **852 módulos**, salida 0.
- Arnés PostgreSQL: **39 comprobaciones**, con P3b directo y mediante usuarios.actualizar real; ambos terminan sin 40P01.
- Demo en PostgreSQL desechable: **19 CHECK, cero violaciones**, 35 evaluaciones, 105 objetivos, 336 competencias; etiquetas 2 mejora / 2 estable / 2 declive / 1 volatil conservadas.
- Edge headless: **8 comprobaciones**; errores visibles, alta/cancelación/reapertura y cero diálogos nativos.
- Sin rutas en conflicto ni errores en git diff --check. No se aplicó la migración a la base compartida.

### Hallazgos no buscados
Main avanzó durante la entrega con el generador determinista; se integró y pasó su suite. La regeneración de demo es idéntica a main: los pesos enteros y la política de subtotales redondeados ya coinciden. Las resoluciones por archivo y límites de la verificación constan en «Tercera entrega» de `docs/revisiones/2026-10-29-lote1-resultado.md`. Revisión independiente de las correcciones pendiente; sin commit.

## 2026-10-30 — Los selectores de competencias muestran el puntaje guardado

### Problema
En las evaluaciones con competencias calificadas, la pestaña Competencias mostraba «—» en todos los selectores. Ocurría en las cerradas (por ejemplo, la evaluación 22, con un puntaje de competencias de 3,79) y en las que están en curso al recargar. La API devuelve los `NUMERIC(3,1)` como texto (`"4.0"`), y el selector comparaba ese texto con las opciones `"1"`…`"5"`, así que ninguna coincidía. Diagnóstico: `docs/revisiones/2026-10-30-bug-competencias.md`. Venía del primer commit; no lo introdujeron el lote 1 ni el seed.

### Decisiones tomadas
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Dónde corregir | En el selector (opción A): función pura `valorSelector` en `frontend/src/puntajes.js` | Mínima y local; no cambia el contrato de la API |
| Decimales válidos (BC-01) | `opcionesPuntaje`: si el puntaje guardado no es un entero de 1 a 5 (el contrato admite un decimal, como 3,5), el selector añade esa opción en su lugar, sin redondear | Si no, se vería vacío y el evaluador podría «completarlo» con un entero |

### Alternativas descartadas
- **Que el repositorio devuelva números:** cambia el contrato de la API para todos sus consumidores.
- **`setTypeParser` global:** convertiría todos los `NUMERIC` de toda la aplicación, demasiado alcance para este bug.

### Verificación
- **`npm test`: 1421/1421 en 45 suites.** Nuevo `valorSelector.test.js`, que carga el módulo REAL del frontend. Cubre `"4.0"`, `4`, `"4"`, `null` y los casos límite; la opción de 3,5 en su lugar; y que el formulario usa las dos funciones.
- **`npm run build`:** correcto; frontend de desarrollo reconstruido.
- **API real de desarrollo** (dentro del contenedor del backend):
  - **Evaluación 22:** 24 ítems llegan como `"5.0"`, `"4.0"`…; antes quedaban 24 selectores vacíos y ahora ninguno.
  - **Evaluación 36 (2026-Q4, en curso):** se calificaron sus 24 ítems y se volvió a leer (como al recargar). Ningún selector vacío y todos muestran exactamente lo calificado.

### Revisión independiente (Codex, `2026-10-30-bug-competencias-2.md` y `-3.md`)
| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| BC-01 (media): un puntaje decimal válido (3,5) seguía sin opción | Confirmado | `opcionesPuntaje` añade su opción, sin redondear | `valorSelector.test.js` (BC-01) |

Segunda pasada: sin hallazgos.

### Hallazgos no buscados
- La evaluación 36 de desarrollo (Andrés Cevallos Vega, 2026-Q4) quedó con sus competencias calificadas por la verificación.

## 2026-10-30 — Paquete de interfaz simple

Commit '(este)'. Rama feat/interfaz-simple; implementada por Codex, revisión independiente de Claude (ver al final de esta entrada).

### Problema
La configuración de frecuencia/días y la asignación masiva recargaban la interfaz. Faltaba una excepción explícita para quien encabeza la organización: no debía aparecer como pendiente de formato ni recibir evaluaciones, aunque sí evalúe a otros.

### Decisiones tomadas

| Decisión | Resuelto como | Por qué |
|---|---|---|
| Frecuencia/días | Retirar controles de interfaz; conservar backend, plazos y snapshots | Simplificar la operación sin eliminar cadencias ni analítica adaptativa |
| Asignaciones | Tabla, búsqueda, filtro y editor individual con guardado conjunto transaccional | Evitar guardados parciales y mantener la carga CSV como flujo masivo |
| Cima | Booleano persistido, permiso exclusivo de admin y motivo auditado en la misma transacción | Distinguir una exclusión deliberada de una asignación incompleta |
| Concurrencia | Marcado y activación comparten bloqueo consultivo; edición respeta período → colaboradores → evaluaciones | Impedir generar una evaluación mientras se confirma la exclusión |
| Históricos | 409 al marcar con evaluación activa; conservar evaluaciones anteriores | Evitar borrar u ocultar resultados al cambiar la condición de una persona |
| Demo | Gerente General evaluador y no sujeto; evalúa al evaluador existente | Mostrar la jerarquía solicitada sin usar al admin como jefe demo |

### Alternativas descartadas
Inferir la excepción por cargo/correo, permitir escribirla desde CSV/sincronización, borrar evaluaciones existentes o encadenar dos PATCH independientes para guardar formato/evaluador.

### Contrapartidas
Las APIs de frecuencia y asignación masiva conservan su RBAC aunque ya no tengan controles de interfaz. La marca se guarda separadamente de las asignaciones, con motivo propio. La migración no marca personas ni instala datos de demo en una base existente.

### Verificación
- Backend: **1431/1431 pruebas, 45/45 suites**, con cobertura.
- Frontend: build aprobado, **852 módulos**.
- PostgreSQL desechable propio en **127.0.0.1:55447**: **18/18 comprobaciones**, con migración, rollback, RBAC real, conservación de marca por CSV y ambas carreras marcado/activación. Contenedor eliminado al terminar.
- Edge headless sobre bundle compilado y API simulada: **9/9 comprobaciones**.
- Seed y matriz RBAC regenerados; git diff --check aprobado.
- No test:rbac, no scripts/revisar-con-codex.ps1, no revisión independiente propia, no commit. FormularioEvaluacion.jsx, motor y analítica intactos.
- **schema.sql y seed.py modificados**; migración idempotente para conservar bases existentes. No se aplicó a la base compartida.

### Hallazgos no buscados y pendientes
Los primeros fallos del arnés PostgreSQL eran del fixture (config incompleta, orden esperado, método HTTP); se corrigieron y el escenario completo pasó desde una base vacía. No se ejecutó el seed/entrenamiento Python completo ni una e2e con autenticación real en navegador. Pendientes revisión independiente del otro agente y aceptación visual tras integrar. Cambios por archivo, comandos, cifras y límites en docs/revisiones/2026-10-30-interfaz-simple-resultado.md.

### Revisión independiente (2026-10-31)

Revisor: Claude, que no implementó la rama. Informe completo: `docs/revisiones/2026-10-30-interfaz-simple-revision.md`.

| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| IS-R04: rutas `PATCH /asignaciones/:cedula/datos` y `/no-sujeto-evaluacion` sin clasificar en la e2e de RBAC (que aborta ante un endpoint de escritura sin estrategia) | Confirmado, alto | Ambas en `CUERPO_VACIO_INOCUO` (400 por contrato con `{}`) | `permisos.test.js`: espejo de la clasificación en `npm test` (falla sin la corrección) |
| IS-R03: un único aviso, debajo del botón de la marca, y editor debajo de una tabla de cientos de filas | Confirmado, medio | Aviso por operación junto a su botón (`role="alert"`, `ok`/`error`); editor antes de la tabla con `scrollIntoView` | Navegador: editor antes de la tabla; error dentro de su formulario |
| IS-R01: `guardar` auditaba un cambio inexistente si el formato traía espacios o el correo otras mayúsculas | Confirmado, bajo | Comparación normalizada como en los núcleos | `interfazSimple.test.js`, 3 casos |
| IS-R02: clave del bloqueo consultivo duplicada en dos servicios | Confirmado, bajo | `colaboradores.repo.js::bloquearSujetos` | `interfazSimple.test.js`: definición única en `src/` |

Sin hallazgos en: la marca en todos los caminos que cuentan sujetos (los demás parten de evaluaciones existentes), DRY de `aplicarFormato`/`aplicarEvaluador`, orden de bloqueos período → colaboradores → evaluaciones con `lock_timeout` antes del consultivo, 409 y VA-01, migración idempotente igual a `schema.sql` (sin funciones: S1 no aplica) y seed (gerente → evaluador, nadie se autoevalúa, solo cambian dos filas de `demo.json`).

Cambios de comportamiento aceptados: el INSERT de `activar()` usa `SUJETO_EVALUACION` (también excluye cuentas de administración, como ya hacía el aviso) y `activar()` espera como máximo 5 s por un bloqueo (409 reintentable).

Verificación tras las correcciones: **1436/1436 tests, 45 suites**; build **852 módulos**; Edge headless **10/10**; **`npm run test:rbac`: 553/553** (300 de matriz sobre 65 rutas, 253 de reglas), con las rutas nuevas en 200 para admin, 403 para superadmin, evaluador y lectura, y 401 sin sesión. Arnés `interfazSimple.pg.cjs` repetido ya con `bloquearSujetos`, en un contenedor desechable propio (`postgres:16-alpine`, base `tipti_ui_simple`, solo en `127.0.0.1:55447`, sin volumen, operaciones con `app_rw`): **18/18 comprobaciones**, incluidas las dos carreras marcado/activación, la reversión conjunta de formato y evaluador, y la de marca y bitácora. Contenedor eliminado al terminar.

`CLAUDE.md` actualizado: la marca entra en la regla de evaluabilidad (precedencia sobre las carencias) y en el párrafo de cuentas de sistema (solo admin, motivo y bitácora, 409 con evaluación activa, caminos que no pueden escribirla, `bloquearSujetos`).

Quedó pendiente: la verificación manual en la app de Codex de los hallazgos de base de datos (la prevé `CLAUDE.md`; el arnés la cubre en parte), el caso límite «reabrir un período cerrado con evaluación de una persona marcada» (documentado, no corregido) y `asignarFormatoMasivo` sin pasar por `aplicarFormato` (anterior a la rama).

## 2026-10-31 — Objetivos simplificados con precarga

### Problema
El evaluador llenaba nueve campos por objetivo, entre ellos el mínimo y el supera, que casi siempre son un porcentaje fijo de la meta. Cada período empezaba además con los objetivos vacíos, aunque suelen repetirse.

### Decisiones tomadas (plan `docs/revisiones/2026-10-30-objetivos-simples-plan.md`, O1–O6)
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Campos visibles | Cinco: nombre, «¿más o menos es mejor?», meta, peso y resultado. Palanca, unidad y umbrales van en «Más detalles» | Lo esencial a la vista |
| Fórmula (O1) | Más es mejor: meta × %. Menos es mejor: **recíproco**, meta × 100 / % | El mismo % significa el mismo cumplimiento en los dos sentidos (meta/resultado frente a resultado/meta) |
| Sin cálculo (O2) | Meta ≤ 0, colapso por redondeo o fuera de `NUMERIC(12,2)`: **manual obligatorio**, nunca un valor inventado | Lo calculado cumple siempre `lote1_metas` |
| Una sola regla | `utils/umbrales.util.js`, aritmética entera exacta y un único redondeo, con espejo en `frontend/src/umbrales.js` y test de paridad. El backend recalcula siempre | El cliente no decide los umbrales automáticos |
| Porcentajes (O3) | `config_empresa.pct_minimo_meta`/`pct_supera_meta` (80/120), copiados en cada evaluación al crearla | Patrón snapshot: un cambio a mitad de período no mueve umbrales |
| Existentes (O5) | `umbrales_modo` con DEFAULT `'manual'`: conservan sus umbrales | Ningún histórico se recalcula |
| Precarga (O4) | `activar()` copia a cada evaluación **nueva** los objetivos de la anterior de la persona (la más reciente de un período anterior, en cualquier estado, por orden cronológico con la frecuencia de cada período). Nombre, sentido, meta, peso, palanca, unidad y modo; nunca resultado, puntaje ni comentario. En automático se recalculan con los % nuevos | Los objetivos suelen repetirse; el resultado es de cada período |
| Aviso | `evaluaciones.objetivos_precargados` y «Precargado desde tu evaluación anterior: revisa metas y pesos» | Que nadie acepte metas antiguas sin verlas |
| Configuración (O6) | `PUT /config-empresa/frecuencia` acepta los %, con bitácora `editar_porcentajes_umbrales`; también en `GET /config-empresa`, como los días de activación. La interfaz del admin la hace otra rama | La API queda lista |

### Alternativas descartadas
- **Fórmula espejo** (meta × (2 − %)): más simple de explicar, pero el 80% deja de significar lo mismo en «menos es mejor».
- **Precarga en SQL:** duplicaba la fórmula. Se calcula con `umbrales.util` dentro de la transacción.

### Contrapartidas
- **Meta cero o negativa:** el objetivo pasa a manual, que es el caso habitual de «cero incidentes».
- **Exposición de los porcentajes:** salen en el `GET` público de configuración. Es una política del ciclo, como los días de activación.

### Verificación
- **`npm test`: 1535/1535 en 49 suites.** Nuevos:
  - `umbrales.util.test.js` (43): fórmulas, meta ≤ 0, colapso, desbordamiento, redondeo, una propiedad con 2 000 combinaciones validadas por el lote 1, y paridad con el frontend;
  - `formularioObjetivos.test.js` (10), con las funciones reales del formulario;
  - `objetivosSimples.test.js` (34): `guardarParcial`, la precarga, el orden de bloqueos y `actualizarCiclo`.
- **`npm run test:rbac`: 553/553.**
- **`npm run build`:** correcto.
- **Precarga sobre PostgreSQL real** (base de demo, servicio real como `app_rw`):
  - 8 evaluaciones y 21 objetivos precargados, 7 evaluaciones con precarga;
  - el evaluador, sin historia, nace vacío;
  - lo copiado coincide campo a campo con 2026-Q3 y ningún objetivo lleva resultado;
  - los automáticos se recalcularon con 90/110 (95 da 85,50 y 104,50; con «menos es mejor», 40 da 44,44 y 36,36);
  - reactivar no duplica.
- **Migración sobre datos reales:** aplicada dos veces sobre una base sembrada con el esquema de `HEAD`; el MD5 de umbrales y puntajes es idéntico antes y después, los 105 objetivos quedan en `manual` y las 35 evaluaciones en 80/120.

### Revisión independiente (Codex, `2026-10-31-objetivos-simples.md` y `-2.md`)
| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| OS-01 (alta): la validación ponía a NULL los umbrales automáticos también en las filas guardadas; no había puntaje y una evaluación completa no podía marcarse lista | Confirmado | Solo se ignoran en la **entrada**; las filas almacenadas conservan y validan sus umbrales | Guardar → leer → recalcular → marcar lista, con una base que devuelve lo insertado; editar solo las observaciones |
| OS-02 (media): en automático se validaban el mínimo y el supera del cliente antes de descartarlos | Confirmado | Se ignoran sin validarse en la entrada automática | Valores basura, 1e20, booleanos y NaN |
| OS-03 (baja): en la precarga, `Number(null)` daba 0 y un borrador automático sin meta pasaba a manual | Confirmado | NULL se conserva | Precarga con meta NULL |
| OS-04 (baja): faltaba el aviso de precarga del plan | Confirmado | Columna `objetivos_precargados` y aviso | Marca y texto |

Segunda pasada: sin hallazgos.

### Hallazgos no buscados
- Los tests de la primera versión no detectaron OS-01 porque su base simulada nunca devolvía lo insertado. Los de servicio que tocan el recálculo deben leer lo que acaban de escribir.
- `npm run test:rbac` lanzado en segundo plano con `cd … &&` a veces corre en otra carpeta y dice «Missing script». `npm --prefix backend run test:rbac` lo evita.

### Verificación manual en PostgreSQL (Codex, `docs/revisiones/2026-10-31-objetivos-simples-pg.md`)
**33 escenarios conformes, sin hallazgos.** Se usó PostgreSQL 16.15 desechable (tmpfs), el código sin commit, servicios, repositorios y pool reales como `app_rw`, y el `PUT` de porcentajes por HTTP real con RBAC.

| Grupo | Cifras |
|---|---|
| Migración sobre `HEAD` + demo, aplicada dos veces | 105/105 objetivos `manual`, 35/35 evaluaciones con 80/120 y marca FALSE. El MD5 de umbrales, resultados y puntajes es idéntico tras las dos aplicaciones. Reaplicar no reinicia una marca TRUE (1 TRUE / 34 FALSE) |
| Esquema migrado frente al nuevo | 72/72 columnas y 30/30 CHECK iguales en tipo, nulabilidad, valor por defecto y definición. Solo difiere el orden físico de las columnas añadidas con `ADD COLUMN` |
| Activación real de 2026-Q4 con porcentajes 90/110 | 13 evaluaciones, 26 objetivos precargados y 10 marcas TRUE. La bitácora coincide (13/26/10) y reactivar da 0/0/0 sin duplicar |
| Elección de la anterior | Con frecuencias mixtas toma 2026-Q3 (reabierta) antes que 2026-M05. Si la más reciente está vacía, no salta a una más vieja. Sin historia, la evaluación nace vacía |
| Valores copiados | 26/26 con nombre, palanca, unidad, sentido, meta y peso iguales; 22/22 manuales intactos. Ninguna de las 26 copias trae resultado, puntaje, ponderado ni comentario |
| Recálculo automático | 90/100/110 y, en «menos es mejor», 44,44/40/36,36. Un borrador sin meta sigue en automático (OS-03). Uno que colapsa por redondeo conserva 0,01/0,02/0,04 y pasa a manual |
| No sujeto de evaluación | 0 evaluaciones |
| OS-01 con filas reales (evaluación 45) | Umbrales persistidos con el porcentaje guardado en la evaluación, aunque la empresa cambiara a 95/105. Marcar lista da 3,00/3,00/3,00. Editar solo observaciones conserva todo, también tras una reapertura real; estando `lista` da 409 |
| CHECK como `app_rw` | 9 rechazos `23514` (porcentajes 0/100 y 100/501 en ambas tablas, y modo inválido) y 8 límites válidos aceptados |
| Concurrencia | Con el `PUT` antes o después de activar, los 13 snapshots son siempre de un solo par (70/130); nunca mezclados. Dos activaciones del mismo período dan 13/26/10 y 0/0/0, sin duplicados. Con períodos distintos, la segunda da 409 sin escrituras. Un bloqueo retenido da 409 a los 5 003 ms, sin ningún 40P01 |
| Rollback | Un fallo a mitad de la precarga (13 evaluaciones y 1 objetivo escritos) o después de marca, outbox y bitácora (13/26/10/1/2) deja todo en 0/0/0/0/0. El reintento confirma 13/26/10/1/2 |

**Límites que declara el informe:**
- No se probó el render ni el autoguardado en un navegador.
- Las intercalaciones ensayadas no demuestran que no pueda haber interbloqueos con cualquier carga.

### Esquema
**Cambia `db/schema.sql`**. Hay una migración nueva, `2026-10-30-objetivos-simples.sql`: las bases existentes la necesitan, y la de desarrollo puede aplicarla o reconstruirse con `-v`.

## 2026-11-07 — Fases del período y reapertura con plazo

### Problema
Los objetivos se definían y se evaluaban en el mismo formulario y en el mismo momento: nada separaba «acordar la meta» de «medir el resultado», y una meta se podía cambiar después de conocer el resultado. Una evaluación reabierta quedaba abierta sin límite y sin avisar al evaluador.

### Decisiones tomadas (plan `docs/revisiones/2026-11-07-fases-periodo-plan.md`, D1–D11)
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Modelo de la fase | Columna `config_periodo.fase` (`definicion_objetivos`, `evaluacion`), sin tocar `estado` | `activo` sigue significando «en curso» para el índice único, la reasignación y la outbox |
| Transiciones | CHECK de las cuatro combinaciones y `trg_periodo_transicion`; sin vuelta atrás ni cierre en definición (D2) | Estados imposibles por construcción |
| Objetivos sin confirmar al iniciar (D1) | Siguen sin confirmar; resultados y «lista» bloqueados hasta confirmarlos | Confirmarlos solos bloquearía definiciones vacías o con pesos que no suman 100 |
| Confirmación | Por evaluación, no por fase; los tardíos se confirman en evaluación | Un mismo mecanismo para tardíos, pendientes y desbloqueos |
| Dónde se impone el bloqueo (D8) | Backend y `trg_detalle_objetivos_bloqueo` (definición, cantidad y, tras FP-02, traslado) | Ningún camino futuro se lo salta |
| Guardar la definición | Las filas que sobreviven se ACTUALIZAN por `id` | Conservan resultado y comentario al desbloquear, y el autoguardado no da conflictos falsos |
| Plazo (D3, D5) | `evaluaciones.plazo_edicion_hasta`, días calendario, último inclusive, hoy de `config/zona.js`; vencido 409 también al admin; extender solo hacia adelante | Snapshot de la fecha; el reloj lo impone el backend bajo `FOR UPDATE` |
| Recordatorio (D4) | `outbox.encolar(..., proximoIntento)`, día anterior 08:00 Guayaquil; `VIGENCIA` cancela con `plazo_cambiado` | Sin planificador nuevo |
| Correos | `lanzamiento` reutilizado para la apertura (solo a quien recibe evaluaciones nuevas), `inicio_evaluacion`, `objetivos_desbloqueados` (D7), `reapertura_evaluacion`, `plazo_por_vencer` | Un tipo por aviso con su permiso, vigencia y plantilla |
| Migración de un período activo (D6) | Pasa a `evaluacion`; se confirman listas, selladas y completas; las reabiertas reciben hoy + 3 sin correo | No bloquear a quien ya está evaluando |

### Alternativas descartadas
- **Nuevos valores en `estado_periodo`:** obligaba a reinterpretar todas las consultas de `activo` (índice único, reasignación, outbox, cierre y reapertura).
- **`DELETE` + `INSERT` al guardar la definición** (primera versión de esta tarea): cambiaba los `id` en cada autoguardado y provocaba un 409 «recarga» falso a quien seguía escribiendo.
- **Trigger para el plazo:** duplicaría la zona horaria en SQL; un CHECK no puede depender del reloj.
- **Editar las migraciones antiguas para FP-04:** el runner de despliegue aborta si cambia el hash de una migración registrada.

### Contrapartidas
- Una reabierta vencida y sin sellar, cerrada así, no recibe sello (D5); `cerrar` lo avisa.
- Reasignar no avisa al nuevo evaluador; los avisos pendientes del anterior se cancelan.
- El seed y los datos de muestra crean cada evaluación `en_progreso` y la pasan a `lista` y confirmada después de sus detalles.
- La interfaz no ofrece reactivar un período activo para incorporados tardíos; la API sí, como antes.

### Verificación
- **`npm test`: 1689/1689 en 50 suites** (antes 1535/49). Nuevo `fases.periodo.test.js` (110): plazo, zona, iniciar, cerrar, activar, guardado, confirmación, desbloqueo, reapertura, extensión, outbox, RBAC y paridad esquema–migración.
- **`npm run test:rbac`: 644/644** (325 de matriz sobre 68 rutas). La sonda nueva `fases.pg.mjs` recorre el ciclo por HTTP contra PostgreSQL real, comprueba estados imposibles como `app_rw` y aplica la migración sobre el esquema de `4927918` dos veces, con suma de control, idempotencia e igualdad de restricciones, triggers y funciones.
- **`npm run build`:** correcto.
- **`lote1.pg.cjs`** (PostgreSQL 16 desechable, puerto 55439): 39 comprobaciones.
- **Edge headless (`lote1.formulario.cjs`):** 15 comprobaciones, cero diálogos nativos.
- **Seed `demo` sobre una base desechable:** 5 períodos en `evaluacion`, 35 evaluaciones listas confirmadas y selladas, 105 objetivos, triggers reactivados.
- `npm run docs:rbac` y `npm run seed:demo` regenerados.

### Revisión independiente (Codex, `2026-11-06-fases-periodo.md` y `2026-11-07-fases-periodo.md`)
| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| FP-01 (media): confirmar con una edición inválida y el autoguardado terminado confirmaba la versión anterior | Confirmado (ejecutado) | `confirmar` valida siempre lo visible, guarda lo pendiente o fallido antes del POST y bloquea la edición mientras confirma | `formularioObjetivos.test.js`, FP-01 (4 casos con el código real); 5 sondas de la segunda pasada |
| FP-02 (media): mover un objetivo desde una evaluación sin confirmar eludía el bloqueo del destino | Confirmado | El trigger rechaza cambiar `evaluacion_id` | `fases.pg.mjs` en la base viva y en la migrada (23514) |
| FP-03 (media): `cerrado`/NULL pasaba el CHECK (NULL) | Confirmado | `fase IS NOT DISTINCT FROM 'evaluacion'` | `fases.pg.mjs`, INSERT cerrado/NULL (23514) |
| FP-04 (media): reaplicar la cadena de migraciones reinstala un CHECK sin `plazo_cambiado` | Confirmado por inferencia; residual tras la segunda pasada | No se editan migraciones antiguas; condición documentada en la migración. El caso residual (adoptar con el runner una base que ya usa las fases y no tiene `deploy_control`) quedó **resuelto en la rama de despliegue**: el runner se niega a adoptar una base con datos sin `deploy_control` | En la rama de despliegue, no en esta tarea |

### Hallazgos no buscados
- La e2e de RBAC encuentra la sonda nueva por su export: un `VIGENCIA` exportado permite que la e2e use la consulta real del consumidor en vez de copiarla.
- En esta máquina no hay Python: los scripts de edición se aplicaron con un intérprete Node mínimo.
- `cerrar` y `reabrir` de período siguen sin `lock_timeout` propio (anterior a esta tarea).

### Verificación manual en PostgreSQL (Codex, `docs/revisiones/2026-11-07-fases-periodo-pg.md`)
**Sin hallazgos: todos los escenarios conformes.** PostgreSQL 16.15 desechable (tmpfs, solo `127.0.0.1:55483`, sesión en UTC), con los servicios reales del backend conectados como `app_rw`; superusuario solo para preparar, observar y la concesión temporal de S1. Sin HTTP ni navegador.

| Grupo | Cifras |
|---|---|
| Concurrencia, en los dos órdenes de cada pareja, con una barrera `FOR UPDATE` real | Iniciar/confirmar: 200/200 las dos veces; el desglose describe el instante del inicio (1/0/1 o 1/1/0). Extender/guardar: 200/200, o 409/200 si el guardado llega antes; plazo final 2026-11-12. Lista/reabrir: 200/200, o 409/200. CSV/iniciar: 200/200, 1 evaluación reasignada de verdad (evaluador EVA01) |
| Pool | 24/24 guardados reales con 200 (21–268 ms), pool de 10; al terminar, 10 libres y 0 esperando |
| Interbloqueos | 0 en `pg_stat_database` tras todas las carreras |
| Recordatorio programado | Programado a las 13:00 UTC (08:00 Guayaquil) y no reclamado antes: `reclamar` devuelve NULL. Adelantado su turno, se reclama y su vigencia es positiva; el consumidor lo envía (1 procesada, 1 enviada) |
| Plazo vencido o extendido | Guardado vencido: 409 con la fecha. Recordatorio vencido o con la fecha anterior: cancelado con `plazo_cambiado`, 0 llamadas SMTP. Tras extender, guardado 200 |
| Borde horario | A las 23:59:59Z y 00:00:00Z sigue siendo 07/11 en Guayaquil; a las 04:59:59Z vigente y a las 05:00:00Z vencido. Backend y SQL coinciden en las 4 muestras |
| S1 | `app_rw` no crea temporales (42501). Aun con TEMP concedido solo para la sonda, con tablas y tipo de sombra en `pg_temp` y `search_path` hostil, los tres triggers rechazan (23514) y las 3 funciones fijan `pg_catalog, public, pg_temp` |
| Histórico | Migración sobre el esquema de `HEAD`: 3/3 evaluaciones selladas idénticas en las 8 columnas comparadas. Reabrir y volver a cerrar el período migrado: 0 reselladas. Período nuevo: el primer cierre sella (3.20) y el sello sobrevive a reabrir y recerrar |
| Desbloquear y redefinir | Los resultados y comentarios siguen al `id`: meta 20→22 y peso 100→60 conservando resultado 25 y comentario; al reordenar, cada objetivo conserva los suyos (18 y 25; ponderados 0,8 y 2,4) |

**Límites que declara el informe:**
- Son intercalaciones acotadas, con datos sintéticos y servicios directos. No demuestran la ausencia de todo interbloqueo posible ni el rendimiento con carga sostenida.
- El SMTP se sustituyó por una captura en memoria.
- No reprodujo FP-04, resuelto en la rama de despliegue.

### Esquema
**Cambian `db/schema.sql` y `db/seed/seed.py`.** Migración nueva `2026-11-07-fases-periodo.sql`, a aplicar con el backend detenido. La base de desarrollo debe aplicarla o reconstruirse con `-v`.

## 2026-11-07 — Despliegue en PC con Cloudflare Tunnel

### Problema
El único Compose era el de desarrollo: publica PostgreSQL y su perfil `dev` corre un seed que vacía todas las tablas y desactiva un trigger de auditoría. No había forma segura de instalar el sistema para la revisión del sábado 14, ni de llevar una base existente al esquema nuevo con trazabilidad, ni de respaldar y restaurar. El alcance final (reemplazó un plan de VPS) es una PC Windows con Docker Desktop, un túnel de Cloudflare y Zoho por TLS implícito (`smtppro.zoho.com:465`).

### Decisiones tomadas (plan `docs/revisiones/2026-11-07-despliegue-plan.md`)
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Pila | `docker-compose.prod.yml`, proyecto `tipti-prod`. Solo el frontend se publica, en `127.0.0.1`; cloudflared, en el perfil `tunnel`, sale hacia Cloudflare | Sin puertos de router ni base expuesta |
| Configuración segura | Compose fija `NODE_ENV=production`, `AUTH_MODE=correo`, Zoho 465 con TLS y deja vacías las listas de desarrollo; `validar.js` decide | El `.env.prod` solo se interpola: no puede inyectar otra variable |
| Runner de migraciones | `deploy/operaciones.py`: bloqueo consultivo, roles con claves del `.env` antes de `schema.sql` (solo en base vacía), `deploy_control.migrations` con SHA-256, cada SQL y su registro en la misma transacción, hash cambiado o archivo ausente = alto | Los SQL siguen intactos; un fallo no deja nada a medias |
| App detenida al migrar | El runner exige que no haya sesiones de `app_rw`/`analytics_ro`; `ejecutar.ps1` detiene y retira los contenedores antes | Hay migraciones que exigen ausencia de escritores |
| Base existente sin registro (FP-04) | **Se niega antes de aplicar nada**, con el procedimiento soportado en el mensaje | Sin registro no se sabe qué migraciones tiene; reaplicarlas sobre datos que ya usaron la versión nueva rompe |
| Pendientes y respaldo | El servicio `migrate` corre por defecto con `--sin-pendientes`; solo `ejecutar.ps1 update` (tras `respaldar.ps1`) aplica pendientes a datos | El plan exige respaldo antes de migrar |
| Bootstrap | `tools bootstrap`, a mano: dos cuentas de sistema desde `BOOTSTRAP_*`, huella de identidades en `deploy_control.operations` | Repetir es inocuo; otras identidades no crean un segundo superadmin |
| Demo | `tools demo --confirm-demo`, carga aditiva de `demo.json` sin `seed.py`, conserva las cuentas de bootstrap, entrena con la cohorte sintética y clasifica a 7; fases registradas | Nunca automática ni destructiva; un fallo de entrenamiento se reanuda sin duplicar datos |
| Respaldo | `pg_dump -Fc` del contenedor, índice validado, `docker cp` binario, `.sha256` antes del renombrado, fuera del repo | Sin puerto de base; un `.dump` visible siempre tiene checksum |
| Restauración | Ensayo en `tipti_restore_*` nueva, o `-EnInstalacionVacia` en la base de un proyecto vacío (exige `deploy_control` en el dump); una sola transacción | Nunca encima de datos ni de la base en uso |

### Alternativas descartadas
- **VPS con Caddy, Origin CA y GitHub Actions:** era el plan inicial; el alcance de la revisión es una PC con túnel.
- **Montar los SQL en el directorio de inicialización de la imagen de PostgreSQL:** crearía roles con claves de desarrollo y no lleva registro.
- **Adoptar una base sin registro marcando las migraciones como aplicadas:** a ciegas, no se sabe si lo están.
- **Restaurar encima de la base en uso con `--clean`:** borra antes de saber si el respaldo sirve.

### Contrapartidas
- «Con datos» se interpreta como «con cualquier objeto»; una base que nunca tuvo el runner (la de desarrollo) no se traslada: se instala vacía y se carga.
- `up` falla si hay pendientes: hay que usar `update`. Es lo buscado.
- Copiar el volumen de modelos es manual; la restauración trae la base, no el `.joblib`.
- Las claves y el token del túnel se ven con `docker inspect` (modelo de Compose).
- El limitador por IP verá la IP del conector del túnel; no se tocó `backend/src`.

### Verificación
- **Implementación (Codex, `2026-11-07-despliegue-resultado.md`):** `npm test` 1535/1535; build 854 módulos; runner 10/10; base vacía con 11 migraciones y 12 registros de control; bootstrap + demo: 11 colaboradores, 35 evaluaciones, 1 modelo (accuracy 0,9933), 7 clasificaciones, 3 eventos de bitácora, sin cambios al repetir; fallo inducido de migración: Compose código 1 y backend sin arrancar; restauración aislada en 3,092 s con conteos y hashes iguales en 21 tablas.
- **Revisión:** runner **18/18** en PostgreSQL 16 aislado; con el runner mutado, los tests de FP-04 y del modo estricto fallan. Ensayo completo con Windows PowerShell 5.1: respaldo → restauración `-EnInstalacionVacia` en otro proyecto con otras cinco claves (35 evaluaciones, 12 registros) → `up` estricto con 0 aplicadas y 200 en `/api/health` y `/api/config-empresa`. Restaurar encima de datos: código 1, app sin detener, conteos 35/11/3/12/2 intactos. `migrate` por defecto con un SQL pendiente montado: código 1, nada aplicado. `npm test` 1535/1535 y build correcto.

### Revisión independiente (Claude, `docs/revisiones/2026-11-07-despliegue-revision.md`)
| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| R-01 (media) FP-04: adoptaba una base con datos sin `deploy_control` y aplicaba todas las migraciones | Confirmado | Negativa antes de roles/esquema/registro, `MENSAJE_ADOPCION` | `test_existing_data_without_control_is_not_adopted` (falla con mutación) |
| R-02 (media) el procedimiento de traslado no existía | Confirmado | `restaurar.ps1 -EnInstalacionVacia` + `preparar-restauracion` | 2 unitarias + ensayo real |
| R-03 (media) `up`/bootstrap/demo migraban pendientes sin respaldo | Confirmado | `--sin-pendientes` por defecto; solo `update` aplica | `test_pending_migration_rejected_outside_update` (falla con mutación) + prueba CLI |
| R-04 (media) bootstrap con otras identidades creaba otro superadmin | Confirmado | Huella en `deploy_control.operations` | `test_bootstrap_repeat_is_noop_and_other_identities_rejected` |
| R-05 (baja) `.ps1` sin BOM: tildes corruptas en PowerShell 5.1 | Confirmado | BOM UTF-8 | Análisis en 5.1 y todos los ensayos en 5.1 |
| R-06 (baja) rutas relativas resueltas contra el directorio del proceso | Confirmado | `Resolve-TiptiPath` | Respaldo con ruta relativa tras `Set-Location` |
| R-07 (baja) `.dump` visible antes de su `.sha256` | Confirmado | Checksum antes del renombrado | Respaldos del ensayo |
| R-08 (baja) clave de rol distinta: mensaje genérico; carrera con la sesión de comprobación | Confirmado / inferido | Mensaje explícito; espera de 5 s | `test_migration_rejected_with_app_connection` |
| R-09 (baja) no rechazaba `DROP TABLE/SCHEMA/…` | Confirmado | Rechazo en el nivel superior; límite documentado | 2 tests de parser |
| R-10 (baja) restauración aislada a medias si fallaba | Confirmado | `--single-transaction` | Ensayo |
| R-11 (baja) la corrección de R-02 detenía la app antes de negarse | Confirmado | Lectura previa antes de detener | Ensayo con la app en servicio |

### Hallazgos no buscados
- Los `.ps1` sin BOM parseaban en 5.1 solo porque ningún carácter usado produce bytes que 5.1 toma por comillas (`—` o `Ó` sí los producirían).
- Un `cd` dentro de una llamada de PowerShell persiste a las siguientes: unos comandos con rutas relativas corrieron en `backend/`. Usar rutas absolutas.

### Verificación tras el merge con las fases del período
- **Cargador demo:** `demo_loader.py` sigue a `seed.py`: períodos con `fase = 'evaluacion'`; cada evaluación nace `en_progreso` y toma su estado y su confirmación después de los detalles (el trigger nuevo rechaza objetivos de una evaluación confirmada).
- **Runner con `2026-11-07-fases-periodo.sql`:** 18/18.
- **Instalación vacía (bootstrap + demo):** 13 registros de control (esquema + 12); 5 períodos `cerrado/evaluacion`; 35 evaluaciones `lista`, las 35 confirmadas y selladas con puntaje al cierre; 105 objetivos; 11 colaboradores; 1 modelo activo y 7 clasificaciones.
- **`update` sobre `tipti-prod-prueba` (ya con `deploy_control`):** respaldo de 115 653 bytes; «12 verificadas, 1 aplicadas», solo la de fases; la app retirada durante la migración. Conteos 11/35/105/336/1/7/5 iguales; control 12 → 13; bitácora 3 → 4 (el evento `migrar_fases_periodo`: 5 períodos en evaluación, 35 confirmadas listas o selladas). MD5 de sellos (estado, `cerrada_en`, `puntaje_al_cierre`, `puntaje_final`, `fecha_lista`), de los objetivos y de los 3 eventos previos de la bitácora **idénticos** antes y después. Después: cuatro servicios healthy y 200 en `/api/health` y `/api/config-empresa`.
- **`npm test`:** 1689/1689 en 50 suites. **`npm run build`:** 856 módulos.

### Esquema
Esta tarea no cambia `db/schema.sql` ni `db/migraciones/`. El merge trae `2026-11-07-fases-periodo.sql` de `main`, que sí cambia el esquema (ver su entrada).

## 2026-11-09 — Carga CSV en dos pestañas, historial importado y solo trimestral

### Problema
La base solo se podía cargar con datos de personas; los resultados de trimestres anteriores al sistema no tenían entrada, así que la analítica arrancaba con series cortas aunque RRHH tuviera la historia. La tarjeta «Base maestra corporativa» de PanelAdmin seguía visible aunque la base se carga por CSV. Y la frecuencia se podía configurar a cualquier cadencia, aunque el anteproyecto define evaluaciones trimestrales.

### Decisiones tomadas (plan `docs/revisiones/2026-11-09-csv-historial-plan.md`, D1–D11 y sección 0)
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Frecuencia | Solo `'trimestral'` en `PUT /config-empresa/frecuencia` (400 a las demás); el soporte interno se conserva | Alineado con el anteproyecto, sin borrar el snapshot ni la analítica adaptativa |
| Dónde vive lo importado | Tablas propias `historial_lotes` e `historial_importado`, nunca filas en `evaluaciones` | Lo importado no tuvo formato, evaluador ni sello |
| Identidad del período (D1) | Igualdad `(cédula, año, trimestre)`; frecuencia y `periodos_por_anio` guardados por fila y fijados por CHECK | Sistema solo trimestral: no hay solapes entre cadencias que resolver |
| Reglas | Cédula existente, no cuenta de sistema ni no sujeto; trimestre terminado según `zona.hoy()` (D4); sin evaluación real ni importado previo; duplicados del archivo, todos rechazados | Rechazo por fila con columna y motivo, como la carga de personal |
| Puntajes (D3) | Final obligatorio, parciales opcionales, [0,5] con 2 decimales, punto o coma, sin redondeo ni exigencia de ponderación | Se desconocen los pesos históricos |
| Todo o nada (D5) | Con una fila rechazada, 422 y nada escrito | Un lote es un archivo completo y se borra completo |
| Borrado (D6) | Borrado físico, motivo de 10 a 1000 caracteres, todas las filas en la bitácora | La trazabilidad está en la bitácora append-only |
| `activar` (D2) | Excluye a quien ya tiene el trimestre importado y lo informa en `con_historial_importado`, no en `no_evaluables` | Sin esto, el trigger haría fallar la activación entera |
| Base de datos | `trg_historial_importado_valido` (inmutable, sin cuentas de sistema ni no sujetos, sin trimestre con evaluación), `trg_evaluacion_sin_historial` y el borrado solo por lote auditado (tras la verificación manual); `app_rw` sin UPDATE | Estados inválidos imposibles también por SQL |
| Concurrencia entre las dos fuentes (CH-01) | Consultivo por cédula `(173027, hashtext(cédula))` común a los dos triggers, y 0A000 fuera de READ COMMITTED | Cada trigger consulta la otra tabla y no veía lo no confirmado |
| Analítica | La serie une el historial, marcado `importado`; `periodos_importados` y `serie_cambio` en el detalle; orden con `orden_cronologico` también en el detalle; no es una feature | Mismo criterio que H8 |
| Reclasificar (D10) | La interfaz llama a `POST /analitica/clasificar` tras importar o borrar, sin reentrenar | En la demo entrenar falla (menos de 100 personas) |
| CSV demo (D8) | `backend/src/recursos/demo-historial.csv`, 2024-Q3 a 2025-Q2 de los 7 empleados, desde `seed:demo` | La imagen solo copia `src/`; las 7 personas existen en la instalación publicada |
| Plantilla de Personal | Solo encabezados | Pedido explícito |
| RF-03 | Sin interfaz; backend, permiso, ruta y tests se conservan | La base se carga por CSV |

### Alternativas descartadas
- **Filas falsas en `evaluaciones`:** habrían aparentado formato, evaluador y sello.
- **Solape de fechas entre frecuencias (D1 original):** innecesario con el sistema solo trimestral.
- **`FOR UPDATE` sobre el lote al borrar:** exige el privilegio UPDATE, retirado a `app_rw`; lo serializa el consultivo de sujetos.
- **Anular lotes en vez de borrarlos:** filas muertas que la UNIQUE y los triggers tendrían que ignorar.

### Contrapartidas
- **Límite asumido:** «el trimestre ya terminó» lo impone el backend, no la base; un INSERT directo por SQL de un trimestre futuro se acepta.
- Lo importado usa el nivel ACTUAL de la persona para el Z-score: no hay snapshot.
- Si una persona pasa a no sujeto o a cuenta de sistema después de importar, su historial se queda.
- `activar()` toma un consultivo por cada persona que intenta insertar (unas 292 en Tipti): ocupa la tabla de bloqueos compartida; no se midió con plantillas mucho mayores.
- Dos escritores SQL directos que tomen cédulas en órdenes cruzados pueden interbloquearse (PostgreSQL aborta uno); los caminos de la API están serializados por el consultivo de sujetos.
- `serie_cambio` compara solo el largo de la serie con el que se clasificó.
- Los dos paneles de la carga quedan montados: la lista de lotes no se refresca al cambiar de pestaña.

### Verificación
- **`npm test`: 1816/1816 en 54 suites.** Nuevos: `cargaHistorial.util.test.js` (50), `cargaHistorial.service.test.js` (21), `cargaHistorial.rutas.test.js` (5), `historialImportado.test.js` (10: activar, paridad esquema–migración, seed, permisos), 5 de `seedDemo.test.js` (incluido D8 con el planificador real) y los de solo trimestral en `empresa.ciclo.test.js`.
- **`npm run test:rbac`: 706/706** (355 de matriz sobre 74 rutas y 351 de reglas). La sonda nueva `historial.pg.mjs` recorre la carga por HTTP, los CHECK y triggers como `app_rw`, la lectura de `analytics_ro`, la carrera de CH-01 con dos conexiones y una barrera sobre `pg_locks`, el rechazo en REPEATABLE READ, el borrado del lote y el 400 de frecuencia mensual. La primera ejecución dio 699/702: el borrado usaba `FOR UPDATE`, sin privilegio UPDATE.
- **Analítica (pytest dentro de la imagen, sin Python local):** 41/41, 8 nuevos en `test_historial_importado.py`; `test_periodo.py` sin cambios.
- **D8 sobre PostgreSQL real con el perfil demo** (proyecto Docker aislado `tipti-d8`, destruido después): vista previa 28/28 válidas y 0 rechazadas; confirmación aplicada (lote 1); 9 puntos por empleado. Reclasificar sin reentrenar: 7 clasificados, 2 mejora, 2 estable, 2 declive y 1 volátil, iguales a lo previsto; `periodos_importados` 4 y `serie_cambio` falso.
- **`npm run build`:** correcto. `npm run docs:rbac` y `npm run seed:demo` regenerados (`demo.json` y `demo-colaboradores.csv` sin cambios).

### Revisión independiente (Codex, `2026-11-08-csv-historial.md` y `2026-11-09-csv-historial.md`)
| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| CH-01 (media): los triggers admitían historial y evaluación del mismo trimestre con escritores concurrentes | Confirmado en la e2e | Consultivo por cédula común y READ COMMITTED obligatorio | `historial.pg.mjs`: espera observada en `pg_locks`, 23514 y cero coincidencias; 0A000 en REPEATABLE READ |
| CH-02 (media): tras borrar un lote y reclasificar pueden quedar dos clasificaciones de la misma persona, o una sin respaldo; `predict` sin candidatos falla | Confirmado por inspección | **Pendiente de decisión**: toca `modelo.py` y `tendencias()`, de la rama `feat/ia-recomendaciones` | — |
| CH-03 (baja): id de lote fuera de INTEGER daba 500 | Confirmado | Decimal canónico y tope INTEGER antes de abrir la transacción | `cargaHistorial.service.test.js` |
| CH-04 (baja): pestañas sin navegación por teclado | Confirmado | `tabIndex` itinerante, flechas, Inicio y Fin; paneles montados con `hidden` | Verificado por Codex en la segunda pasada (manejador ejecutado) |
| CH2-01 (baja): la sonda de CH-01 podía aprobar con una pausa fija sin carrera real | Confirmado | Barrera sobre `pg_locks` y `pg_blocking_pids` antes del COMMIT | La propia sonda en `test:rbac` |

### Verificación manual en PostgreSQL (Codex, `docs/revisiones/2026-11-09-csv-historial-pg.md`)
PostgreSQL 16.15 desechable (tmpfs, solo `127.0.0.1:58826`). Esquema de `HEAD` con el perfil demo y la migración aplicada encima; escenarios SQL como `app_rw` y HTTP con la aplicación Express real.

| Grupo | Cifras |
|---|---|
| Migración | Dos aplicaciones sin error. 19/19 tablas preexistentes con conteo y MD5 idénticos (11 colaboradores, 35 evaluaciones, 105 objetivos, 336 competencias, 5 períodos); tras la segunda, 21/21 tablas y 147 entradas de catálogo iguales |
| Migrada frente a `schema.sql` | 147/147 entradas iguales en tablas, restricciones, índices, triggers, funciones y concesiones de tabla. **4 diferencias** en las secuencias nuevas para `analytics_ro` |
| Reglas por SQL | Cédula inexistente 23503; cuenta de sistema 23514; trimestre con evaluación 23514; duplicado 23505; 5,01 23514; frecuencia mensual 23514; UPDATE como `app_rw` 42501; lote con hijos 23503 |
| Límites observados | Trimestre futuro (2100-Q4) **aceptado por SQL**; la vista previa lo rechaza. DELETE directo de una fila **aceptado** sin evento de bitácora |
| `activar` con historial | 7 evaluaciones generadas, 0 para la persona con 2024-Q2 importado, `con_historial_importado.total = 1`, `no_evaluables.total = 0` |
| Importar y borrar el CSV demo por HTTP | 28 válidas, 0 rechazadas; borrado con 28/28 filas y sus tres puntajes en la bitácora, **sin la clave `frecuencia`**; reimportar el mismo archivo, 28 de nuevo |
| Solo trimestral | 6/6 respuestas 400; 21/21 tablas y secuencias sin cambios |
| S1 | `app_rw` no crea temporales (42501). Con 4 tablas, 1 tipo y 3 funciones señuelo en `pg_temp` y `search_path` hostil: el INSERT válido pasa y 3 inválidos dan 23514; `proconfig` correcto en 2/2 funciones |

**Decisiones sobre lo observado (2026-11-09):**
| Observación | Decisión | Corrección | Test |
|---|---|---|---|
| DELETE directo de una fila sin bitácora | Corregir | `trg_historial_fila_borrada_con_lote` (constraint trigger diferido: la fila solo se va con su lote) y `trg_historial_lote_borrado_auditado` (el lote solo con su evento `eliminar_lote_historial` de la misma transacción); el seed los desactiva para vaciar | `historial.pg.mjs`: fila suelta, todas las filas sin lote, filas y lote sin bitácora, y superusuario, los cuatro 23514 sin borrar nada; el borrado por HTTP sigue funcionando |
| Falta la clave `frecuencia` en la bitácora del borrado | Corregir | Cada fila del evento lleva `frecuencia` | `cargaHistorial.service.test.js` y `historial.pg.mjs` |
| Secuencias de `analytics_ro` distintas entre la base migrada y `schema.sql` | Corregir | La migración concede USAGE y SELECT de las dos secuencias | `historialImportado.test.js` (texto) y `historial.pg.mjs` (`has_sequence_privilege`) |
| Trimestre futuro aceptado por SQL | **Se acepta como límite** | Lo impone el backend con `zona.hoy()`, como el plazo de reapertura: un CHECK no puede depender del reloj | — |

**Cifras tras las correcciones:** `npm test` 1818/1818 en 54 suites; `npm run test:rbac` **711/711** (355 de matriz sobre 74 rutas y 356 de reglas); `npm run build` correcto.

### Hallazgos no buscados
- La serie del detalle de tendencias se ordenaba con `ORDER BY anio, numero_periodo`, incorrecto con dos frecuencias en un año: corregido de paso.
- `seed.py` vacía las tablas en orden: sin las dos nuevas en su lista, resembrar una base con historial fallaba por la FK.
- `leerCsv` rechaza un archivo con solo la cabecera: cargar la plantilla vacía da 400, como debe.

### Esquema
**Cambian `db/schema.sql` y `db/seed/seed.py`.** Migración nueva `2026-11-09-historial-importado.sql`, idempotente y sin datos, sin detener el backend. La base de desarrollo debe aplicarla o reconstruirse con `-v`.

## 2026-11-09 — IA en analítica: recomendación de cursos, catálogo CSV y revisión humana

### Problema
El PDI se calculaba al consultar, con relaciones curso–competencia manuales, sin persistir recomendaciones ni decisiones. La corrección de una clasificación escribía al instante, sin motivo, y se auditaba en otra transacción. La auditoría lógica dejaba abiertos A01–A07: un entrenamiento rechazado sobrescribía el modelo activo, el listado duplicaba personas, corregir no recalculaba la atención y `k` no se validaba. Además, CH-02 (`tipti-evaluacion`, revisión 2026-11-08): tras borrar datos y reclasificar, una persona podía quedar con dos clasificaciones o con una sin respaldo.

### Decisiones tomadas (plan `docs/revisiones/2026-11-09-ia-recomendaciones-plan.md`, implementación de Codex)
| Decisión | Resuelto como | Por qué |
|---|---|---|
| Tres capas | RF existente (sin cambiar algoritmo, features ni umbral) + MiniLM multilingüe local en CPU, empaquetado y sin red + redacción opcional con Azure OpenAI o plantilla | El ranking es numérico y reproducible; el LLM solo redacta |
| Fórmula v1 | `100 · U · R · Σ(W · G · S)`, meta 4/5, pesos 1/n, umbral 0,30 en S y R, U hasta 1,70, top 3, desempate por código; fijada en código y en `ia_configuracion` | Exige necesidad real y pertinencia de competencia y de puesto; coeficientes de negocio, no aprendidos |
| LLM sin poder | Recibe alias y cifras, nunca nombres, cédulas, correos, títulos ni texto humano; devuelve marcadores que el servidor sustituye; cualquier fallo → plantilla; GET sin modelos | No puede filtrar datos personales ni alterar el orden |
| HITL | Corrección y decisión de curso con motivo de 20 a 1000, actor de la sesión, evento + proyección + bitácora en una transacción; el plan solo con aprobados | Nada se decide solo; todo queda trazado |
| Catálogo CSV | Pantalla propia, vista previa sin escritura, confirmación por huella recalculada bajo bloqueo, merge por título + proveedor sin borrar ausentes, embeddings antes de publicar | El mismo patrón que la carga de personal |
| A01 | Archivo inmutable por versión con SHA-256; un candidato no apto no toca el activo; clasificar verifica la huella | Un rechazo no puede degradar producción |
| CH-02 (revisión) | `clasificaciones_tendencia.vigente` con índice único parcial; cada corrida retira y republica la vigencia; sin candidatos no hay predict | Estructuralmente, una sola vigente por persona y nunca una sin respaldo |
| `regenerar-modelo` (P-01) | Acción explícita de `deploy/` que vuelve a publicar el modelo preentrenado cuando el activo no es verificable; `demo` comprueba archivo + huella | Las instalaciones con la demo quedaban sin modelo utilizable tras actualizar |

### Alternativas descartadas
- **El LLM como ranker o con descripciones del catálogo:** no reproducible, y abre la puerta a instrucciones incrustadas en el CSV.
- **pgvector:** innecesario con un catálogo pequeño; vectores en JSONB y puntajes relacionales.
- **Cola durable, pesos editables, Ollama, token de confirmación con caducidad y A06:** fuera del recorte aprobado para el jueves 12.
- **Listado con `DISTINCT ON` por horizonte (lo que hizo la implementación para A04):** después de un borrado elegía justo la fila obsoleta (CH-02).
- **Que `regenerar-modelo` entrenara con datos reales o sustituyera un modelo real:** el mínimo de 100 registros sigue vigente; un modelo real se reentrena desde el Dashboard.

### Contrapartidas
- Imagen de analytics de ~2,76 GiB (+2,11 GiB por PyTorch CPU y MiniLM); unos 655 MiB en uso. Se reserva 2 GiB.
- **Pendiente aceptado (P-02, A02 parcial):** el análisis se audita desde el backend después del COMMIT de analytics, y clasificación y recomendaciones confirman en transacciones distintas. Si falla la bitácora, el análisis queda publicado sin su evento.
- A03 completo, A06, la invalidación de relaciones curso–puesto al aparecer un cargo nuevo y la recuperación tras un reinicio a media corrida quedan pendientes.
- Tras actualizar una instalación con la demo, hay que ejecutar `regenerar-modelo` una vez.

### Verificación
- **Implementación (Codex, `2026-11-09-ia-recomendaciones-resultado.md`):** `npm test` 1734/1734; RBAC 674/674; pytest 37 sin red + 3 sobre PostgreSQL; 35 comprobaciones HTTP/SQL; 21 recomendaciones para los 7 de la demo; migración ×2 sobre esquema nuevo y anterior.
- **Tras la revisión:** `npm test` **1743/1743**; build correcto; `npm run test:rbac` **674/674**; pytest **77** (72 sin red, 5 sobre PostgreSQL desechable); `ia.pg.mjs` **44**; migración ×2 sobre el esquema anterior **con datos**, equivalente al nuevo; `deploy/test_operaciones.py` 15 unitarias en verde.

### Revisión independiente (Claude, `docs/revisiones/2026-11-09-ia-recomendaciones-revision.md`)
| Hallazgo | Veredicto | Corrección | Test |
|---|---|---|---|
| R-01 (alta) `analytics_ro` con INSERT de tabla sobre `clasificaciones_tendencia`: podía fabricar una corrección humana | Confirmado por el privilegio | INSERT solo en columnas de salida | `ia.pg.mjs` (42501) + comparación de privilegios |
| CH-02 (media) horizonte obsoleto elegido tras borrar; clasificación sin respaldo; cero candidatos sin publicar | Confirmado y reproducido | `vigente` + índice único parcial; corrida que retira y republica; ficha 404 y corrección 409 sin vigente | `test_ch02_…` (PG), `test_clasificacion_sin_datos_…`, `ia.pg.mjs`, `ia.test.js`, migración con datos |
| R-02 (media) «plan solo con aprobados» sin garantía en la base | Confirmado | Trigger y constraint trigger diferido | `ia.pg.mjs` (3) |
| R-03 (media) sin circuito ante proveedor caído | Confirmado | `enriquecer()` corta tras `fallo_proveedor` | 2 pytest |
| R-04 (baja) FastAPI aceptaba `k=3.0` | Confirmado | Patrón exacto 1..10 | 12 casos TestClient |
| R-05 (baja) umbral sobre el coseno crudo, puntaje sobre el cuantizado | Confirmado | Umbral sobre el valor cuantizado | pytest |
| R-06 (baja) motivo medido en UTF-16 frente a `char_length` | Confirmado | Puntos de código | Jest |
| R-07 (baja) id de recomendación fuera de INTEGER → 500 | Confirmado | Validación de rango | Jest (6) |
| R-08 (baja) revisión de la corrección no renovada al reclasificar | Confirmado | `generado_en = now()` en todo upsert | `ia.pg.mjs` |
| R-09 (baja) listado del catálogo con vectores | Confirmado | `semantica - 'vector'` | `ia.pg.mjs` |
| P-01 (alta operativa) `demo` buscaba `rf_tendencia.joblib`; sin vía para regenerar un modelo heredado | Confirmado; cambio en `deploy/` aprobado | `problema_artefacto` + `regenerar-modelo` | `ModeloTests` (8) + ensayo de actualización |
| P-02 (media) auditoría del análisis tras el COMMIT de analytics | Confirmado | **Aceptado como límite conocido** | — |

Pendiente: la revisión Codex de estas correcciones y la verificación manual de base de datos en la app de Codex (cuatro escenarios en el informe de revisión).

### Hallazgos no buscados
- La implementación de A04 (`DISTINCT ON … hasta_periodo DESC`) era exactamente el mecanismo de CH-02: arreglaba la duplicación y elegía la fila obsoleta tras un borrado.
- El REVOKE por columnas de la implementación cerraba el UPDATE pero no el INSERT de tabla: PostgreSQL no restringe columnas de un privilegio concedido a nivel de tabla.
- La prueba de migración partía de un esquema anterior vacío: el respaldo de datos nunca se había ejercitado.

### Verificación tras el merge con el historial importado (`main` 510835e)
- **Conflictos:** `analytics/app/main.py` (importaciones de las dos ramas), `Dashboard.jsx` (la serie es `SerieDesempeno` de la otra rama; explicación y corrección con motivo, de esta) y esta bitácora (las dos entradas, en orden). `historico_evaluaciones` (de `main`) ya une `historial_importado`, así que la clasificación y su vigencia (CH-02) cubren el historial sin más cambios. Las brechas de cursos siguen saliendo solo de evaluaciones con competencias: el historial importado no las tiene y no las fabrica.
- **Ajustes del merge:** el backend recalcula `serie_cambio` (de la otra rama) con la clasificación VIGENTE que muestra la ficha, no con la última por fecha de generación. `ia.migracion.pg.mjs` toma el esquema anterior de `510835e` (con historial, sin IA): con `HEAD`, después del commit de la rama, el «anterior» ya traía el bloque IA.
- **Cifras:** `npm test` **1872/1872** (55 suites); build **860 módulos**; `docs:rbac` sin diferencias; `npm run test:rbac` **741/741** (385 de matriz sobre 80 rutas, 356 de reglas; incluye `historial.pg.mjs`); pytest **85** (80 sin red + 5 sobre PostgreSQL); `ia.pg.mjs` **44**; migración ×2 sobre `510835e` con datos, equivalente al esquema nuevo; `deploy/test_operaciones.py` 15 unitarias.
- **Ensayo real sobre `tipti-prod-prueba`** (la instalación del 2026-11-07, con demo y `deploy_control`). Su `.env.prod.test` ya no existía: se creó otro con secretos aleatorios y se alinearon las claves de `postgres`, `app_rw` y `analytics_ro` por el socket local del contenedor (solo credenciales de prueba, ningún dato). Para la API, con `AUTH_MODE=correo` y un SMTP ficticio, se firmó una sesión de administrador con el `JWT_SECRET` de esa prueba y el mismo payload que `emitirSesion`.
  - `update`: respaldo de 123 631 bytes; «14 verificadas, **2 aplicadas**» (historial e IA); control 13 → 15. Conteos 11/35/5/105/336 (colaboradores, evaluaciones, períodos, objetivos, competencias) y MD5 de sellos, objetivos, competencias, períodos, colaboradores, bitácora previa y modelo base **idénticos**. Respaldo de vigencia: 7. Con el modelo heredado, `clasificar` → 409 «requiere regeneración».
  - `regenerar-modelo`: 0 migraciones aplicadas, modelo v2 (accuracy 0,9933), 7 clasificados, constancia en `deploy_control.operations` y en la bitácora. El archivo nuevo tiene **el mismo SHA-256** que el `rf_tendencia.joblib` heredado (misma semilla y datos), y el heredado queda intacto. Una segunda ejecución no hizo nada.
  - Análisis IA sin clave Azure: catálogo demo con 24 altas, 7 clasificados, **21 recomendaciones**, todas con `plantilla` (`sin_configuracion`).
  - Historial demo: 28 filas importadas; tras reclasificar, series de 9 puntos (4 importados) y 7 vigentes. Tras borrar el lote y reclasificar: 0 filas, series de 5 y 7 vigentes, nunca dos por persona. Se volvió a importar: 28 filas, 21 recomendaciones. Al final, los mismos MD5 de evaluaciones, sellos y objetivos que antes del ensayo. Pila apagada con `down`, volúmenes conservados.
- **Observación:** la pestaña de historial reclasifica llamando a `/analitica/clasificar`, que ahora es el análisis completo (clasificación + recomendaciones y, con clave, hasta 60 s de redacción). Funciona y queda auditado, pero con Azure configurado cada carga o borrado de un lote gasta tokens. Separar «reclasificar» de «analizar» sería otra decisión.

### Esquema
**Cambia `db/schema.sql`** (bloque IA) y se añade la migración idempotente `2026-11-09-ia-recomendaciones.sql`. Una base existente aplica la migración (`ejecutar.ps1 update`, y `regenerar-modelo` si tiene la demo); la de desarrollo, con `-v`. Esta rama no cambia `db/seed/`; el merge trae de `main` `2026-11-09-historial-importado.sql` y un cambio en `db/seed/seed.py` (ver su entrada). Orden de aplicación por nombre: historial, después IA (ensayado).

## 2026-11-30 — Lote 2 de la auditoría: autoguardado del formulario (F01–F04)

**Qué cambia.** La lógica de guardado parcial sale de `FormularioEvaluacion.jsx` a un módulo sin React, `frontend/src/autoguardado.js`, que el formulario usa por evaluación.

| Hallazgo | Corrección | Test |
|---|---|---|
| F01 (alta): el debounce compartido descartaba la sección editada antes | Acumulador por sección; se vacía solo al confirmar el servidor y, si falla, vuelve a la cola sin pisar lo editado después | `autoguardado.test.js` F01 (dos pruebas) |
| F02 (alta): «Marcar lista» cancelaba el último guardado | `vaciar()` envía y espera lo pendiente antes del POST; botón deshabilitado mientras guarda y valida; si el guardado falla no se marca | `autoguardado.test.js` F02 |
| F03 (alta): una respuesta en vuelo pisaba ediciones más recientes | Un solo PATCH a la vez y revisión local: la respuesta trae `vigente`; si se editó mientras volaba, el formulario conserva sus secciones y toma solo los puntajes | `autoguardado.test.js` F03 |
| F04 (media): sin limpieza al cambiar de evaluación | Cola por id; al salir se vacía con su id y se cierra; la carga descarta respuestas de otra evaluación; aviso del navegador si se cierra con cambios sin enviar | `autoguardado.test.js` F04 |

**Alternativas descartadas.** Control optimista en el backend (columna de revisión y 409): cubre también dos pestañas, pero cambia el contrato del PATCH y el esquema; se deja anotado como mejora futura. Guardar en cada pulsación: multiplica escrituras y entradas de bitácora.

**Contrapartidas.** El estado `vigente=false` conserva los objetivos locales sin el puntaje por objetivo recalculado hasta el siguiente guardado (el puntaje total sí se actualiza).

**Hallazgo no buscado.** `mutar()` programaba el guardado dentro del actualizador de `setEv`, que React puede invocar dos veces en modo estricto: ahora se calcula fuera.

**Cifras.** `npm test`: 55 suites, 1 828/1 828 (+5). `loginCorreo.test.js` necesita `--testTimeout=30000` en una VM lenta (cada verificación tarda ≥300 ms a propósito); no cambia. Compilación del formulario verificada con esbuild; falta `npm run build` y prueba en navegador en la PC.

### Integración de `feat/ia-recomendaciones` en `main` (2026-11-30)
La rama del 9/11 (KAN-102 y lote 3 parcial: A01, A04, A05, A07; A02 y A03 parciales; A06 fuera) quedaba pendiente solo de la revisión de las correcciones R-01 a R-09 y CH-02. Revisión hecha sobre el código (sin participar en la implementación), contra los cuatro puntos de base de datos que dejó abiertos:

| Punto | Evidencia en el código | Veredicto |
|---|---|---|
| Dos `clasificar_todos` concurrentes | `pg_advisory_xact_lock(9031109)` al inicio de la transacción de clasificación; retirada y publicación de vigencia dentro de ella | Correcto |
| `analytics_ro` no inserta columnas de corrección | `REVOKE INSERT` de tabla y `GRANT INSERT` solo de columnas de salida, en `schema.sql` y en la migración | Correcto |
| Descartar sin retirar del plan falla al COMMIT | `trg_ia_decision_coherente_con_plan` es `CONSTRAINT TRIGGER … DEFERRABLE INITIALLY DEFERRED` | Correcto |
| La migración no resucita vigencias | El respaldo de `vigente` solo corre en el bloque que crea la columna | Correcto |

**Cifras tras el merge.** Backend: 56 suites, 1 877/1 877. Analytics (pytest en VM, sin Docker): 79 pasan, 5 omitidas que requieren PostgreSQL, 1 que requiere el modelo MiniLM empaquetado en la imagen. **Pendiente en la PC con Docker:** `npm run test:rbac`, pytest en contenedor con PostgreSQL, `npm run build` y `ejecutar.ps1 update` seguido de `regenerar-modelo` (el RF heredado no tiene artefacto verificable tras A01).

## 2026-11-30 — Umbrales automáticos configurables en el panel (KAN-103, O6)
**Qué cambia.** Tarjeta «Umbrales automáticos de los objetivos» en `PanelAdmin.jsx`: el administrador edita `pct_minimo_meta` y `pct_supera_meta`. Usa `PUT /config-empresa/frecuencia` (permiso `ciclo.configurar`), que ya validaba, guardaba y dejaba el evento en la bitácora con valores anterior y nuevo.
**Decisión.** Solo afecta a las evaluaciones generadas después: cada evaluación ya guarda su copia de los porcentajes (snapshot), así que cambiar la política no mueve umbrales ya calculados. La pantalla lo dice.
**Alternativa descartada.** Recalcular los umbrales de las evaluaciones del período activo: rompería el snapshot y cambiaría metas que el evaluador ya confirmó.
**Test.** `umbralesPanel.test.js` (3): campos presentes, mismo endpoint y mismos rangos que el servidor y los CHECK de la base.

## 2026-11-30 — A06: las correcciones humanas se ligan a su horizonte (KAN-101)
**Hallazgo.** `correcciones_admin` devolvía una corrección por cédula y `_dataset` la aplicaba a la serie actual: una corrección a «estable» hecha en 2025 etiquetaba la serie de 2026 aunque hoy hubiera un declive real.
**Corrección.** `correcciones_admin` devuelve la última corrección por cédula **y** `hasta_periodo`, con el vector de features que tenía la clasificación corregida. `modelo.combinar_correcciones` (pura, probada sin base) la aplica a la serie de hoy solo si es del horizonte actual; si es de uno anterior entra como ejemplo propio (`<cedula>@<horizonte>`) con su vector guardado; sin vector completo se omite. `horizonte_actual` sale de `clasificar_todos` para que entrenamiento y clasificación usen la misma clave.
**Alternativa descartada.** Recalcular las features de la serie truncada al horizonte corregido: exacto, pero con historial importado o borrado la serie pasada puede no existir ya; el vector guardado es lo que la persona efectivamente vio.
**Contrapartida.** Una misma cédula puede aportar más de un ejemplo al entrenamiento (uno por horizonte corregido); la validación cruzada no agrupa por persona.
**Test.** `analytics/tests/test_a06_correcciones.py` (4). Pytest en VM: 83 aprobadas, 5 omitidas (PostgreSQL).

## 2026-11-30 — Filtros del tablero analítico por nivel organizacional y tendencia (RF-08)
**Qué cambia.** `Dashboard.jsx` suma los filtros de nivel organizacional (la cohorte contra la que se calcula el Z-score) y de tendencia a los de área y atención; los contadores de atención reflejan lo filtrado. El de atención pasa a decir «Toda la atención» para no confundirse con el nivel organizacional.
**Decisión.** Filtrado en cliente, como el de área: el listado ya trae una fila vigente por persona (A04) y el volumen es de cientos.
**Test.** `dashboardFiltros.test.js` (2): ejecuta el filtro real extraído de la página.

## 2026-11-30 — Exportar el consolidado analítico a Excel (RF-08)
**Qué cambia.** `GET /api/reportes/analitica` (permiso `reportes.exportar`, solo administrador) y botón «Exportar a Excel» en el tablero. Una fila por persona activa con clasificación vigente: tendencia (la corregida por RRHH manda), si fue corregida, confianza del modelo, atención con su razón, horizonte analizado, cursos aprobados de su plan y fecha del análisis; ordenado por atención. Cédula como texto.
**Decisión.** El backend lee directo de la base (rol `app_rw` ya puede leer esas tablas) en vez de pedirlo al microservicio: el Excel no necesita cálculo, y así no depende de que analytics esté arriba.
**Test.** `reportesAnalitica.test.js` (2): consulta, encabezado de descarga y contenido del libro. `docs/matriz-rbac.md` regenerada.

## 2026-11-30 — Analítica: umbrales automáticos por cohorte (A) y cumplimiento de metas (B)
**Pedido.** Que la IA decida los umbrales a partir de los datos y que el análisis considere el cumplimiento de los objetivos, no solo el puntaje final.
**A — Umbrales automáticos.** `atencion.contexto_cohortes` calcula en cada análisis el percentil (rango medio) del último puntaje de cada persona en su nivel. Prioritaria: percentil ≤ 10 o declive sostenido; monitoreo: ≤ 25 o tendencia en declive. Con menos de 10 personas en el nivel se compara contra toda la empresa; con menos de 10 en total se mantienen los Z fijos (−1,5/−1,0) y la explicación lo dice. La razón nombra la cohorte, su tamaño y el percentil.
**B — Cumplimiento de metas.** `db.cumplimiento_objetivos`: por evaluación cerrada, promedio ponderado por peso de resultado/meta (indirecta: meta/resultado), cada objetivo acotado a [0, 2]. Dos features nuevas: `cumplimiento_metas` (último período) y `tendencia_cumplimiento` (pendiente); sin objetivos con resultado, valor neutro (1,0/0,0) y `cumplimiento_n` = 0. Alerta de monitoreo si el cumplimiento queda bajo `pct_minimo_meta` (KAN-103).
**Decisiones.** El contexto de cohorte y el mínimo usados se guardan en `features` de la clasificación (snapshot) y `atencion.util.js` los reaplica al corregir (A05); un archivo de casos compartido verifica que Python y JavaScript den lo mismo. Redondeo .5 hacia arriba en ambos lenguajes (el `:.0f` de Python y el `toFixed` de JS discrepan). Un modelo entrenado antes predice con sus `feature_names_in_` hasta que se reentrene; los vectores de correcciones antiguas reciben el valor neutro de cumplimiento.
**Alternativas descartadas.** Parámetros editables a mano (propuesta inicial): el usuario prefirió que los límites salgan de los datos. Usar el cumplimiento solo como alerta, sin feature: perdía la tendencia del cumplimiento como señal del modelo.
**Contrapartidas.** Con cohortes pequeñas el percentil es grueso (en 10 personas cada una es ~10 %). Los percentiles son relativos: en una cohorte donde todos rinden bien, alguien queda igualmente en el 10 % más bajo; por eso la explicación muestra el percentil y la decisión sigue siendo humana.
**Cifras.** Cohorte sintética con cumplimiento: exactitud 1,00 y F1 macro 1,00 en validación cruzada (antes 0,993); importancia de `tendencia_cumplimiento` 0,07. Pytest 87 aprobadas (+4); Jest de atención y IA 38 aprobadas.
**Despliegue.** Sin migración. Tras actualizar, `regenerar-modelo` o «Reentrenar modelo» para que el modelo use las features nuevas.

## 2026-11-30 — Metas sugeridas al definir objetivos (mejora C)
**Qué cambia.** Implementa el contrato que dejó preparado el plan 2026-10-30 (sección 7). `POST /sugerencia-meta` en el microservicio (`app/metas.py`, funciones puras) y `GET /api/evaluaciones/:id/sugerencias-meta` en el backend (permiso `evaluaciones.editar`, mismo filtrado que ver la evaluación). En la definición de objetivos, junto a la meta: «Meta sugerida: X · ¿por qué? · Usar sugerencia».
**Cálculo.** Por objetivo con el mismo nombre normalizado (sin tildes, espacios ni mayúsculas) en evaluaciones cerradas de la persona: últimos 3 resultados, promedio ponderado (el más reciente pesa más) más la pendiente; acotado a ±25 % de la meta anterior; indirecta nunca bajo cero; mismos decimales que los datos (máx. 2). Con menos de dos resultados no sugiere. El fundamento muestra los resultados, la tendencia y si se acotó.
**Decisiones.** Solo propone: la meta no cambia sin el clic del evaluador, y la sugerencia solo se muestra si el nombre del objetivo en pantalla coincide con el que se consultó. Si la analítica no responde, la pantalla sigue igual (sin error).
**Alternativa descartada.** Calcularlo en el backend: el plan ubicaba la IA en el microservicio, que ya lee el histórico con `analytics_ro`.
**Test.** `analytics/tests/test_metas.py` (5) y `backend/tests/sugerenciasMeta.test.js` (3). Suite backend 1 910/1 910 (59 suites); pytest 92 aprobadas. `docs/matriz-rbac.md` regenerada.

## 2026-11-30 — Correcciones de la revisión independiente (`docs/revisiones/2026-11-30-revision-claude.md`)
**Origen.** Revisión adversarial de 510835e..HEAD por un agente que no participó en el código: 21 hallazgos (0 críticos, 2 altos, 9 medios, 10 bajos).
**R-01 (alta) — Validación cruzada con fuga entre personas.** Las correcciones de horizontes anteriores (A06) son filas `<cedula>@<horizonte>` casi iguales a la serie actual; con `StratifiedKFold` caían en entrenamiento y prueba y, con etiquetas al azar, la accuracy era 0,68 frente a 0,24 agrupando. Ahora `StratifiedGroupKFold(5)` agrupado por cédula y el mínimo de RF-08 cuenta **personas**, no filas. Las métricas registran `personas`, `filas` y el método. Test: `test_validacion_grupos.py` (3).
**R-02 (alta) — Curva forzada.** El percentil por cohorte marcaba siempre ~30 %: 4,8 entre nueve 4,9 era «prioritaria». Decisión del usuario: percentil + **piso absoluto**. La regla de percentil solo alerta si el último puntaje está bajo la meta del motor (3, el puntaje de un resultado igual a la meta) y usa límites estrictos (< 10, < 25). Se descartó el z como piso porque en cohortes homogéneas una diferencia de 0,1 da |z| ≥ 3. La razón dice el puntaje y el piso. Fixture de paridad regenerado (23 casos); tests R-02 en `test_umbrales_cumplimiento.py`.
**R-03 — Metas negativas.** Cumplimiento por objetivo = 1 + desvío/|meta| (directa: resultado − meta; indirecta: meta − resultado), acotado a [0, 2]. Con meta positiva y sentido directo coincide con resultado/meta; ya no se invierte con metas negativas. La indirecta positiva pasa de meta/resultado a 2 − resultado/meta (lineal y simétrica).
**R-04 — Período viejo.** El cumplimiento solo cuenta si es del mismo último período de la serie de puntajes; si no, neutro y `cumplimiento_n` = 0.
**R-16 — Snapshot del mínimo.** La alerta usa el `pct_minimo_meta` guardado en la evaluación juzgada, no el vigente.
**R-05 / R-06 / R-18 — Autoguardado.** Los fallos transitorios (sin respuesta, 408, 429, 5xx) se reintentan solos (2, 5, 15 y 30 s); los 4xx no. Si el último envío al salir de una evaluación falla, lo no guardado se rescata en `sessionStorage` y al volver se ofrece reintentarlo o descartarlo. Un valor rechazado por la validación local queda registrado por sección: se muestra, avisa al cerrar la pestaña y bloquea «Marcar como lista» hasta corregirse. Al aplicar una respuesta «vigente» se conservan los campos que la persona escribe (resultado, comentarios, observaciones), que el servidor devuelve recortados. `api()` añade `status` al error. Tests: `autoguardado.test.js` (+3).
**R-07 — Vector de la corrección.** `ia_correcciones.features` guarda el vector que se vio al corregir y el reentrenamiento lo prefiere al de la clasificación, que cada análisis reescribe. **Migración** `2026-11-30-correcciones-vector.sql` (idempotente, sin datos); las correcciones previas usan el de la clasificación, como antes.
**R-08 — Frecuencia.** Las brechas de competencias ordenan y fechan cada período con su `periodos_por_anio` (antes `numero_periodo*3`, que abortaba el análisis con un mensual n.º ≥ 5).
**R-09 — Metas sugeridas.** Un evaluador solo recibe sugerencias basadas en evaluaciones que él mismo hizo; el administrador, en todas.
**R-17 — Bordes de metas.** El piso de 0 de una indirecta solo aplica con datos no negativos y va antes del acotado ±25 %. La normalización quita solo tildes, igual que el frontend (`NPS ≥ 8` ≠ `NPS ≤ 8`). La referencia del acotado es la meta del último período cerrado, que es la que el fundamento nombra.
**R-10 / R-11 — Scripts.** La prueba de carga con `-EvalId` contra una URL no local exige `-EscribirEnEstaBase` (y `PERMITIR_ESCRITURA=1` en k6). El respaldo programado reintenta 3 veces cada 15 min y documenta su límite real: Docker Desktop vive en la sesión de Windows, así que la PC debe quedar con sesión iniciada (bloqueada sirve).
**R-12 — Paridad.** z con dos decimales redondeados igual en ambos lenguajes. Datos de percentil o `cohorte_n` faltantes caen a la regla fija en los dos; `pct_minimo_meta` nulo explícito toma el del snapshot también en JS.
**R-13 / R-15.** Se retiró «A06» de la lista de pendientes que se copia a la bitácora (la migración 2026-11-09 no se toca: está registrada por huella). CLAUDE.md precisa que `analytics_ro` lee el dominio y escribe solo sus salidas.
**No cambiado, con motivo.**
- R-14: el endpoint de Azure por defecto. La instalación actual no lo define en `.env.prod` y depende de ese valor; quitarlo cortaría las explicaciones. Antes de entregar a Tipti, su `.env.prod` debe fijar su propio `AZURE_OPENAI_ENDPOINT`.
- R-19: el análisis no es atómico entre clasificar y recomendar. Se documenta como limitación conocida; la siguiente corrida reconcilia.
- R-20: la exactitud 1,00 sintética mide cuánto reproduce el RF las reglas que generaron sus etiquetas, y el cumplimiento no tiene señal sin correcciones HITL. Va así en la tesis.
- R-21: las cifras de RBAC y cobertura quedan por re-ejecutar con PostgreSQL.
**Cifras.** Jest 1 923/1 923 (61 suites); pytest 102 aprobadas y 5 omitidas (requieren PostgreSQL); esbuild de los JSX tocados sin errores.
**Despliegue.** Aplicar la migración nueva (`ejecutar.ps1 update`) y reentrenar el modelo: las métricas cambian con la validación agrupada.

## 2026-11-30 — Correcciones de la revisión de Codex (`docs/revisiones/2026-11-30-revision-codex.md`)
**Origen.** Revisión de Codex sobre `d3f85ba` (ya con las correcciones R-01 a R-18): 3 hallazgos (1 alto, 2 medios), todos inferidos de la lectura; Codex no pudo correr las suites porque la política de PowerShell bloqueó `npm.ps1`.
**C-01 (alta) — Editar mientras se marca lista.** El botón quedaba deshabilitado pero los campos no: una edición durante el vaciado podía quedar fuera de la evaluación cerrada. Ahora los campos dependen de `camposEditables = editable && !marcando`, y tras `vaciar()` no se envía el cierre si la cola aún tiene algo pendiente. Test: `marcarListaBloqueo.test.js` (2).
**C-02 — Meta cero.** Un objetivo con meta 0 se descartaba en silencio del cumplimiento. Regla: con meta ≠ 0 la escala es |meta|; con meta 0, la distancia meta–mínimo del propio objetivo, que el motor exige distinta de cero. Solo queda fuera una meta 0 sin mínimo, que no tiene escala.
**C-03 — Carga sobre una base local real.** La dirección de red no prueba que la base sea de demo. `-EvalId` exige siempre `-EscribirEnEstaBase` (k6: `PERMITIR_ESCRITURA=1`), k6 se niega si la evaluación no es `es_muestra` y el guardado reenvía las observaciones originales, así que no cambia contenido (la bitácora sí registra cada guardado).
**Cifras.** Jest 1 925/1 925 (62 suites); pytest 102 aprobadas y 5 omitidas.

## 2026-12-02 — Objetivos por cargo y nivel (pedido del tutor)
**Pedido.** Que la definición de objetivos sea por cargo y nivel y no por persona: quienes hacen el mismo trabajo se evalúan igual.
**Qué cambia.** Tablas `plantillas_objetivos` (cargo, nivel, área opcional, activa) y `plantilla_objetivos_items` (objetivo, sentido, meta, peso, unidad, palanca, modo de umbrales), con CHECK de pesos, meta y orden de umbrales manuales; índice único por cargo+nivel+área sin mayúsculas ni espacios. `evaluaciones.plantilla_objetivos_id` registra el origen. Pantalla «Objetivos por cargo» (solo admin): crear o editar con los cargos y niveles existentes, ver cuántas personas cubre cada una, activar o desactivar y «Aplicar a evaluaciones en definición».
**Reglas.** Al activar un período, cada evaluación nueva toma la plantilla de su cargo y nivel; la de su área tiene prioridad sobre la general. Mínimo y supera se recalculan con los porcentajes de la evaluación. Sin plantilla, se mantiene la precarga desde la evaluación anterior de la persona. Con plantilla, el evaluador revisa y confirma, pero no cambia la definición (403); el administrador puede, como excepción individual registrada en la bitácora (`excepcion_plantilla`). Editar una plantilla no toca evaluaciones creadas (snapshot); «Aplicar» solo reemplaza las que siguen en definición sin confirmar.
**Alternativas descartadas.** Objetivos en el formato (por nivel): un formato agrupa varios cargos con trabajos distintos. Bloquear también al administrador: sin excepción individual no se cubren casos reales (una zona con otra cuota).
**Migración** `2026-12-02-plantillas-objetivos.sql` (idempotente, sin datos). **Tests:** `plantillasObjetivos.test.js` (4) y dos casos en `fases.periodo.test.js`.

## 2026-12-02 — Cursos de Coursera y Udemy desde internet (pedido del tutor)
**Pedido.** Que la IA busque cursos en internet, sobre todo en Coursera y Udemy, y los recomiende.
**Diseño.** Búsqueda real más verificación más aprobación humana, para que la IA no invente cursos ni enlaces. Coursera por su API pública de catálogo; Udemy por la búsqueda web de Azure OpenAI, porque su API de afiliados se cerró en enero de 2025. De Udemy solo cuentan las URL citadas por la búsqueda. Cada enlace se valida por dominio y ruta. Los candidatos no entran solos: el administrador los elige y pasan por el importador CSV existente, que calcula embeddings y versiona el catálogo. El recomendador sigue ordenando con su fórmula; la IA busca, no decide.
**Alternativas descartadas.** Pedir al LLM una lista de cursos sin búsqueda: inventa títulos y enlaces. Agregar los resultados directo al catálogo: se pierde la revisión humana y la trazabilidad.
**Límites.** La búsqueda de Udemy necesita `AZURE_OPENAI_API_KEY` y la búsqueda web habilitada en el recurso, que tiene costo. Sin eso, solo responde Coursera, con un aviso. No se probaron las llamadas reales desde el entorno de desarrollo, que no tiene salida a esos dominios.
**Tests.** `test_busqueda_cursos.py` (5) y `buscarCursos.test.js` (5).

**Cifras de las dos entradas anteriores.** Jest 1 967/1 967 (64 suites); pytest 107 aprobadas, 5 omitidas; esbuild de los JSX tocados sin errores; `docs/matriz-rbac.md` regenerada.

## 2026-12-09 — Ajustes tras la prueba con el tutor: plantillas del jefe, cursos por persona, sin reentrenamiento manual
**1. Objetivos de mi equipo.** Las plantillas por cargo y nivel las define el **evaluador** (el jefe), no RRHH. Cada plantilla pertenece a un evaluador (`plantillas_objetivos.cedula_evaluador`) y vale para su equipo: cargo + nivel (+ área opcional). Solo puede crearla para cargos y niveles que tiene en su equipo. La activación usa la plantilla del evaluador actual de cada evaluación; «Aplicar» solo toca sus propias evaluaciones en definición. El permiso `plantillas_objetivos.gestionar` es solo del evaluador, la única ruta operativa que el administrador no tiene (excepción documentada en `permisos.test.js`). El administrador conserva la excepción individual por evaluación. **Migración** `2026-12-09-plantillas-por-evaluador.sql`: las plantillas creadas antes por el administrador quedan inactivas; no se borran. Decisión del usuario: plantilla por equipo del evaluador (descartada: una plantilla compartida por toda la empresa).
**2. Cursos sugeridos por persona.** Se retira la pestaña «Cursos». Al abrir una persona en Analítica se calculan sus 3 brechas mayores y se buscan cursos en Coursera (API pública) y Udemy (búsqueda web de Azure, solo URL citadas). Se verifican los enlaces y se guarda en caché 12 h por competencia. Decisión del usuario: **solo sugerir**, sin aprobación ni plan. El flujo de catálogo y aprobación queda en el backend por el historial auditado, sin pantalla.
**3. Reentrenamiento.** Decisión del usuario: las correcciones de RRHH **no entrenan** el modelo, para que un criterio personal no se convierta en sesgo. Siguen siendo una revisión auditada de la etiqueta que se muestra. Se quitan el botón «Reentrenar modelo» y la ruta `POST /api/analitica/entrenar`. Antes de cada análisis, `modelo.reentrenar_si_cambio` reentrena con datos objetivos solo si cambió la huella del dataset y hay al menos 100 personas. Si el candidato no alcanza 0,80, se conserva el modelo activo. Se eliminan `combinar_correcciones` (A06), `db.correcciones_admin` y su prueba. `ia_correcciones.features` (R-07) queda sin uso.
**Tests.** `plantillasObjetivos.test.js` (equipo y propiedad), `permisos.test.js`, `test_validacion_grupos.py` (sin correcciones, reentrenamiento por huella), `test_busqueda_cursos.py` (caché y cursos por persona), `buscarCursos.test.js` (cursos por persona).

**Cifras.** Jest 1 964/1 964 (64 suites; `auth.rutas` y `loginCorreo` pasan solos con timeout de 60 s, en la VM lenta fallaron por tiempo); pytest 107 aprobadas, 5 omitidas; bundle del frontend con esbuild sin errores; `docs/matriz-rbac.md` regenerada.

## 2026-12-09 — Coursera por búsqueda web
**Hallazgo en producción.** La API pública de Coursera respondió `HTTP 405 Method Not Allowed` a la búsqueda por palabra (`courses.v1?q=search`) para las tres competencias consultadas. Udemy, por la búsqueda web de Azure, sí devolvió cursos.
**Cambio.** Coursera usa la misma búsqueda web de Azure OpenAI que Udemy (`busqueda_web(competencia, proveedor)`), con las mismas reglas: solo cuentan las URL citadas y cada una se verifica con la ruta de curso de su dominio. Se quita el cliente de la API (`courses.v1`).
**Test.** `test_coursera_por_busqueda_web_solo_paginas_de_curso_citadas`; pytest 107 aprobadas.

**Ajuste posterior (2026-12-09).** En producción la búsqueda volvió vacía sin aviso. Causa probable: gpt-5-mini agotaba `max_output_tokens` (1500) razonando y la respuesta llegaba sin citas. Cambios: `reasoning.effort=low` y 6000 tokens. Una respuesta sin citas, o sin ningún curso válido, ahora es un aviso visible que no se guarda en la caché. Los subdominios de idioma de Coursera (`es.coursera.org`) se normalizan. Pytest 109 aprobadas.

## 2026-12-09 — RNF-01: escaneo OWASP ZAP y cabeceras de la SPA
**Resultado.** ZAP baseline contra https://tipti-evaluacion.com: 0 FAIL (ninguna alerta High), 10 WARN, 58 PASS. El criterio del anteproyecto (0 High) se cumple. Las advertencias eran cabeceras ausentes en lo que sirve Nginx: el HTML y los assets.
**Cambio.** `frontend/nginx.conf` envía CSP, X-Frame-Options, X-Content-Type-Options, HSTS, Referrer-Policy, Permissions-Policy y COOP; el HTML va con `no-cache` y los assets con huella con `immutable`, más `server_tokens off`. La CSP permite solo scripts propios y el de Google Identity, `data:` para el logo en base64 y estilos inline por React y el botón de Google. La API no recibe estas cabeceras desde Nginx, porque las pone helmet y se duplicarían.
**Aceptado con motivo.** COEP (rompería Google Identity), contenido cacheable en los assets (es intencional), timestamp y «aplicación moderna» (informativas).
**Test.** `nginxCabeceras.test.js` (10). La sintaxis de Nginx no se pudo validar en la VM; se valida al desplegar, porque el contenedor `frontend` no arranca si el archivo está mal.

**Cierre de RNF-01 (2026-12-09).** Tras desplegar y vaciar la caché de Cloudflare, el escaneo final dio 0 FAIL, 61 PASS y 7 WARN, todas aceptadas con motivo (`docs/validacion/README.md`). Se añadió Permissions-Policy a los assets. Evidencias: `docs/validacion/evidencias/zap-20261209-*.html`.

## 2026-12-09 — CI en rojo desde el merge de IA: dos causas del entorno, no del código
**ci-analytics.** El `TestClient` de FastAPI exige `httpx`, que el CI no instalaba, y `test_embeddings_offline_reales` necesita `sentence-transformers`, que solo está en la imagen (`requirements-semantic.txt`). Ahora el workflow instala `httpx` y la prueba de embeddings se omite (`importorskip`) cuando falta la librería; se sigue ejecutando en el contenedor. Cobertura de `analytics` en ese CI: **71 %** (RNF-04, meta del 70 %).
**ci-rbac-e2e.** Las comprobaciones de RBAC pasaron todas. La que falló fue la prueba de migración de fases (`fases.pg.mjs`): hace `git show 4927918:db/schema.sql` y el `checkout` superficial del CI no trae ese commit. Ahora usa `fetch-depth: 0`.

## 2026-12-10 — Ficha para RRHH, cursos según tendencia y cursos de la empresa
**Hallazgo (prueba del usuario).** A Valeria Salazar se le puso 0 en 2027-Q1 y su tendencia pasó a declive, pero los cursos sugeridos no cambiaron. Hubo tres causas. Esa evaluación era solo de objetivos (`usa_competencias=false`). La de 2026-Q4, que sí tenía competencias, era de un período aún no cerrado. Y los cursos dependían solo de la brecha por competencia, con caché de 12 h por competencia. Además, el gráfico iba de 1 a 5 y el 0 quedaba fuera.
**Cambio en la regla (`busqueda_cursos.cursos_para_persona`).** (1) Se devuelven todas las competencias de la persona, en la meta o bajo ella. (2) Se refuerzan las que están bajo la meta (máximo 3). Si la tendencia vigente es declive o volátil, o el último resultado general está bajo 3, se completan con sus competencias más bajas, marcadas «por tendencia». (3) El nivel del curso es introductorio si la tendencia es declive o la brecha es de 2 o más, intermedio si la brecha es de 1 o más, y avanzado en otro caso; el nivel va en el pedido de búsqueda. (4) La caché es por (fuente, competencia, nivel), y «Buscar de nuevo» (`?refrescar=1`) la ignora. (5) Los cursos internos van primero: los del catálogo de la empresa con similitud ≥ 0,30 con la competencia en el formato de la persona, 2 por competencia. Después vienen Coursera y Udemy. (6) Hay una frase «Por qué» sin términos del modelo. `?solo=competencias` devuelve la ficha sin buscar, para dibujarla al instante.
**Pantalla.** La analítica de una persona muestra: estado en una frase, últimos resultados (eje desde 0, línea de meta 3), «Dónde reforzar» con barras de todas las competencias y «Qué hacer» con los cursos de la empresa, Coursera y Udemy y el botón «Buscar de nuevo». La explicación estadística queda en «Ver detalle del modelo». La corrección (humano en el ciclo) se mantiene, pero se abre desde «¿No coincide con lo que ves?».
**Pestaña Cursos.** Vuelve como «Cursos de la empresa», solo para RRHH (`catalogo_cursos.gestionar`, rol administrador). Muestra solo cursos internos cargados por CSV (vista previa → confirmación) y a qué competencias ayuda cada uno. Sin búsqueda en internet.
**Decisiones del usuario.** Botón «Buscar de nuevo»; cursos de la empresa primero; CSV solo para RRHH; mostrar todas las competencias. Se mantiene el humano en el ciclo, en forma discreta: el modelo clasifica con 60 % de confianza en casos como este, y una IA para decisiones de personal requiere supervisión humana.
**Tests.** `test_busqueda_cursos.py` (estable, declive como el caso de Valeria, último bajo la meta, sin brechas, internos por formato y similitud, nivel, caché por nivel y refresco, nivel en el pedido, ficha sin cursos) y `buscarCursos.test.js` (refrescar y solo competencias). Pytest 117 aprobadas.

## 2026-12-10 — Producción en Azure (RNF-06)
**Motivo.** La app corría en la PC del autor: si la PC se apagaba, el sistema quedaba fuera de línea. Se movió a una VM de Azure for Students para que esté disponible hasta la defensa (25/01/2027) y unas semanas después.
**Infraestructura.** VM `tipti-vm` (grupo `tipti-prod`, Central US): Standard_B2s (2 vCPU, 4 GB), Ubuntu 24.04, disco StandardSSD de 64 GB y 4 GB de swap. Tiene Docker, Compose y PowerShell 7, así que se usan los mismos scripts `deploy/*.ps1`. El NSG **no tiene puertos de entrada abiertos**: el tráfico entra solo por el túnel de Cloudflare (el mismo token y el mismo dominio) y la administración se hace con `az vm run-command`. El repo se clona con una deploy key de solo lectura (`tipti-vm`). Hay un presupuesto mensual de $45 con alertas al correo UDLA (80 % real y 100 % pronosticado). El costo estimado es de unos $40 al mes, pagados con el crédito de $100.
**Traslado.** Se usó el respaldo del deploy del 10/12 (sha256 verificado), restaurado con `restaurar.ps1 -EnInstalacionVacia`. Después se aplicaron las migraciones con `ejecutar.ps1 update` y se regeneró el modelo preentrenado (v3, accuracy 0,9933, mismas 7 clasificaciones). Se verificaron 51 evaluaciones, 14 colaboradores y 48 cursos. Para el corte se apagó la pila de la PC (`down`) y luego se publicó el túnel desde la VM (`up -Publicar`).
**Respaldo.** Cron diario a las 07:00 UTC (02:00 en Ecuador): `respaldar.ps1 -Destino /home/tipti/respaldos`, que conserva 14 días. Registro en `/var/log/tipti-respaldo.log`.
**Deploy desde ahora.** En Cloud Shell: `az vm run-command invoke -g tipti-prod -n tipti-vm --command-id RunShellScript --scripts 'cd /home/tipti/tipti-evaluacion && sudo -u tipti git pull && pwsh -File deploy/ejecutar.ps1 update -BackupDirectory /home/tipti/respaldos -Publicar'`.

## 2026-12-12 — Sesión vencida: el layout ya no se pinta con datos cacheados
**Bug.** Al abrir la app con una sesión vencida, el layout protegido (menú, nombre y rol) se pintaba con el usuario guardado en `localStorage`, y el formulario de login aparecía dentro de ese layout. Causa: `Protegida` y la cabecera leían `localStorage.usuario` sin consultar al backend, y `/` (el login) era una ruta más dentro del mismo shell.
**Cambio.** (1) `AuthProvider` (`frontend/src/auth.jsx`) valida el token con `GET /auth/me` antes de mostrar cualquier ruta protegida; mientras tanto se ve un loader ("Verificando tu sesión…"). Si el backend no responde, aparece un error con "Reintentar" y nada protegido. (2) El usuario y el rol salen de la respuesta del backend (`/auth/me` o el login). En el navegador solo se guarda el token y se borra el `usuario` que dejaron versiones anteriores. `/auth/me` devuelve `{correo, nombre, rol, cedula}`, sin `gen` ni las fechas del token. (3) Hay un interceptor global en `api.js`: ante un 401 con sesión abierta, limpia el token, avisa al contexto (que resetea el usuario y navega a `/login` con `replace`) y deja la petición pendiente, para que la pantalla que la hizo no procese un `undefined`. Sin contexto montado, recarga en `/login`. (4) `/login` es una ruta hermana del layout protegido, no hija; `/` lleva al inicio del rol. (5) El login muestra "Tu sesión expiró. Vuelve a iniciar sesión." con el mismo texto para toda sesión que deja de valer (S3).
**Tests.** `frontend/src/__tests__/sesionExpirada.test.jsx` (vitest + jsdom + Testing Library, 4 casos): token vencido con usuario cacheado (loader, sin menú ni datos anteriores, `/login` con aviso, almacenamiento limpio), sin token (directo al login, sin consultar `/auth/me`), sesión válida (nombre y rol del backend, no de `localStorage`) y 401 a mitad de sesión. `sesion.test.js`: `/auth/me` saneado. `ci-frontend` ahora ejecuta `npm test`.
