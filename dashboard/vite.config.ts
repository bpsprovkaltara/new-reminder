import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  root,
  resolve: {
    dedupe: ['react', 'react-dom'],
  },
  build: {
    outDir: path.join(root, 'dist'),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:3002', changeOrigin: true },
      '/livez': { target: 'http://127.0.0.1:3002', changeOrigin: true },
      '/readyz': { target: 'http://127.0.0.1:3002', changeOrigin: true },
    },
  },
});
