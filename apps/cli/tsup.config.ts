import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

const REPO = 'joshstrange/cronbot';

/**
 * The repo's README for the npm page. npm resolves relative links against this
 * package's directory and doesn't draw mermaid, so both point at GitHub instead.
 */
function npmReadme(readme: string): string {
  const raw = `https://raw.githubusercontent.com/${REPO}/main/`;
  const blob = `https://github.com/${REPO}/blob/main/`;
  return readme
    .replace(
      /```mermaid\n[\s\S]*?```/g,
      `[See the diagram on GitHub](https://github.com/${REPO}#readme)`,
    )
    .replace(/src="(?!https?:)/g, `src="${raw}`)
    .replace(/href="(?!https?:|#)/g, `href="${blob}`)
    .replace(/\]\((?!https?:|#)/g, `](${blob}`);
}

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
    // npm packs a README and LICENSE only from the package's own directory.
    cpSync('../../LICENSE', 'LICENSE');
    writeFileSync('README.md', npmReadme(readFileSync('../../README.md', 'utf8')));
    // The daemon serves the web UI from dist/web (see src/daemon/web-dir.ts).
    if (!existsSync('../web/dist/spa/index.html')) {
      throw new Error('run npm run build:web first');
    }
    rmSync('dist/web', { recursive: true, force: true });
    cpSync('../web/dist/spa', 'dist/web', { recursive: true });
  },
});
