import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// En desarrollo, /api se proxya al backend; en producción Nginx hace este rol.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:4000' } },
  // Pruebas de componentes (vitest + jsdom): src/**/*.test.jsx.
  test: { environment: 'jsdom', include: ['src/**/*.test.{js,jsx}'] },
});
