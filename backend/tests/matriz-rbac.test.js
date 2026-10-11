// ============================================================================
// docs/matriz-rbac.md no puede quedarse viejo en silencio.
//
// La matriz se GENERA desde config/permisos.js y el enrutador real. Este test
// la genera en memoria y la compara con el archivo: si alguien cambia un
// permiso o una ruta y no regenera el documento, falla con la instrucción.
// No se parsea el Markdown: la fuente es el código, el .md es solo su reflejo.
// ============================================================================
const fs = require('fs');
const { generarMatriz, RUTA_DOC } = require('../scripts/generar-matriz-rbac');

// .gitattributes puede dejar el archivo con CRLF en Windows: se compara el
// contenido, no los finales de línea.
const normalizar = (s) => s.replace(/\r\n/g, '\n').trimEnd();

test('docs/matriz-rbac.md coincide con lo que generan permisos.js y el enrutador', () => {
  const enDisco = fs.existsSync(RUTA_DOC) ? fs.readFileSync(RUTA_DOC, 'utf8') : '';
  const generado = generarMatriz();
  if (normalizar(enDisco) !== normalizar(generado)) {
    throw new Error('docs/matriz-rbac.md está desactualizada respecto de config/permisos.js '
      + 'o del enrutador. Regénerala con: cd backend && npm run docs:rbac');
  }
});

test('la matriz no contiene rutas sin declarar', () => {
  expect(generarMatriz()).not.toContain('SIN DECLARAR');
});

test('documenta la limitación de que un admin no puede pasar a evaluador', () => {
  expect(generarMatriz()).toMatch(/Un administrador no puede pasar a evaluador/);
});
