// The API the web UI adds: preview, presets, snooze-next, fire's consume,
// run paging and dismissal, the calendar, options' guard and doctor.
import { testHome, testRoot } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DateTime } from 'luxon';
import {
  type Config,
  type Db,
  loadConfig,
  localTzName,
  openDb,
  PRESETS,
  setDaemonState,
} from '@cronbot/core';
import { type Ctx, makeCtx } from '@cronbot/dispatch';
import {
  AcceptedResponseSchema,
  CalendarResponseSchema,
  DoctorResponseSchema,
  ErrorResponseSchema,
  type Job,
  JobResponseSchema,
  JobsResponseSchema,
  OptionsSchema,
  PresetSchema,
  PreviewResponseSchema,
  ConversationResponseSchema,
  RunResponseSchema,
  RunsResponseSchema,
  RunSummaryResponseSchema,
} from '@cronbot/protocol';
import { useStubs } from '@cronbot/testkit';
import type { Hono } from 'hono';
import { type AppOptions, createApp } from '../src/app.js';

const ZONE = 'America/New_York';
const BIN = '"/opt/test/node" "/opt/test/main.js"';
const START = DateTime.fromISO('2026-11-14T09:00:00', { zone: ZONE });
const TOKEN = 't'.repeat(64);

delete process.env['CODEX_HOME'];

interface Harness {
  app: Hono;
  ctx: Ctx;
  db: Db;
  cwd: string;
  spawned: string[];
  clock: { now: DateTime };
  set(table: 'jobs' | 'runs', id: string, fields: Record<string, string | number | null>): void;
}

let count = 0;

function harness(
  opts: { app?: AppOptions; config?: (c: Config) => Config; ctx?: Partial<Ctx> } = {},
): Harness {
  count += 1;
  useStubs();
  const dir = mkdtempSync(join(testRoot, `api-ui-${count}-`));
  const db = openDb(join(dir, 'cronbot.db'));
  const clock = { now: START };
  const spawned: string[] = [];
  const base = loadConfig(join(dir, 'missing.toml'));
  const ctx = makeCtx({
    config: opts.config ? opts.config(base) : base,
    db,
    clock: () => clock.now,
    platform: {
      serviceFiles: () => [],
      installCommands: () => [],
      uninstallCommands: () => [],
      restartHint: () => '',
      serviceLoaded: async () => true,
      notify: async () => {},
    },
    cronbotBin: BIN,
    log: () => {},
    ...opts.ctx,
  });
  const cwd = mkdtempSync(join(testHome, 'cwd-'));
  writeFileSync(
    join(testHome, '.claude.json'),
    JSON.stringify({ projects: { [cwd]: { hasTrustDialogAccepted: true } } }),
  );
  rmSync(join(testHome, '.codex'), { recursive: true, force: true });
  const app = createApp(ctx, TOKEN, {
    spawnDetached: (command) => spawned.push(command),
    ...opts.app,
  });
  return {
    app,
    ctx,
    db,
    cwd,
    spawned,
    clock,
    set(table, id, fields) {
      const keys = Object.keys(fields);
      db.raw
        .prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
        .run(...keys.map((k) => fields[k] ?? null), id);
    },
  };
}

interface Reply {
  status: number;
  body: unknown;
}

async function call(h: Harness, method: string, path: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = { Authorization: `Bearer ${TOKEN}` };
  let raw: string | undefined;
  if (body !== undefined) {
    raw = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  const res = await h.app.request(path, { method, headers, body: raw });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as unknown) : undefined };
}

function fails(r: Reply, status: number, code?: string): { code: string; message: string } {
  assert.equal(r.status, status, JSON.stringify(r.body));
  const { error } = ErrorResponseSchema.parse(r.body);
  if (code !== undefined) assert.equal(error.code, code);
  return error;
}

function ok<T>(r: Reply, schema: { parse(v: unknown): T }, status = 200): T {
  assert.equal(r.status, status, JSON.stringify(r.body));
  return schema.parse(r.body);
}

async function make(h: Harness, extra: Record<string, unknown> = {}): Promise<Job> {
  const r = await call(h, 'POST', '/v1/jobs', {
    text: 'do the thing',
    in: '3d',
    cwd: h.cwd,
    ...extra,
  });
  return ok(r, JobResponseSchema, 201).job;
}

/** A daily job at 19:30 New York time, first due tonight. */
function daily(h: Harness, extra: Record<string, unknown> = {}): Promise<Job> {
  return make(h, { in: undefined, at: '2026-11-14 19:30', tz: ZONE, every: '1d', ...extra });
}

function startRun(h: Harness, jobId: string) {
  const job = h.ctx.jobs.get(jobId);
  return h.ctx.runs.start(job, job.due, 'claude');
}

/** A host-tz calendar date of `dt`. */
function hostDate(dt: DateTime, days = 0): string {
  return dt.setZone(localTzName()).plus({ days }).toISODate() as string;
}

// --- preview --------------------------------------------------------------------

