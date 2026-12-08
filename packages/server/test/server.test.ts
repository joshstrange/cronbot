import { testHome, testRoot } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DateTime } from 'luxon';
import {
  type Db,
  loadConfig,
  localTzName,
  openDb,
  paths,
  resolve,
  UNREPORTED_REASON,
} from '@cronbot/core';
import { type Ctx, makeCtx, queueReport } from '@cronbot/dispatch';
import {
  AcceptedResponseSchema,
  ErrorResponseSchema,
  HealthSchema,
  type Job,
  JobResponseSchema,
  JobsResponseSchema,
  OptionsSchema,
  RemovedResponseSchema,
  RunResponseSchema,
  RunsResponseSchema,
} from '@cronbot/protocol';
import { type Stubs, useStubs } from '@cronbot/testkit';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { homeRelative } from '../src/serialize.js';
import { ensureToken } from '../src/auth.js';
import { bindLater, listenAll, parseHosts, serve } from '../src/listen.js';

const ZONE = 'America/New_York';
const BIN = '"/opt/test/node" "/opt/test/main.js"';
const START = DateTime.fromISO('2026-11-14T09:00:00', { zone: ZONE });
const TOKEN = 't'.repeat(64);
const SRC = fileURLToPath(new URL('../src/', import.meta.url));

delete process.env['CODEX_HOME'];

interface Harness {
  app: Hono;
  ctx: Ctx;
  db: Db;
  dir: string;
  /** A directory Claude Code trusts. */
  cwd: string;
  logs: string[];
  spawned: string[];
  clock: { now: DateTime };
  stubs: Stubs;
  set(id: string, fields: Record<string, string | number | null>): void;
}

let count = 0;

function trustClaude(dirs: string[], extra: Record<string, unknown> = {}): void {
  const projects: Record<string, unknown> = {};
  for (const d of dirs) projects[d] = { hasTrustDialogAccepted: true, ...extra };
  writeFileSync(join(testHome, '.claude.json'), JSON.stringify({ projects }));
}

