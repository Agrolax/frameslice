import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  // WebGPU needs a modern engine; top-level await is used for adapter setup.
  build: { target: 'es2022', outDir: 'dist', chunkSizeWarningLimit: 1500 },
  // ?worker=1 runs the scene in a module worker that loads the scene code on demand.
  worker: { format: 'es' },
});
