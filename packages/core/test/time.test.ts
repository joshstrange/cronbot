import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DateTime } from 'luxon';
import { Invalid } from '../src/errors.js';
import {
  addMonths,
  advance,
  durationSeconds,
  human,
  isValidZone,
  localTzName,
  naive,
  parseAt,
  parseDuration,
  PRESETS,
  relative,
  resolve,
  resolvePreset,
} from '../src/time.js';

const NY = 'America/New_York';
const at = (iso: string, zone = NY) => DateTime.fromISO(iso, { zone });
const utc = (dt: DateTime) => dt.toUTC().toFormat("yyyy-MM-dd'T'HH:mm'Z'");

test('durations', () => {
  assert.deepEqual(parseDuration('2w'), { kind: 'w', n: 2 });
  assert.deepEqual(parseDuration(' 1MO '), { kind: 'mo', n: 1 });
  assert.throws(() => parseDuration('1 week'), /cannot parse duration/);
  assert.throws(
    () => parseDuration('1M'),
    /ambiguous\. Use m for minutes \(30m\) or mo for months/,
  );
  assert.deepEqual(parseDuration('30m'), { kind: 'm', n: 30 });
  assert.throws(
    () => parseDuration('1 week'),
    (e: unknown) =>
      e instanceof Invalid &&
      e.message ===
        'cannot parse duration "1 week". Use N + m|h|d|w|mo|y, e.g. 30m, 6h, 3d, 2w, 1mo, 1y.',
  );
  assert.equal(durationSeconds('mo', 1), 28 * 86400);
  assert.equal(durationSeconds('y', 2), 2 * 365 * 86400);
  assert.equal(durationSeconds('h', 1), 3600);
});

test('addMonths clamps: Jan 31 + 1mo = Feb 28 (2027), Feb 29 2028', () => {
  assert.equal(naive(addMonths(at('2027-01-31T09:00:00'), 1)), '2027-02-28T09:00:00');
  assert.equal(naive(addMonths(at('2028-01-31T09:00:00'), 1)), '2028-02-29T09:00:00');
  assert.equal(naive(addMonths(at('2026-11-30T09:00:00'), 3)), '2027-02-28T09:00:00');
  assert.equal(naive(addMonths(at('2026-12-15T09:00:00'), 1)), '2027-01-15T09:00:00');
});

test('advance y = 12 months', () => {
  assert.equal(naive(advance(at('2028-02-29T09:00:00'), '1y')), '2029-02-28T09:00:00');
  assert.equal(naive(advance(at('2026-05-05T09:00:00'), '2y')), '2028-05-05T09:00:00');
  assert.equal(naive(advance(at('2026-05-05T09:00:00'), '1w')), '2026-05-12T09:00:00');
  assert.equal(naive(advance(at('2026-05-05T09:00:00'), '90m')), '2026-05-05T10:30:00');
});

test('parseAt bare date is 09:00 in zone', () => {
  const now = at('2026-11-14T10:00:00');
  assert.equal(naive(parseAt('2026-12-01', { now, zone: NY })), '2026-12-01T09:00:00');
});

test('parseAt HH:MM already past today rolls to tomorrow', () => {
  const now = at('2026-11-14T10:00:00');
  assert.equal(naive(parseAt('09:30', { now, zone: NY })), '2026-11-15T09:30:00');
  assert.equal(naive(parseAt('10:00', { now, zone: NY })), '2026-11-15T10:00:00');
  assert.equal(naive(parseAt('10:01', { now, zone: NY })), '2026-11-14T10:01:00');
});

test('parseAt accepts T and space forms with/without seconds; rejects "next tuesday" with message mentioning --in', () => {
  const now = at('2026-11-14T10:00:00');
  const p = (s: string) => naive(parseAt(s, { now, zone: NY }));
  assert.equal(p('2026-12-01T08:15'), '2026-12-01T08:15:00');
  assert.equal(p('2026-12-01T08:15:30'), '2026-12-01T08:15:30');
  assert.equal(p('2026-12-01 08:15'), '2026-12-01T08:15:00');
  assert.equal(p('2026-12-01 08:15:30'), '2026-12-01T08:15:30');
  assert.throws(() => parseAt('next tuesday', { now, zone: NY }), /--in/);
  assert.throws(() => parseAt('2026-02-30', { now, zone: NY }), /cannot parse/);
  assert.throws(() => parseAt('25:00', { now, zone: NY }), /cannot parse/);
});

test('parseAt uses the zone, not the host', () => {
  const now = DateTime.fromISO('2026-11-14T10:00:00Z');
  // 10:00Z is 05:00 in New York, so 09:30 is still today there.
  assert.equal(naive(parseAt('09:30', { now, zone: NY })), '2026-11-14T09:30:00');
});

test('resolve keeps wall clock across DST: 2026-11-05T09:00 NY is 14:00Z, 2026-08-05T09:00 NY is 13:00Z', () => {
  assert.equal(utc(resolve('2026-11-05T09:00:00', NY)), '2026-11-05T14:00Z');
  assert.equal(utc(resolve('2026-08-05T09:00:00', NY)), '2026-08-05T13:00Z');
});

test('nonexistent wall time 2026-03-08T02:30 NY resolves to 07:30Z (Python fold=0)', () => {
  assert.equal(utc(resolve('2026-03-08T02:30:00', NY)), '2026-03-08T07:30Z');
});