function harness(
  opts: { cronbotBin?: string; spawn?: boolean; webDir?: string | null; version?: string } = {},
): Harness {
  count += 1;
  const stubs = useStubs();
  const dir = mkdtempSync(join(testRoot, `server-${count}-`));
  const db = openDb(join(dir, 'cronbot.db'));
  const clock = { now: START };
  const logs: string[] = [];
  const spawned: string[] = [];
  const ctx = makeCtx({
    config: loadConfig(join(dir, 'missing.toml')),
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
    cronbotBin: opts.cronbotBin ?? BIN,
    log: (m) => logs.push(m),
  });
  const cwd = mkdtempSync(join(testHome, 'cwd-'));
  trustClaude([cwd], { lastStartTime: 1_756_000_000_000 });
  rmSync(join(testHome, '.codex'), { recursive: true, force: true });
  const app = createApp(ctx, TOKEN, {
    webDir: opts.webDir ?? null,
    ...(opts.version === undefined ? {} : { version: opts.version }),
    ...(opts.spawn === false ? {} : { spawnDetached: (command: string) => spawned.push(command) }),
  });
  return {
    app,
    ctx,
    db,
    dir,
    cwd,
    logs,
    spawned,
    clock,
    stubs,
    set(id, fields) {
      const keys = Object.keys(fields);
      db.raw
        .prepare(`UPDATE jobs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
        .run(...keys.map((k) => fields[k] ?? null), id);
    },
  };
}

interface Reply {
  status: number;
  body: unknown;
  headers: Headers;
}

async function call(
  h: Harness,
  method: string,
  path: string,
  opts: {
    body?: unknown;
    raw?: string;
    token?: string | null;
    headers?: Record<string, string>;
  } = {},
): Promise<Reply> {
  const headers: Record<string, string> = { ...opts.headers };
  const token = opts.token === undefined ? TOKEN : opts.token;
  if (token) headers['Authorization'] = `Bearer ${token}`;
  let body: string | undefined;
  if (opts.raw !== undefined) body = opts.raw;
  else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers['Content-Type'] = 'application/json';
  }
  const res = await h.app.request(path, { method, headers, body });
  const text = await res.text();
  return {
    status: res.status,
    body: text ? (JSON.parse(text) as unknown) : undefined,
    headers: res.headers,
  };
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
    body: { text: 'do the thing', in: '3d', cwd: h.cwd, ...extra },
  });
  return ok(r, JobResponseSchema, 201).job;
}

async function waitFor(pred: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
}

function startRun(h: Harness, jobId: string, terminal: string | null = 't1') {
  const job = h.ctx.jobs.get(jobId);
  const run = h.ctx.runs.start(job, job.due, job.agent ?? 'claude');
  h.ctx.runs.setLaunch(run.id, {
    terminal,
    agent_name: 'cb-test',
    tab_label: '⏰ do-the-thing',
    brief_path: null,
    session_id: null,
  });
  return run;
}

// --- auth ---------------------------------------------------------------------

test('health needs no token', async () => {
  const h = harness();
  const r = await call(h, 'GET', '/v1/health', { token: null });
  assert.equal(ok(r, HealthSchema).ok, true);
});

test('health reports the version the app was given', async () => {
  const h = harness({ version: '1.2.3' });
  const r = await call(h, 'GET', '/v1/health', { token: null });
  assert.equal(ok(r, HealthSchema).version, '1.2.3');
});

test('everything else needs the token', async () => {
  const h = harness();
  fails(await call(h, 'GET', '/v1/jobs', { token: null }), 401, 'unauthorized');
  fails(await call(h, 'GET', '/v1/options', { token: null }), 401, 'unauthorized');
  fails(await call(h, 'GET', '/v1/runs', { token: null }), 401, 'unauthorized');
});

test('a wrong token is 401', async () => {
  const h = harness();
  fails(await call(h, 'GET', '/v1/jobs', { token: 'x'.repeat(64) }), 401, 'unauthorized');
  fails(await call(h, 'GET', '/v1/jobs', { token: 'short' }), 401, 'unauthorized');
});

test('a bearer request with a foreign Origin is 403', async () => {
  const h = harness();
  const r = await call(h, 'GET', '/v1/jobs', { headers: { Origin: 'https://evil.test' } });
  fails(r, 403, 'forbidden');
});

test('a bearer request with its own Origin is accepted', async () => {
  const h = harness();
  const r = await call(h, 'GET', 'http://127.0.0.1:7477/v1/jobs', {
    headers: { Origin: 'http://127.0.0.1:7477' },
  });
  ok(r, JobsResponseSchema);
});

test('an empty server token refuses every request', async () => {
  const h = harness();
  const app = createApp(h.ctx, '');
  const res = await app.request('/v1/jobs', { headers: { Authorization: 'Bearer ' } });
  assert.equal(res.status, 401);
});

// --- crud ---------------------------------------------------------------------

test('create, list, show, delete (delete tombstones; GET is then 404)', async () => {
  const h = harness();
  const job = await make(h, { text: 'check the mirror' });
  assert.equal(job.text, 'check the mirror');
  assert.equal(job.status, 'pending');
  assert.deepEqual(job.origin, { tool: 'http' });

  const list = ok(await call(h, 'GET', '/v1/jobs'), JobsResponseSchema);
  assert.deepEqual(
    list.jobs.map((j) => j.id),
    [job.id],
  );
  assert.ok(DateTime.fromISO(list.now).isValid);

  const shown = ok(await call(h, 'GET', `/v1/jobs/${job.label}`), JobResponseSchema);
  assert.equal(shown.job.id, job.id);

  const removed = ok(await call(h, 'DELETE', `/v1/jobs/${job.id}`), RemovedResponseSchema);
  assert.equal(removed.removed, job.id);
  assert.equal(removed.label, job.label);

  assert.deepEqual(ok(await call(h, 'GET', '/v1/jobs'), JobsResponseSchema).jobs, []);
  fails(await call(h, 'GET', `/v1/jobs/${job.id}`), 404, 'not_found');
  const row = h.db.raw.prepare('SELECT deleted_at FROM jobs WHERE id = ?').get(job.id) as {
    deleted_at: string | null;
  };
  assert.ok(row.deleted_at, 'the row is kept as a tombstone');
});

test('create records the origin the caller sends', async () => {
  const h = harness();
  const origin = { tool: 'cli', cwd: '/home/test', session_id: 's1', git_branch: 'main' };
  const job = await make(h, { origin });
  assert.deepEqual(job.origin, origin);
});

test('create refuses a null origin', async () => {
  const h = harness();
  const body = { text: 'x', in: '1h', cwd: h.cwd, origin: null };
  const err = fails(await call(h, 'POST', '/v1/jobs', { body }), 400, 'bad_request');
  assert.match(err.message, /origin/);
});

test('list ?all=1 includes done jobs', async () => {
  const h = harness();
  const a = await make(h, { text: 'one' });
  await make(h, { text: 'two' });
  ok(await call(h, 'POST', `/v1/jobs/${a.id}/done`), JobResponseSchema);
  assert.equal(ok(await call(h, 'GET', '/v1/jobs'), JobsResponseSchema).jobs.length, 1);
  assert.equal(ok(await call(h, 'GET', '/v1/jobs?all=1'), JobsResponseSchema).jobs.length, 2);
});

test('PATCH keeps the id', async () => {
  const h = harness();
  const job = await make(h, { text: 'original text' });
  const r = ok(
    await call(h, 'PATCH', `/v1/jobs/${job.id}`, { body: { text: 'changed text' } }),
    JobResponseSchema,
  );
  assert.equal(r.job.id, job.id);
  assert.equal(r.job.text, 'changed text');
  assert.equal(r.job.created_at, job.created_at);
});

test('PATCH null clears a field', async () => {
  const h = harness();
  const job = await make(h, { text: 'recurring', every: '1w', until: '2026-12-01' });
  assert.equal(job.every, '1w');
  const r = ok(
    await call(h, 'PATCH', `/v1/jobs/${job.id}`, { body: { every: null } }),
    JobResponseSchema,
  );
  assert.equal(r.job.every, null);
  assert.equal(r.job.until, null);
});

test('PATCH of the due on a recurring job reports the re-phase as a warning', async () => {
  const h = harness();
  const job = await make(h, { every: '1d' });
  const r = ok(
    await call(h, 'PATCH', `/v1/jobs/${job.id}`, { body: { at: '2026-11-20 07:30' } }),
    JobResponseSchema,
  );
  assert.ok(
    r.warnings.some((w) => /now runs from 07:30/.test(w.message)),
    JSON.stringify(r),
  );
});

test('done and snooze', async () => {
  const h = harness();
  const job = await make(h, { text: 'finish me' });
  const done = ok(await call(h, 'POST', `/v1/jobs/${job.id}/done`), JobResponseSchema);
  assert.equal(done.job.status, 'done');
  const snoozed = ok(
    await call(h, 'POST', `/v1/jobs/${job.id}/snooze`, { body: { duration: '1w' } }),
    JobResponseSchema,
  );
  assert.equal(snoozed.job.status, 'pending');
});

test('snooze needs a duration', async () => {
  const h = harness();
  const job = await make(h);
  const e = fails(await call(h, 'POST', `/v1/jobs/${job.id}/snooze`, { body: {} }), 400);
  assert.match(e.message, /duration/);
  fails(await call(h, 'POST', `/v1/jobs/${job.id}/snooze`), 400);
});

test('permission_mode may only tighten, per agent', async () => {
  const h = harness();
  const loose = fails(
    await call(h, 'POST', '/v1/jobs', {
      body: { text: 'x', in: '1d', cwd: h.cwd, permission_mode: 'bypassPermissions' },
    }),
    400,
  );
  assert.match(loose.message, /only tighten/);
  fails(
    await call(h, 'POST', '/v1/jobs', {
      body: { text: 'x', in: '1d', cwd: h.cwd, permission_mode: 'read-only' },
    }),
    400,
  );
  const codex = await make(h, { agent: 'codex', permission_mode: 'read-only' });
  assert.equal(codex.permission_mode, 'read-only');
  fails(await call(h, 'PATCH', `/v1/jobs/${codex.id}`, { body: { agent: 'claude' } }), 400);
  const tight = await make(h, { permission_mode: 'plan' });
  assert.equal(tight.permission_mode, 'plan');
});

// --- errors -------------------------------------------------------------------

test('an unknown reference is 404', async () => {
  const h = harness();
  fails(await call(h, 'GET', '/v1/jobs/nope'), 404, 'not_found');
  fails(await call(h, 'PATCH', '/v1/jobs/nope', { body: { text: 'x' } }), 404, 'not_found');
  fails(await call(h, 'DELETE', '/v1/jobs/nope'), 404, 'not_found');
  fails(await call(h, 'POST', '/v1/jobs/nope/done'), 404, 'not_found');
});

test('an ambiguous reference is 409', async () => {
  const h = harness();
  const a = await make(h, { text: 'alpha one' });
  const b = await make(h, { text: 'alpha two' });
  h.set(a.id, { id: 'j-20261114-aaaa01' });
  h.set(b.id, { id: 'j-20261114-aaaa02' });
  fails(await call(h, 'GET', '/v1/jobs/j-20261114-aaaa0'), 409, 'ambiguous_id');
});

test('a live claim is 409 claimed', async () => {
  const h = harness();
  const job = await make(h, { text: 'claimed' });
  h.set(job.id, { claim_pid: process.pid, claim_at: START.toISO() });
  const r = await call(h, 'PATCH', `/v1/jobs/${job.id}`, { body: { text: 'nope' } });
  fails(r, 409, 'claimed');
  const shown = ok(await call(h, 'GET', `/v1/jobs/${job.id}`), JobResponseSchema);
  assert.deepEqual(shown.job.claim, { pid: process.pid, at: START.toISO() });
  const forced = await call(h, 'PATCH', `/v1/jobs/${job.id}`, {
    body: { text: 'forced', force: true },
  });
  assert.equal(ok(forced, JobResponseSchema).job.text, 'forced');
});

test('an unknown field is refused by name', async () => {
  const h = harness();
  const job = await make(h);
  const e = fails(
    await call(h, 'PATCH', `/v1/jobs/${job.id}`, { body: { txt: 'typo', text: 'fine' } }),
    400,
    'unknown_field',
  );
  assert.match(e.message, /txt/);
  fails(
    await call(h, 'POST', '/v1/jobs', { body: { text: 'x', in: '1d', cwd: h.cwd, colour: 1 } }),
    400,
    'unknown_field',
  );
});

test('derived is read-only', async () => {
  const h = harness();
  const job = await make(h);
  fails(
    await call(h, 'PATCH', `/v1/jobs/${job.id}`, { body: { derived: { due_epoch_ms: 0 } } }),
    400,
    'read_only_field',
  );
  fails(
    await call(h, 'POST', '/v1/jobs', { body: { text: 'x', in: '1d', cwd: h.cwd, derived: {} } }),
    400,
    'read_only_field',
  );
});

test('an empty PATCH is refused', async () => {
  const h = harness();
  const job = await make(h);
  fails(await call(h, 'PATCH', `/v1/jobs/${job.id}`, { body: {} }), 400, 'nothing_to_change');
  fails(
    await call(h, 'PATCH', `/v1/jobs/${job.id}`, { body: { force: true } }),
    400,
    'nothing_to_change',
  );
});

test('a wrongly typed field is 400 and names it', async () => {
  const h = harness();
  const job = await make(h);
  const e = fails(await call(h, 'PATCH', `/v1/jobs/${job.id}`, { body: { every: 7 } }), 400);
  assert.match(e.message, /every/);
});

test('create requires text, cwd and exactly one of at or in', async () => {
  const h = harness();
  let e = fails(await call(h, 'POST', '/v1/jobs', { body: { in: '1d', cwd: h.cwd } }), 400);
  assert.match(e.message, /text/);
  e = fails(await call(h, 'POST', '/v1/jobs', { body: { text: '  ', in: '1d', cwd: h.cwd } }), 400);
  assert.match(e.message, /text/);

  e = fails(await call(h, 'POST', '/v1/jobs', { body: { text: 'x', cwd: h.cwd } }), 400);
  assert.match(e.message, /exactly one/);
  assert.match(e.message, /GET \/v1\/options/);

  fails(
    await call(h, 'POST', '/v1/jobs', {
      body: { text: 'x', in: '1d', at: '2026-12-01', cwd: h.cwd },
    }),
    400,
  );

  e = fails(await call(h, 'POST', '/v1/jobs', { body: { text: 'x', in: '1d' } }), 400);
  assert.match(e.message, /GET \/v1\/options/);
  assert.equal(ok(await call(h, 'GET', '/v1/jobs'), JobsResponseSchema).jobs.length, 0);
});

test('a bad timezone is 400 and not written', async () => {
  const h = harness();
  const job = await make(h);
  const e = fails(
    await call(h, 'PATCH', `/v1/jobs/${job.id}`, { body: { tz: 'Bad/Zone' } }),
    400,
    'bad_request',
  );
  assert.match(e.message, /unknown timezone/);
  const shown = ok(await call(h, 'GET', `/v1/jobs/${job.id}`), JobResponseSchema);
  assert.equal(shown.job.tz, job.tz);
});

test('every under an hour is 400', async () => {
  const h = harness();
  const job = await make(h);
  const e = fails(await call(h, 'PATCH', `/v1/jobs/${job.id}`, { body: { every: '30m' } }), 400);
  assert.match(e.message, /at least 1h/);
});

test('a body that is not JSON (or not an object) is 400', async () => {
  const h = harness();
  fails(await call(h, 'POST', '/v1/jobs', { raw: '{not json' }), 400, 'bad_request');
  fails(await call(h, 'POST', '/v1/jobs', { raw: '[1, 2]' }), 400, 'bad_request');
});

test('a body over 256 KiB is 413', async () => {
  const h = harness();
  const raw = JSON.stringify({ text: 'x', context: 'y'.repeat(300 * 1024) });
  fails(await call(h, 'POST', '/v1/jobs', { raw }), 413, 'too_large');
});

test('an unknown route is 404', async () => {
  const h = harness();
  fails(await call(h, 'GET', '/v1/nope'), 404, 'not_found');
  fails(await call(h, 'GET', '/nope'), 404, 'not_found');
  fails(await call(h, 'POST', '/v1/jobs/x/explode'), 404, 'not_found');
});

test('a method a route does not take is 405', async () => {
  const h = harness();
  fails(await call(h, 'DELETE', '/v1/jobs'), 405, 'method_not_allowed');
  fails(await call(h, 'PUT', '/v1/jobs/x'), 405, 'method_not_allowed');
  fails(await call(h, 'GET', '/v1/jobs/x/done'), 405, 'method_not_allowed');
});

// --- derived ------------------------------------------------------------------

test('derived is present and never stored', async () => {
  const h = harness();
  const job = await make(h);
  assert.ok(job.derived.due_instant);
  assert.equal(typeof job.derived.due_epoch_ms, 'number');
  assert.equal(job.derived.relative, 'in 3d');
  assert.equal(job.derived.overdue, false);
  assert.equal(job.derived.cwd_exists, true);
  assert.equal(job.derived.cwd_trusted, true);
  assert.equal(job.derived.cwd_display, homeRelative(job.cwd));
  const cols = (h.db.raw.prepare('PRAGMA table_info(jobs)').all() as { name: string }[]).map(
    (c) => c.name,
  );
  assert.ok(!cols.includes('derived'));
  const row = h.db.raw.prepare('SELECT * FROM jobs WHERE id = ?').get(job.id) as Record<
    string,
    unknown
  >;
  assert.ok(!JSON.stringify(row).includes('due_instant'));
});

test('due_instant is exactly the resolve the dispatcher uses', async () => {
  const h = harness();
  const job = await make(h);
  const row = h.db.raw.prepare('SELECT due, tz FROM jobs WHERE id = ?').get(job.id) as {
    due: string;
    tz: string;
  };
  const inst = resolve(row.due, row.tz);
  assert.equal(job.derived.due_instant, inst.toFormat("yyyy-MM-dd'T'HH:mm:ssZZ"));
  assert.equal(job.derived.due_epoch_ms, inst.toMillis());
  assert.equal(job.derived.next_fire_instant, job.derived.due_instant);
});

test('next_fire is the retry_due when that is earlier', async () => {
  const h = harness();
  const job = await make(h, { every: '1w', tz: ZONE });
  h.set(job.id, { retry_due: '2026-11-15T10:00:00' });
  const shown = ok(await call(h, 'GET', `/v1/jobs/${job.id}`), JobResponseSchema).job;
  assert.equal(shown.retry_due, '2026-11-15T10:00:00');
  assert.equal(shown.derived.next_fire_instant, '2026-11-15T10:00:00-05:00');
  assert.equal(shown.derived.next_fire_epoch_ms, resolve('2026-11-15T10:00:00', ZONE).toMillis());
  assert.equal(shown.derived.due_instant, job.derived.due_instant);
});

test('an unresolvable zone degrades one row, not the list', async () => {
  const h = harness();
  const bad = await make(h, { text: 'zoned' });
  await make(h, { text: 'fine' });
  h.set(bad.id, { tz: 'Bad/Zone' });
  const list = ok(await call(h, 'GET', '/v1/jobs'), JobsResponseSchema);
  const row = list.jobs.find((j) => j.id === bad.id);
  assert.ok(row?.derived.error);
  assert.equal(row.derived.due_instant, undefined);
  assert.equal(row.derived.cwd_exists, true);
  const other = list.jobs.find((j) => j.id !== bad.id);
  assert.equal(other?.derived.error, undefined);
});

test('an untrusted cwd is a warning, not a failure', async () => {
  const h = harness();
  const other = mkdtempSync(join(testHome, 'untrusted-'));
  const r = await call(h, 'POST', '/v1/jobs', { body: { text: 'x', in: '1d', cwd: other } });
  const body = ok(r, JobResponseSchema, 201);
  assert.deepEqual(
    body.warnings.map((w) => w.code),
    ['cwd_untrusted'],
  );
  assert.equal(body.job.derived.cwd_trusted, false);
});

// --- options ------------------------------------------------------------------

test('options lists trusted cwds per agent and the workspaces', async () => {
  const h = harness();
  const codexDir = mkdtempSync(join(testHome, 'codex-'));
  mkdirSync(join(testHome, '.codex'), { recursive: true });
  writeFileSync(
    join(testHome, '.codex', 'config.toml'),
    `[projects.${JSON.stringify(codexDir)}]\ntrust_level = "trusted"\n`,
  );
  const body = ok(await call(h, 'GET', '/v1/options'), OptionsSchema);
  assert.deepEqual(
    body.cwds.claude.map((c) => c.path),
    [h.cwd],
  );
  assert.deepEqual(
    body.cwds.codex.map((c) => c.path),
    [codexDir],
  );
  assert.equal(body.cwds.claude[0]?.last_used_ms, 1_756_000_000_000);
  assert.equal(body.workspaces_status, 'ok');
  assert.deepEqual(
    body.workspaces.map((w) => [w.label, w.default]),
    [
      ['cronbot', true],
      ['other', false],
    ],
  );
  assert.deepEqual(body.defaults, { workspace: 'cronbot', agent: 'claude', cwd: h.cwd, hour: 9 });
  assert.equal(body.host_tz, localTzName());
});

test('options lists tighten-only modes ending at the configured one', async () => {
  const h = harness();
  const body = ok(await call(h, 'GET', '/v1/options'), OptionsSchema);
  assert.deepEqual(body.permission_modes.claude, [
    'plan',
    'dontAsk',
    'manual',
    'acceptEdits',
    'auto',
  ]);
  assert.deepEqual(body.permission_modes.codex, ['read-only', 'ask', 'approve-for-me']);
  assert.deepEqual(body.default_permission_mode, { claude: 'auto', codex: 'approve-for-me' });
});

test('untrusted and missing dirs are not offered', async () => {
  const h = harness();
  const gone = join(testHome, 'deleted-worktree');
  const untrusted = mkdtempSync(join(testHome, 'untrusted-'));
  writeFileSync(
    join(testHome, '.claude.json'),
    JSON.stringify({
      projects: {
        [h.cwd]: { hasTrustDialogAccepted: true },
        [gone]: { hasTrustDialogAccepted: true },
        [untrusted]: { hasTrustDialogAccepted: false },
      },
    }),
  );
  const paths = ok(await call(h, 'GET', '/v1/options'), OptionsSchema).cwds.claude.map(
    (c) => c.path,
  );
  assert.deepEqual(paths, [h.cwd]);
});

test('every cwd gets a display no other row shares', async () => {
  const h = harness();
  const a = join(testHome, 'one', 'Vaults', 'Main');
  const b = join(testHome, 'two', 'Vaults', 'Main');
  const c = join(testHome, 'solo');
  for (const d of [a, b, c]) mkdirSync(d, { recursive: true });
  trustClaude([a, b, c]);
  const rows = ok(await call(h, 'GET', '/v1/options'), OptionsSchema).cwds.claude;
  const displays = rows.map((r) => r.display);
  assert.equal(new Set(displays).size, displays.length, JSON.stringify(displays));
  assert.ok(displays.includes('solo'));
  assert.ok(displays.includes('~/one/Vaults/Main'), JSON.stringify(displays));
  const solo = rows.find((r) => r.path === c);
  assert.deepEqual(solo && [solo.name, solo.parent], ['solo', 'home']);
});

test('Herdr down is a 200 with the default workspace', async () => {
  const h = harness();
  process.env['STUB_HERDR_MODE'] = 'unreachable';
  let body;
  try {
    body = ok(await call(h, 'GET', '/v1/options'), OptionsSchema);
  } finally {
    delete process.env['STUB_HERDR_MODE'];
  }
  assert.notEqual(body.workspaces_status, 'ok');
  assert.deepEqual(body.workspaces, [{ label: 'cronbot', workspace_id: null, default: true }]);
  assert.ok(body.cwds.claude.length > 0, 'the cwd list comes from a file and must survive');
});

test('options are cached for 5 s', async () => {
  const h = harness();
  const first = ok(await call(h, 'GET', '/v1/options'), OptionsSchema);
  trustClaude([]);
  const second = ok(await call(h, 'GET', '/v1/options'), OptionsSchema);
  assert.deepEqual(second.cwds, first.cwds);
});

// --- locking ------------------------------------------------------------------

test('a busy database is 423 with Retry-After', async () => {
  const h = harness();
  const job = await make(h);
  h.db.raw.pragma('busy_timeout = 50');
  const holder = openDb(join(h.dir, 'cronbot.db'));
  holder.raw.prepare('BEGIN IMMEDIATE').run();
  try {
    const r = await call(h, 'PATCH', `/v1/jobs/${job.id}`, { body: { text: 'blocked' } });
    fails(r, 423, 'locked');
    assert.equal(r.headers.get('Retry-After'), '2');
  } finally {
    holder.raw.prepare('ROLLBACK').run();
    holder.raw.close();
  }
});

// --- fire ---------------------------------------------------------------------

test('fire returns 202 and spawns a detached fire --consume', async () => {
  const h = harness();
  const job = await make(h);
  const r = ok(await call(h, 'POST', `/v1/jobs/${job.label}/fire`), AcceptedResponseSchema, 202);
  assert.equal(r.id, job.id);
  assert.deepEqual(h.spawned, [`${BIN} fire ${job.id} --consume`]);
  ok(
    await call(h, 'POST', `/v1/jobs/${job.id}/fire`, { body: { quiet: true } }),
    AcceptedResponseSchema,
    202,
  );
  assert.equal(h.spawned[1], `${BIN} fire ${job.id} --consume --quiet`);
  fails(await call(h, 'POST', '/v1/jobs/nope/fire'), 404);
  fails(await call(h, 'POST', `/v1/jobs/${job.id}/fire`, { body: { loud: 1 } }), 400);
  assert.equal(h.spawned.length, 2);
});

test('fire refuses a job awaiting approval', async () => {
  const h = harness();
  const job = await make(h);
  h.set(job.id, { status: 'awaiting_approval' });
  fails(await call(h, 'POST', `/v1/jobs/${job.id}/fire`), 403, 'forbidden');
  assert.deepEqual(h.spawned, []);
});

test('the default spawner runs cronbotBin detached', async () => {
  const dir = mkdtempSync(join(testRoot, 'fake-bin-'));
  const out = join(dir, 'argv.json');
  const script = join(dir, 'fake-cronbot.mjs');
  writeFileSync(
    script,
    `import { writeFileSync } from 'node:fs';\n` +
      `writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)));\n`,
  );
  const h = harness({ cronbotBin: `"${process.execPath}" "${script}"`, spawn: false });
  const job = await make(h);
  ok(await call(h, 'POST', `/v1/jobs/${job.id}/fire`), AcceptedResponseSchema, 202);
  await waitFor(() => existsSync(out) && readFileSync(out, 'utf8').length > 0);
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), ['fire', job.id, '--consume']);
});

// --- ask ----------------------------------------------------------------------

test('ask makes a one-off ask job and fires it hidden at once', async () => {
  const h = harness();
  const r = ok(
    await call(h, 'POST', '/v1/ask', {
      body: { text: 'Check the nightly build tomorrow morning', cwd: h.cwd },
    }),
    JobResponseSchema,
    202,
  );
  const job = r.job;
  assert.equal(job.kind, 'ask');
  assert.equal(job.every, null);
  assert.equal(job.cwd, h.cwd);
  assert.equal(job.text, 'Check the nightly build tomorrow morning');
  assert.match(job.label, /^ask-/);
  assert.deepEqual(job.origin, { tool: 'http' });
  // Due a little later, so the tick only runs it when the fire never started.
  assert.equal(
    resolve(job.due, job.tz).toMillis(),
    START.plus({ minutes: 2 }).set({ millisecond: 0 }).toMillis(),
  );
  assert.deepEqual(h.spawned, [`${BIN} fire ${job.id} --consume --quiet`]);
});

test('ask refuses empty text, unknown keys and recurrence', async () => {
  const h = harness();
  fails(await call(h, 'POST', '/v1/ask', { body: { text: '  ', cwd: h.cwd } }), 400);
  fails(await call(h, 'POST', '/v1/ask', { body: {} }), 400);
  fails(await call(h, 'POST', '/v1/ask', { body: { text: 'x', cwd: h.cwd, every: '1d' } }), 400);
  assert.deepEqual(h.spawned, []);
  assert.equal(h.ctx.jobs.list({ all: true }).length, 0);
});

test('ask refuses a folder the agent has never trusted, and makes no job', async () => {
  const h = harness();
  // No cwd: the config's ask.cwd, `~`, which this test's Claude has not trusted.
  const err = fails(await call(h, 'POST', '/v1/ask', { body: { text: 'check it' } }), 400);
  assert.match(err.message, /never run in/);
  assert.match(err.message, /ask\.cwd/);
  assert.deepEqual(h.spawned, []);
  assert.equal(h.ctx.jobs.list({ all: true }).length, 0);
});

test('ask refuses Codex in a sandboxed mode, which cannot reach cronbot add', async () => {
  const h = harness();
  const err = fails(
    await call(h, 'POST', '/v1/ask', { body: { text: 'check it', cwd: h.cwd, agent: 'codex' } }),
    400,
  );
  assert.match(err.message, /approve-for-me/);
  assert.deepEqual(h.spawned, []);
});

test('a job made from inside a run records that run in its origin', async () => {
  const h = harness();
  const asked = ok(
    await call(h, 'POST', '/v1/ask', { body: { text: 'check it', cwd: h.cwd } }),
    JobResponseSchema,
    202,
  ).job;
  const run = startRun(h, asked.id);
  const made = ok(
    await call(h, 'POST', '/v1/jobs', {
      body: { text: 'do it', in: '1d', cwd: h.cwd, origin: { tool: 'cli', run: 'forged' } },
      headers: { 'X-Cronbot-Run': run.id },
    }),
    JobResponseSchema,
    201,
  ).job;
  assert.deepEqual(made.origin, { tool: 'cli', run: run.id });
  // Without the header, a client-sent run is not recorded.
  const plain = await make(h, { origin: { tool: 'cli', run: 'forged' } });
  assert.deepEqual(plain.origin, { tool: 'cli' });
});

// --- runs ---------------------------------------------------------------------

test('runs routes: per job newest first, filtered across jobs, and one by id', async () => {
  const h = harness();
  const job = await make(h, { every: '1d' });
  const other = await make(h, { text: 'other' });
  const r1 = startRun(h, job.id);
  h.clock.now = START.plus({ minutes: 5 });
  const r2 = startRun(h, job.id);
  h.clock.now = START.plus({ minutes: 10 });
  const r3 = startRun(h, other.id);
  h.ctx.runs.end(r1.id, 'skipped', 'pile-up');

  const mine = ok(await call(h, 'GET', `/v1/jobs/${job.label}/runs`), RunsResponseSchema);
  assert.deepEqual(
    mine.runs.map((r) => r.id),
    [r2.id, r1.id],
  );

  const running = ok(await call(h, 'GET', '/v1/runs?state=running'), RunsResponseSchema);
  assert.deepEqual(
    running.runs.map((r) => r.id),
    [r3.id, r2.id],
  );
  const since = encodeURIComponent(START.plus({ minutes: 1 }).toUTC().toISO() as string);
  const recent = ok(await call(h, 'GET', `/v1/runs?since=${since}`), RunsResponseSchema);
  assert.deepEqual(
    recent.runs.map((r) => r.id),
    [r3.id, r2.id],
  );
  const both = ok(await call(h, 'GET', '/v1/runs?state=skipped,running'), RunsResponseSchema);
  assert.equal(both.runs.length, 3);

  const reply = await call(h, 'GET', `/v1/runs/${r1.id}`);
  const one = ok(reply, RunResponseSchema);
  assert.equal(one.run.state, 'skipped');
  assert.equal(one.run.reason, 'pile-up');
  // Internal bookkeeping stays internal: the wire carries exactly RunSchema's fields.
  const wire = (reply.body as { run: Record<string, unknown> }).run;
  // The waiting-on-you fields ride along whether or not RunSchema lists them yet.
  const extras = new Set(['acknowledged_at', 'tab_closed_at', 'waiting']);
  const base = (o: object) =>
    Object.keys(o)
      .filter((k) => !extras.has(k))
      .sort();
  assert.deepEqual(base(wire), base(one.run));
  assert.ok([...extras].every((k) => k in wire));
  assert.ok(!('promote_deferrals' in wire) && !('hook_reported' in wire));

  fails(await call(h, 'GET', '/v1/runs/zzzzzzzz'), 404, 'not_found');
  fails(await call(h, 'GET', '/v1/runs?state=bogus'), 400, 'bad_request');
  fails(await call(h, 'GET', '/v1/runs?since=yesterday'), 400, 'bad_request');
});

test('report needs_you holds the promotion; the turn-end signal responds, then promotes', async () => {
  const h = harness();
  const job = await make(h);
  const run = startRun(h, job.id);
  const r = ok(
    await call(h, 'POST', `/v1/runs/${run.id}/report`, {
      body: { outcome: 'needs_you', summary: 'need a decision' },
    }),
    RunResponseSchema,
  );
  assert.equal(r.run.state, 'needs_you');
  assert.equal(r.run.summary, 'need a decision');
  assert.equal(r.run.promoted_at, null);
  const labels = () => h.stubs.calls().filter((c) => c[0] === 'hc' && c[1] === 'label');
  // The agent is still writing its summary or question: nothing is shown yet.
  await new Promise((res) => setTimeout(res, 300));
  assert.equal(labels().length, 0, 'held until the agent waits on the user');

  // Its turn ends (or it asks): the hook's report shows it.
  const signal = ok(
    await call(h, 'POST', `/v1/runs/${run.id}/report`, { body: { outcome: 'if_unreported' } }),
    RunResponseSchema,
  );
  assert.equal(signal.run.state, 'needs_you');
  assert.equal(signal.run.summary, 'need a decision');
  assert.equal(labels().length, 0, 'promotion starts only after the response');
  await waitFor(() => h.ctx.runs.get(run.id).promoted_at !== null);
  assert.equal(labels()[0]?.[2], 't1');
  const shown = ok(await call(h, 'GET', `/v1/runs/${run.id}`), RunResponseSchema);
  assert.ok(shown.run.promoted_at);
});

test('report nothing responds, then relabels the terminal and leaves it open', async () => {
  const h = harness();
  const job = await make(h);
  const run = startRun(h, job.id);
  const r = ok(
    await call(h, 'POST', `/v1/runs/${run.id}/report`, {
      body: { outcome: 'nothing', reason: 'no new mail' },
    }),
    RunResponseSchema,
  );
  assert.equal(r.run.state, 'nothing');
  assert.equal(r.run.reason, 'no new mail');
  const kills = () => h.stubs.calls().filter((c) => c[0] === 'hc' && c[1] === 'kill');
  const labels = () => h.stubs.calls().filter((c) => c[0] === 'hc' && c[1] === 'label');
  assert.equal(kills().length, 0);
  await waitFor(() => labels().length > 0);
  assert.equal(labels()[0]?.[2], 't1');
  assert.match(labels()[0]?.[3] ?? '', /^cronbot\.tab=.*#closing$/);
  await new Promise((res) => setTimeout(res, 1800));
  assert.equal(kills().length, 0, 'the Stop report, not the clock, closes it');
  assert.equal(
    ok(await call(h, 'GET', `/v1/jobs/${job.id}`), JobResponseSchema).job.status,
    'done',
  );
});

test('report snooze validates its duration', async () => {
  const h = harness();
  const job = await make(h);
  const run = startRun(h, job.id, null);
  fails(await call(h, 'POST', `/v1/runs/${run.id}/report`, { body: { outcome: 'snooze' } }), 400);
  fails(
    await call(h, 'POST', `/v1/runs/${run.id}/report`, {
      body: { outcome: 'snooze', for: 'soon' },
    }),
    400,
  );
  fails(await call(h, 'POST', `/v1/runs/${run.id}/report`, { body: { outcome: 'done' } }), 400);
  fails(await call(h, 'POST', '/v1/runs/zzzzzzzz/report', { body: { outcome: 'nothing' } }), 404);
  const r = ok(
    await call(h, 'POST', `/v1/runs/${run.id}/report`, {
      body: { outcome: 'snooze', for: '1d', reason: 'in review' },
    }),
    RunResponseSchema,
  );
  assert.equal(r.run.state, 'snoozed');
});

test('report if_unreported with a hook payload records its session id', async () => {
  const h = harness();
  const job = await make(h);
  const run = startRun(h, job.id, null);
  const r = ok(
    await call(h, 'POST', `/v1/runs/${run.id}/report`, {
      body: {
        outcome: 'if_unreported',
        hook_raw: JSON.stringify({ session_id: 'sess-42', hook_event_name: 'Stop' }),
      },
    }),
    RunResponseSchema,
  );
  assert.equal(r.run.state, 'needs_you');
  assert.equal(r.run.session_id, 'sess-42');
  assert.equal(r.run.reason, UNREPORTED_REASON);
});

test('a Stop while the agent waits on its own background work neither reports nor promotes', async () => {
  const h = harness();
  const job = await make(h);
  const run = startRun(h, job.id);
  const sid = 'sess-bg-1';
  const config = join(testRoot, 'claude-config-bg');
  const transcript = join(config, 'projects', '-work', `${sid}.jsonl`);
  mkdirSync(join(config, 'projects', '-work'), { recursive: true });
  const started = { type: 'user', toolUseResult: { backgroundTaskId: 'bhx' } };
  writeFileSync(transcript, `${JSON.stringify(started)}\n`);
  const saved = process.env['CLAUDE_CONFIG_DIR'];
  process.env['CLAUDE_CONFIG_DIR'] = config;
  const stop = () =>
    call(h, 'POST', `/v1/runs/${run.id}/report`, {
      body: {
        outcome: 'if_unreported',
        hook_raw: JSON.stringify({ session_id: sid, hook_event_name: 'Stop' }),
      },
    });
  const labels = () => h.stubs.calls().filter((c) => c[0] === 'hc' && c[1] === 'label');
  try {
    const paused = ok(await stop(), RunResponseSchema);
    assert.equal(paused.run.state, 'running');
    assert.equal(h.ctx.runs.get(run.id).hook_reported, false);
    assert.ok(
      h.logs.some((l) => l.includes(run.id) && l.includes('1 background task still running (bhx)')),
    );

    // It wakes, finishes and says it needs the user: now its Stop shows the
    // run, background work or not, because it has reported.
    ok(
      await call(h, 'POST', `/v1/runs/${run.id}/report`, {
        body: { outcome: 'needs_you', summary: 'one question' },
      }),
      RunResponseSchema,
    );
    assert.equal(labels().length, 0);
    ok(await stop(), RunResponseSchema);
    await waitFor(() => h.ctx.runs.get(run.id).promoted_at !== null);
  } finally {
    if (saved === undefined) delete process.env['CLAUDE_CONFIG_DIR'];
    else process.env['CLAUDE_CONFIG_DIR'] = saved;
  }
});

test('report if_unreported drains the mailbox first, so a mailed nothing still wins', async () => {
  const h = harness();
  const job = await make(h);
  const run = startRun(h, job.id);
  rmSync(paths().inbox, { recursive: true, force: true });
  // A sandboxed agent mailed its report; the turn-end signal then arrives over
  // HTTP before the next interval drain.
  queueReport(run.id, { outcome: 'nothing', reason: 'quiet today' });
  const r = ok(
    await call(h, 'POST', `/v1/runs/${run.id}/report`, { body: { outcome: 'if_unreported' } }),
    RunResponseSchema,
  );
  assert.equal(r.run.state, 'nothing');
  assert.equal(r.run.reason, 'quiet today');
  assert.deepEqual(readdirSync(paths().inbox), []);
  const kills = () => h.stubs.calls().filter((c) => c[0] === 'hc' && c[1] === 'kill');
  const labels = () => h.stubs.calls().filter((c) => c[0] === 'hc' && c[1] === 'label');
  await waitFor(() => kills().length > 0);
  assert.deepEqual(kills()[0], ['hc', 'kill', 't1']);
  // The pending close is dropped once the kill is confirmed.
  await waitFor(() => h.ctx.runs.get(run.id).close_after === null);
  const after = h.ctx.runs.get(run.id);
  assert.equal(after.state, 'nothing');
  assert.equal(after.promoted_at, null);
  assert.equal(after.hook_reported, false);
  // Only the #closing relabel, never a promotion.
  assert.equal(labels().length, 1);
  assert.match(labels()[0]?.[3] ?? '', /#closing$/);
});

test('a hook payload the adapter ignores makes the report a no-op', async () => {
  const h = harness();
  const job = await make(h, { agent: 'codex' });
  const run = startRun(h, job.id, null);
  assert.equal(run.agent, 'codex');
  const r = ok(
    await call(h, 'POST', `/v1/runs/${run.id}/report`, {
      body: { outcome: 'if_unreported', hook_raw: JSON.stringify({ type: 'something-else' }) },
    }),
    RunResponseSchema,
  );
  assert.equal(r.run.state, 'running');
  assert.equal(h.ctx.runs.get(run.id).state, 'running');
});

// --- the series guard ----------------------------------------------------------

test('series guard: an unpromoted run may not change its own job', async () => {
  const h = harness();
  const job = await make(h, { every: '1d' });
  const other = await make(h, { text: 'other' });
  const run = startRun(h, job.id);
  const headers = { 'X-Cronbot-Run': run.id };

  const e = fails(
    await call(h, 'PATCH', `/v1/jobs/${job.id}`, { body: { text: 'x' }, headers }),
    403,
    'forbidden',
  );
  assert.match(e.message, /cronbot report snooze/);
  fails(await call(h, 'DELETE', `/v1/jobs/${job.id}`, { headers }), 403, 'forbidden');
  fails(await call(h, 'POST', `/v1/jobs/${job.id}/done`, { headers }), 403, 'forbidden');
  fails(
    await call(h, 'POST', `/v1/jobs/${job.id}/snooze`, { body: { duration: '1d' }, headers }),
    403,
    'forbidden',
  );
  assert.equal(h.ctx.jobs.get(job.id).text, 'do the thing');

  ok(
    await call(h, 'PATCH', `/v1/jobs/${other.id}`, { body: { text: 'fine' }, headers }),
    JobResponseSchema,
  );

  h.ctx.runs.markPromoted(run.id);
  ok(
    await call(h, 'PATCH', `/v1/jobs/${job.id}`, { body: { text: 'moved' }, headers }),
    JobResponseSchema,
  );
  ok(
    await call(h, 'POST', `/v1/jobs/${job.id}/snooze`, { body: { duration: '1d' }, headers }),
    JobResponseSchema,
  );
  ok(await call(h, 'POST', `/v1/jobs/${job.id}/done`, { headers }), JobResponseSchema);
  ok(await call(h, 'DELETE', `/v1/jobs/${job.id}`, { headers }), RemovedResponseSchema);
});

// --- logging and the token -----------------------------------------------------

test('every request is logged on one line', async () => {
  const h = harness();
  await call(h, 'GET', '/v1/jobs');
  await call(h, 'GET', '/v1/jobs/nope');
  await call(h, 'GET', '/v1/health', { token: null });
  assert.match(h.logs.join('\n'), /^GET \/v1\/jobs -> 200 \(\d+ms\)$/m);
  assert.match(h.logs.join('\n'), /^GET \/v1\/jobs\/nope -> 404 \(\d+ms\)$/m);
  assert.match(h.logs.join('\n'), /^GET \/v1\/health -> 200 \(\d+ms\)$/m);
});

test('ensureToken writes 32 random bytes as hex, mode 0600, once', () => {
  rmSync(paths().token, { force: true });
  const token = ensureToken();
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(statSync(paths().token).mode & 0o777, 0o600);
  assert.equal(ensureToken(), token);
});

// --- listening -----------------------------------------------------------------

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => done(port));
    });
  });
}

function hold(port: number): Promise<Server> {
  return new Promise((done, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(port, '127.0.0.1', () => done(s));
  });
}

test('parseHosts splits a list and defaults to loopback', () => {
  assert.deepEqual(parseHosts('127.0.0.1, 192.0.2.1 ,'), ['127.0.0.1', '192.0.2.1']);
  assert.deepEqual(parseHosts(''), ['127.0.0.1']);
  assert.deepEqual(parseHosts(undefined), ['127.0.0.1']);
  assert.deepEqual(parseHosts(['127.0.0.1,::1', ' ']), ['127.0.0.1', '::1']);
});

test('bindLater keeps trying until the address is free', async () => {
  const h = harness();
  const port = await freePort();
  const blocker = await hold(port);
  const logs: string[] = [];
  const later = bindLater(h.app, '127.0.0.1', port, { retryMs: 50, log: (m) => logs.push(m) });
  let bound = false;
  void later.bound.then(() => (bound = true));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(bound, false, 'bound while the port was still held');
  await new Promise((r) => blocker.close(r));
  const server = await later.bound;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/v1/health`);
    assert.equal(res.status, 200);
  } finally {
    await new Promise((r) => server.close(r));
  }
  assert.equal(logs.filter((l) => l.startsWith('still waiting')).length, 1, logs.join('\n'));
});

