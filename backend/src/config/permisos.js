// ============================================================================
// config/permisos.js — FUENTE DE VERDAD del control de acceso (RF-04)
// ----------------------------------------------------------------------------
// Cada capacidad del sistema tiene un nombre y la lista EXPLÍCITA de roles que
// la tienen. Las rutas declaran qué permiso exigen (`permitir('x')`, ver
// middleware/rbac.js) y los servicios preguntan por capacidades (`puede(user,
// 'x')`), nunca por nombres de rol sueltos.
//
// SEPARACIÓN DE FUNCIONES Y MÍNIMO PRIVILEGIO. Hasta este cambio el
// superadministrador era un superconjunto del administrador, y esa herencia no
// vivía en ningún sitio concreto: era la cadena 'superadministrador' copiada a
// mano en cinco grupos de rutas, en dos servicios, en un repositorio y en el
// menú. Ahora los dos roles tienen funciones DISJUNTAS:
//   * superadministrador = Sistemas: configura la instalación (marca,
//     dominios de acceso, cuentas de administrador, diagnóstico).
//   * administrador = RRHH: opera el proceso de evaluación.
// Ninguno hereda del otro. Quien configura la instalación no ve evaluaciones ni
// auditoría, y quien las ve no puede cambiar quién entra al sistema.
//
// DENEGADO POR DEFECTO. Un permiso que no está en esta tabla no existe:
// permitir() y puede() lanzan un error al usarlo, de modo que una errata en un
// nombre hace fallar el ARRANQUE en vez de abrir (o cerrar) una ruta en
// silencio.
//
// docs/matriz-rbac.md se GENERA a partir de este archivo y del enrutador
// (`npm run docs:rbac`); un test falla si el documento no coincide con lo que
// se generaría. No edites la matriz a mano: edita esto y regénerala.
// ============================================================================

const SUPERADMIN = 'superadministrador';
const ADMIN = 'administrador';
const EVALUADOR = 'evaluador';
const LECTURA = 'lectura';

const ROLES = [SUPERADMIN, ADMIN, EVALUADOR, LECTURA];