test('preview returns the same 400 as create for a bad body', async () => {
  const h = harness();
  const bodies: Record<string, unknown>[] = [
    { text: 'x', cwd: h.cwd },
    { text: 'x', in: '1d' },
    { text: '  ', in: '1d', cwd: h.cwd },
    { text: 'x', in: '1d', at: '2026-12-01', cwd: h.cwd },
    { text: 'x', in: '1d', cwd: h.cwd, tz: 'Mars/Olympus' },
    { text: 'x', in: '1d', cwd: h.cwd, every: '30m' },
    { text: 'x', in: '1d', cwd: h.cwd, colour: 'red' },
    { text: 'x', in: '1d', cwd: h.cwd, derived: {} },
  ];
  for (const body of bodies) {
    const created = await call(h, 'POST', '/v1/jobs', body);
    const previewed = await call(h, 'POST', '/v1/jobs/preview', body);
    assert.equal(created.status, 400, JSON.stringify(body));
    assert.deepEqual(previewed, created, JSON.stringify(body));
  }
  assert.equal(ok(await call(h, 'GET', '/v1/jobs'), JobsResponseSchema).jobs.length, 0);
});

test("preview returns 3 instants matching the job's next fires", async () => {
  const h = harness();
  const body = { text: 'standup', at: '2026-11-15 08:00', tz: ZONE, every: '1d', cwd: h.cwd };
  const preview = ok(await call(h, 'POST', '/v1/jobs/preview', body), PreviewResponseSchema);
  assert.deepEqual(preview.next, [
    '2026-11-15T08:00:00-05:00',
    '2026-11-16T08:00:00-05:00',
    '2026-11-17T08:00:00-05:00',
  ]);
  assert.equal(preview.rephased, null);
  // Nothing was saved.
  assert.equal(ok(await call(h, 'GET', '/v1/jobs'), JobsResponseSchema).jobs.length, 0);

  const job = ok(await call(h, 'POST', '/v1/jobs', body), JobResponseSchema, 201).job;
  assert.equal(preview.next[0], job.derived.next_fire_instant);

  const once = ok(
    await call(h, 'POST', '/v1/jobs/preview', { text: 'once', in: '2h', cwd: h.cwd, tz: ZONE }),
    PreviewResponseSchema,
  );
  assert.deepEqual(once.next, ['2026-11-14T11:00:00-05:00']);
});

test('edit preview reports rephased and saves nothing', async () => {
  const h = harness();
  const job = await daily(h);
  const preview = ok(
    await call(h, 'POST', `/v1/jobs/${job.label}/preview`, { at: '2026-11-16 07:00' }),
    PreviewResponseSchema,
  );
  assert.equal(preview.rephased, 'every 1d now runs from 07:00');
  assert.deepEqual(preview.next, [
    '2026-11-16T07:00:00-05:00',
    '2026-11-17T07:00:00-05:00',
    '2026-11-18T07:00:00-05:00',
  ]);
  const shown = ok(await call(h, 'GET', `/v1/jobs/${job.id}`), JobResponseSchema).job;
  assert.equal(shown.due, '2026-11-14T19:30:00');

  fails(await call(h, 'POST', `/v1/jobs/${job.id}/preview`, {}), 400, 'nothing_to_change');
  fails(await call(h, 'POST', `/v1/jobs/${job.id}/preview`, { every: '5m' }), 400);
  fails(await call(h, 'POST', '/v1/jobs/nope/preview', { text: 'x' }), 404);
});

const PAST_FIRST = {
  code: 'warning',
  message: 'The first run is in the past, so it runs as soon as this is saved.',
};
const pastFirst = (warnings: { code: string; message: string }[]) =>
  warnings.filter((w) => w.message === PAST_FIRST.message);

test('preview lists a first run in the past first, and warns that it runs at once', async () => {
  const h = harness();
  // START is 09:00 New York; 07:00 today has passed.
  const once = ok(
    await call(h, 'POST', '/v1/jobs/preview', {
      text: 'once',
      at: '2026-11-14 07:00',
      tz: ZONE,
      cwd: h.cwd,
    }),
    PreviewResponseSchema,
  );
  assert.deepEqual(once.next, ['2026-11-14T07:00:00-05:00']);
  assert.deepEqual(pastFirst(once.warnings), [PAST_FIRST]);

  const series = ok(
    await call(h, 'POST', '/v1/jobs/preview', {
      text: 'daily',
      at: '2026-11-14 07:00',
      tz: ZONE,
      every: '1d',
      cwd: h.cwd,
    }),
    PreviewResponseSchema,
  );
  assert.deepEqual(series.next, [
    '2026-11-14T07:00:00-05:00',
    '2026-11-15T07:00:00-05:00',
    '2026-11-16T07:00:00-05:00',
  ]);
  assert.deepEqual(pastFirst(series.warnings), [PAST_FIRST]);

  // Exactly now counts as past, and is listed once.
  const atNow = ok(
    await call(h, 'POST', '/v1/jobs/preview', {
      text: 'now',
      at: '2026-11-14 09:00',
      tz: ZONE,
      every: '1d',
      cwd: h.cwd,
    }),
    PreviewResponseSchema,
  );
  assert.deepEqual(atNow.next, [
    '2026-11-14T09:00:00-05:00',
    '2026-11-15T09:00:00-05:00',
    '2026-11-16T09:00:00-05:00',
  ]);
  assert.deepEqual(pastFirst(atNow.warnings), [PAST_FIRST]);

  // A future first run has no such warning.
  const later = ok(
    await call(h, 'POST', '/v1/jobs/preview', { text: 'later', in: '2h', cwd: h.cwd, tz: ZONE }),
    PreviewResponseSchema,
  );
  assert.deepEqual(pastFirst(later.warnings), []);
});

