# Revisión independiente de seguridad e integridad: csv-historial

Fecha: **2026-11-08**. HEAD: **9917d91b10c8e581c7607afeab73d12401c1f393**.

Alcance: cambios sin commitear contra ese HEAD, incluidos los archivos nuevos sin seguimiento. Se identificaron con `git status --short`, `git diff HEAD --stat` y `git diff HEAD`. Se contrastaron los archivos completos con sus dependencias y con el plan aprobado; su sección 0 prevalece. No se hicieron correcciones, commits ni escrituras en la base de desarrollo.

## Foco solicitado (transcripción literal)

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> Cambios sin commitear de la tarea «carga CSV en dos pestañas e historial importado» y «solo trimestral». Plan aprobado: docs/revisiones/2026-11-09-csv-historial-plan.md (la sección 0 prevalece). Archivos nuevos sin seguimiento incluidos: backend/src/utils/cargaHistorial.util.js, backend/src/services/cargaHistorial.service.js, backend/src/controllers/cargaHistorial.controller.js, backend/src/recursos/demo-historial.csv, db/migraciones/2026-11-09-historial-importado.sql, analytics/app/serie.py, frontend/src/components/CargaHistorial.jsx, frontend/src/components/SerieDesempeno.jsx y sus tests (backend/tests/cargaHistorial.*.test.js, backend/tests/historialImportado.test.js, backend/tests/e2e/historial.pg.mjs, analytics/tests/test_historial_importado.py).
> Revisar:
> - db/schema.sql (sección 2.5 y privilegios) y la migración: equivalencia entre ambas, idempotencia, CHECK de escala/precisión/NaN, UNIQUE, FK y ON DELETE, regla S1 en las dos funciones nuevas (nombres calificados, search_path), condiciones de los dos triggers y los casos que cubren o dejan fuera, y GRANT/REVOKE para app_rw y analytics_ro.
> - planificarHistorial: cada regla de la sección 6 del plan con la sección 0 (sin frecuencia, igualdad de año y trimestre), el cálculo de «período terminado» con zona.hoy(), los duplicados en el archivo, el análisis de puntajes (coma o punto, 2 decimales, sin redondeo), el todo o nada y la huella.
> - cargaHistorial.service: orden y alcance de los bloqueos frente a activar(), al marcado de no sujeto y a la carga de personal; uso del client de la transacción; traducción de errores (23505/23514/55P03/40P01); qué se escribe en la bitácora al cargar y al borrar; borrado de un lote sin bloqueo de fila; validación del id y del motivo.
> - periodos.service.js::activar: exclusión de quien tiene historial importado en el INSERT y en el aviso de no evaluables, tipos y numeración de parámetros SQL, y coherencia con el trigger trg_evaluacion_sin_historial.
> - empresa.service.js::actualizarCiclo: el rechazo de frecuencias distintas de trimestral y lo que queda del bloqueo por períodos del año en curso.
> - Analítica (analytics/app/db.py, main.py, serie.py): la UNION con historial_importado (columnas, tipos, filtros activo_app y estado), el orden cronológico, periodos_importados y serie_cambio, y el impacto en features_por_colaborador, clasificar_todos (hasta_periodo) y el test de no-regresión del orden temporal.
> - Frontend (Colaboradores.jsx, CargaHistorial.jsx, SerieDesempeno.jsx, Dashboard.jsx, PanelAdmin.jsx): manejo de errores y estados, la reclasificación tras importar o borrar, accesibilidad de las pestañas y de los avisos, y que no se duplique una regla del backend.
> - seed-demo.js y db/seed/seed.py: determinismo, coherencia de los puntajes del CSV demo con los pesos del formato por trimestre, y el orden de vaciado de tablas.
> - Tests nuevos y modificados: si comprueban lo que dicen comprobar y qué casos relevantes faltan.

## Resultado

