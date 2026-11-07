/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

export default defineConfig({
  // relative asset URLs: works at a domain root, in a sub-folder (e.g. GitHub Pages) and inside Electron
  base: './',
  // manifold-3d ships its own WASM loader; keep it out of dependency pre-bundling
  optimizeDeps: { exclude: ['manifold-3d'] },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