test('edit preview lists a first run moved into the past, and warns', async () => {
  const h = harness();
  const job = await daily(h);
  const preview = ok(
    await call(h, 'POST', `/v1/jobs/${job.id}/preview`, { at: '2026-11-14 08:00' }),
    PreviewResponseSchema,
  );
  assert.deepEqual(preview.next, [
    '2026-11-14T08:00:00-05:00',
    '2026-11-15T08:00:00-05:00',
    '2026-11-16T08:00:00-05:00',
  ]);
  assert.deepEqual(pastFirst(preview.warnings), [PAST_FIRST]);

  // In ZONE, as the series is: an edit's `at` is read in the job's own zone, not this host's.
  const oneOff = await make(h, { tz: ZONE });
  const moved = ok(
    await call(h, 'POST', `/v1/jobs/${oneOff.id}/preview`, { at: '2026-11-13 18:00' }),
    PreviewResponseSchema,
  );
  assert.deepEqual(moved.next, ['2026-11-13T18:00:00-05:00']);
  assert.deepEqual(pastFirst(moved.warnings), [PAST_FIRST]);

  const text = ok(
    await call(h, 'POST', `/v1/jobs/${oneOff.id}/preview`, { text: 'new words' }),
    PreviewResponseSchema,
  );
  assert.deepEqual(pastFirst(text.warnings), []);
});

test('a job labelled preview is still shown by GET /v1/jobs/preview', async () => {
  const h = harness();
  const job = await make(h, { label: 'preview' });
  const shown = ok(await call(h, 'GET', '/v1/jobs/preview'), JobResponseSchema).job;
  assert.equal(shown.id, job.id);
});

// --- presets --------------------------------------------------------------------

test('create with preset tomorrow-9am in America/New_York has due 09:00 NY', async () => {
  const h = harness();
  h.clock.now = DateTime.fromISO('2026-11-14T23:30:00', { zone: ZONE });
  const job = await make(h, { in: undefined, preset: 'tomorrow-9am', tz: ZONE });
  assert.equal(job.due, '2026-11-15T09:00:00');
  assert.equal(job.tz, ZONE);
  assert.equal(job.derived.due_instant, '2026-11-15T09:00:00-05:00');

  const edited = ok(
    await call(h, 'PATCH', `/v1/jobs/${job.id}`, { preset: 'next-monday-9am' }),
    JobResponseSchema,
  ).job;
  assert.equal(edited.due, '2026-11-16T09:00:00');
});

test('preset plus at is 400', async () => {
  const h = harness();
  const body = { text: 'x', preset: 'in-1h', at: '2026-12-01', cwd: h.cwd };
  let e = fails(await call(h, 'POST', '/v1/jobs', body), 400, 'bad_request');
  assert.match(e.message, /exactly one of `at`, `in` or `preset`/);
  assert.match(e.message, /GET \/v1\/options/);
  fails(await call(h, 'POST', '/v1/jobs/preview', body), 400, 'bad_request');
  fails(
    await call(h, 'POST', '/v1/jobs', { text: 'x', preset: 'in-1h', in: '1d', cwd: h.cwd }),
    400,
  );
  fails(await call(h, 'POST', '/v1/jobs', { text: 'x', preset: 'in-2h', cwd: h.cwd }), 400);

  const job = await make(h);
  e = fails(
    await call(h, 'PATCH', `/v1/jobs/${job.id}`, { preset: 'in-1h', at: '2026-12-01' }),
    400,
  );
  assert.match(e.message, /only one/);
});

test('PresetSchema matches core PRESETS', () => {
  assert.deepEqual(PresetSchema.options, [...PRESETS]);
});

// --- snooze-next ----------------------------------------------------------------

test("snooze-next with a preset keeps a daily series' time", async () => {
  const h = harness();
  const job = await daily(h);
  const r = ok(
    await call(h, 'POST', `/v1/jobs/${job.id}/snooze-next`, { preset: 'tomorrow-9am' }),
    JobResponseSchema,
  );
  // Tonight's run is skipped; it runs once tomorrow at 09:00, and the series keeps 19:30.
  assert.equal(r.job.due, '2026-11-15T19:30:00');
  assert.equal(r.job.retry_due, '2026-11-15T09:00:00');
  assert.equal(r.job.derived.next_fire_instant, '2026-11-15T09:00:00-05:00');
  assert.deepEqual(r.warnings, []);
});

test('snooze-next with both until and preset is 400', async () => {
  const h = harness();
  const job = await daily(h);
  const path = `/v1/jobs/${job.id}/snooze-next`;
  fails(
    await call(h, 'POST', path, { until: '2026-11-15T10:00:00-05:00', preset: 'in-1h' }),
    400,
    'bad_request',
  );
  fails(await call(h, 'POST', path, {}), 400, 'bad_request');
  fails(await call(h, 'POST', path, { at: '2026-11-15 10:00', preset: 'in-1h' }), 400);
  // `until` must carry its offset; a bare wall clock belongs in `at`.
  fails(await call(h, 'POST', path, { until: '2026-11-15T10:00:00' }), 400, 'bad_request');
  fails(await call(h, 'POST', path, { until: 'tomorrow' }), 400, 'bad_request');
  fails(await call(h, 'POST', path, { delay: '1h' }), 400, 'unknown_field');
  // Unchanged.
  const shown = ok(await call(h, 'GET', `/v1/jobs/${job.id}`), JobResponseSchema).job;
  assert.equal(shown.due, '2026-11-14T19:30:00');
  assert.equal(shown.retry_due, null);
});