**4 hallazgos: 0 críticos, 0 altos, 2 medios y 2 bajos.** La ruta normal tiene defensas útiles y pasa las pruebas del backend, pero quedan huecos de integridad en la exclusión entre fuentes y en las clasificaciones después del borrado; no corresponde dar por cerrada la tarea solo por el resultado de Jest.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| CH-01 | Media | Los triggers permiten dos resultados del mismo trimestre bajo concurrencia SQL | Inferido: consultas sin serialización en ambas funciones; reproducción propuesta en dos sesiones |
| CH-02 | Media | Reclasificar después de borrar puede conservar resultados obsoletos o duplicar personas | Inferido: cambio de `hasta_periodo`, upsert por persona/período y listado sin seleccionar una versión vigente |
| CH-03 | Baja | El identificador del lote admite valores fuera de INTEGER y termina en 500 | Ejecutado con servicio real y base simulada; respuesta PostgreSQL real inferida |
| CH-04 | Baja | Las pestañas declaran semántica ARIA sin implementar su navegación por teclado | Inferido del componente completo; no se ejecutó navegador ni lector de pantalla |

## CH-01 — Exclusión entre fuentes vulnerable a concurrencia SQL

- **Severidad:** media.
- **Ubicación:** `db/schema.sql:960`, `db/schema.sql:981`; también `db/migraciones/2026-11-09-historial-importado.sql:77` y `:96`.
- **Defecto:** cada trigger consulta la otra tabla con `EXISTS`, pero no adquiere un bloqueo común ni existe una restricción única entre las dos tablas. Una transacción no ve el INSERT sin confirmar de otra. Los bloqueos KEY SHARE de las FK sobre una misma persona son compatibles. Las UNIQUE locales no detectan que las dos fuentes contienen el mismo resultado.
- **Reproducción propuesta, no ejecutada:** exclusivamente en una base desechable con el schema nuevo y perfil demo, preparar un lote y usar dos sesiones con aislamiento READ COMMITTED. No ejecutar sobre desarrollo.

Preparación como propietario de la base desechable (anotar el ID devuelto como `L`):

```sql
INSERT INTO public.historial_lotes (archivo, sha256, filas, cargado_por)
VALUES ('revision.csv', repeat('a',64), 1, 'revision@ejemplo.test') RETURNING id;
```

Sesión A (sustituir `L` por el ID obtenido):

```sql
BEGIN;
SET LOCAL ROLE app_rw;
INSERT INTO public.historial_importado
  (lote_id, cedula, anio, numero_periodo, puntaje_final)
VALUES (L, '0912345600', 2025, 3, 3.00);
-- Dejar abierta. La evaluadora de la demo no tiene evaluación en ese trimestre.
```

Sesión B, antes del COMMIT de A:

```sql
BEGIN;
SET LOCAL ROLE app_rw;
INSERT INTO public.evaluaciones
 (periodo_id, anio, numero_periodo, cedula, nombre_colaborador, formato_codigo,
  correo_evaluador_original, cedula_evaluador_original,
  correo_evaluador_actual, cedula_evaluador_actual,
  usa_objetivos, usa_competencias, peso_objetivos, peso_competencias)
SELECT id, anio, numero_periodo, '0912345600', 'Persona de revisión', 'ED-5A6',
       'gerente@tipti-evaluacion.com', '0912345618',
       'gerente@tipti-evaluacion.com', '0912345618', TRUE, FALSE, 100, 0
FROM public.config_periodo WHERE anio=2025 AND numero_periodo=3;
COMMIT;
```

Confirmar A y consultar la coincidencia:

```sql
COMMIT;
SELECT h.cedula, h.anio, h.numero_periodo
FROM public.historial_importado h
JOIN public.evaluaciones e USING (cedula, anio, numero_periodo);
```

