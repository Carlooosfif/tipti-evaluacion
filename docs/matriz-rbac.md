# Matriz RBAC

> **Documento GENERADO — no editar a mano.** La fuente de verdad es
> `backend/src/config/permisos.js` (permisos × roles) junto con
> `backend/src/routes/index.js` (endpoint × permiso). Para actualizarlo:
> `cd backend && npm run docs:rbac`. Un test falla si este archivo no
> coincide con lo que se generaría.

## Roles

Separación de funciones y mínimo privilegio: ningún rol hereda de otro.

| Rol | Función |
|---|---|
| **Superadmin** | Sistemas. Configura la *instalación*: marca, dominios de acceso, cuentas de administrador y diagnóstico técnico. No opera el proceso de evaluación ni ve la auditoría. |
| **Admin** | RRHH. *Opera* el proceso de evaluación: ciclo, formatos, períodos, evaluadores, asignaciones, evaluaciones, reportes, analítica y auditoría. No toca la marca, los dominios ni las cuentas de administrador. |
| **Evaluador** | Completa las evaluaciones que tiene asignadas, y solo esas. |
| **Lectura** | Consulta evaluaciones y analítica, sin escribir nada. |

## Permisos por rol

| Permiso | Descripción | Superadmin | Admin | Evaluador | Lectura |
|---|---|:-:|:-:|:-:|:-:|
| `marca.editar` | Nombre, logo y colores de la empresa | ✅ | — | — | — |
| `dominios.editar` | Dominios de Google con los que se puede iniciar sesión | ✅ | — | — | — |
| `administradores.gestionar` | Crear, editar y desactivar cuentas de administrador | ✅ | — | — | — |
| `infra.diagnostico` | Diagnóstico técnico: entorno, modo de autenticación y base de datos | ✅ | — | — | — |
| `identidad.desvincular` | Desvincular la cuenta de Google de una cuenta del sistema (cambio de cuenta de un empleado) | ✅ | — | — | — |
| `ciclo.configurar` | Frecuencia del ciclo de evaluación | — | ✅ | — | — |
| `usuarios.gestionar` | Crear, editar y desactivar cuentas de evaluador y de lectura | — | ✅ | — | — |
| `colaboradores.ver` | Consultar la base maestra de colaboradores | — | ✅ | — | — |
| `colaboradores.cargar` | Cargar la base de colaboradores desde un CSV (vista previa y confirmación) | — | ✅ | — | — |
| `historial.cargar` | Importar resultados de períodos anteriores desde un CSV y consultar los lotes | — | ✅ | — | — |
| `historial.eliminar` | Borrar un lote de historial importado, con motivo | — | ✅ | — | — |
| `asignaciones.excluir` | Marcar personas no sujetas a evaluación con bitácora | — | ✅ | — | — |
| `asignaciones.gestionar` | Asignar formato y evaluador a cada colaborador | — | ✅ | — | — |
| `periodos.gestionar` | Crear, abrir la definición de objetivos, iniciar la evaluación, cerrar y reabrir períodos; enviar recordatorios | — | ✅ | — | — |
| `periodos.ver` | Consultar los períodos | — | ✅ | ✅ | — |
| `formatos.gestionar` | Crear y editar formatos, ponderaciones y competencias | — | ✅ | — | — |
| `formatos.ver` | Consultar los formatos | — | ✅ | ✅ | — |
| `evaluaciones.ver` | Consultar evaluaciones (el evaluador, solo las suyas) | — | ✅ | ✅ | ✅ |
| `evaluaciones.editar` | Definir y confirmar objetivos, completar evaluaciones y marcarlas como listas (el evaluador, solo las suyas) | — | ✅ | ✅ | — |
| `evaluaciones.verTodas` | Ver todas las evaluaciones, no solo las asignadas a uno mismo *(capacidad de servicio)* | — | ✅ | — | ✅ |
| `evaluaciones.editarCualquiera` | Editar una evaluación sin ser su evaluador asignado *(capacidad de servicio)* | — | ✅ | — | — |
| `evaluaciones.reabrir` | Reabrir una evaluación marcada como lista y extender su plazo de edición | — | ✅ | — | — |
| `plantillas_objetivos.gestionar` | Definir los objetivos comunes por cargo y nivel, y aplicarlos a evaluaciones en definición | — | ✅ | — | — |
| `objetivos.desbloquear` | Desbloquear los objetivos confirmados de una evaluación, con motivo | — | ✅ | — | — |
| `sincronizacion.ejecutar` | Sincronizar con la base maestra corporativa | — | ✅ | — | — |
| `datosMuestra.generar` | Cargar los datos de muestra (solo fuera de producción) | — | ✅ | — | — |
| `reportes.exportar` | Descargar el PDF individual y el consolidado en Excel | — | ✅ | — | — |
| `analitica.ver` | Consultar tendencias y planes de desarrollo | — | ✅ | — | ✅ |
| `analitica.gestionar` | Entrenar el modelo y ejecutar análisis de recomendaciones | — | ✅ | — | — |
| `analitica.corregir` | Corregir clasificaciones con motivo auditado | — | ✅ | — | — |
| `catalogo_cursos.gestionar` | Importar y consultar catálogo semántico de cursos | — | ✅ | — | — |
| `pdi.decidir` | Aprobar o descartar cursos y formar el plan de desarrollo | — | ✅ | — | — |
| `bitacora.ver` | Consultar la bitácora de auditoría | — | ✅ | — | — |
| `sesion.ver` | Consultar la propia sesión | ✅ | ✅ | ✅ | ✅ |