test('snooze-next with until moves a one-off to that instant, in its own tz', async () => {
  const h = harness();
  const job = await make(h, { tz: ZONE });
  const r = ok(
    await call(h, 'POST', `/v1/jobs/${job.id}/snooze-next`, {
      until: '2026-11-15T15:00:00Z',
    }),
    JobResponseSchema,
  );
  assert.equal(r.job.due, '2026-11-15T10:00:00');
  assert.equal(r.job.retry_due, null);
});

test("snooze-next with at is read in the job's tz", async () => {
  const h = harness();
  const job = await make(h, { tz: 'Asia/Tokyo' });
  const r = ok(
    await call(h, 'POST', `/v1/jobs/${job.id}/snooze-next`, { at: '2026-11-20 08:00' }),
    JobResponseSchema,
  );
  assert.equal(r.job.due, '2026-11-20T08:00:00');
  assert.equal(r.job.derived.due_instant, '2026-11-20T08:00:00+09:00');
});

test('snooze-next past later occurrences returns the warning', async () => {
  const h = harness();
  const job = await daily(h);
  const r = ok(
    await call(h, 'POST', `/v1/jobs/${job.id}/snooze-next`, { preset: 'in-1w' }),
    JobResponseSchema,
  );
  assert.equal(r.job.retry_due, '2026-11-21T09:00:00');
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0]?.message ?? '', /^6 scheduled run\(s\)/);
});

test('snooze-next refuses a done job and an unpromoted run of its own job', async () => {
  const h = harness();
  const job = await daily(h);
  const run = startRun(h, job.id);
  const res = await h.app.request(`/v1/jobs/${job.id}/snooze-next`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      'X-Cronbot-Run': run.id,
    },
    body: JSON.stringify({ preset: 'in-1h' }),
  });
  assert.equal(res.status, 403);

  const done = await make(h, { text: 'finished' });
  await call(h, 'POST', `/v1/jobs/${done.id}/done`);
  fails(await call(h, 'POST', `/v1/jobs/${done.id}/snooze-next`, { preset: 'in-1h' }), 400);
});

// --- fire -----------------------------------------------------------------------

test('fire defaults to consume', async () => {
  const h = harness();
  const job = await make(h);
  ok(await call(h, 'POST', `/v1/jobs/${job.id}/fire`), AcceptedResponseSchema, 202);
  ok(await call(h, 'POST', `/v1/jobs/${job.id}/fire`, {}), AcceptedResponseSchema, 202);
  ok(
    await call(h, 'POST', `/v1/jobs/${job.id}/fire`, { consume: true }),
    AcceptedResponseSchema,
    202,
  );
  assert.deepEqual(h.spawned, [
    `${BIN} fire ${job.id} --consume`,
    `${BIN} fire ${job.id} --consume`,
    `${BIN} fire ${job.id} --consume`,
  ]);
});

test('fire with consume false omits --consume', async () => {
  const h = harness();
  const job = await make(h);
  ok(
    await call(h, 'POST', `/v1/jobs/${job.id}/fire`, { consume: false }),
    AcceptedResponseSchema,
    202,
  );
  assert.deepEqual(h.spawned, [`${BIN} fire ${job.id}`]);
});

test('fire quiet with consume false spawns --quiet without --consume', async () => {
  const h = harness();
  const job = await make(h);
  ok(
    await call(h, 'POST', `/v1/jobs/${job.id}/fire`, { quiet: true, consume: false }),
    AcceptedResponseSchema,
    202,
  );
  assert.deepEqual(h.spawned, [`${BIN} fire ${job.id} --quiet`]);
});

test('a second consuming fire on a claimed one-off is 409 claimed', async () => {
  const h = harness();
  const job = await make(h);
  ok(
    await call(h, 'POST', `/v1/jobs/${job.id}/fire`, { consume: true }),
    AcceptedResponseSchema,
    202,
  );
  // The first fire's `cronbot fire --consume` now holds the claim.
  h.set('jobs', job.id, { claim_pid: process.pid, claim_at: START.toISO() });
  const e = fails(
    await call(h, 'POST', `/v1/jobs/${job.id}/fire`, { consume: true }),
    409,
    'claimed',
  );
  assert.match(e.message, /being dispatched/);
  assert.equal(h.spawned.length, 1);
  // A test run does not touch the job, so a claim does not stop it.
  ok(
    await call(h, 'POST', `/v1/jobs/${job.id}/fire`, { quiet: true, consume: false }),
    AcceptedResponseSchema,
    202,
  );
  assert.equal(h.spawned.length, 2);
});

