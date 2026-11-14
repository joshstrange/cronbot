// Public-repo hygiene: tracked content must carry no personal data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Built from pieces so this file does not match itself. */
const FORBIDDEN: readonly RegExp[] = [
  /jo(sh)/i,
  /\/Us(ers)\//i,
  /am(di)/i,
  /push(over)/i,
  /to(wer)/i,
  /drop(box)/i,
  /ob(sidian)/i,
  /\b100\.\d+\.\d+\.\d+\b/,
  /tc(hpt)/i,
];

const SELF = 'test/hygiene.test.ts';

/** The one allowed hit: the licence's copyright line. */
function allowed(file: string, line: string): boolean {
  return file === 'LICENSE' && /^Copyright \(c\) /.test(line);
}

export function scan(files: readonly string[], read: (f: string) => string): string[] {
  const hits: string[] = [];
  for (const file of files) {
    if (file === SELF) continue;
    let text: string;
    try {
      text = read(file);
    } catch {
      continue;
    }
    if (text.includes('\0')) continue; // binary
    text.split('\n').forEach((line, i) => {
      if (allowed(file, line)) return;
      for (const re of FORBIDDEN) {
        if (re.test(line)) hits.push(`${file}:${i + 1}: matches ${re}`);
      }
    });
  }
  return hits;
}

const tracked = (): string[] =>
  execFileSync('git', ['ls-files', '-z'], { cwd: REPO, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);

test('tracked content carries no personal data', () => {
  const hits = scan(tracked(), (f) => readFileSync(join(REPO, f), 'utf8'));
  assert.deepEqual(hits, [], `personal data found:\n${hits.join('\n')}`);
});

test('the scanner catches an injected string', () => {
  const planted = scan(['x.md'], () => 'ok\nsee /Us' + 'ers/someone/file\n');
  assert.equal(planted.length, 1);
  assert.ok(planted[0]?.startsWith('x.md:2:'));
});
