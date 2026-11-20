// The mascot: one SVG drawing, its PNG fallbacks, and where the web UI and the README use it.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const PUBLIC = join(REPO, 'apps/web/public');

/** Width, height and colour type from a PNG's IHDR chunk. */
export function pngInfo(path: string): { width: number; height: number; colorType: number } {
  const buf = readFileSync(path);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), colorType: buf[25]! };
}

test('the mascot SVG has a square viewBox', () => {
  const svg = readFileSync(join(PUBLIC, 'favicon.svg'), 'utf8');
  assert.match(svg, /<svg\b[^>]*\bviewBox="-0\.5 -0\.5 65 65"/);
});

test('favicon-32.png is 32×32', () => {
  const { width, height } = pngInfo(join(PUBLIC, 'favicon-32.png'));
  assert.deepEqual({ width, height }, { width: 32, height: 32 });
});

test('index.html links the icons by root path', () => {
  const html = readFileSync(join(REPO, 'apps/web/index.html'), 'utf8');
  const links = [
    '<link rel="icon" type="image/svg+xml" href="/favicon.svg" />',
    '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png" />',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
  ];
  let from = 0;
  for (const link of links) {
    const at = html.indexOf(link, from);
    assert.ok(at >= 0, `missing, or out of order: ${link}`);
    from = at + link.length;
  }
  // Quasar prefixes root paths with /ui/; a relative href would break on deep routes like /ui/jobs/abc.
  for (const tag of html.match(/<link\b[^>]*\brel="(?:icon|apple-touch-icon)"[^>]*>/g) ?? []) {
    assert.match(tag, /\bhref="\//, tag);
  }
});

test('the README opens with the mascot header', () => {
  const readme = readFileSync(join(REPO, 'README.md'), 'utf8');
  const first = readme.split('\n').filter((l) => l.trim() !== '').slice(0, 3);
  assert.deepEqual(first, [
    `<p align="center"><img src="apps/web/public/favicon.svg" width="128" alt="cronbot's mascot: a smiling calendar page with a green check"></p>`,
    '<h1 align="center">cronbot</h1>',
    `<p align="center"><em>it doesn't just remind you. it does it.</em></p>`,
  ]);
  const src = /src="([^"]+)"/.exec(first[0]!)![1]!;
  assert.ok(existsSync(join(REPO, src)), `README image ${src} does not exist`);
  assert.ok(!readme.includes('[ o o ]'), 'the ASCII robot is still there');
});

test('apple-touch-icon.png is 180×180 and opaque', () => {
  const { width, height, colorType } = pngInfo(join(PUBLIC, 'apple-touch-icon.png'));
  assert.deepEqual({ width, height }, { width: 180, height: 180 });
  // PNG colour types 4 (grey + alpha) and 6 (RGBA) carry transparency; iOS shows that on black.
  assert.ok(colorType !== 4 && colorType !== 6, `colour type ${colorType} has an alpha channel`);
});
