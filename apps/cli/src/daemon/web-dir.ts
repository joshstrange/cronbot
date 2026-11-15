import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The built web UI the daemon serves at `/ui/`, or null when there is none
 * (the daemon then serves a page saying so). The first candidate holding an
 * `index.html` wins:
 *  1. `$CRONBOT_WEB_DIR`;
 *  2. `./web/` next to this module: the bundled `dist/web` of the npm package;
 *  3. `../../../web/dist/spa/`: `apps/cli/{src,dist}/daemon` in the repo (source or tsc);
 *  4. `../../web/dist/spa/`: the bundled `apps/cli/dist/main.js` in the repo.
 */
export function webDir(): string | null {
  const fromEnv = process.env['CRONBOT_WEB_DIR'];
  const candidates = [
    ...(fromEnv ? [fromEnv] : []),
    fileURLToPath(new URL('./web/', import.meta.url)),
    fileURLToPath(new URL('../../../web/dist/spa/', import.meta.url)),
    fileURLToPath(new URL('../../web/dist/spa/', import.meta.url)),
  ];
  return candidates.find((dir) => existsSync(join(dir, 'index.html'))) ?? null;
}
