import { testHome, testRoot } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DateTime } from 'luxon';
import { loadConfig, openDb, type Run } from '@cronbot/core';
import { makeCtx } from '@cronbot/dispatch';
import {
  CompatReminderResponseSchema,
  CompatRemindersResponseSchema,
  RemovedResponseSchema,
  AcceptedResponseSchema,
} from '@cronbot/protocol';
import { useStubs } from '@cronbot/testkit';
import { createApp } from '../src/app.js';
import { synthesiseFires } from '../src/routes/compat.js';

const TOKEN = 't'.repeat(64);
const START = DateTime.fromISO('2026-11-14T09:00:00', { zone: 'America/New_York' });
const GOLDEN = fileURLToPath(new URL('./golden/compat-reminder.json', import.meta.url));
const LEGACY_KEYS = [
  'id',
  'text',
  'context',
  'due',
  'tz',
  'cwd',
  'workspace',
  'label',
  'every',
  'until',
  'status',
  'created_at',
  'origin',
  'deferrals',
  'claim',
  'fires',
  'derived',
].sort();

let count = 0;
function harness(compat: boolean) {
  count += 1;
  useStubs();
  const dir = mkdtempSync(join(testRoot, `compat-${count}-`));
  const toml = join(dir, 'config.toml');
  writeFileSync(toml, `[compat]\nclaude_reminders_api = ${compat}\n`);
  const spawned: string[] = [];
  const ctx = makeCtx({
    config: loadConfig(toml),
    db: openDb(join(dir, 'cronbot.db')),
    clock: () => START,
    platform: {
      serviceFiles: () => [],
      installCommands: () => [],
      uninstallCommands: () => [],
      restartHint: () => '',
      legacyServicePaths: () => [],
      legacyUninstallCommands: () => [],
      serviceLoaded: async () => true,
      notify: async () => {},
    },
    cronbotBin: '"/opt/test/node" "/opt/test/main.js"',
    log: () => {},
  });
  const cwd = mkdtempSync(join(testHome, 'cwd-'));
  writeFileSync(
    join(testHome, '.claude.json'),
    JSON.stringify({ projects: { [cwd]: { hasTrustDialogAccepted: true } } }),
  );
  const app = createApp(ctx, TOKEN, { spawnDetached: (c) => spawned.push(c) });
  return { ctx, cwd, spawned, app };
}
type H = ReturnType<typeof harness>;

async function call(h: H, method: string, path: string, body?: unknown) {
  const res = await h.app.request(path, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, body: (text ? JSON.parse(text) : undefined) as any };
}

test('compat routes 404 when compat is off', async () => {
  const h = harness(false);
  for (const [m, p] of [
    ['GET', '/v1/reminders'],
    ['POST', '/v1/reminders'],
    ['GET', '/v1/reminders/abc'],
    ['POST', '/v1/reminders/abc/done'],
  ] as const) {
    const r = await call(h, m, p, m === 'POST' ? {} : undefined);
    assert.equal(r.status, 404, `${m} ${p}`);
    assert.equal(r.body.error.code, 'not_found');
  }
});

