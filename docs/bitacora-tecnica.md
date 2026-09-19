## 2026-09-19 — Renombrado trimestre -> numero_periodo
**Commit:** <hash>  **Sección del documento:** 7.1 (diseño)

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

### Resumen completo
[pegar aquí el reporte tal cual]