- **Salida deducida, no observada:** ambos INSERT pasan; la consulta final devuelve a `0912345600` en 2025/3. No hay comprobación diferida al COMMIT.
- **Impacto concreto:** un escritor SQL con los privilegios de `app_rw`, o un camino futuro que no tome el bloqueo del servicio, puede dejar dos resultados del mismo trimestre. Al completar la evaluación real, la UNION ALL cuenta ambos. La API de confirmar frente a activar sí comparte bloqueo: no se atribuye esta carrera al flujo normal protegido.
- **Arquitectura:** contradice la garantía de `CLAUDE.md` de estados inválidos estructuralmente imposibles y su afirmación de que la base impide una evaluación en un trimestre importado. La defensa depende aquí de que cada escritor respete un protocolo externo.
- **Corrección propuesta:** imponer una identidad común de resultado mediante una restricción compartida, o serializar ambos escritores en la base antes de comprobar la otra fuente, con lecturas que observen al ganador y un aislamiento soportado explícitamente. Mantener un orden único con los bloqueos del servicio. Añadir una prueba PostgreSQL con dos conexiones y barreras; no basta probar los triggers secuencialmente.

## CH-02 — El borrado no deja una clasificación vigente inequívoca

- **Severidad:** media.
- **Ubicación:** `frontend/src/components/CargaHistorial.jsx:101`, en interacción con `analytics/app/main.py:71`. Dependencia causal: `analytics/app/modelo.py:130` y `:153`.
- **Defecto:** la nueva operación de borrar llama a `clasificar_todos`, pero este solo inserta/actualiza por `(cedula, hasta_periodo)`. Al desaparecer el último punto importado, `hasta_periodo` retrocede y se escribe otra fila sin retirar la anterior. `tendencias()` devuelve todas las filas de clasificaciones de la persona. Si la persona deja de alcanzar el mínimo, no se escribe ninguna fila que invalide la vieja.
- **Reproducción propuesta, no ejecutada:** en una instalación desechable con modelo activo, persona activa A con dos evaluaciones reales 2024-Q1 y Q2 y sin otras; importar para A un lote con 2025-Q1 y Q2, ya terminados. Ejecutar `POST /api/analitica/clasificar`; borrar el lote desde la pestaña Historial, que llama otra vez a clasificar. Consultar:

```sql
SELECT cedula, hasta_periodo, features->>'n_periodos' AS n, generado_en
FROM public.clasificaciones_tendencia
WHERE cedula = 'CEDULA_DE_A' ORDER BY generado_en;
```

Y `GET /api/analitica/tendencias` como admin.

- **Resultado deducido, no observado:** permanecen las filas `(A,2025-Q2,n=4)` y `(A,2024-Q2,n=2)`; ambas salen en el listado. Con un colaborador que solo tenía los puntos del lote eliminado, su clasificación anterior sigue visible aunque ya no tenga serie suficiente. Si el conjunto entero queda sin candidatos, `clf.predict(X[FEATURE_COLS])` recibe cero muestras antes de poder devolver un resultado de cero clasificados; ese error tampoco se maneja aquí.
- **Impacto concreto:** RRHH puede ver dos tendencias y dos niveles de atención para la misma persona, conteos inflados y filas con la misma clave React. Seleccionar cualquiera consulta el último detalle por fecha de generación, que puede no corresponder a la fila pulsada. En el caso sin historial suficiente se sigue mostrando una conclusión que ya no tiene datos de respaldo. Reclasificar correctamente no elimina estos estados; es distinto del límite aprobado de necesitar reclasificación tras cambiar la serie.
- **Corrección propuesta:** definir y consultar una sola clasificación vigente por colaborador, conservando versiones anteriores para auditoría/HITL sin incluirlas en los conteos actuales. Invalidar la vigencia cuando el colaborador deja de alcanzar el mínimo y manejar cero candidatos sin invocar predict. Publicar el resultado de una reclasificación de forma consistente. Añadir pruebas de importar un último período, borrarlo y reclasificar, de pérdida del mínimo y de conjunto vacío.
- **Cobertura actual:** las 8 pruebas puras de `analytics/tests/test_historial_importado.py` verifican orden, features y conteo, pero ninguna ejecuta `clasificar_todos`, su persistencia ni `/tendencias` tras borrar. Los tests del servicio de historial tampoco incluyen esa integración.

## CH-03 — Identificadores fuera del rango SQL admitidos

