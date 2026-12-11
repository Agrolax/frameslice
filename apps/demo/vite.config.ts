import { defineConfig } from 'vite';

export default defineConfig({
  // WebGPU needs a modern engine; top-level await is used for adapter setup.
  build: { target: 'es2022', outDir: 'dist', chunkSizeWarningLimit: 1500 },
});
