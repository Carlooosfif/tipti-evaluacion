// Configuración de ESLint usada por el pipeline CI (Tarea 2 - Procesos de Software).
// Reglas de errores reales (variables no definidas, código inalcanzable, etc.);
// el estilo de formato no se fuerza para no reescribir el proyecto.
import js from '@eslint/js';
import globals from 'globals';
import react from 'eslint-plugin-react';

// Reglas comunes:
// - Las variables con prefijo "_" son descartes intencionales (convención del proyecto).
// - El BOM y los espacios no separables dentro de plantillas son intencionales (CSV, tests).
// - Variables sin usar y claves duplicadas se reportan como advertencia: el linter
//   las muestra en cada build sin bloquear la integración.
const reglas = {
  'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
  'no-irregular-whitespace': ['error', { skipTemplates: true, skipStrings: true, skipComments: true }],
  'no-dupe-keys': 'warn',
};

export default [
  { ignores: ['**/node_modules/**', '**/dist/**', '**/coverage/**'] },
  {
    files: ['backend/**/*.js'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: { ...globals.node, ...globals.jest },
    },
    rules: reglas,
  },
  {
    files: ['backend/**/*.mjs'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.node } },
    rules: reglas,
  },
  {
    files: ['frontend/src/**/*.{js,jsx}'],
    ...js.configs.recommended,
    plugins: { react },
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser },
    },
    settings: { react: { version: 'detect' } },
    rules: {
      ...reglas,
      'react/jsx-uses-vars': 'error',
      'react/jsx-uses-react': 'error',
    },
  },
];
