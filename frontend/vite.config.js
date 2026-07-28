import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// En desarrollo, /api se proxya al backend; en producción Nginx hace este rol.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:4000' } },
});
