import { randomBytes } from 'node:crypto';
import type { DateTime } from 'luxon';
import { Ambiguous, NotFound } from './errors.js';

// Leading words that say nothing about what a job is for. Copied from the
// original Python implementation.
const STOPWORDS = new Set([
  'check',
  'the',
  'on',
  'whether',
  'if',
  'a',
  'an',
  'is',
  'are',
  'to',
  'and',
  'of',
  'my',
  'our',
  'that',
  'this',
  'it',
  'for',
  'in',
  'did',
  'do',
  'does',
  'see',
  'look',
  'make',
  'sure',
  'up',
]);

export function slugify(text: string, limit = 32): string {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const words = s.split('-').filter((w) => w !== '');
  while (words.length > 1 && STOPWORDS.has(words[0] as string)) words.shift();
  let out = '';
  for (const w of words) {
    const cand = out ? `${out}-${w}` : w;
    if (cand.length > limit) break;
    out = cand;
  }
  return out || 'job';
}

export function uniqueSlug(taken: Set<string>, base: string, id: string): string {
  if (!taken.has(base)) return base;
  const tail = id.split('-').at(-1) as string;
  return `${base.slice(0, 27)}-${tail.slice(0, 4)}`;
}

const hex6 = () => randomBytes(3).toString('hex');

export function newJobId(exists: (id: string) => boolean, now: DateTime): string {
  const stamp = now.toFormat('yyyyLLdd');
  for (;;) {
    const id = `j-${stamp}-${hex6()}`;
    if (!exists(id)) return id;
  }
}

export function newRunId(exists: (id: string) => boolean): string {
  for (;;) {
    const id = randomBytes(4).toString('hex');
    if (!exists(id)) return id;
  }
}

/** Resolve a human-typed reference: exact id, unique id prefix, unique hex-tail prefix, or exact label. */
export function matchRef<T extends { id: string; label?: string | null }>(
  pool: T[],
  ref: string,
  noun: 'job' | 'run',
): T {
  const exact = pool.find((r) => r.id === ref);
  if (exact) return exact;
  const hits = pool.filter(
    (r) =>
      r.id.startsWith(ref) || (r.id.split('-').at(-1) as string).startsWith(ref) || r.label === ref,
  );
  if (hits.length === 1) return hits[0] as T;
  if (hits.length === 0) {
    throw new NotFound(`no ${noun} matching "${ref}" (try \`cronbot list --all\`)`);
  }
  throw new Ambiguous(`"${ref}" is ambiguous: ${hits.map((r) => r.id).join(', ')}`);
}
