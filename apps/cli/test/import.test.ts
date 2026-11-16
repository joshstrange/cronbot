import { testHome, testRoot } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DateTime } from 'luxon';
import { type Db, JobStore, loadConfig, openDb, paths } from '@cronbot/core';
import type { Env } from '../src/env.js';
import { importLegacy } from '../src/import/legacy.js';
import { main } from '../src/main.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/reminders.json', import.meta.url));
const STUB = fileURLToPath(new URL('./fixtures/remind-stub', import.meta.url));
const NOW = DateTime.fromISO('2026-11-14T12:00:00Z');
const HAS_PYTHON = spawnSync('python3', ['--version']).status === 0;

interface Legacy {
  version: number;
  reminders: Record<string, unknown>[];
}

function fixture(): Legacy {
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as Legacy;
}

/** A fresh store and import context per test. */
function setup(): { db: Db; ctx: { db: Db; clock: () => DateTime }; dir: string } {
  const dir = mkdtempSync(join(testRoot, 'import-'));
  const db = openDb(join(dir, 'cronbot.db'));
  return { db, ctx: { db, clock: () => NOW }, dir };
}

function writeJson(dir: string, name: string, data: unknown): string {
  const file = join(dir, name);
  writeFileSync(file, JSON.stringify(data, null, 2));
  return file;
}

function job(db: Db, id: string): Record<string, unknown> {
  return db.raw.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Record<string, unknown>;
}