test('a consuming fire on a job that is not pending is 409 claimed', async () => {
  const h = harness();
  const job = await make(h);
  // A stale page's second Run now, after the first one finished the one-off.
  for (const status of ['done', 'failed']) {
    h.set('jobs', job.id, { status });
    const e = fails(
      await call(h, 'POST', `/v1/jobs/${job.id}/fire`, { consume: true }),
      409,
      'claimed',
    );
    assert.match(e.message, /not scheduled/);
    assert.match(e.message, new RegExp(status));
    assert.doesNotMatch(e.message, /consume: false/);
  }
  assert.deepEqual(h.spawned, []);
  // A test run of a finished job still goes ahead: it consumes nothing.
  ok(
    await call(h, 'POST', `/v1/jobs/${job.id}/fire`, { consume: false }),
    AcceptedResponseSchema,
    202,
  );
  assert.deepEqual(h.spawned, [`${BIN} fire ${job.id}`]);
});

// --- runs -----------------------------------------------------------------------

test('runs?waiting=1 lists waiting runs and excludes acknowledged ones', async () => {
  const h = harness();
  const job = await daily(h);
  const promoted = startRun(h, job.id);
  h.ctx.runs.markPromoted(promoted.id);
  h.clock.now = START.plus({ minutes: 1 });
  const needsYou = startRun(h, job.id);
  h.set('runs', needsYou.id, { state: 'needs_you' });
  h.clock.now = START.plus({ minutes: 2 });
  const seen = startRun(h, job.id);
  h.set('runs', seen.id, {
    state: 'needs_you',
    acknowledged_at: START.toISO(),
    promoted_at: START.toISO(),
  });
  h.clock.now = START.plus({ minutes: 3 });
  const quiet = startRun(h, job.id);
  h.ctx.runs.end(quiet.id, 'skipped', 'pile-up');

  for (const q of ['waiting=1', 'waiting=true', 'waiting=1&state=skipped&limit=1']) {
    const r = ok(await call(h, 'GET', `/v1/runs?${q}`), RunsResponseSchema);
    assert.deepEqual(
      r.runs.map((run) => run.id),
      [needsYou.id, promoted.id],
      q,
    );
    assert.ok(r.runs.every((run) => run.waiting));
    assert.equal(r.next_before ?? null, null);
  }
  for (const q of ['waiting=0', 'waiting=false', '']) {
    const r = ok(await call(h, 'GET', `/v1/runs?${q}`), RunsResponseSchema);
    assert.equal(r.runs.length, 4, q);
  }
  fails(await call(h, 'GET', '/v1/runs?waiting=maybe'), 400, 'bad_request');
});

test('runs?job=&limit=2 pages with next_before', async () => {
  const h = harness();
  const job = await daily(h);
  const other = await make(h, { text: 'other' });
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    h.clock.now = START.plus({ minutes: i });
    ids.push(startRun(h, job.id).id);
  }
  h.clock.now = START.plus({ minutes: 10 });
  startRun(h, other.id);

  const first = ok(await call(h, 'GET', `/v1/runs?job=${job.label}&limit=2`), RunsResponseSchema);
  assert.deepEqual(
    first.runs.map((r) => r.id),
    [ids[2], ids[1]],
  );
  assert.equal(first.next_before, ids[1]);

  const second = ok(
    await call(h, 'GET', `/v1/runs?job=${job.id}&limit=2&before=${first.next_before}`),
    RunsResponseSchema,
  );
  assert.deepEqual(
    second.runs.map((r) => r.id),
    [ids[0]],
  );
  assert.equal(second.next_before, null);

  const all = ok(await call(h, 'GET', '/v1/runs'), RunsResponseSchema);
  assert.equal(all.runs.length, 4);
  assert.equal(all.next_before, null);

  fails(await call(h, 'GET', '/v1/runs?job=nope'), 404, 'not_found');
  for (const limit of ['0', '201', 'ten', '1.5']) {
    fails(await call(h, 'GET', `/v1/runs?limit=${limit}`), 400, 'bad_request');
  }
  ok(await call(h, 'GET', '/v1/runs?limit=200'), RunsResponseSchema);
});

test('dismiss removes a run from waiting', async () => {
  const h = harness();
  const job = await daily(h);
  const run = startRun(h, job.id);
  h.set('runs', run.id, { state: 'needs_you' });
  assert.equal(ok(await call(h, 'GET', '/v1/runs?waiting=1'), RunsResponseSchema).runs.length, 1);
  h.clock.now = START.plus({ minutes: 5 });
  const dismissed = ok(await call(h, 'POST', `/v1/runs/${run.id}/dismiss`), RunResponseSchema);
  assert.equal(dismissed.run.waiting, false);
  assert.equal(dismissed.run.acknowledged_at, '2026-11-14T14:05:00Z');
  assert.equal(ok(await call(h, 'GET', '/v1/runs?waiting=1'), RunsResponseSchema).runs.length, 0);
  fails(await call(h, 'POST', '/v1/runs/zzzzzzzz/dismiss'), 404, 'not_found');
  fails(await call(h, 'GET', `/v1/runs/${run.id}/dismiss`), 405);
});

