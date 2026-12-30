/// <reference types="vitest/config" />
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** Writes the list of built files into dist/sw.js, which stores them all for offline use. */
function precache(): Plugin {
  let outDir = '';
  return {
    name: 'precache',
    apply: 'build',
    configResolved(config) { outDir = join(config.root, config.build.outDir); },
    closeBundle() {
      const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && f.name !== 'sw.js')
        .map((f) => join(f.parentPath, f.name).slice(outDir.length + 1).replaceAll('\\', '/'))
        .sort();
      const hash = createHash('sha256');
      for (const f of files) hash.update(f).update(readFileSync(join(outDir, f)));
      const sw = join(outDir, 'sw.js');
      // './' rather than index.html: some hosts redirect the latter, and a redirect can't answer a navigation
      const urls = files.map((f) => (f === 'index.html' ? './' : `./${f}`));
      writeFileSync(sw, readFileSync(sw, 'utf8')
        .replace("'__VERSION__'", JSON.stringify(hash.digest('hex').slice(0, 12)))
        .replace("['__FILES__']", JSON.stringify(urls)));
    },
  };
}

export default defineConfig({
  // relative asset URLs: works at a domain root, in a sub-folder (e.g. GitHub Pages) and inside Electron
  base: './',
  plugins: [precache()],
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
