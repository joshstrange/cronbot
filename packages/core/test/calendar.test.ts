import { testRoot, testStateDir } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DateTime } from 'luxon';
import { occurrences, seriesLimit } from '../src/calendar.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { type CreateJob, type Job, JobStore } from '../src/jobs.js';
import { resolve } from '../src/time.js';

const ZONE = 'America/New_York';

let dbCount = 0;

function harness() {
  dbCount += 1;
  const db = openDb(join(testStateDir, `calendar-${dbCount}.db`));
  const clock = { now: DateTime.fromISO('2026-09-01T10:00:00', { zone: ZONE }) };
  const store = new JobStore(db, () => clock.now, loadConfig());
  const cwd = mkdtempSync(join(testRoot, 'cal-'));
  return {
    db,
    store,
    clock,
    add(extra: Partial<CreateJob> = {}): Job {
      return store.create({ text: 'do the thing', at: '19:30', cwd, tz: ZONE, ...extra }).job;
    },
    set(id: string, fields: Record<string, string | null>) {
      const keys = Object.keys(fields);
      db.raw
        .prepare(`UPDATE jobs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
        .run(...keys.map((k) => fields[k] as string | null), id);
    },
  };
}

const at = (iso: string) => DateTime.fromISO(iso, { zone: ZONE });
const iso = (dt: DateTime) => dt.toISO({ suppressMilliseconds: true });
const shape = (job: Job, from: DateTime, to: DateTime, now: DateTime) =>
  occurrences(job, from, to, now).map((o) => [iso(o.at), o.kind]);

test('occurrences of a daily series equal successive finalizeDispatch dues', () => {
  const h = harness();
  const job = h.add({ every: '1d' });
  const occ = occurrences(job, h.clock.now, h.clock.now.plus({ days: 30 }), h.clock.now);
  assert.ok(occ.every((o) => o.job_id === job.id && o.kind === 'repeat'));

  const dues = [resolve(job.due, job.tz)];
  let current = job;
  for (let i = 0; i < 5; i++) {
    const fired = resolve(current.due, current.tz);
    current = h.store.finalizeDispatch(job.id, 'running', fired).job as Job;
    assert.equal(current.status, 'pending');
    dues.push(resolve(current.due, current.tz));
  }
  assert.deepEqual(
    occ.slice(0, 6).map((o) => iso(o.at)),
    dues.map(iso),
  );
});

test('occurrences across DST keep wall time', () => {
  const h = harness();
  const job = h.add({ at: '2027-03-13 02:30', every: '1d' });
  // 2027-03-14 02:30 does not exist in New York; it reads as 03:30, and the
  // series is back at 02:30 the next day.
  assert.deepEqual(shape(job, at('2027-03-13T00:00'), at('2027-03-16T00:00'), h.clock.now), [
    ['2027-03-13T02:30:00-05:00', 'repeat'],
    ['2027-03-14T03:30:00-04:00', 'repeat'],
    ['2027-03-15T02:30:00-04:00', 'repeat'],
  ]);
});

test('a dispatched series keeps its wall time across a DST gap', () => {
  const h = harness();
  const job = h.add({ at: '2027-03-13 02:30', every: '1d' });
  let current = h.store.finalizeDispatch(job.id, 'running', at('2027-03-13T02:30')).job as Job;
  assert.equal(current.due, '2027-03-14T02:30:00');
  current = h.store.finalizeDispatch(job.id, 'running', resolve(current.due, ZONE)).job as Job;
  assert.equal(current.due, '2027-03-15T02:30:00');
});

/** The series' dues the dispatcher produces, firing each one on time, starting at `job`. */
function dispatchedDues(h: ReturnType<typeof harness>, job: Job, count: number) {
  const dues = [iso(resolve(job.due, job.tz))];
  let current = job;
  for (let i = 0; i < count; i++) {
    const fired = resolve(current.due, current.tz);
    current = h.store.finalizeDispatch(job.id, 'running', fired).job as Job;
    assert.equal(current.status, 'pending');
    dues.push(iso(resolve(current.due, current.tz)));
  }
  return dues;
}

test('an hourly series across spring-forward has no duplicate and matches the dispatcher', () => {
  const h = harness();
  const job = h.add({ at: '2027-03-14 00:30', every: '1h' });
  // Wall 02:30 is in the gap and reads as 03:30, so wall 03:30 is the same
  // instant again: the series fires there once.
  const occ = shape(job, at('2027-03-14T00:00'), at('2027-03-14T05:00'), h.clock.now);
  assert.deepEqual(occ, [
    ['2027-03-14T00:30:00-05:00', 'repeat'],
    ['2027-03-14T01:30:00-05:00', 'repeat'],
    ['2027-03-14T03:30:00-04:00', 'repeat'],
    ['2027-03-14T04:30:00-04:00', 'repeat'],
  ]);
  assert.deepEqual(
    occ.map(([when]) => when),
    dispatchedDues(h, job, 3),
  );
});

test('the first occurrence equals JobStore.nextFire', () => {
  const h = harness();
  const series = h.add({ every: '1d' });
  const once = h.add({ at: '2026-09-05 08:15' });
  const retried = h.add({ every: '1w' });
  h.set(retried.id, { retry_due: '2026-09-03T07:00:00' });
  const far = h.clock.now.plus({ days: 60 });
  for (const job of [series, once, h.store.get(retried.id)]) {
    const [first] = occurrences(job, h.clock.now, far, h.clock.now);
    assert.ok(first, job.id);
    assert.equal(iso(first.at), iso(h.store.nextFire(job)), job.id);
  }
});

test('an overdue series fires its due once, then runs after now, as the dispatcher does', () => {
  const h = harness();
  const job = h.add({ every: '1d' });
  h.set(job.id, { due: '2026-08-29T19:30:00' });
  const overdue = h.store.get(job.id);
  // The 08-30 and 08-31 runs never happen: the dispatcher fires the stale due
  // once and re-arms for the first run after now (10:00 on 09-01).
  const from = at('2026-08-28T00:00');
  const to = at('2026-09-03T00:00');
  const occ = shape(overdue, from, to, h.clock.now);
  assert.deepEqual(occ, [
    ['2026-08-29T19:30:00-04:00', 'repeat'],
    ['2026-09-01T19:30:00-04:00', 'repeat'],
    ['2026-09-02T19:30:00-04:00', 'repeat'],
  ]);
  assert.equal(occ[0]?.[0], iso(h.store.nextFire(overdue)));
  const armed = h.store.finalizeDispatch(job.id, 'running', h.clock.now).job as Job;
  assert.equal(iso(resolve(armed.due, ZONE)), occ[1]?.[0]);

  // From now on, the stale due is out of range and nothing comes before 19:30.
  assert.deepEqual(shape(overdue, h.clock.now, at('2026-09-02T00:00'), h.clock.now), [
    ['2026-09-01T19:30:00-04:00', 'repeat'],
  ]);
});

test('until stops the series', () => {
  const h = harness();
  // A date-only until is 09:00 in the job's zone, so the 09:00 run on 09-04 is
  // the last and a 19:30 run on 09-03 is the last of an evening series.
  const morning = h.add({ at: '2026-09-02 09:00', every: '1d', until: '2026-09-04' });
  const evening = h.add({ every: '1d', until: '2026-09-04' });
  const now = h.clock.now;
  const far = now.plus({ days: 30 });
  assert.deepEqual(
    shape(morning, now, far, now).map(([t]) => t),
    ['2026-09-02T09:00:00-04:00', '2026-09-03T09:00:00-04:00', '2026-09-04T09:00:00-04:00'],
  );
  assert.deepEqual(
    shape(evening, now, far, now).map(([t]) => t),
    ['2026-09-01T19:30:00-04:00', '2026-09-02T19:30:00-04:00', '2026-09-03T19:30:00-04:00'],
  );
  assert.equal(iso(seriesLimit(evening, now) as DateTime), '2026-09-04T09:00:00-04:00');
  assert.equal(seriesLimit(h.add({ every: '1d' }), now), null);
});

test('retry_due appears as a retry', () => {
  const h = harness();
  const job = h.add({ every: '1d' });
  h.set(job.id, { retry_due: '2026-09-02T19:30:00' });
  const now = h.clock.now;
  // A tie with the series sorts the retry first.
  assert.deepEqual(shape(h.store.get(job.id), now, at('2026-09-03T00:00'), now), [
    ['2026-09-01T19:30:00-04:00', 'repeat'],
    ['2026-09-02T19:30:00-04:00', 'retry'],
    ['2026-09-02T19:30:00-04:00', 'repeat'],
  ]);
  const once = h.add();
  assert.deepEqual(shape(once, now, at('2026-09-03T00:00'), now), [
    ['2026-09-01T19:30:00-04:00', 'once'],
  ]);
});

test('a done job has no occurrences', () => {
  const h = harness();
  const job = h.store.done(h.add({ every: '1d' }).id);
  const now = h.clock.now;
  assert.deepEqual(occurrences(job, now, now.plus({ days: 30 }), now), []);
});

test('the range is half-open', () => {
  const h = harness();
  const job = h.add({ every: '1d' });
  const now = h.clock.now;
  assert.deepEqual(
    shape(job, at('2026-09-01T19:30'), at('2026-09-03T19:30'), now).map(([t]) => t),
    ['2026-09-01T19:30:00-04:00', '2026-09-02T19:30:00-04:00'],
  );
});

test('occurrences stop at the limit', () => {
  const h = harness();
  const job = h.add({ every: '1h' });
  const now = h.clock.now;
  assert.equal(occurrences(job, now, now.plus({ days: 62 }), now).length, 500);
  assert.equal(occurrences(job, now, now.plus({ days: 62 }), now, 7).length, 7);
});
