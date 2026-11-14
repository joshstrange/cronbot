import { cpSync, rmSync } from 'node:fs';
import { defineConfig } from 'tsup';

// Real npm dependencies stay external: tsup externalises everything in this
// package's `dependencies`. The private @cronbot/* workspace packages are
// bundled in. Never minify: core's errors read `new.target.name`.
export default defineConfig({
  entry: ['src/main.ts'],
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
  },
});
