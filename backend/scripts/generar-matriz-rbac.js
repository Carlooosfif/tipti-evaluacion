#!/usr/bin/env node
// ============================================================================
// scripts/generar-matriz-rbac.js — Genera docs/matriz-rbac.md
// ----------------------------------------------------------------------------
// La fuente de verdad es el CÓDIGO: config/permisos.js (qué roles tiene cada
// permiso) y routes/index.js (qué permiso exige cada endpoint, leído del propio
// enrutador de Express). Este script solo lo vuelca a Markdown legible.
//
//   npm run docs:rbac      -> reescribe docs/matriz-rbac.md
//
// Un test (tests/matriz-rbac.test.js) genera la matriz en memoria y falla si
// el archivo no coincide: el documento no puede quedarse viejo en silencio.
// No se parsea el Markdown en ningún sitio; solo se compara contra lo generado.
// ============================================================================
const fs = require('fs');
const path = require('path');

const RUTA_DOC = path.join(__dirname, '..', '..', 'docs', 'matriz-rbac.md');

// La matriz no puede depender del .env de quien la genere: el login simulado
// solo se monta con AUTH_MODE=dev fuera de producción, y si aparece o no
// cambiaría el documento según la máquina. Se fija el entorno de desarrollo
// antes de cargar el enrutador (dotenv no pisa variables ya definidas).
function cargarEnrutador() {
  process.env.NODE_ENV = process.env.NODE_ENV === 'test' ? 'test' : 'development';
  process.env.AUTH_MODE = 'dev';
  // La matriz describe todas las rutas que pueden existir: también la del
  // generador de muestra, que solo se monta en la pila de la e2e.
  process.env.DATOS_MUESTRA_HABILITADOS = '1';
  // eslint-disable-next-line global-require
  return require('../src/routes');
}

const NOMBRE_ROL = {
  superadministrador: 'Superadmin',
  administrador: 'Admin',
  evaluador: 'Evaluador',
  lectura: 'Lectura',
};