test('run detail includes resume_command for a run with a session id', async () => {
  const seen: string[] = [];
  const h = harness({
    app: {
      resumeCommand: (job, run) => {
        seen.push(job.id);
        return run.session_id === null ? null : `claude --resume ${run.session_id}`;
      },
    },
  });
  const job = await daily(h);
  const run = startRun(h, job.id);
  const bare = ok(await call(h, 'GET', `/v1/runs/${run.id}`), RunResponseSchema);
  assert.equal(bare.resume_command, null);

  h.ctx.runs.setSession(run.id, 'sess-123');
  const detail = ok(await call(h, 'GET', `/v1/runs/${run.id}`), RunResponseSchema);
  assert.equal(detail.resume_command, 'claude --resume sess-123');
  assert.equal(detail.run.session_id, 'sess-123');
  assert.deepEqual(seen, [job.id, job.id]);

  // A removed job's runs still show; there is just nothing to resume into.
  await call(h, 'DELETE', `/v1/jobs/${job.id}`);
  const orphan = ok(await call(h, 'GET', `/v1/runs/${run.id}`), RunResponseSchema);
  assert.equal(orphan.resume_command, null);
});

// --- conversation --------------------------------------------------------------

const NO_SESSION =
  'This run has no Claude session: it was skipped, or ended before its agent started one.';
const CONVERSATION = {
  prompt: 'the launch prompt',
  items: [{ kind: 'message' as const, role: 'agent' as const, text: 'done', at: null }],
  complete: true,
};

/** Make every agent's adapter read conversations with `read` (or not at all). */
function stubReader(h: Harness, read: ((id: string, o: { cwd: string | null }) => unknown) | null) {
  const real = h.ctx.agents;
  h.ctx.agents = (name) => {
    const { readConversation: _drop, ...rest } = real(name) as unknown as Record<string, unknown>;
    return (read === null ? rest : { ...rest, readConversation: read }) as unknown as ReturnType<
      typeof real
    >;
  };
}

async function sessionRun(h: Harness) {
  const job = await daily(h);
  const run = startRun(h, job.id);
  h.ctx.runs.setSession(run.id, 'sess-1');
  return run;
}

test('conversation: brief is the brief file when it exists, else the launch prompt', async () => {
  const h = harness();
  stubReader(h, () => ({ conversation: CONVERSATION, reason: null }));
  const run = await sessionRun(h);
  const url = `/v1/runs/${run.id}/conversation`;

  // No brief file recorded: the launch prompt.
  let r = ok(await call(h, 'GET', url), ConversationResponseSchema);
  assert.equal(r.reason, null);
  assert.equal(r.conversation?.brief, 'the launch prompt');
  assert.equal(r.conversation?.complete, true);
  assert.equal(r.conversation?.items.length, 1);

  // A brief file that is gone: still the prompt.
  h.set('runs', run.id, { brief_path: join(h.cwd, 'missing.md') });
  r = ok(await call(h, 'GET', url), ConversationResponseSchema);
  assert.equal(r.conversation?.brief, 'the launch prompt');

  // A brief file that exists wins.
  const brief = join(h.cwd, 'brief.md');
  writeFileSync(brief, 'the full brief');
  h.set('runs', run.id, { brief_path: brief });
  r = ok(await call(h, 'GET', url), ConversationResponseSchema);
  assert.equal(r.conversation?.brief, 'the full brief');
});

test('conversation: no session id → null, with the imported-run reason', async () => {
  const h = harness();
  stubReader(h, () => ({ conversation: CONVERSATION, reason: null }));
  const run = startRun(h, (await daily(h)).id);
  const r = ok(await call(h, 'GET', `/v1/runs/${run.id}/conversation`), ConversationResponseSchema);
  assert.deepEqual(r, { conversation: null, reason: NO_SESSION });
});

test('conversation: an adapter without readConversation → null, "Codex conversations aren\'t shown yet."', async () => {
  const h = harness();
  stubReader(h, null);
  const run = await sessionRun(h);
  const r = ok(await call(h, 'GET', `/v1/runs/${run.id}/conversation`), ConversationResponseSchema);
  assert.deepEqual(r, { conversation: null, reason: "Codex conversations aren't shown yet." });
});

test("conversation: the adapter's reason passes through, logged; a throw gives the couldn't-be-read reason, logged, never 500", async () => {
  const all: string[] = [];
  const conv = () => all.filter((m) => m.startsWith('conversation:'));
  const h = harness({ ctx: { log: (m) => all.push(m) } });
  let mode: 'gone' | 'throw' = 'gone';
  stubReader(h, () => {
    if (mode === 'throw') throw new Error('boom');
    return { conversation: null, reason: "Claude's session file is gone." };
  });
  const run = await sessionRun(h);
  const url = `/v1/runs/${run.id}/conversation`;

  assert.deepEqual(ok(await call(h, 'GET', url), ConversationResponseSchema), {
    conversation: null,
    reason: "Claude's session file is gone.",
  });
  assert.deepEqual(conv(), [`conversation: run ${run.id}: Claude's session file is gone.`]);

  mode = 'throw';
  assert.deepEqual(ok(await call(h, 'GET', url), ConversationResponseSchema), {
    conversation: null,
    reason: "This run's conversation couldn't be read.",
  });
  assert.equal(conv().length, 2);
  assert.match(conv()[1] ?? '', /boom/);
});