- **Severidad:** baja.
- **Ubicación:** `backend/src/services/cargaHistorial.service.js:177`.
- **Defecto:** `Number.isInteger` y la comparación textual aceptan `2147483648` y hasta `9007199254740992`; el primero ya supera el máximo de `SERIAL`/INTEGER, y el segundo además no es un entero seguro en JavaScript. Llegan al parámetro de `WHERE id = $1`.
- **Reproducción ejecutada:** desde la raíz, este script en memoria carga el servicio real, intercepta únicamente su dependencia de base y simula el SQLSTATE que produciría INTEGER. No conecta a PostgreSQL ni crea archivos:

```powershell
@'
const p = require.resolve('./backend/src/config/db');
let consulta;
const db = {tx: async fn => fn({query: async (sql, params) => {
  if (/FROM historial_lotes WHERE id/.test(sql)) {
    consulta=params[0];
    throw Object.assign(new Error('simulado: integer out of range'), {code:'22003'});
  }
  return {rows:[]};
}}), query:async()=>({rows:[]})};
require.cache[p]={id:p,filename:p,loaded:true,exports:db};
const svc=require('./backend/src/services/cargaHistorial.service');
(async()=>{for(const id of ['1x','2147483648','9007199254740992']) {
  consulta=undefined;
  try {await svc.eliminarLote(id,'motivo suficientemente largo','admin@x');}
  catch(e){console.log(JSON.stringify({id,consulta:consulta??null,
    status:e.status??null,code:e.code??null}));}
}})();
'@ | node
```

Salida observada:

```json
{"id":"1x","consulta":null,"status":400,"code":null}
{"id":"2147483648","consulta":2147483648,"status":null,"code":"22003"}
{"id":"9007199254740992","consulta":9007199254740992,"status":null,"code":"22003"}
```

- **Qué demuestra:** el filtro deja pasar ambos valores y no traduce 22003. El SQLSTATE real de PostgreSQL y la respuesta HTTP no se ejecutaron; se deduce el 500 de `middleware/error.js::errorHandler`, que solo trata `AppError` como error funcional. No se afirma que el simulador haya probado PostgreSQL.
- **Impacto concreto:** una petición autenticada con un ID imposible produce un fallo interno en vez de 400/404; genera ruido de errores y un mensaje incorrecto al usuario. No se observó acceso indebido ni borrado de otro lote.
- **Corrección propuesta:** exigir representación decimal canónica, `Number.isSafeInteger(id)` y rango `1..2147483647` antes de abrir transacción. Añadir los límites al test y una petición HTTP con el servicio real sobre PostgreSQL desechable.

## CH-04 — Pestañas sin navegación de teclado coherente con ARIA

- **Severidad:** baja.
- **Ubicación:** `frontend/src/pages/Colaboradores.jsx:158`.
- **Defecto:** se anuncian `tablist`, `tab`, `aria-selected` y `aria-controls`, pero ambos botones quedan en el orden de Tab y no hay `onKeyDown`, movimiento de foco ni `tabIndex` según selección. El panel carece de un punto de foco propio; la pestaña inactiva referencia un panel que se desmonta.
- **Reproducción propuesta, no ejecutada en navegador:** entrar en Colaboradores usando teclado, enfocar Personal y pulsar Flecha derecha/izquierda, Home y End. El componente no tiene manejadores que cambien selección/foco; Tab visita también la pestaña no seleccionada. Verificar después con lector de pantalla el panel referenciado por la pestaña inactiva.
- **Evidencia:** lectura completa de `TarjetaCarga`; la única transición de pestaña es `onClick={() => setPestana(k)}`. Enter/Espacio siguen funcionando por ser botones nativos: no se afirma que la pantalla sea totalmente inaccesible.
- **Impacto concreto:** quien usa el patrón anunciado de pestañas con teclado no puede recorrerlo como tal, y las relaciones ARIA quedan incompletas. No hay tests de interacción frontend que detecten este caso.
- **Corrección propuesta:** implementar foco itinerante (`tabIndex=0/-1`), flechas y Home/End, activación coherente y paneles identificables estables; dar acceso por foco al panel cuando sea necesario. Alternativamente usar controles de selección con semántica y comportamiento nativos coherentes. Verificar con teclado y lector de pantalla.