Las *capacidades de servicio* no protegen ninguna ruta por sí solas: las
consulta el código para decidir sobre una fila concreta (por ejemplo, si
alguien puede editar una evaluación que no tiene asignada).

## Endpoints

| Método | Endpoint | Permiso | Superadmin | Admin | Evaluador | Lectura |
|---|---|---|:-:|:-:|:-:|:-:|
| GET | `/api/health` | *público* — healthcheck de Docker; no devuelve configuración | 🌐 | 🌐 | 🌐 | 🌐 |
| POST | `/api/auth/dev-login` | *público* — login simulado; solo existe con NODE_ENV=test | 🌐 | 🌐 | 🌐 | 🌐 |
| POST | `/api/auth/google` | *público* — es la propia puerta de entrada | 🌐 | 🌐 | 🌐 | 🌐 |
| POST | `/api/auth/correo/solicitar` | *público* — pide un código de acceso; misma respuesta exista o no la cuenta | 🌐 | 🌐 | 🌐 | 🌐 |
| POST | `/api/auth/correo/verificar` | *público* — es la propia puerta de entrada | 🌐 | 🌐 | 🌐 | 🌐 |
| GET | `/api/auth/me` | `sesion.ver` | ✅ | ✅ | ✅ | ✅ |
| GET | `/api/health/detalle` | `infra.diagnostico` | ✅ | — | — | — |
| GET | `/api/config-empresa` | *público* — el login necesita la marca antes de autenticar | 🌐 | 🌐 | 🌐 | 🌐 |
| PUT | `/api/config-empresa` | `marca.editar` | ✅ | — | — | — |
| GET | `/api/config-empresa/dominios` | `dominios.editar` | ✅ | — | — | — |
| PUT | `/api/config-empresa/dominios` | `dominios.editar` | ✅ | — | — | — |
| PUT | `/api/config-empresa/frecuencia` | `ciclo.configurar` | — | ✅ | — | — |
| GET | `/api/administradores` | `administradores.gestionar` | ✅ | — | — | — |
| POST | `/api/administradores` | `administradores.gestionar` | ✅ | — | — | — |
| PUT | `/api/administradores/:cedula` | `administradores.gestionar` | ✅ | — | — | — |
| PATCH | `/api/administradores/:cedula/estado` | `administradores.gestionar` | ✅ | — | — | — |
| POST | `/api/identidad/:cedula/desvincular-google` | `identidad.desvincular` | ✅ | — | — | — |
| GET | `/api/usuarios` | `usuarios.gestionar` | — | ✅ | — | — |
| POST | `/api/usuarios` | `usuarios.gestionar` | — | ✅ | — | — |
| PUT | `/api/usuarios/:cedula` | `usuarios.gestionar` | — | ✅ | — | — |
| PATCH | `/api/usuarios/:cedula/estado` | `usuarios.gestionar` | — | ✅ | — | — |
| GET | `/api/colaboradores` | `colaboradores.ver` | — | ✅ | — | — |
| GET | `/api/colaboradores/carga/plantilla` | `colaboradores.cargar` | — | ✅ | — | — |
| POST | `/api/colaboradores/carga/vista-previa` | `colaboradores.cargar` | — | ✅ | — | — |
| POST | `/api/colaboradores/carga/confirmar` | `colaboradores.cargar` | — | ✅ | — | — |
| GET | `/api/colaboradores/historial/plantilla` | `historial.cargar` | — | ✅ | — | — |
| GET | `/api/colaboradores/historial/demo` | `historial.cargar` | — | ✅ | — | — |
| POST | `/api/colaboradores/historial/vista-previa` | `historial.cargar` | — | ✅ | — | — |
| POST | `/api/colaboradores/historial/confirmar` | `historial.cargar` | — | ✅ | — | — |
| GET | `/api/colaboradores/historial/lotes` | `historial.cargar` | — | ✅ | — | — |
| DELETE | `/api/colaboradores/historial/lotes/:id` | `historial.eliminar` | — | ✅ | — | — |
| GET | `/api/asignaciones` | `asignaciones.gestionar` | — | ✅ | — | — |
| GET | `/api/asignaciones/evaluadores` | `asignaciones.gestionar` | — | ✅ | — | — |
| GET | `/api/asignaciones/sin-evaluador` | `asignaciones.gestionar` | — | ✅ | — | — |
| GET | `/api/asignaciones/sin-formato` | `asignaciones.gestionar` | — | ✅ | — | — |
| GET | `/api/asignaciones/formato-inactivo` | `asignaciones.gestionar` | — | ✅ | — | — |
| PATCH | `/api/asignaciones/:cedula/datos` | `asignaciones.gestionar` | — | ✅ | — | — |
| PATCH | `/api/asignaciones/:cedula/no-sujeto-evaluacion` | `asignaciones.excluir` | — | ✅ | — | — |
| PATCH | `/api/asignaciones/:cedula` | `asignaciones.gestionar` | — | ✅ | — | — |
| PATCH | `/api/asignaciones/:cedula/formato` | `asignaciones.gestionar` | — | ✅ | — | — |
| POST | `/api/asignaciones/masiva` | `asignaciones.gestionar` | — | ✅ | — | — |
| POST | `/api/asignaciones/formato-masiva` | `asignaciones.gestionar` | — | ✅ | — | — |
| GET | `/api/periodos` | `periodos.ver` | — | ✅ | ✅ | — |
| POST | `/api/periodos` | `periodos.gestionar` | — | ✅ | — | — |
| POST | `/api/periodos/:id/activar` | `periodos.gestionar` | — | ✅ | — | — |
| POST | `/api/periodos/:id/iniciar-evaluacion` | `periodos.gestionar` | — | ✅ | — | — |
| POST | `/api/periodos/:id/cerrar` | `periodos.gestionar` | — | ✅ | — | — |
| POST | `/api/periodos/:id/reabrir` | `periodos.gestionar` | — | ✅ | — | — |
| POST | `/api/periodos/:id/recordatorio` | `periodos.gestionar` | — | ✅ | — | — |
| GET | `/api/formatos` | `formatos.ver` | — | ✅ | ✅ | — |
| POST | `/api/formatos` | `formatos.gestionar` | — | ✅ | — | — |
| PUT | `/api/formatos/:codigo` | `formatos.gestionar` | — | ✅ | — | — |
| PATCH | `/api/formatos/:codigo/estado` | `formatos.gestionar` | — | ✅ | — | — |
| GET | `/api/formatos/:codigo/ponderaciones/historial` | `formatos.gestionar` | — | ✅ | — | — |
| PUT | `/api/formatos/:codigo/ponderaciones` | `formatos.gestionar` | — | ✅ | — | — |
| GET | `/api/formatos/:codigo/competencias` | `formatos.gestionar` | — | ✅ | — | — |
| PUT | `/api/formatos/:codigo/competencias` | `formatos.gestionar` | — | ✅ | — | — |
| GET | `/api/evaluaciones` | `evaluaciones.ver` | — | ✅ | ✅ | ✅ |
| GET | `/api/evaluaciones/:id` | `evaluaciones.ver` | — | ✅ | ✅ | ✅ |
| PATCH | `/api/evaluaciones/:id` | `evaluaciones.editar` | — | ✅ | ✅ | — |
| POST | `/api/evaluaciones/:id/marcar-lista` | `evaluaciones.editar` | — | ✅ | ✅ | — |
| POST | `/api/evaluaciones/:id/reabrir` | `evaluaciones.reabrir` | — | ✅ | — | — |
| POST | `/api/evaluaciones/:id/extender-plazo` | `evaluaciones.reabrir` | — | ✅ | — | — |
| PUT | `/api/evaluaciones/:id/objetivos` | `evaluaciones.editar` | — | ✅ | ✅ | — |
| POST | `/api/evaluaciones/:id/objetivos/confirmar` | `evaluaciones.editar` | — | ✅ | ✅ | — |
| GET | `/api/evaluaciones/:id/sugerencias-meta` | `evaluaciones.editar` | — | ✅ | ✅ | — |
| POST | `/api/evaluaciones/:id/objetivos/desbloquear` | `objetivos.desbloquear` | — | ✅ | — | — |
| GET | `/api/plantillas-objetivos` | `plantillas_objetivos.gestionar` | — | ✅ | — | — |
| GET | `/api/plantillas-objetivos/opciones` | `plantillas_objetivos.gestionar` | — | ✅ | — | — |
| PUT | `/api/plantillas-objetivos` | `plantillas_objetivos.gestionar` | — | ✅ | — | — |
| POST | `/api/plantillas-objetivos/:id/estado` | `plantillas_objetivos.gestionar` | — | ✅ | — | — |
| POST | `/api/plantillas-objetivos/:id/aplicar` | `plantillas_objetivos.gestionar` | — | ✅ | — | — |
| POST | `/api/sincronizacion` | `sincronizacion.ejecutar` | — | ✅ | — | — |
| POST | `/api/datos-muestra/generar` | `datosMuestra.generar` | — | ✅ | — | — |
| GET | `/api/evaluaciones/:id/pdf` | `reportes.exportar` | — | ✅ | — | — |
| GET | `/api/reportes/consolidado` | `reportes.exportar` | — | ✅ | — | — |
| GET | `/api/reportes/analitica` | `reportes.exportar` | — | ✅ | — | — |
| GET | `/api/analitica/tendencias` | `analitica.ver` | — | ✅ | — | ✅ |
| GET | `/api/analitica/tendencias/:cedula` | `analitica.ver` | — | ✅ | — | ✅ |
| GET | `/api/analitica/pdi/:cedula` | `analitica.ver` | — | ✅ | — | ✅ |
| GET | `/api/analitica/modelo` | `analitica.ver` | — | ✅ | — | ✅ |
| POST | `/api/analitica/entrenar` | `analitica.gestionar` | — | ✅ | — | — |
| POST | `/api/analitica/clasificar` | `analitica.gestionar` | — | ✅ | — | — |
| POST | `/api/analitica/correccion` | `analitica.corregir` | — | ✅ | — | — |
| POST | `/api/analitica/recomendaciones/:id/decision` | `pdi.decidir` | — | ✅ | — | — |
| GET | `/api/analitica/catalogo` | `catalogo_cursos.gestionar` | — | ✅ | — | — |
| GET | `/api/analitica/catalogo/plantilla` | `catalogo_cursos.gestionar` | — | ✅ | — | — |
| GET | `/api/analitica/catalogo/demo` | `catalogo_cursos.gestionar` | — | ✅ | — | — |
| POST | `/api/analitica/catalogo/vista-previa` | `catalogo_cursos.gestionar` | — | ✅ | — | — |
| POST | `/api/analitica/catalogo/confirmar` | `catalogo_cursos.gestionar` | — | ✅ | — | — |
| POST | `/api/analitica/catalogo/buscar-en-linea` | `catalogo_cursos.gestionar` | — | ✅ | — | — |
| GET | `/api/bitacora` | `bitacora.ver` | — | ✅ | — | — |