test('conversation: a tombstoned job still serves it (cwd null)', async () => {
  const h = harness();
  const cwds: (string | null)[] = [];
  stubReader(h, (_id, o) => {
    cwds.push(o.cwd);
    return { conversation: CONVERSATION, reason: null };
  });
  const run = await sessionRun(h);
  const url = `/v1/runs/${run.id}/conversation`;
  ok(await call(h, 'GET', url), ConversationResponseSchema);
  await call(h, 'DELETE', `/v1/jobs/${run.job_id}`);
  const r = ok(await call(h, 'GET', url), ConversationResponseSchema);
  assert.equal(r.conversation?.brief, 'the launch prompt');
  assert.deepEqual(cwds, [h.cwd, null]);
});

test('GET /v1/runs/:id sets conversation_available', async () => {
  const h = harness();
  const job = await daily(h);
  const run = startRun(h, job.id);
  const flag = async () =>
    ok(await call(h, 'GET', `/v1/runs/${run.id}`), RunResponseSchema).conversation_available;

  stubReader(h, () => ({ conversation: CONVERSATION, reason: null }));
  assert.equal(await flag(), false); // no session
  h.ctx.runs.setSession(run.id, 'sess-1');
  assert.equal(await flag(), true);
  stubReader(h, null);
  assert.equal(await flag(), false); // adapter cannot read
});

test('the conversation route needs auth like every /v1 route', async () => {
  const h = harness();
  const run = await sessionRun(h);
  const res = await h.app.request(`/v1/runs/${run.id}/conversation`);
  assert.equal(res.status, 401);
  const bad = await h.app.request(`/v1/runs/${run.id}/conversation`, {
    headers: { Authorization: 'Bearer nope' },
  });
  assert.equal(bad.status, 401);
});

test('summary=1 returns counts and the last 30', async () => {
  const h = harness();
  const job = await daily(h);
  for (let i = 0; i < 32; i++) {
    h.clock.now = START.plus({ minutes: i });
    const run = startRun(h, job.id);
    h.ctx.runs.end(run.id, i % 2 === 0 ? 'skipped' : 'degraded', 'test');
  }
  h.clock.now = START.plus({ hours: 1 });
  startRun(h, job.id);

  const r = ok(
    await call(h, 'GET', `/v1/jobs/${job.label}/runs?summary=1`),
    RunSummaryResponseSchema,
  );
  assert.deepEqual(r.summary.counts, { skipped: 16, degraded: 16, running: 1 });
  assert.equal(r.summary.last.length, 30);
  assert.deepEqual(r.summary.last.slice(0, 3), ['running', 'degraded', 'skipped']);

  // Without summary the response is the list, as before.
  const list = ok(await call(h, 'GET', `/v1/jobs/${job.id}/runs`), RunsResponseSchema);
  assert.ok(list.runs.length > 30);
  const zero = ok(await call(h, 'GET', `/v1/jobs/${job.id}/runs?summary=0`), RunsResponseSchema);
  assert.equal(zero.runs.length, list.runs.length);
});

// --- calendar -------------------------------------------------------------------

test('calendar returns occurrences and runs in range', async () => {
  const h = harness();
  const host = localTzName();
  // Noon in the host zone, so the host-tz date range lines up with whole days.
  const job = await make(h, {
    in: undefined,
    at: '2026-11-15 12:00',
    tz: host,
    every: '1d',
  });
  const once = await make(h, { text: 'once', in: undefined, at: '2026-11-17 15:00', tz: host });
  const done = await make(h, { text: 'finished', in: undefined, at: '2026-11-17 16:00', tz: host });
  await call(h, 'POST', `/v1/jobs/${done.id}/done`);

  const noon = (date: string) => DateTime.fromISO(`${date}T12:00:00`, { zone: host });
  h.clock.now = noon('2026-11-16');
  const inside = startRun(h, job.id);
  h.clock.now = noon('2026-11-20');
  startRun(h, job.id);
  h.clock.now = START;

  const r = ok(
    await call(h, 'GET', '/v1/calendar?from=2026-11-16&to=2026-11-18'),
    CalendarResponseSchema,
  );
  assert.equal(r.from, '2026-11-16');
  assert.equal(r.to, '2026-11-18');
  assert.deepEqual(
    r.occurrences.map((o) => [o.job_id, DateTime.fromISO(o.at).toMillis(), o.kind]),
    [
      [job.id, noon('2026-11-16').toMillis(), 'repeat'],
      [job.id, noon('2026-11-17').toMillis(), 'repeat'],
      [once.id, DateTime.fromISO('2026-11-17T15:00', { zone: host }).toMillis(), 'once'],
      [job.id, noon('2026-11-18').toMillis(), 'repeat'],
    ],
  );
  assert.deepEqual(
    r.runs.map((run) => run.id),
    [inside.id],
  );
  assert.equal(r.runs[0]?.job_id, job.id);
  assert.equal(r.runs[0]?.state, 'running');
});

test('calendar over 62 days is 400', async () => {
  const h = harness();
  const e = fails(
    await call(h, 'GET', '/v1/calendar?from=2026-11-01&to=2027-01-02'),
    400,
    'bad_request',
  );
  assert.match(e.message, /range is at most 62 days/);
  ok(await call(h, 'GET', '/v1/calendar?from=2026-11-01&to=2027-01-01'), CalendarResponseSchema);
  ok(await call(h, 'GET', '/v1/calendar?from=2026-11-01&to=2026-11-01'), CalendarResponseSchema);
  for (const q of [
    'from=2026-11-10&to=2026-11-09',
    'from=2026-11-01',
    'to=2026-11-01',
    'from=2026-13-01&to=2026-12-01',
    'from=2026-11-01&to=next-week',
    'from=2026-11-01T00:00&to=2026-11-02',
  ]) {
    fails(await call(h, 'GET', `/v1/calendar?${q}`), 400, 'bad_request');
  }
});