## Lo comprobado sin hallazgos

Se separa evidencia ejecutada de inspección. Un test verde con base simulada no demuestra el comportamiento del motor SQL.

- **Ejecutado:** `npm test -- --runInBand` desde `backend/`: **54/54 suites, 1816/1816 pruebas, 0 snapshots, salida 0, 39,908 s**. Incluye los nuevos tests de historial y los modificados de ciclo, personal y seed, además de las comprobaciones existentes de permisos y matriz RBAC. No se ejecutaron los módulos e2e PostgreSQL con este comando.
- **Planificador, ejecutado mediante sus tests:** rechaza cuentas de sistema, no sujetos, cédula desconocida/vacía, años/trimestres inválidos, final ausente, NaN, exponentes, valores fuera de escala y tres decimales; acepta coma/punto, 0 y 5. Los parciales vacíos son opcionales y la inactividad genera aviso. Los duplicados rechazan todas las filas del grupo; una sola rechazada impide aplicar el lote. Se verifica que no se exige ponderación de parciales, conforme a D3.
- **Fechas y huella, ejecutado mediante sus tests:** Q3 se rechaza el 30/09 y se admite el 01/10; a `2026-10-01T01:00:00Z` el día local sigue siendo 30/09. La huella cambia con bytes y con cambios del contexto que alteran el plan. **Inspección:** confirmar vuelve a calcular con `zona.hoy()` bajo bloqueos; la huella contiene el plan y SHA del archivo, no autoriza escrituras por sí misma.
- **Servicio, tests con base simulada e inspección:** preview usa REPEATABLE READ READ ONLY. Confirmar usa el client de la transacción para lecturas, lote, filas y bitácora; no abre otra conexión al pool dentro de ella. La auditoría conserva archivo, SHA, codificación, resumen y filas con los tres puntajes. Borrar audita motivo y todas las filas antes del DELETE de hijos y luego padre; un fallo de bitácora aborta. Los tests simulan rollback, no lo prueban en PostgreSQL.
- **Bloqueos, inspección:** confirmar toma primero el consultivo de sujetos, después `replica.bloquearColaboradores` (períodos FOR SHARE y tabla colaboradores EXCLUSIVE); activar y marcado de no sujeto toman el mismo consultivo primero. La carga de personal queda serializada por los bloqueos de períodos/colaboradores. El borrado toma el consultivo, compartido por los escritores de historial de esta API y por activar: no necesita UPDATE ni FOR UPDATE del lote para serializar esos caminos. 23505/23514 se traducen a 409 con nueva previa y 55P03/40P01 pasan por `traducirBloqueo`. No se ejecutó concurrencia real; CH-01 delimita lo que esta protección no cubre.
- **Activar, inspección y tests con SQL simulado:** INSERT, aviso de carencias y aviso separado usan la misma igualdad de cédula, año, número y períodos/año que el trigger. `$10` del INSERT corresponde a `periodo.periodos_por_anio`; las otras consultas reciben 4 y 3 parámetros respectivamente, con roles como array enum. No encontré desajuste de numeración/tipos por lectura; no se validó la inferencia de tipos contra PostgreSQL real.
- **Solo trimestral, ejecutado mediante tests e inspección:** se rechazan las otras cinco frecuencias del enum y una inexistente antes de guardar; se acepta trimestral. El bloqueo por períodos del año actual solo actúa cuando se intenta cambiar de una frecuencia previa a trimestral; usa el año de Guayaquil. Se conserva el soporte de snapshots históricos de otras frecuencias, como exige la sección 0. No considero la conservación de ese bloqueo una contradicción del alcance.
- **Esquema/migración, inspección y comparación textual de tests:** las dos tablas y las dos funciones tienen definiciones equivalentes; FK RESTRICT para lote y persona, UNIQUE por cédula/año/número, CHECK trimestral/4, año 2000–2100, número 1–4, final obligatorio y parciales opcionales en [0,5] sin NaN. Las funciones califican tablas y tipo `rol_acceso` y fijan `search_path = pg_catalog, public, pg_temp`: no encontré violación nueva de S1. UPDATE de historial dispara rechazo, además de retirarse el permiso a app_rw. Los triggers cubren INSERT y los cambios de identidad declarados de evaluación; no pretenden borrar historia al marcar posteriormente como no sujeto, límite aprobado.
- **Precisión SQL, inspección:** `NUMERIC(4,2)` almacena centésimas, pero convierte/redondea la entrada antes de los CHECK. El rechazo de un CSV con tres decimales lo hace el backend, que no redondea; no debe confundirse con una prueba de rechazo de tres decimales por SQL directo. Es coherente con los tipos existentes de evaluaciones; las pruebas e2e nuevas no ejercitan ese matiz.
- **Idempotencia, inspección:** migración envuelta en BEGIN/COMMIT, tablas/índice IF NOT EXISTS, funciones CREATE OR REPLACE y triggers DROP IF EXISTS/CREATE. Es idempotente sobre la versión esperada del esquema; no repara una tabla preexistente con definición distinta. No se aplicó dos veces realmente. app_rw recibe SELECT/INSERT/DELETE y secuencias, sin UPDATE; analytics_ro recibe SELECT sobre tablas. Hay una diferencia literal de privilegios: schema concede USAGE/SELECT en todas las secuencias a analytics_ro y la migración no concede los de las dos nuevas. Ninguna lectura analítica nueva necesita secuencias; no identifico impacto funcional actual ni la cuento como hallazgo.
- **Analítica, inspección:** ambas ramas del histórico tienen las mismas nueve columnas; reales solo `lista` con puntaje y colaborador activo, importadas con puntaje final obligatorio y el mismo filtro activo. Frecuencia/cadencia provienen de cada fuente, y el nivel importado es el actual (límite aprobado). El detalle conserva las columnas del sello, marca importado, cuenta importados y ordena con la función temporal. `serie_cambio` compara solamente longitud contra n_periodos, tal como especifica el plan: no es una huella de contenido. Si se borra y sustituye el mismo número de puntos sin reclasificar, no detectará ese cambio. El detalle no añade filtro de activo_app, como tampoco lo tenía antes; no se atribuye a esta tarea una regresión en ese punto.
- **Orden temporal, inspección:** `serie.py` usa cadencia por fila tanto en DataFrame como en detalle; no se modifican `periodo.py`, `FEATURE_COLS` ni el PDI. El test existente de no regresión permanece, y el nuevo caso M03/Q2 es una prueba de compatibilidad interna; no significa que el CSV admita frecuencia mensual. **No se ejecutaron las 8 pruebas Python** por falta de intérprete utilizable. El test nuevo llamado «sin importados los features no cambian» compara dos caminos que ya usan `ordenar_historico`; aislado no demuestra equivalencia con el código anterior. La prueba existente del orden antiguo y la lectura del diff aportan evidencia adicional.
- **Demo, ejecutado mediante Jest:** generación en memoria coincide con los tres archivos versionados; **28 filas para 7 personas**, anteriores a las **35 evaluaciones de 5 períodos** reales del seed. Planificador real acepta las 28 con 0 rechazos sobre contexto demo simulado. Se comprueba ponderación según formato/trimestre, rango, centésimas y las 7 trayectorias de 9 puntos. **Inspección:** generador sin aleatoriedad y orden fijo; `seed.py` borra historial_importado antes que historial_lotes y ambos antes de colaboradores. No se ejecutó el seed ni se regeneraron archivos.
- **Frontend, inspección:** la regla de período terminado, escala, duplicados y todo o nada la decide el backend; la UI consume `aplicable` y motivos. El motivo usa el límite de caracteres también como ayuda de formulario; el servidor lo exige independientemente. Importar y borrar intentan reclasificar sin reentrenar y muestran su fallo sin afirmar que se revirtió el historial ya confirmado. Los avisos de carga/borrado tienen role alert. Los puntos importados se distinguen y cuentan; el aviso de serie cambiada se muestra. Se quitó la tarjeta de sincronización, pero permanecen ruta y permiso. No se ejecutó interacción gráfica.

