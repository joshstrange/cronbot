import { readFileSync } from 'node:fs';

/**
 * The version in this package's `package.json`. Both `src/` and the published
 * `dist/` sit one level below it, so the same relative path works for each.
 */
export const VERSION: string = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;
