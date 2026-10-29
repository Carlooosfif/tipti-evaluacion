# Verificación independiente de las correcciones de carga CSV

Fecha: **2026-10-28**. HEAD: `3e8ea6a497aaed4591e8d8298aea749520655af5`.

Alcance: cambios sin commitear contra ese HEAD, incluidos archivos nuevos. Segunda ronda limitada a las correcciones CSV-01 a CSV-05 y al cambio adicional del script; no constituye una nueva auditoría completa de la carga.

Foco solicitado, copiado literalmente:

> Puntos que hay que revisar específicamente (además de la seguridad e integridad
> generales de los cambios). Son preguntas que verificar, no conclusiones que
> aceptar:
>
> Segunda ronda: verifica SOLO las correcciones de los hallazgos CSV-01 a CSV-05 de docs/revisiones/2026-10-28-carga-csv.md (no repitas la revisión completa), más un cambio adicional en el script de revisión.
> 1. CSV-01: backend/src/utils/cargaColaboradores.util.js, bajas implícitas que excluyen las cuentas manuales y las de rol administrador o superadministrador.
> 2. CSV-02: las bajas implícitas se calculan antes de validar y entran como inactivos en el estado proyectado; que un evaluador dado de baja implícita se rechace, también en cascada.
> 3. CSV-03: la cédula y el nombre del evaluador resueltos en el estado proyectado entran en el plan (cambios y aplicar) y por tanto en la huella; que un cambio de titular del correo entre vista previa y confirmación cambie la huella; si quedan otros datos de identidad o efectos que el plan no fije.
> 4. CSV-04: backend/src/utils/csv.util.js, rechazo de texto tras una comilla de cierre; que lo válido (comillas escapadas, cierre seguido de separador, CRLF o fin) siga aceptándose.
> 5. CSV-05: celdasSobrantes y su uso en cargaColaboradores.service.js y planificar: datos fuera de las columnas de la cabecera o bajo un título vacío rechazan la fila; las celdas vacías sobrantes se toleran.
> 6. Las pruebas nuevas o ajustadas para cada punto en backend/tests/csv.util.test.js, cargaColaboradores.util.test.js y cargaColaboradores.service.test.js (incluida la de D2 sin rol de por medio): si prueban lo que dicen.
> 7. frontend/src/pages/Colaboradores.jsx: muestra el nombre y la cédula del evaluador en la vista previa.
> 8. scripts/revisar-con-codex.ps1: $global:OutputEncoding en lugar de $OutputEncoding de ámbito de script (en Windows PowerShell 5.1 el de ámbito de script no se aplicaba y las tildes del prompt llegaban como ?). Comprueba que este prompt te llegó con tildes (específicamente, revisión, cédula).

## Resultado

**1 hallazgo: 0 críticos, 0 altos, 1 medio y 0 bajos.** Se corrigen las cinco reproducciones originales; queda incompleta la fijación de los efectos de la reasignación en CSV-03.

## Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia (ejecutado o inferido) |
|---|---|---|---|
| CSV-V01 | Media | La huella no fija qué evaluación activa se reasignará ni su evaluador anterior | Ejecutado: huellas iguales con distintos destinatarios de la escritura; efecto SQL inferido |

## CSV-V01 — Media — Efectos de reasignación fuera de la huella

**Ubicación:** `backend/src/utils/cargaColaboradores.util.js:439`; lectura insuficiente del contexto en `backend/src/services/replica.service.js:70`; aplicación en `backend/src/repositories/evaluaciones.repo.js:125`.

**Reproducción ejecutada:** desde la raíz, here-string PowerShell enviado a `node`, sin conexión a PostgreSQL. Fragmento mínimo equivalente a la ejecución:

```js
const {planificar,huellaDelPlan} = require('./backend/src/utils/cargaColaboradores.util');
const p=(cedula,correo,rol=null)=>({cedula,correo,rol,
  nombre_completo:cedula,activo_app:true,origen:'sincronizado'});
const ctx={
  colaboradores:[p('COLAB1','colab@tipti.market'),
    p('JEFE1','jefe@tipti.market','evaluador'),
    p('JEFE2','otro@tipti.market','evaluador')],
  formatos:[],dominios:['tipti.market'],
  rolesQuePuedenEvaluar:['evaluador','administrador'],
  enCurso:[{id:77,cedula:'COLAB1',cedula_evaluador_actual:'JEFE1',estado:'en_progreso'}]
};
const es=[{fila:2,crudo:{cedula:'COLAB1',correo_evaluador:'jefe@tipti.market'}}];
const a=planificar(es,ctx);
const b=planificar(es,{...ctx,enCurso:[
  {id:88,cedula:'COLAB1',cedula_evaluador_actual:'JEFE2',estado:'en_progreso'}]});
console.log(huellaDelPlan(a,'mismo')===huellaDelPlan(b,'mismo'));
console.log(a.filas[0].avisos);
```