test('a missing address does not take loopback down', async () => {
  const h = harness();
  const port = await freePort();
  const logs: string[] = [];
  // 192.0.2.1 is TEST-NET-1: no machine has it, so binding it is EADDRNOTAVAIL.
  const listening = await listenAll(h.app, ['127.0.0.1', '192.0.2.1'], port, {
    retryMs: 50,
    log: (m) => logs.push(m),
  });
  try {
    const res = await fetch(`http://127.0.0.1:${port}/v1/health`);
    assert.equal(res.status, 200);
    assert.ok(
      logs.some((l) => l.includes(`waiting for 192.0.2.1:${port}`)),
      logs.join('\n'),
    );
  } finally {
    await listening.close();
  }
});

test('a taken port is fatal', async () => {
  const h = harness();
  const port = await freePort();
  const blocker = await hold(port);
  try {
    await assert.rejects(
      listenAll(h.app, ['127.0.0.1'], port, { log: () => {} }),
      new RegExp(`cannot bind 127\\.0\\.0\\.1:${port}`),
    );
  } finally {
    await new Promise((r) => blocker.close(r));
  }
});

test('serve exits 1 when its port is taken', async () => {
  const port = await freePort();
  const blocker = await hold(port);
  const configDir = mkdtempSync(join(testRoot, 'serve-config-'));
  writeFileSync(join(configDir, 'config.toml'), `[serve]\nport = ${port}\nhosts = ["127.0.0.1"]\n`);
  const code =
    `import { makeCtx } from '@cronbot/dispatch';\n` +
    `const { serve } = await import(${JSON.stringify(join(SRC, 'listen.ts'))});\n` +
    `await serve(makeCtx());\n`;
  try {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, CRONBOT_CONFIG_DIR: configDir },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    const status = await new Promise<number | null>((done) => child.on('exit', done));
    assert.equal(status, 1, stderr);
    assert.match(stderr, /cannot bind/);
  } finally {
    await new Promise((r) => blocker.close(r));
  }
});