test('ambiguous wall time 2026-11-01T01:30 NY resolves to the first occurrence, 05:30Z', () => {
  assert.equal(utc(resolve('2026-11-01T01:30:00', NY)), '2026-11-01T05:30Z');
});

test('recurrence across DST keeps wall clock: daily 08:45 advanced over 2026-11-01 stays 08:45', () => {
  const first = resolve('2026-10-31T08:45:00', NY);
  const next = advance(first, '1d');
  assert.equal(naive(next), '2026-11-01T08:45:00');
  assert.equal(utc(next), '2026-11-01T13:45Z');
  assert.equal(naive(advance(next, '1d')), '2026-11-02T08:45:00');
});

test('relative: 59m, 1h, 23h, 1d boundaries and "ago"', () => {
  const ref = at('2026-11-14T10:00:00');
  const rel = (mins: number) => relative(ref.plus({ minutes: mins }), ref);
  assert.equal(rel(0), 'in 0m');
  assert.equal(rel(59), 'in 59m');
  assert.equal(rel(59.5), 'in 1h');
  assert.equal(rel(60), 'in 1h');
  assert.equal(rel(23 * 60 + 29), 'in 23h');
  assert.equal(rel(23 * 60 + 30), 'in 1d');
  assert.equal(rel(24 * 60), 'in 1d');
  assert.equal(rel(7 * 24 * 60), 'in 7d');
  assert.equal(rel(-180), '3h ago');
  assert.equal(rel(-1), '1m ago');
});

test('relative: a whole number of days a few seconds away still reads that many days', () => {
  const ref = at('2026-11-14T10:00:00');
  assert.equal(relative(ref.plus({ days: 3 }).minus({ seconds: 5 }), ref), 'in 3d');
  assert.equal(relative(ref.plus({ hours: 2, minutes: 59 }), ref), 'in 3h');
});

test('human: "Fri Sep 4 at 9:00am" lowercase am/pm, no zero padding', () => {
  assert.equal(human(at('2026-09-04T09:00:00')), 'Fri Sep 4 at 9:00am');
  assert.equal(human(at('2026-12-25T13:05:00')), 'Fri Dec 25 at 1:05pm');
  assert.equal(human(at('2026-01-02T00:00:00')), 'Fri Jan 2 at 12:00am');
});

test('zones', () => {
  assert.ok(isValidZone('America/New_York'));
  assert.ok(!isValidZone('Mars/Olympus'));
  assert.ok(!isValidZone(''));
  assert.ok(isValidZone(localTzName()));
});

const iso = (dt: DateTime) => dt.toISO({ suppressMilliseconds: true });

test('resolvePreset for each name at 08:00 and 10:00 in New York', () => {
  // 2026-11-14 is a Saturday.
  const expected: Record<string, [string, string]> = {
    'in-1h': ['2026-11-14T09:00:00-05:00', '2026-11-14T11:00:00-05:00'],
    'in-3h': ['2026-11-14T11:00:00-05:00', '2026-11-14T13:00:00-05:00'],
    'in-1w': ['2026-11-21T08:00:00-05:00', '2026-11-21T10:00:00-05:00'],
    'next-9am': ['2026-11-14T09:00:00-05:00', '2026-11-15T09:00:00-05:00'],
    'tomorrow-9am': ['2026-11-15T09:00:00-05:00', '2026-11-15T09:00:00-05:00'],
    'next-monday-9am': ['2026-11-16T09:00:00-05:00', '2026-11-16T09:00:00-05:00'],
  };
  assert.deepEqual([...PRESETS].sort(), Object.keys(expected).sort());
  for (const p of PRESETS) {
    const [eight, ten] = expected[p] as [string, string];
    assert.equal(iso(resolvePreset(p, at('2026-11-14T08:00:00'), NY)), eight, `${p} at 08:00`);
    assert.equal(iso(resolvePreset(p, at('2026-11-14T10:00:00'), NY)), ten, `${p} at 10:00`);
  }
});

test("resolvePreset reads the wall clock in the zone it is given, not now's", () => {
  // 13:00Z is 08:00 in New York.
  const now = DateTime.fromISO('2026-11-14T13:00:00Z', { zone: 'UTC' });
  assert.equal(iso(resolvePreset('next-9am', now, NY)), '2026-11-14T09:00:00-05:00');
});

test('tomorrow-9am across spring-forward', () => {
  assert.equal(
    iso(resolvePreset('tomorrow-9am', at('2027-03-13T10:00:00'), NY)),
    '2027-03-14T09:00:00-04:00',
  );
});

test('next-monday-9am on a Monday at 08:00 is today', () => {
  // 2026-11-16 is a Monday.
  assert.equal(
    iso(resolvePreset('next-monday-9am', at('2026-11-16T08:00:00'), NY)),
    '2026-11-16T09:00:00-05:00',
  );
  assert.equal(
    iso(resolvePreset('next-monday-9am', at('2026-11-16T09:00:00'), NY)),
    '2026-11-23T09:00:00-05:00',
  );
});

test('resolvePreset rejects an unknown name', () => {
  assert.throws(
    () => resolvePreset('in-2h' as never, at('2026-11-14T08:00:00'), NY),
    (e: unknown) => e instanceof Invalid && /unknown preset "in-2h"/.test(e.message),
  );
});