test('calendar returns every run of an hourly series over the full 62 days', async () => {
  const h = harness();
  const job = await make(h, { in: undefined, at: '2026-11-15 00:00', tz: 'UTC', every: '1h' });
  const r = ok(
    await call(h, 'GET', '/v1/calendar?from=2026-11-15&to=2027-01-15'),
    CalendarResponseSchema,
  );
  // Every whole UTC hour from the host-tz start of 2026-11-15 to the end of 2027-01-15.
  const host = localTzName();
  const from = DateTime.fromISO('2026-11-15T12:00:00', { zone: host }).startOf('day');
  const to = DateTime.fromISO('2027-01-15T12:00:00', { zone: host })
    .plus({ days: 1 })
    .startOf('day');
  const expected: number[] = [];
  for (let t = DateTime.fromISO('2026-11-15T00:00:00Z'); t < to; t = t.plus({ hours: 1 })) {
    if (t >= from) expected.push(t.toMillis());
  }
  assert.ok(expected.length > 1400, String(expected.length));
  assert.ok(r.occurrences.every((o) => o.job_id === job.id && o.kind === 'repeat'));
  assert.deepEqual(
    r.occurrences.map((o) => DateTime.fromISO(o.at).toMillis()),
    expected,
  );
});

test('calendar occurrences equal derived.next_fire_instant for the first entry', async () => {
  const h = harness();
  const job = await daily(h, { at: '2026-11-16 19:30' });
  await make(h, { text: 'later', in: '20d' });
  const r = ok(
    await call(h, 'GET', `/v1/calendar?from=${hostDate(START)}&to=${hostDate(START, 6)}`),
    CalendarResponseSchema,
  );
  const first = r.occurrences[0];
  assert.equal(first?.job_id, job.id);
  assert.equal(first?.at, job.derived.next_fire_instant);
  assert.equal(first?.at, '2026-11-16T19:30:00-05:00');
});

// --- options --------------------------------------------------------------------

test('options never offers an empty mode list for an unknown configured mode', async () => {
  const h = harness({
    config: (c) => ({
      ...c,
      agents: { ...c.agents, claude: { ...c.agents.claude, permission_mode: 'mystery' as 'auto' } },
    }),
  });
  const r = await call(h, 'GET', '/v1/options');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const { permission_modes } = r.body as { permission_modes: Record<string, string[]> };
  // Only the configured mode itself is known to be allowed.
  assert.deepEqual(permission_modes['claude'], ['mystery']);
  assert.deepEqual(permission_modes['codex'], ['read-only', 'ask', 'approve-for-me']);
});

test('options still parses for the default config', async () => {
  const h = harness();
  const body = ok(await call(h, 'GET', '/v1/options'), OptionsSchema);
  assert.equal(body.permission_modes.claude.at(-1), 'auto');
});

// --- doctor ---------------------------------------------------------------------

test('doctor returns checks and daemon state', async () => {
  const h = harness({
    app: {
      doctor: async (ctx) => [
        { name: 'jobs', level: 'ok', detail: `${ctx.jobs.list().length} pending` },
        { name: 'hc server status', level: 'warn', detail: 'not running' },
      ],
    },
  });
  await make(h);
  setDaemonState(
    h.db,
    {
      daemon_started_at: '2026-11-14T13:00:00Z',
      tick_started_at: '2026-11-14T13:59:00Z',
      http_error: 'cannot bind 127.0.0.1:7477 (listen EADDRINUSE)',
    },
    START,
  );
  const r = ok(await call(h, 'GET', '/v1/doctor'), DoctorResponseSchema);
  assert.deepEqual(r.checks, [
    { name: 'jobs', level: 'ok', detail: '1 pending' },
    { name: 'hc server status', level: 'warn', detail: 'not running' },
  ]);
  assert.deepEqual(r.daemon, {
    started_at: '2026-11-14T13:00:00Z',
    tick_started_at: '2026-11-14T13:59:00Z',
    tick_finished_at: null,
    tick_error: null,
    watchdog_fired_at: null,
    watchdog_reason: null,
    http_error: 'cannot bind 127.0.0.1:7477 (listen EADDRINUSE)',
  });
});

test('doctor leaves the db open', async () => {
  const withHook = harness({
    app: { doctor: async () => [{ name: 'database', level: 'ok', detail: 'fine' }] },
  });
  for (const h of [withHook, harness()]) {
    await make(h);
    ok(await call(h, 'GET', '/v1/doctor'), DoctorResponseSchema);
    const jobs = ok(await call(h, 'GET', '/v1/jobs'), JobsResponseSchema);
    assert.equal(jobs.jobs.length, 1);
    ok(
      await call(h, 'POST', '/v1/jobs', { text: 'after', in: '1d', cwd: h.cwd }),
      JobResponseSchema,
      201,
    );
  }
});