test('serve drains the inbox on start, then on an interval', async () => {
  const h = harness();
  const job = await make(h);
  const first = startRun(h, job.id);
  const second = startRun(h, (await make(h, { text: 'second job' })).id);
  rmSync(paths().inbox, { recursive: true, force: true });
  // Mailed while the server was down: applied as it starts.
  queueReport(first.id, { outcome: 'nothing', reason: 'mailed early' });

  const port = await freePort();
  const ctx: Ctx = {
    ...h.ctx,
    config: { ...h.ctx.config, serve: { ...h.ctx.config.serve, port, hosts: ['127.0.0.1'] } },
  };
  const listening = await serve(ctx, { drainMs: 50, log: () => {} });
  try {
    await waitFor(() => h.ctx.runs.get(first.id).state === 'nothing');
    // Mailed while it runs (a sandboxed agent): the interval picks it up.
    queueReport(second.id, { outcome: 'needs_you', summary: 'mailed later' });
    await waitFor(() => h.ctx.runs.get(second.id).state === 'needs_you');
    assert.equal(h.ctx.runs.get(second.id).summary, 'mailed later');
    await waitFor(() => readdirSync(paths().inbox).length === 0);
    const res = await fetch(`http://127.0.0.1:${port}/v1/health`);
    assert.equal(res.status, 200);
  } finally {
    await listening.close();
  }
  // Closed: the interval is gone too.
  const third = startRun(h, (await make(h, { text: 'third job' })).id);
  queueReport(third.id, { outcome: 'nothing' });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(h.ctx.runs.get(third.id).state, 'running');
  rmSync(paths().inbox, { recursive: true, force: true });
});

test('homeRelative writes the home dir as ~ and leaves other paths alone', () => {
  const home = homedir();
  assert.equal(homeRelative(home), '~');
  assert.equal(homeRelative(`${home}/code/web-app`), '~/code/web-app');
  assert.equal(homeRelative(`${home}-other/x`), `${home}-other/x`);
  assert.equal(homeRelative('/srv/app'), '/srv/app');
});