function count(db: Db, table: 'jobs' | 'runs'): number {
  return (db.raw.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
}

test('import preserves every legacy field and nulls agent, permission_mode and claim', () => {
  const { db, ctx } = setup();
  const res = importLegacy(FIXTURE, ctx);
  assert.deepEqual(res, { upserted: 6, tombstoned: 0, runs: 4, mismatches: [] });

  for (const r of fixture().reminders) {
    const row = job(db, r['id'] as string);
    for (const key of [
      'id',
      'text',
      'label',
      'due',
      'tz',
      'every',
      'until',
      'cwd',
      'workspace',
      'context',
      'created_at',
      'status',
      'deferrals',
    ]) {
      assert.equal(row[key], r[key], `${r['id'] as string}.${key}`);
    }
    assert.deepEqual(JSON.parse(row['origin'] as string), r['origin']);
    assert.equal(row['agent'], null);
    assert.equal(row['permission_mode'], null);
    assert.equal(row['claim_pid'], null);
    assert.equal(row['claim_at'], null);
    assert.equal(row['retry_due'], null);
    assert.equal(row['deleted_at'], null);
  }
  assert.equal(job(db, 'r-20261107-333ccc')['label'], 'café-crème');
  assert.equal(job(db, 'r-20261106-222bbb')['tz'], 'Asia/Tokyo');

  // The imported jobs read back through core like any other.
  const store = new JobStore(db, () => NOW, loadConfig());
  assert.equal(store.get('café-crème').id, 'r-20261107-333ccc');
  assert.equal(store.get('review-prs').every, '1w');
});

test('fires become legacy runs with mapped states and UTC instants', () => {
  const { db, ctx } = setup();
  importLegacy(FIXTURE, ctx);
  const runs = db.raw.prepare('SELECT * FROM runs ORDER BY started_at').all() as Record<
    string,
    unknown
  >[];
  const pick = (r: Record<string, unknown>) => ({
    job_id: r['job_id'],
    agent: r['agent'],
    state: r['state'],
    started_at: r['started_at'],
    ended_at: r['ended_at'],
    promoted_at: r['promoted_at'],
    reason: r['reason'],
    legacy: r['legacy'],
    occurrence: r['occurrence'],
  });
  assert.deepEqual(runs.map(pick), [
    {
      job_id: 'r-20261020-0a0b0c',
      agent: 'claude',
      state: 'degraded',
      started_at: '2026-10-28T18:00:05Z',
      ended_at: '2026-10-28T18:00:05Z',
      promoted_at: null,
      reason: 'herdr unreachable',
      legacy: 1,
      occurrence: '2026-10-28T14:00:05',
    },
    {
      job_id: 'r-20261020-0a0b0c',
      agent: 'claude',
      state: 'needs_you',
      started_at: '2026-10-28T18:31:00Z',
      ended_at: '2026-10-28T18:31:00Z',
      promoted_at: '2026-10-28T18:31:00Z',
      reason: 'space=s2 tab=t9 terminal=rem-rotate-certs agent=a4',
      legacy: 1,
      occurrence: '2026-10-28T14:31:00',
    },
    {
      job_id: 'r-20261102-d4e5f6',
      agent: 'claude',
      state: 'needs_you',
      started_at: '2026-11-02T14:30:04Z',
      ended_at: '2026-11-02T14:30:04Z',
      promoted_at: '2026-11-02T14:30:04Z',
      reason: 'space=s1 tab=t1 terminal=rem-review-prs agent=a1',
      legacy: 1,
      occurrence: '2026-11-02T09:30:04',
    },
    {
      job_id: 'r-20261102-d4e5f6',
      agent: 'claude',
      state: 'skipped',
      started_at: '2026-11-09T14:30:02Z',
      ended_at: '2026-11-09T14:30:02Z',
      promoted_at: null,
      reason: 'tab still open from the last run',
      legacy: 1,
      occurrence: '2026-11-09T09:30:02',
    },
  ]);
});

test('a re-run is idempotent: same counts, no duplicate runs', () => {
  const { db, ctx } = setup();
  const first = importLegacy(FIXTURE, ctx);
  const jobs = count(db, 'jobs');
  const runs = count(db, 'runs');
  const second = importLegacy(FIXTURE, ctx);
  assert.deepEqual(second, first);
  assert.equal(count(db, 'jobs'), jobs);
  assert.equal(count(db, 'runs'), runs);
  const dupes = db.raw
    .prepare('SELECT job_id, started_at, count(*) AS n FROM runs GROUP BY 1, 2 HAVING n > 1')
    .all();
  assert.deepEqual(dupes, []);
});

test('a changed JSON wins on re-run, and a reminder missing from it is tombstoned', () => {
  const { db, ctx, dir } = setup();
  importLegacy(FIXTURE, ctx);

  const data = fixture();
  const changed = data.reminders.find((r) => r['id'] === 'r-20261102-d4e5f6') as Record<
    string,
    unknown
  >;
  changed['due'] = '2026-11-23T09:30:00';
  changed['label'] = 'review-pulls';
  changed['fires'] = [
    ...(changed['fires'] as unknown[]),
    { at: '2026-11-16T09:30:01-05:00', outcome: 'tab', detail: 'space=s1 tab=t2' },
  ];
  data.reminders = data.reminders.filter((r) => r['id'] !== 'r-20261020-0a0b0c');
  const file = writeJson(dir, 'changed.json', data);

  const res = importLegacy(file, ctx);
  assert.deepEqual(res, { upserted: 5, tombstoned: 1, runs: 3, mismatches: [] });

  const row = job(db, 'r-20261102-d4e5f6');
  assert.equal(row['due'], '2026-11-23T09:30:00');
  assert.equal(row['label'], 'review-pulls');
  assert.equal(
    count(db, 'runs'),
    5,
    'the new fire is added; the tombstoned job keeps its runs as history',
  );

  const gone = job(db, 'r-20261020-0a0b0c');
  assert.equal(gone['deleted_at'], NOW.toISO({ suppressMilliseconds: true }));
  const store = new JobStore(db, () => NOW, loadConfig());
  assert.throws(() => store.get('r-20261020-0a0b0c'));

  // Tombstoning again is not counted again.
  assert.equal(importLegacy(file, ctx).tombstoned, 0);
});

test('jobs created natively are never tombstoned by import', () => {
  const { db, ctx } = setup();
  const store = new JobStore(db, () => NOW, loadConfig());
  const native = store.create({ text: 'a native job', in: '2h', cwd: testHome }).job;
  assert.match(native.id, /^j-/);

  const res = importLegacy(FIXTURE, ctx);
  assert.equal(res.tombstoned, 0);
  assert.equal(job(db, native.id)['deleted_at'], null);
  assert.equal(store.get(native.id).text, 'a native job');
});

test('a record without an r- id is refused and nothing is written', () => {
  const { db, ctx, dir } = setup();
  const data = fixture();
  (data.reminders[0] as Record<string, unknown>)['id'] = 'j-20261101-a1b2c3';
  assert.throws(() => importLegacy(writeJson(dir, 'bad.json', data), ctx), /r-/);
  assert.equal(count(db, 'jobs'), 0);
  assert.equal(count(db, 'runs'), 0);
});

test('--dry-run reports the counts and writes nothing', () => {
  const { db, ctx, dir } = setup();
  const res = importLegacy(FIXTURE, ctx, { dryRun: true });
  assert.deepEqual(res, { upserted: 6, tombstoned: 0, runs: 4, mismatches: [] });
  assert.equal(count(db, 'jobs'), 0);
  assert.equal(count(db, 'runs'), 0);

  importLegacy(FIXTURE, ctx);
  const data = fixture();
  data.reminders = data.reminders.slice(1);
  const before = db.raw.prepare('SELECT * FROM jobs ORDER BY id').all();
  const dry = importLegacy(writeJson(dir, 'fewer.json', data), ctx, { dryRun: true });
  assert.equal(dry.tombstoned, 1);
  assert.deepEqual(db.raw.prepare('SELECT * FROM jobs ORDER BY id').all(), before);
});

test(
  '--verify-with passes when Python resolve() agrees for every record',
  { skip: !HAS_PYTHON },
  () => {
    const { db, ctx } = setup();
    const res = importLegacy(FIXTURE, ctx, { verifyWith: STUB });
    assert.deepEqual(res.mismatches, []);
    assert.equal(count(db, 'jobs'), 6);
  },
);

test('--verify-with refuses on a mismatch and writes nothing', { skip: !HAS_PYTHON }, () => {
  const { db, ctx, dir } = setup();
  const skewed = join(dir, 'remind-skewed');
  writeFileSync(
    skewed,
    [
      'import datetime',
      'from zoneinfo import ZoneInfo',
      'def resolve(r):',
      '    dt = datetime.datetime.fromisoformat(r["due"]).replace(tzinfo=ZoneInfo(r["tz"]))',
      '    return dt + datetime.timedelta(hours=1) if r["tz"] == "Asia/Tokyo" else dt',
      '',
    ].join('\n'),
  );
  const res = importLegacy(FIXTURE, ctx, { verifyWith: skewed });
  assert.equal(res.mismatches.length, 1);
  assert.match(res.mismatches[0] as string, /^r-20261106-222bbb: /);
  assert.equal(count(db, 'jobs'), 0);
  assert.equal(count(db, 'runs'), 0);
});

// A verify child that never answered once left the cronbot shadow stuck for 12
// hours: spawnSync waits forever unless it is given a limit.
test('--verify-with gives up on a Python that never answers', { skip: !HAS_PYTHON }, () => {
  const { db, ctx, dir } = setup();
  const hung = join(dir, 'remind-hung');
  writeFileSync(hung, ['import time', 'def resolve(r):', '    time.sleep(3600)', ''].join('\n'));
  const started = Date.now();
  assert.throws(
    () => importLegacy(FIXTURE, ctx, { verifyWith: hung, verifyTimeoutMs: 500 }),
    /--verify-with .*remind-hung timed out after 500 ms/,
  );
  assert.ok(Date.now() - started < 10_000);
  assert.equal(count(db, 'jobs'), 0);
});

// Streaming the records into Python's stdin over node's socketpair loses a
// "writable" wakeup about once in 1,500 runs on macOS: node waits in kevent,
// Python waits in read(), and neither moves until the timeout. Handing the
// records over as a file never streams them, so there is nothing to lose.
test(
  '--verify-with gives Python its records as a file, not a stream',
  { skip: !HAS_PYTHON },
  () => {
    const { ctx, dir } = setup();
    const strict = join(dir, 'remind-file-only');
    writeFileSync(
      strict,
      [
        'import datetime, os, stat',
        'from zoneinfo import ZoneInfo',
        'def resolve(r):',
        '    if not stat.S_ISREG(os.fstat(0).st_mode):',
        '        raise RuntimeError("stdin is not a regular file")',
        '    return datetime.datetime.fromisoformat(r["due"]).replace(tzinfo=ZoneInfo(r["tz"]))',
        '',
      ].join('\n'),
    );
    const res = importLegacy(FIXTURE, ctx, { verifyWith: strict });
    assert.deepEqual(res.mismatches, []);
  },
);

// --- the command -------------------------------------------------------------

function fakeEnv(): Env & { stdout: string; stderr: string } {
  const env = {
    stdout: '',
    stderr: '',
    client: () => {
      throw new Error('import must not use the HTTP client');
    },
    config: loadConfig,
    out: (text: string) => void (env.stdout += text),
    err: (text: string) => void (env.stderr += text),
    now: () => NOW,
    stdin: () => Promise.resolve(''),
    vars: process.env,
  };
  return env;
}

function stateJobs(): number {
  const db = openDb(paths().db);
  try {
    return count(db, 'jobs');
  } finally {
    db.raw.close();
  }
}

test('cronbot import --dry-run prints the counts and writes nothing', async () => {
  const env = fakeEnv();
  const code = await main(['import', FIXTURE, '--dry-run'], env);
  assert.equal(code, 0, env.stderr);
  assert.equal(env.stdout, 'dry run: would import 6 jobs and 4 runs, and tombstone 0 jobs\n');
  assert.equal(stateJobs(), 0);
});

test(
  'cronbot import exits 1 on a resolve() mismatch and writes nothing',
  { skip: !HAS_PYTHON },
  async () => {
    const dir = mkdtempSync(join(testRoot, 'cmd-'));
    const skewed = join(dir, 'remind-skewed');
    writeFileSync(
      skewed,
      [
        'import datetime',
        'def resolve(r):',
        '    return datetime.datetime(2000, 1, 1, tzinfo=datetime.timezone.utc)',
        '',
      ].join('\n'),
    );
    const env = fakeEnv();
    const code = await main(['import', FIXTURE, '--verify-with', skewed], env);
    assert.equal(code, 1);
    assert.match(env.stderr, /r-20261101-a1b2c3: python 946684800 != cronbot \d+/);
    assert.match(env.stderr, /6 jobs resolve differently; nothing was imported/);
    assert.equal(stateJobs(), 0);
  },
);

test('cronbot import writes the jobs and prints the counts', async () => {
  const env = fakeEnv();
  const code = await main(['import', FIXTURE], env);
  assert.equal(code, 0, env.stderr);
  assert.equal(env.stdout, 'imported 6 jobs and 4 runs; tombstoned 0 jobs\n');
  assert.equal(stateJobs(), 6);
});