✅ permitido · — denegado (403) · 🌐 público, sin sesión. Sin sesión, toda
ruta no pública responde 401.

## Reglas que la matriz no expresa por sí sola

- **Qué cuentas gestiona cada uno.** Admin gestiona cuentas `evaluador` y
  `lectura` (`/usuarios`); Superadmin gestiona cuentas `administrador`
  (`/administradores`). Tanto el rol que la cuenta tiene como el que se le
  quiere dar deben estar en la política de quien actúa.
- **Nadie crea un superadministrador ni asigna ese rol por la API.** Solo
  existe por el seed.
- **Nadie puede desactivar su propia cuenta.**
- **Los dominios de acceso no pueden excluir a quien los guarda.** Si la
  lista nueva deja fuera otras cuentas activas, se guarda igual pero se
  avisa de cuántas y de qué rol.
- **Filtrado de filas.** Quien no tiene `evaluaciones.verTodas` solo ve las
  evaluaciones de las que es evaluador; se aplica en el backend.
- **Auditoría.** Las acciones del superadministrador quedan en la bitácora
  append-only igual que las demás; las revisa el administrador.

## Limitaciones conocidas

- **Un administrador no puede pasar a evaluador.** El superadministrador
  solo gestiona administradores y no puede crear evaluadores, ni tampoco
  cambiar el rol de un admin a evaluador (sería crear un evaluador por la
  puerta de atrás). Si un admin deja RRHH y pasa a evaluar, el
  superadministrador desactiva su cuenta de administrador y el caso se
  gestiona aparte: el administrador vigente le crea una cuenta de evaluador
  con otro correo, o el cambio se hace en la base con su trazabilidad.
- **Quitar un dominio no revoca las sesiones ya abiertas.** Los dominios
  deciden quién puede *iniciar* sesión (`POST /api/auth/google` verifica el
  token y exige un dominio permitido); una sesión ya emitida sigue valiendo
  hasta que caduca (`JWT_EXPIRES`, 8 h por defecto). Para cortar el acceso de
  inmediato se **desactiva la cuenta**: eso sí se comprueba en cada petición,
  y revoca para siempre las sesiones emitidas antes (reactivarla no las revive).
- **El correo vincula la cuenta solo la primera vez; después manda el `sub`.**
  El primer inicio de sesión con Google fija `colaboradores.google_sub`
  (identificador inmutable de la cuenta de Google) y los siguientes exigen
  que coincida: un correo reasignado a otra persona no hereda la cuenta. Es
  confianza en el primer uso: quien entre primero con ese correo queda
  vinculado. Si un empleado cambia de cuenta de Google, el superadministrador
  desvincula la anterior (`identidad.desvincular`, con motivo y bitácora).
  Desvincular sí revoca las sesiones ya abiertas de esa cuenta, igual que
  desactivarla o cambiarle el rol o el correo (generación de sesión, H1).