**Salida observada:** igualdad `true`; aviso `["1 evaluación(es) del período activo pasarán al nuevo evaluador."]`. La ejecución original imprimió además ambos conjuntos: evaluación 77 con JEFE1 frente a evaluación 88 con JEFE2. El contexto real ni siquiera selecciona `id` o `periodo_id`; añadirlos al contexto de la reproducción tampoco altera el plan.

**Impacto concreto:** entre vista previa y confirmación puede cerrarse un período y activarse otro con una evaluación distinta del mismo colaborador. Si se mantiene el número de evaluaciones activas, el plan y la huella permanecen iguales. La confirmación puede reasignar una evaluación de un período que no estaba activo al previsualizar. También puede cambiar el evaluador anterior sin alterar la huella. En la reproducción, la primera evaluación ya pertenece a JEFE1 y la CTE no la actualizaría; la segunda pertenece a JEFE2 y sí la reasignaría a JEFE1, con historial. Cambia incluso la cantidad de escrituras efectivas, aunque el aviso sea idéntico.

**Ejecutado frente a inferido:** se ejecutaron el planificador y el cálculo de huellas. La aceptación por la comparación de `confirmar` y las distintas escrituras se deducen del código del servicio y de la CTE; no se ejecutó este flujo en PostgreSQL ni una carrera de períodos. Es una limitación residual del punto 3 solicitado, no una repetición del defecto original del titular del correo, que sí está corregido.

**Corrección propuesta:** leer y fijar en el plan la lista ordenada de evaluaciones afectadas, con su ID, período y cédula de evaluador anterior; distinguir las que ya tienen al destinatario. Revalidar esa lista al confirmar y garantizar su estabilidad hasta la escritura mediante los bloqueos adecuados sobre períodos/evaluaciones, o aplicar con condiciones que exijan el conjunto esperado. Un mero contador de avisos no identifica los efectos. Añadir una prueba que sustituya una evaluación activa por otra manteniendo el contador y exija una nueva huella.

**Arquitectura:** no se demostró una escritura sobre períodos cerrados ni una violación del snapshot de `CLAUDE.md`: la CTE sigue filtrando por período activo. El defecto afecta al contrato de confirmación del plan y a la identificación de sus efectos, dentro del foco explícito de CSV-03.

## Lo comprobado sin hallazgos

- **CSV-01:** el filtro de bajas excluye `origen === 'manual'` y ambos roles de sistema, antes de construir el estado proyectado. Las pruebas ejecutadas esperan exactamente las bajas ordinarias y excluyen expresamente administrador y superadministrador sincronizados. Se elimina la contradicción original con la separación de funciones de `CLAUDE.md`.
- **CSV-02:** las bajas se calculan antes del bucle y se proyectan como inactivos en cada vuelta. Pasó la prueba directa nueva. Ejecuté además dos filas dependientes: NUEVO1, evaluador nuevo asignado al JEFE1 ausente, y COLAB1 asignado a NUEVO1. Salida: NUEVO1 `rechazada`, motivo `el evaluador está inactivo`; COLAB1 `rechazada`, motivo `no existe en la base ni entre las filas válidas del archivo`. La cascada también funciona cuando su origen es una baja implícita.
- **CSV-03, identidad corregida:** el plan conserva `cedula_evaluador` y `nombre_evaluador` en `cambios`, y `evaluador_cedula` en `aplicar`; la huella serializa el plan entero. El nombre entra en la huella a través de `cambios`, aunque no se duplica en `aplicar`. La aplicación vuelve a resolver nombre y cédula por correo después de escribir las personas. El bloqueo exclusivo de colaboradores y la primera pasada hacen coherente esa resolución con el estado proyectado, por lectura. `evaluador_cedula` no se pasa como precondición al núcleo de escritura; no se demostró un destinatario distinto bajo ese bloqueo.
- **Cambio de titular entre pasos:** ejecuté el plan con JEFE1 como titular de `jefe@tipti.market`, después lo liberé en el contexto y se lo asigné a JEFE2: `titularCambiaHuella true`. Ejecuté también `vistaPrevia` y `confirmar` reales con `db.tx/query` simulados, sin base: tras cambiar el titular, `confirmar` respondió **409**, con **0 escrituras**. No equivale a una prueba HTTP o PostgreSQL real.
- **CSV-04:** el parser rechaza `x;"Ana"Maria` con **400**, fila 1, campo 2. La prueba del repositorio también verifica fila 2/campo 2. Ejecuté `parsear('"a""b";"c"\r\n"d"',';')`: devuelve `[a"b,c]` y `[d]`, conservando escape, cierre seguido de separador, CRLF y fin. Pasaron las pruebas existentes de campos vacíos y saltos internos.
- **CSV-05, integración ejecutada:** llamé a `vistaPrevia` real con contexto de base simulado para tres archivos: `cedula;correo\nCOLAB1;nuevo@tipti.market;no` → `rechazada`, columna 3; `cedula;;correo\nCOLAB1;no;nuevo@tipti.market` → `rechazada`, columna 2; `cedula;correo\nCOLAB1;nuevo@tipti.market;; ` → `modificacion`, motivos vacíos. Esto ejercita conjuntamente parser, mapeo, `celdasSobrantes`, servicio y planificador. Las filas rechazadas carecen de `aplicar`.
- **Pruebas nuevas:** CSV-01 comprueba ambos roles; CSV-02 cubre el rechazo directo; CSV-03 verifica identidad en cambios/aplicar y cambio de titular en la huella; CSV-04 combina rechazo y formas válidas; CSV-05 comprueba extracción y rechazo del plan. La nueva D2 sin rol verifica exactamente un motivo de colisión de correo y COMMIT. La D2 anterior sigue rechazando por rol, y su comentario ahora lo reconoce. No se confió en su título como evidencia de colisión.
- **Frontend, inspección:** `frontend/src/pages/Colaboradores.jsx:125` y `:127` muestran nombre y cédula tanto en modificaciones como en altas cuando hay nombre del evaluador. El nombre procede del estado proyectado. No se ejecutó navegador.
- **Script y tildes:** `scripts/revisar-con-codex.ps1:109`, `:113` y `:120` guardan, asignan y restauran `$global:OutputEncoding`, además de la codificación de consola, con restauración en `finally`. El prompt recibido en esta sesión contiene literalmente **«revisión»** y **«cédula»** con tildes, incluida la sección de foco. Esto acredita la recepción de este prompt; no se volvió a invocar Codex desde el script ni se demostró experimentalmente la comparación entre ámbitos en Windows PowerShell 5.1.

