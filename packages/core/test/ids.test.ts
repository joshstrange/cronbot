import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { test } from 'node:test';
import { Ambiguous, NotFound } from '../src/errors.js';
import { matchRef, newJobId, newRunId, slugify, uniqueSlug } from '../src/ids.js';

test('slugify drops leading stopwords', () => {
  assert.equal(slugify('Check whether the Forgejo mirror caught up'), 'forgejo-mirror-caught-up');
});

test('slugify never drops the last word', () => {
  assert.equal(slugify('check the'), 'the');
  assert.equal(slugify('up'), 'up');
});

test('slugify stops once the limit would be exceeded', () => {
  const s = slugify('alpha bravo charlie delta echo foxtrot golf', 20);
  assert.equal(s, 'alpha-bravo-charlie');
  assert.ok(s.length <= 20);
});

test('slugify falls back to job', () => {
  assert.equal(slugify('!!!'), 'job');
  assert.equal(slugify(''), 'job');
});

test('uniqueSlug returns base when free, suffixes when taken', () => {
  assert.equal(uniqueSlug(new Set(), 'abc', 'j-20260101-aabbcc'), 'abc');
  const base = 'x'.repeat(32);
  assert.equal(uniqueSlug(new Set([base]), base, 'j-20260101-aabbcc'), `${'x'.repeat(27)}-aabb`);
});

test('newJobId and newRunId formats, and retry on collision', () => {
  const now = DateTime.fromISO('2026-08-28T10:00:00', { zone: 'UTC' });
  assert.match(
    newJobId(() => false, now),
    /^j-20260828-[0-9a-f]{6}$/,
  );
  assert.match(
    newRunId(() => false),
    /^[0-9a-f]{8}$/,
  );
  let calls = 0;
  const id = newRunId(() => ++calls < 3);
  assert.equal(calls, 3);
  assert.match(id, /^[0-9a-f]{8}$/);
});

const pool = [
  { id: 'r-20260828-3f9a2c', label: 'alpha' },
  { id: 'r-20260828-aa11bb', label: 'beta' },
  { id: 'r-2026', label: null },
];

test('matchRef: exact id wins even when it is another id prefix', () => {
  assert.equal(matchRef(pool, 'r-2026', 'run').id, 'r-2026');
});

test('matchRef: unique id prefix and hex tail prefix', () => {
  assert.equal(matchRef(pool, 'r-20260828-3f', 'run').id, 'r-20260828-3f9a2c');
  assert.equal(matchRef(pool, '3f9a', 'run').id, 'r-20260828-3f9a2c');
});

test('matchRef: exact label matches, label prefix does not', () => {
  assert.equal(matchRef(pool, 'beta', 'job').id, 'r-20260828-aa11bb');
  assert.throws(() => matchRef(pool, 'bet', 'job'), NotFound);
});

test('matchRef: zero hits throws NotFound with the hint', () => {
  assert.throws(
    () => matchRef(pool, 'nope', 'job'),
    (e: unknown) =>
      e instanceof NotFound && e.message === 'no job matching "nope" (try `cronbot list --all`)',
  );
});

test('matchRef: several hits throws Ambiguous listing ids', () => {
  assert.throws(
    () => matchRef(pool, 'r-20260828', 'run'),
    (e: unknown) =>
      e instanceof Ambiguous &&
      e.message.includes('r-20260828-3f9a2c') &&
      e.message.includes('r-20260828-aa11bb'),
  );
});

test('matchRef works with j- ids', () => {
  const jobs = [{ id: 'j-20260828-abcdef' }, { id: 'j-20260828-123456' }];
  assert.equal(matchRef(jobs, 'abc', 'job').id, 'j-20260828-abcdef');
  assert.equal(matchRef(jobs, 'j-20260828-1', 'job').id, 'j-20260828-123456');
});