// `rutas: false` marca una capacidad que no protege ninguna ruta por sí sola:
// la consulta un servicio para decidir sobre una FILA concreta (p. ej. si
// alguien puede editar una evaluación que no tiene asignada).
const PERMISOS = {
  // --- Configuración de la instalación (Sistemas) -------------------------
  'marca.editar': {
    roles: [SUPERADMIN],
    descripcion: 'Nombre, logo y colores de la empresa',
  },
  'dominios.editar': {
    roles: [SUPERADMIN],
    descripcion: 'Dominios de Google con los que se puede iniciar sesión',
  },
  'administradores.gestionar': {
    roles: [SUPERADMIN],
    descripcion: 'Crear, editar y desactivar cuentas de administrador',
  },
  'infra.diagnostico': {
    roles: [SUPERADMIN],
    descripcion: 'Diagnóstico técnico: entorno, modo de autenticación y base de datos',
  },
  // La identidad (qué cuenta de Google entra como cada cuenta del sistema) es
  // de Sistemas, igual que los dominios: decide QUIÉN entra. RRHH no puede
  // tocarla — si pudiera, podría desvincular a alguien y dejar que el nuevo
  // titular de su correo heredara la cuenta.
  'identidad.desvincular': {
    roles: [SUPERADMIN],
    descripcion: 'Desvincular la cuenta de Google de una cuenta del sistema (cambio de cuenta de un empleado)',
  },

  // --- Operación del proceso de evaluación (RRHH) -------------------------
  'ciclo.configurar': {
    roles: [ADMIN],
    descripcion: 'Frecuencia del ciclo de evaluación',
  },
  'usuarios.gestionar': {
    roles: [ADMIN],
    descripcion: 'Crear, editar y desactivar cuentas de evaluador y de lectura',
  },
  'colaboradores.ver': {
    roles: [ADMIN],
    descripcion: 'Consultar la base maestra de colaboradores',
  },
  'colaboradores.cargar': {
    roles: [ADMIN],
    descripcion: 'Cargar la base de colaboradores desde un CSV (vista previa y confirmación)',
  },
  // Historial importado (2026-11-09): son resultados de desempeño, así que es
  // de RRHH y no de Sistemas (separación de funciones).
  'historial.cargar': {
    roles: [ADMIN],
    descripcion: 'Importar resultados de períodos anteriores desde un CSV y consultar los lotes',
  },
  'historial.eliminar': {
    roles: [ADMIN],
    descripcion: 'Borrar un lote de historial importado, con motivo',
  },
  'asignaciones.excluir': {
    roles: [ADMIN],
    descripcion: 'Marcar personas no sujetas a evaluación con bitácora',
  },
  'asignaciones.gestionar': {
    roles: [ADMIN],
    descripcion: 'Asignar formato y evaluador a cada colaborador',
  },
  'periodos.gestionar': {
    roles: [ADMIN],
    descripcion: 'Crear, abrir la definición de objetivos, iniciar la evaluación, cerrar y reabrir períodos; enviar recordatorios',
  },
  'periodos.ver': {
    roles: [ADMIN, EVALUADOR],
    descripcion: 'Consultar los períodos',
  },
  'formatos.gestionar': {
    roles: [ADMIN],
    descripcion: 'Crear y editar formatos, ponderaciones y competencias',
  },
  'formatos.ver': {
    roles: [ADMIN, EVALUADOR],
    descripcion: 'Consultar los formatos',
  },
  'evaluaciones.ver': {
    roles: [ADMIN, EVALUADOR, LECTURA],
    descripcion: 'Consultar evaluaciones (el evaluador, solo las suyas)',
  },
  'evaluaciones.editar': {
    roles: [ADMIN, EVALUADOR],
    descripcion: 'Definir y confirmar objetivos, completar evaluaciones y marcarlas como listas (el evaluador, solo las suyas)',
  },
  'evaluaciones.verTodas': {
    roles: [ADMIN, LECTURA],
    rutas: false,
    descripcion: 'Ver todas las evaluaciones, no solo las asignadas a uno mismo',
  },
  'evaluaciones.editarCualquiera': {
    roles: [ADMIN],
    rutas: false,
    descripcion: 'Editar una evaluación sin ser su evaluador asignado',
  },
  'evaluaciones.reabrir': {
    roles: [ADMIN],
    descripcion: 'Reabrir una evaluación marcada como lista y extender su plazo de edición',
  },
  'plantillas_objetivos.gestionar': {
    roles: [EVALUADOR],
    descripcion: 'Definir los objetivos comunes por cargo y nivel de su equipo, y aplicarlos a sus evaluaciones en definición',
  },
  'objetivos.desbloquear': {
    roles: [ADMIN],
    descripcion: 'Desbloquear los objetivos confirmados de una evaluación, con motivo',
  },
  'sincronizacion.ejecutar': {
    roles: [ADMIN],
    descripcion: 'Sincronizar con la base maestra corporativa',
  },
  'datosMuestra.generar': {
    roles: [ADMIN],
    descripcion: 'Cargar los datos de muestra (solo fuera de producción)',
  },
  'reportes.exportar': {
    roles: [ADMIN],
    descripcion: 'Descargar el PDF individual y el consolidado en Excel',
  },
  'analitica.ver': {
    roles: [ADMIN, LECTURA],
    descripcion: 'Consultar tendencias y planes de desarrollo',
  },
  'analitica.gestionar': {
    roles: [ADMIN],
    descripcion: 'Entrenar el modelo y ejecutar análisis de recomendaciones',
  },
  'analitica.corregir': { roles: [ADMIN], descripcion: 'Corregir clasificaciones con motivo auditado' },
  'catalogo_cursos.gestionar': { roles: [ADMIN], descripcion: 'Importar y consultar catálogo semántico de cursos' },
  'pdi.decidir': { roles: [ADMIN], descripcion: 'Aprobar o descartar cursos y formar el plan de desarrollo' },
  'bitacora.ver': {
    roles: [ADMIN],
    descripcion: 'Consultar la bitácora de auditoría',
  },

  // --- Común ----------------------------------------------------------------
  'sesion.ver': {
    roles: [SUPERADMIN, ADMIN, EVALUADOR, LECTURA],
    descripcion: 'Consultar la propia sesión',
  },
};

// Congelada: ningún módulo puede ampliar un permiso en tiempo de ejecución
// (p. ej. un `PERMISOS['bitacora.ver'].roles.push(...)` olvidado en un test o
// en un parche rápido). Si hay que cambiar la matriz, se cambia aquí.
for (const d of Object.values(PERMISOS)) { Object.freeze(d.roles); Object.freeze(d); }
Object.freeze(PERMISOS);

function definicion(permiso) {
  const d = PERMISOS[permiso];
  if (!d) {
    throw new Error(`Permiso desconocido: '${permiso}'. Declararlo en config/permisos.js ` +
      'antes de usarlo (denegado por defecto).');
  }
  return d;
}

const rolesCon = (permiso) => [...definicion(permiso).roles];

const puede = (user, permiso) => !!user && definicion(permiso).roles.includes(user.rol);

module.exports = {
  ROLES, PERMISOS, SUPERADMIN, ADMIN, EVALUADOR, LECTURA,
  definicion, rolesCon, puede,
};