async function make(h: H, extra: Record<string, unknown> = {}) {
  const r = await call(h, 'POST', '/v1/reminders', {
    text: 'check the mirror',
    in: '3d',
    cwd: h.cwd,
    ...extra,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return CompatReminderResponseSchema.parse(r.body).reminder;
}

test('reminders behave like their /v1/jobs equivalents', async () => {
  const h = harness(true);
  const a = await make(h, { text: 'one' });
  const b = await make(h, { text: 'two' });

  const list = CompatRemindersResponseSchema.parse((await call(h, 'GET', '/v1/reminders')).body);
  assert.deepEqual(list.reminders.map((r) => r.id).sort(), [a.id, b.id].sort());
  const jobs = (await call(h, 'GET', '/v1/jobs')).body;
  assert.equal('jobs' in jobs, true);
  assert.equal('reminders' in jobs, false);
  assert.equal(jobs.jobs.length, 2);

  const shown = await call(h, 'GET', `/v1/reminders/${a.label}`);
  assert.equal(CompatReminderResponseSchema.parse(shown.body).reminder.id, a.id);

  const patched = await call(h, 'PATCH', `/v1/reminders/${a.id}`, { text: 'changed text' });
  assert.equal(patched.body.reminder.text, 'changed text');
  assert.equal((await call(h, 'PATCH', `/v1/reminders/${a.id}`, { nope: 1 })).status, 400);
  assert.equal((await call(h, 'GET', '/v1/reminders/zzz-none')).status, 404);

  const snoozed = await call(h, 'POST', `/v1/reminders/${a.id}/snooze`, { duration: '1w' });
  assert.equal(snoozed.status, 200);
  assert.ok(snoozed.body.reminder.due > a.due);

  const done = await call(h, 'POST', `/v1/reminders/${a.id}/done`);
  assert.equal(done.body.reminder.status, 'done');
  assert.equal(
    CompatRemindersResponseSchema.parse((await call(h, 'GET', '/v1/reminders')).body).reminders
      .length,
    1,
  );
  assert.equal(
    CompatRemindersResponseSchema.parse((await call(h, 'GET', '/v1/reminders?all=1')).body)
      .reminders.length,
    2,
  );

  const fired = await call(h, 'POST', `/v1/reminders/${b.id}/fire`, {});
  assert.equal(fired.status, 202);
  assert.equal(AcceptedResponseSchema.parse(fired.body).id, b.id);
  assert.match(h.spawned[0] ?? '', /fire/);

  // A done reminder is refused, and the refusal says how to run it anyway.
  h.ctx.db.raw.prepare("UPDATE jobs SET status = 'done' WHERE id = ?").run(b.id);
  const refused = await call(h, 'POST', `/v1/reminders/${b.id}/fire`, {});
  assert.equal(refused.status, 409);
  assert.match(
    String(refused.body.error.message),
    /To run it anyway without changing its status, send consume: false\.$/,
  );

  const removed = await call(h, 'DELETE', `/v1/reminders/${b.id}`);
  assert.equal(RemovedResponseSchema.parse(removed.body).removed, b.id);
  assert.equal((await call(h, 'GET', `/v1/reminders/${b.id}`)).status, 404);

  const bad = await call(h, 'POST', '/v1/reminders', { in: '3d', cwd: h.cwd });
  assert.equal(bad.status, 400);
  assert.equal((await call(h, 'PUT', '/v1/reminders')).status, 405);
});

test('a reminder has exactly the legacy field set and matches the golden file', async () => {
  const h = harness(true);
  const r = await make(h, { context: 'some notes', every: '1w' });
  const shown = (await call(h, 'GET', `/v1/reminders/${r.id}`)).body.reminder;
  assert.deepEqual(Object.keys(shown).sort(), LEGACY_KEYS);
  assert.deepEqual(shown.fires, []);
  assert.deepEqual(Object.keys(shown.derived).sort(), [
    'cwd_exists',
    'cwd_trusted',
    'due_epoch_ms',
    'due_instant',
    'next_fire_epoch_ms',
    'next_fire_instant',
    'overdue',
    'relative',
  ]);
  const normal = JSON.parse(
    JSON.stringify(shown).replaceAll(h.cwd, '/home/test/project').replaceAll(r.id, 'ID'),
  ) as Record<string, unknown>;
  if (!existsSync(GOLDEN)) writeFileSync(GOLDEN, `${JSON.stringify(normal, null, 2)}\n`);
  assert.deepEqual(normal, JSON.parse(readFileSync(GOLDEN, 'utf8')));
});

function fakeRun(over: Partial<Run>): Run {
  return {
    id: 'r',
    job_id: 'j',
    agent: 'claude',
    occurrence: '2026-11-14T09:00:00',
    started_at: '2026-11-14T14:00:00Z',
    ended_at: null,
    state: 'running',
    promoted_at: null,
    reason: null,
    summary: null,
    snooze_until: null,
    session_id: null,
    terminal: null,
    agent_name: null,
    tab_label: null,
    brief_path: null,
    promote_deferrals: 0,
    promoting_at: null,
    gave_up_at: null,
    acknowledged_at: null,
    tab_closed_at: null,
    close_after: null,
    promote_after: null,
    legacy: false,
    hook_reported: false,
    consume: true,
    ...over,
  };
}

test('fires are synthesised from runs', () => {
  const at = (n: number) => `2026-11-14T14:0${n}:00Z`;
  const fires = synthesiseFires([
    fakeRun({
      id: '1',
      started_at: at(1),
      state: 'needs_you',
      promoted_at: at(2),
      summary: 'look',
    }),
    fakeRun({ id: '2', started_at: at(2), state: 'skipped', reason: 'pile-up' }),
    fakeRun({ id: '3', started_at: at(3), state: 'degraded', reason: 'no window' }),
    fakeRun({ id: '4', started_at: at(4), state: 'nothing' }),
    fakeRun({ id: '5', started_at: at(5), state: 'snoozed' }),
    fakeRun({ id: '6', started_at: at(6), state: 'running' }),
    fakeRun({ id: '7', started_at: at(0), state: 'failed', legacy: true, reason: 'tab failed' }),
    fakeRun({ id: '8', started_at: at(7), state: 'running', promoted_at: at(7) }),
  ]);
  assert.deepEqual(fires, [
    { at: at(0), outcome: 'failed', detail: 'tab failed' },
    { at: at(1), outcome: 'tab', detail: 'look' },
    { at: at(2), outcome: 'skipped', detail: 'pile-up' },
    { at: at(3), outcome: 'degraded', detail: 'no window' },
    { at: at(7), outcome: 'tab', detail: '' },
  ]);
});

test('a job with runs lists them as fires', async () => {
  const h = harness(true);
  const r = await make(h);
  const job = h.ctx.jobs.get(r.id);
  const run = h.ctx.runs.start(job, job.due, 'claude');
  h.ctx.runs.end(run.id, 'degraded', 'no herdr window');
  const shown = (await call(h, 'GET', `/v1/reminders/${r.id}`)).body.reminder;
  assert.deepEqual(
    shown.fires.map((f: { outcome: string }) => f.outcome),
    ['degraded'],
  );
  assert.equal(shown.fires[0].detail, 'no herdr window');
});
