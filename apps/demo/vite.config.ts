import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  // WebGPU needs a modern engine; top-level await is used for adapter setup.
  build: {
    target: 'es2022',
    outDir: 'dist',
    chunkSizeWarningLimit: 1500,
    // Pages: the demo, /docs (markdown from the repo's docs/ folder) and /demo-game.
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        docs: fileURLToPath(new URL('./docs.html', import.meta.url)),
        // /demo-game: Beacon Island, a second game that uses Frameslice as a package.
        demoGame: fileURLToPath(new URL('./demo-game/index.html', import.meta.url)),
      },
    },
  },
  // The docs page imports ../../docs/*.md, outside this app's folder.
  server: { fs: { allow: ['../..'] } },
  // ?worker=1 runs the scene in a module worker that loads the scene code on demand.
  worker: { format: 'es' },
});