## Validación realizada y límites

### Inventario de archivos examinados

Los 22 archivos modificados iniciales fueron `CLAUDE.md`; `analytics/app/{db.py,main.py}`; `backend/scripts/seed-demo.js`; `backend/src/config/permisos.js`; `backend/src/controllers/cargaColaboradores.controller.js`; `backend/src/routes/index.js`; `backend/src/services/{cargaColaboradores,empresa,periodos}.service.js`; `backend/src/utils/cargaColaboradores.util.js`; `backend/tests/{cargaColaboradores.service,empresa.ciclo,seedDemo}.test.js`; `backend/tests/e2e/rbac.e2e.mjs`; `db/migraciones/README.md`; `db/schema.sql`; `db/seed/seed.py`; `docs/matriz-rbac.md`; `frontend/src/pages/{Colaboradores,Dashboard,PanelAdmin}.jsx`.

Se incluyeron los 14 archivos nuevos del foco: util/servicio/controlador/CSV de historial; tres tests cargaHistorial y historialImportado; e2e historial.pg.mjs; migración; serie.py y su test Python; dos componentes frontend. Se leyó además el plan sin seguimiento. Entre las dependencias seguidas: db.tx, zona, CSV, replica, colaboradores.repo, asignaciones, errorHandler, cliente HTTP frontend, modelo/features y utilidades de períodos. Las afirmaciones anteriores se basan en el contenido y los resultados observados, no en aceptar los comentarios de esos archivos.