## Validación realizada y límites

| Comando o procedimiento | Resultado |
|---|---|
| `git status --short`, `git status --short --untracked-files=all`, `git rev-parse HEAD`, `git diff HEAD`, `git diff HEAD --stat` | 14 archivos versionados modificados y 15 nuevos al inicio, incluidos 3 fixtures y el informe previo. HEAD consignado arriba. Git emitió avisos de acceso denegado al ignore global. |
| `Get-Content -Encoding UTF8`, `rg` y lectura de archivos nuevos | Inspección del foco, informe anterior, arquitectura y dependencias de fusión, dominios, transacciones, resolución y propagación. Algunas salidas extensas se truncaron; se repitieron porciones relevantes. No se usa la bitácora como prueba de corrección. |
| `npm test -- --coverage=false`, desde `backend/` | **34/34 suites, 1023/1023 pruebas**, 0 snapshots, 9.145 s, salida 0. Se desactivó la cobertura para no generar archivos de cobertura. |
| Here-strings PowerShell enviados a `node`, desde la raíz | Planes/huellas, cascada de bajas implícitas, parser, y servicio real con base simulada. Salidas registradas en los apartados anteriores. Sin scripts temporales en disco ni conexiones a desarrollo. |
| `npm run build`, desde `frontend/` | Salida 1, **2 errores de esbuild**: `Cannot read directory "../../..": Access is denied` y `Could not resolve ...frontend\\vite.config.js`. No llegó a compilar; no demuestra un defecto del cambio. |

No se ejecutó `npm run test:rbac`: esta segunda ronda se pudo contrastar sin levantar una pila, y no cambia permisos. No se probó PostgreSQL real, concurrencia ni la transición de períodos de CSV-V01. Los tests de servicio usan un intérprete de SQL simulado; no prueban restricciones, triggers o bloqueos reales. Las pruebas nuevas del repositorio no incluyen la cascada específica por baja implícita, la integración completa de CSV-05 en el servicio ni el cambio de titular durante `confirmar`; esos casos se verificaron adicionalmente en memoria aquí. Tampoco incluyen el efecto residual de CSV-V01.

Se inventariaron los demás cambios sin extender el veredicto a una nueva revisión general de RBAC, sincronización, e2e o frontend. Los resultados de toda la suite se consignan como regresión, no como certificación de cada camino de esos módulos. No se corrigió código ni se añadieron pruebas al repositorio; no se hicieron commits ni se cambió configuración o datos de desarrollo. Los scripts ejecutados en stdin no dejaron temporales; la suite de sincronización elimina sus JSON temporales mediante `afterAll`.
