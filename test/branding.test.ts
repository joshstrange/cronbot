// The mascot: one SVG drawing, its PNG fallbacks, and where the web UI and the README use it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('apple-touch-icon.png is 180×180 and opaque', () => {
  const { width, height, colorType } = pngInfo(join(PUBLIC, 'apple-touch-icon.png'));
  assert.deepEqual({ width, height }, { width: 180, height: 180 });
  // PNG colour types 4 (grey + alpha) and 6 (RGBA) carry transparency; iOS shows that on black.
  assert.ok(colorType !== 4 && colorType !== 6, `colour type ${colorType} has an alpha channel`);
});
