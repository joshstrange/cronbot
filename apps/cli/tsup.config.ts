import { cpSync, existsSync, rmSync } from 'node:fs';
import { defineConfig } from 'tsup';

// Real npm dependencies stay external: tsup externalises everything in this
// package's `dependencies`. The private @cronbot/* workspace packages are
// bundled in. Never minify: core's errors read `new.target.name`.
export default defineConfig({
  // The tick worker is its own entry: the daemon starts it as dist/tick-worker.js.
  entry: { main: 'src/main.ts', 'tick-worker': 'src/daemon/tick-worker.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: false,
  minify: false,
  splitting: false,
  sourcemap: true,
  noExternal: [/^@cronbot\//],
  onSuccess: async () => {
    rmSync('skills', { recursive: true, force: true });
    cpSync('../../skills', 'skills', { recursive: true });
    // The daemon serves the web UI from dist/web (see src/daemon/web-dir.ts).
    if (!existsSync('../web/dist/spa/index.html')) {
      throw new Error('run npm run build:web first');
    }
    rmSync('dist/web', { recursive: true, force: true });
    cpSync('../web/dist/spa', 'dist/web', { recursive: true });
  },
});