### Comandos y resultados

| Comando / actuación | Resultado |
|---|---|
| `git status --short`, `git diff HEAD --stat`, `git rev-parse HEAD`, `git diff HEAD` | Inventario y HEAD indicados arriba; Git advierte que no puede leer el ignore global de Carlos |
| `rg --files -g AGENTS.md -g CLAUDE.md`; lecturas `Get-Content -Encoding utf8` completas, divididas por tamaño; búsquedas `rg -n` | Se encontró CLAUDE.md; no se encontró AGENTS.md en el árbol consultado |
| `npm test -- --runInBand`, desde backend | **54 suites y 1816 pruebas pasadas**, 0 fallidas, salida 0; incluye cobertura por el script npm existente |
| `npm run build`, desde frontend | **Salida 1** antes de compilar: esbuild no puede leer `../../..` por acceso denegado y no resuelve vite.config.js. No es evidencia de un defecto del cambio |
| `docker version --format '{{.Server.Version}}'` | Acceso denegado a configuración y API de Docker; no se levantó ni destruyó ninguna pila |
| `python --version`; consulta `Get-Command py,python3,psql` | Python no ejecutable; python3 es alias de WindowsApps, sin py/psql disponibles en PATH |
| Script Node en memoria de CH-03 | 1 ID textual rechazado y 2 IDs fuera de rango pasados a SQL; error 22003 simulado no traducido |

No se ejecutó `npm run test:rbac` porque el motor Docker es inaccesible. Se leyeron sus cambios y el módulo nuevo: sus casos de triggers son secuenciales, no prueban la carrera CH-01; tampoco ejecutan dos veces la migración nueva ni la analítica después del borrado. Los tests de identidad SQL con Jest comparan texto o sentencias simuladas, no sustituyen esas comprobaciones.

No se ejecutaron migraciones, restricciones, permisos efectivos, cambios de frecuencia, carreras ni consultas analíticas sobre PostgreSQL real; tampoco clasificación real con scikit-learn, pruebas Python, navegador o lector de pantalla. Los pasos propuestos de CH-01 y CH-02 quedan explícitamente pendientes de ejecución desechable. No se usaron cuentas externas, no se enviaron mensajes ni se crearon tablas/scripts temporales de revisión que deban limpiarse. El único documento de revisión creado es este informe.