function generarMatriz() {
  const router = cargarEnrutador();
  const { ROLES, PERMISOS } = require('../src/config/permisos');
  const { listarRutas } = require('../src/middleware/rbac');
  const rutas = listarRutas(router);
  const marca = (ok) => (ok ? '✅' : '—');
  const L = [];

  L.push('# Matriz RBAC');
  L.push('');
  L.push('> **Documento GENERADO — no editar a mano.** La fuente de verdad es');
  L.push('> `backend/src/config/permisos.js` (permisos × roles) junto con');
  L.push('> `backend/src/routes/index.js` (endpoint × permiso). Para actualizarlo:');
  L.push('> `cd backend && npm run docs:rbac`. Un test falla si este archivo no');
  L.push('> coincide con lo que se generaría.');
  L.push('');
  L.push('## Roles');
  L.push('');
  L.push('Separación de funciones y mínimo privilegio: ningún rol hereda de otro.');
  L.push('');
  L.push('| Rol | Función |');
  L.push('|---|---|');
  L.push('| **Superadmin** | Sistemas. Configura la *instalación*: marca, dominios de acceso, cuentas de administrador y diagnóstico técnico. No opera el proceso de evaluación ni ve la auditoría. |');
  L.push('| **Admin** | RRHH. *Opera* el proceso de evaluación: ciclo, formatos, períodos, evaluadores, asignaciones, evaluaciones, reportes, analítica y auditoría. No toca la marca, los dominios ni las cuentas de administrador. |');
  L.push('| **Evaluador** | Completa las evaluaciones que tiene asignadas, y solo esas. |');
  L.push('| **Lectura** | Consulta evaluaciones y analítica, sin escribir nada. |');
  L.push('');

  L.push('## Permisos por rol');
  L.push('');
  L.push(`| Permiso | Descripción | ${ROLES.map((r) => NOMBRE_ROL[r]).join(' | ')} |`);
  L.push(`|---|---|${ROLES.map(() => ':-:').join('|')}|`);
  for (const [nombre, d] of Object.entries(PERMISOS)) {
    const tipo = d.rutas === false ? ' *(capacidad de servicio)*' : '';
    L.push(`| \`${nombre}\` | ${d.descripcion}${tipo} | ` +
      `${ROLES.map((r) => marca(d.roles.includes(r))).join(' | ')} |`);
  }
  L.push('');
  L.push('Las *capacidades de servicio* no protegen ninguna ruta por sí solas: las');
  L.push('consulta el código para decidir sobre una fila concreta (por ejemplo, si');
  L.push('alguien puede editar una evaluación que no tiene asignada).');
  L.push('');

  L.push('## Endpoints');
  L.push('');
  L.push(`| Método | Endpoint | Permiso | ${ROLES.map((r) => NOMBRE_ROL[r]).join(' | ')} |`);
  L.push(`|---|---|---|${ROLES.map(() => ':-:').join('|')}|`);
  // /api/health se monta en index.js, fuera del enrutador: se documenta aquí
  // a mano porque es el healthcheck de Docker y no devuelve configuración.
  L.push(`| GET | \`/api/health\` | *público* — healthcheck de Docker; no devuelve configuración | ` +
    `${ROLES.map(() => '🌐').join(' | ')} |`);
  for (const r of rutas) {
    let celdas;
    let permiso;
    if (r.permiso) {
      const roles = PERMISOS[r.permiso].roles;
      permiso = `\`${r.permiso}\``;
      celdas = ROLES.map((rol) => marca(roles.includes(rol)));
    } else if (r.publica) {
      permiso = `*público* — ${r.publica}`;
      celdas = ROLES.map(() => '🌐');
    } else {
      permiso = '**⚠ SIN DECLARAR**';
      celdas = ROLES.map(() => '?');
    }
    L.push(`| ${r.metodo} | \`${r.ruta}\` | ${permiso} | ${celdas.join(' | ')} |`);
  }
  L.push('');
  L.push('✅ permitido · — denegado (403) · 🌐 público, sin sesión. Sin sesión, toda');
  L.push('ruta no pública responde 401.');
  L.push('');

  L.push('## Reglas que la matriz no expresa por sí sola');
  L.push('');
  L.push('- **Qué cuentas gestiona cada uno.** Admin gestiona cuentas `evaluador` y');
  L.push('  `lectura` (`/usuarios`); Superadmin gestiona cuentas `administrador`');
  L.push('  (`/administradores`). Tanto el rol que la cuenta tiene como el que se le');
  L.push('  quiere dar deben estar en la política de quien actúa.');
  L.push('- **Nadie crea un superadministrador ni asigna ese rol por la API.** Solo');
  L.push('  existe por el seed.');
  L.push('- **Nadie puede desactivar su propia cuenta.**');
  L.push('- **Los dominios de acceso no pueden excluir a quien los guarda.** Si la');
  L.push('  lista nueva deja fuera otras cuentas activas, se guarda igual pero se');
  L.push('  avisa de cuántas y de qué rol.');
  L.push('- **Filtrado de filas.** Quien no tiene `evaluaciones.verTodas` solo ve las');
  L.push('  evaluaciones de las que es evaluador; se aplica en el backend.');
  L.push('- **Auditoría.** Las acciones del superadministrador quedan en la bitácora');
  L.push('  append-only igual que las demás; las revisa el administrador.');
  L.push('');

  L.push('## Limitaciones conocidas');
  L.push('');
  L.push('- **Un administrador no puede pasar a evaluador.** El superadministrador');
  L.push('  solo gestiona administradores y no puede crear evaluadores, ni tampoco');
  L.push('  cambiar el rol de un admin a evaluador (sería crear un evaluador por la');
  L.push('  puerta de atrás). Si un admin deja RRHH y pasa a evaluar, el');
  L.push('  superadministrador desactiva su cuenta de administrador y el caso se');
  L.push('  gestiona aparte: el administrador vigente le crea una cuenta de evaluador');
  L.push('  con otro correo, o el cambio se hace en la base con su trazabilidad.');
  L.push('- **Quitar un dominio no revoca las sesiones ya abiertas.** Los dominios');
  L.push('  deciden quién puede *iniciar* sesión (`POST /api/auth/google` verifica el');
  L.push('  token y exige un dominio permitido); una sesión ya emitida sigue valiendo');
  L.push('  hasta que caduca (`JWT_EXPIRES`, 8 h por defecto). Para cortar el acceso de');
  L.push('  inmediato se **desactiva la cuenta**: eso sí se comprueba en cada petición,');
  L.push('  y revoca para siempre las sesiones emitidas antes (reactivarla no las revive).');
  L.push('- **El correo vincula la cuenta solo la primera vez; después manda el `sub`.**');
  L.push('  El primer inicio de sesión con Google fija `colaboradores.google_sub`');
  L.push('  (identificador inmutable de la cuenta de Google) y los siguientes exigen');
  L.push('  que coincida: un correo reasignado a otra persona no hereda la cuenta. Es');
  L.push('  confianza en el primer uso: quien entre primero con ese correo queda');
  L.push('  vinculado. Si un empleado cambia de cuenta de Google, el superadministrador');
  L.push('  desvincula la anterior (`identidad.desvincular`, con motivo y bitácora).');
  L.push('  Desvincular sí revoca las sesiones ya abiertas de esa cuenta, igual que');
  L.push('  desactivarla o cambiarle el rol o el correo (generación de sesión, H1).');
  L.push('');
  return L.join('\n');
}

if (require.main === module) {
  fs.writeFileSync(RUTA_DOC, generarMatriz(), 'utf8');
  console.log(`Matriz RBAC escrita en ${path.relative(process.cwd(), RUTA_DOC)}`);
}

module.exports = { generarMatriz, RUTA_DOC };
