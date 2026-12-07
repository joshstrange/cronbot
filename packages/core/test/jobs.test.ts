import { testRoot, testStateDir } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DateTime } from 'luxon';
import { type Config, loadConfig } from '../src/config.js';
import { openDb, type Db, MIGRATIONS } from '../src/db.js';
import { Claimed, Invalid, NotFound } from '../src/errors.js';
import { type Job, JobStore } from '../src/jobs.js';
import { log, rotateLog } from '../src/log.js';
import { paths } from '../src/paths.js';
import { naive, resolve, resolvePreset } from '../src/time.js';

const ZONE = 'America/New_York';

let dbCount = 0;
function freshDbFile(): string {
  dbCount += 1;
  return join(testStateDir, `jobs-${dbCount}.db`);
}

function freshDir(prefix = 'cwd-'): string {
  return mkdtempSync(join(testRoot, prefix));
}

interface Harness {
  db: Db;
  store: JobStore;
  cwd: string;
  config: Config;
  clock: { now: DateTime };
  add(text?: string, extra?: Record<string, unknown>): Job;
  row(id: string): Record<string, unknown>;
  set(id: string, fields: Record<string, unknown>): void;
}

function harness(
  opts: { file?: string; isTrusted?: (agent: string, cwd: string) => boolean } = {},
): Harness {
  const db = openDb(opts.file ?? freshDbFile());
  const config = loadConfig();
  const clock = { now: DateTime.fromISO('2026-09-01T10:00:00', { zone: ZONE }) };
  const store = new JobStore(db, () => clock.now, config, opts.isTrusted ?? (() => true));
  const cwd = freshDir();
  return {
    db,
    store,
    cwd,
    config,
    clock,
    add(text = 'do the thing', extra = {}) {
      return store.create({ text, in: '3d', cwd, tz: ZONE, ...extra }).job;
    },
    row(id) {
      return db.raw.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Record<string, unknown>;
    },
    set(id, fields) {
      const keys = Object.keys(fields);
      db.raw
        .prepare(`UPDATE jobs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
        .run(...keys.map((k) => fields[k] as string | number | null), id);
    },
  };
}

function insertRun(db: Db, jobId: string, id: string, state: string, endedAt: string | null) {
  db.raw
    .prepare(
      `INSERT INTO runs (id, job_id, agent, occurrence, started_at, ended_at, state)
       VALUES (?, ?, 'claude', '2026-09-01T09:00:00', ?, ?, ?)`,
    )
    .run(id, jobId, endedAt ?? '2026-09-01T09:00:00-04:00', endedAt, state);
}

function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', '0']);
  return child.pid as number;
}

// --- the database ------------------------------------------------------------

test('openDb uses WAL and a 5s busy timeout, and migrating twice is a no-op', () => {
  const file = freshDbFile();
  const db = openDb(file);
  assert.equal(db.raw.pragma('journal_mode', { simple: true }), 'wal');
  assert.equal(db.raw.pragma('busy_timeout', { simple: true }), 5000);
  assert.equal(db.raw.pragma('user_version', { simple: true }), MIGRATIONS.length);
  db.raw.close();
  const again = openDb(file);
  assert.equal(again.raw.pragma('user_version', { simple: true }), MIGRATIONS.length);
  const tables = again.raw
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((r) => (r as { name: string }).name);
  assert.deepEqual(tables, ['daemon_state', 'jobs', 'login_links', 'runs', 'sessions']);
});

test('the runs table has every spec column plus the dispatcher bookkeeping', () => {
  const { db } = harness();
  const cols = db.raw
    .prepare('PRAGMA table_info(runs)')
    .all()
    .map((r) => (r as { name: string }).name);
  for (const c of [
    'id',
    'job_id',
    'agent',
    'occurrence',
    'started_at',
    'ended_at',
    'state',
    'promoted_at',
    'reason',
    'summary',
    'snooze_until',
    'session_id',
    'terminal',
    'agent_name',
    'tab_label',
    'brief_path',
    'promote_deferrals',
    'hook_reported',
  ]) {
    assert.ok(cols.includes(c), c);
  }
});

test('migration 8 turns imported runs into acknowledged history and drops the flag', async () => {
  const file = freshDbFile();
  const { default: Database } = await import('better-sqlite3');
  const raw = new Database(file);
  for (const m of MIGRATIONS.slice(0, 7)) raw.exec(m);
  raw.pragma('user_version = 7');
  raw.exec(`
    INSERT INTO jobs (id, text, label, due, tz, cwd, workspace, created_at)
      VALUES ('j1', 'check', 'check', '2026-09-01T09:00:00', 'UTC', '/tmp', 'w', '2026-08-31T09:00:00Z');
    INSERT INTO runs (id, job_id, agent, occurrence, started_at, state, promoted_at, legacy)
      VALUES ('old', 'j1', 'claude', '2026-09-01T09:00:00', '2026-09-01T09:00:05Z', 'needs_you',
              '2026-09-01T09:00:06Z', 1),
             ('new', 'j1', 'claude', '2026-09-02T09:00:00', '2026-09-02T09:00:05Z', 'needs_you',
              '2026-09-02T09:00:06Z', 0);
  `);
  raw.close();

  const db = openDb(file);
  assert.equal(db.raw.pragma('user_version', { simple: true }), MIGRATIONS.length);
  const cols = db.raw
    .prepare('PRAGMA table_info(runs)')
    .all()
    .map((r) => (r as { name: string }).name);
  assert.ok(!cols.includes('legacy'));
  const rows = db.raw
    .prepare('SELECT id, acknowledged_at, tab_closed_at FROM runs ORDER BY id')
    .all() as { id: string; acknowledged_at: string | null; tab_closed_at: string | null }[];
  assert.deepEqual(rows, [
    { id: 'new', acknowledged_at: null, tab_closed_at: null },
    { id: 'old', acknowledged_at: '2026-09-01T09:00:05Z', tab_closed_at: '2026-09-01T09:00:05Z' },
  ]);
  db.raw.close();
});

test('migration 9 gives existing jobs the kind check, and refuses an unknown kind', async () => {
  const file = freshDbFile();
  const { default: Database } = await import('better-sqlite3');
  const raw = new Database(file);
  for (const m of MIGRATIONS.slice(0, 8)) raw.exec(m);
  raw.pragma('user_version = 8');
  raw.exec(`
    INSERT INTO jobs (id, text, label, due, tz, cwd, workspace, created_at)
      VALUES ('j1', 'check', 'check', '2026-09-01T09:00:00', 'UTC', '/tmp', 'w', '2026-08-31T09:00:00Z');
  `);
  raw.close();

  const db = openDb(file);
  assert.equal(db.raw.prepare("SELECT kind FROM jobs WHERE id = 'j1'").pluck().get(), 'check');
  assert.throws(() => db.raw.prepare("UPDATE jobs SET kind = 'other' WHERE id = 'j1'").run());
  db.raw.close();
});

test('the state dir is created, and tightened, to mode 0700', () => {
  const dir = paths().stateDir;
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o755);
  const db = openDb();
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  db.raw.close();
});

test('openDb defaults to the state dir', () => {
  const db = openDb();
  assert.equal(db.raw.name, paths().db);
  assert.ok(paths().db.startsWith(testStateDir));
});

// --- add, list, show ---------------------------------------------------------

test('add_then_list_round_trips', () => {
  const h = harness();
  const job = h.add('check the mirror');
  assert.deepEqual(
    h.store.list().map((j) => j.id),
    [job.id],
  );
  assert.match(job.id, /^j-20260901-[0-9a-f]{6}$/);
  assert.equal(job.label, 'mirror');
  assert.equal(job.status, 'pending');
  assert.equal(job.due, '2026-09-04T10:00:00');
  assert.equal(job.tz, ZONE);
  assert.equal(job.workspace, 'cronbot');
  assert.equal(job.deferrals, 0);
  assert.equal(job.claim_pid, null);
  assert.equal(job.retry_due, null);
  assert.equal(job.deleted_at, null);
  assert.equal(job.created_at, '2026-09-01T10:00:00-04:00');
  assert.deepEqual(h.store.get(job.id), job);
});

test('origin is stored as JSON and comes back as an object', () => {
  const h = harness();
  const origin = { tool: 'cli', cwd: '/home/test', session_id: null, git_branch: 'main' };
  const job = h.add('with origin', { origin });
  assert.deepEqual(job.origin, origin);
  assert.equal(h.row(job.id).origin, JSON.stringify(origin));
  assert.equal(h.add('no origin').origin, null);
});

test('list sorts pending first, then by resolved due; done only with all', () => {
  const h = harness();
  const late = h.add('late one', { in: '5d' });
  const early = h.add('early one', { in: '1d' });
  const other = h.add('zoned one', { in: '2d', tz: 'Europe/London' });
  h.store.done(early.id);
  assert.deepEqual(
    h.store.list().map((j) => j.id),
    [other.id, late.id],
  );
  assert.deepEqual(
    h.store.list({ all: true }).map((j) => j.id),
    [other.id, late.id, early.id],
  );
});

test('show_matches_on_label_and_hex_tail', () => {
  const h = harness();
  const job = h.add('check the mirror');
  for (const ref of [job.id, job.label, job.id.split('-').at(-1) as string]) {
    assert.equal(h.store.get(ref).id, job.id, ref);
  }
});

test('unknown_reference_throws_not_found', () => {
  const h = harness();
  assert.throws(
    () => h.store.get('nope'),
    (e: unknown) => {
      assert.ok(e instanceof NotFound);
      assert.match(e.message, /no job matching "nope" \(try `cronbot list --all`\)/);
      return true;
    },
  );
});

test('rm_tombstones_and_hides_but_row_remains', () => {
  const h = harness();
  const job = h.add();
  const removed = h.store.remove(job.label);
  assert.equal(removed.id, job.id);
  assert.equal(removed.deleted_at, '2026-09-01T10:00:00-04:00');
  assert.throws(() => h.store.get(job.id), NotFound);
  assert.deepEqual(h.store.list({ all: true }), []);
  assert.equal(h.row(job.id).deleted_at, '2026-09-01T10:00:00-04:00');
  // A tombstoned label is free again.
  assert.equal(h.add().label, job.label);
});

test('done', () => {
  const h = harness();
  const job = h.add();
  h.store.claim(job.id, process.pid);
  const done = h.store.done(job.id);
  assert.equal(done.status, 'done');
  assert.equal(done.claim_pid, null);
  assert.deepEqual(h.store.list(), []);
  assert.equal(h.store.get(job.id).status, 'done');
  assert.throws(() => h.store.get(job.id, { includeDone: false }), NotFound);
});

test('exactly_one_of_at_in_required_on_create', () => {
  const h = harness();
  for (const input of [{}, { at: '2026-09-05', in: '1d' }]) {
    assert.throws(
      () => h.store.create({ text: 'x', cwd: h.cwd, ...input }),
      (e: unknown) => e instanceof Invalid && /exactly one of --at or --in/.test(e.message),
    );
  }
  assert.deepEqual(h.store.list({ all: true }), []);
});

test('create refuses an --at more than a day gone, but allows earlier today', () => {
  const h = harness(); // now: 2026-09-01 10:00 New York
  assert.throws(
    () => h.store.create({ text: 'x', cwd: h.cwd, at: '2025-09-02', tz: ZONE }),
    (e: unknown) =>
      e instanceof Invalid && /more than a day in the past \(2025-09-02 09:00\)/.test(e.message),
  );
  const today = h.store.create({ text: 'y', cwd: h.cwd, at: '2026-09-01 07:00', tz: ZONE });
  assert.equal(today.job.due, '2026-09-01T07:00:00');
});

test('create validates text, every, until and tz', () => {
  const h = harness();
  assert.throws(() => h.store.create({ text: '  ', in: '1d', cwd: h.cwd }), /text is required/);
  assert.throws(() => h.add('x', { every: '30m' }), /every must be at least 1h/);
  assert.throws(() => h.add('x', { until: 'next week' }), /cannot parse/);
  assert.throws(() => h.add('x', { tz: 'Bad/Zone' }), /unknown timezone/);
  const job = h.add('x', { at: '2026-09-10 08:15', in: undefined });
  assert.equal(job.due, '2026-09-10T08:15:00');
});

// --- edit --------------------------------------------------------------------

test('text_changes_and_label_is_left_alone', () => {
  const h = harness();
  const job = h.add('check the forgejo mirror');
  const res = h.store.edit(job.id, { text: 'check the gitea mirror' });
  assert.equal(res.job.text, 'check the gitea mirror');
  assert.equal(res.job.label, job.label);
  assert.deepEqual(res.changed, ['text']);
  assert.equal(res.rephased, null);
});

test('label_reset_does_not_collide_with_the_label_it_already_holds', () => {
  const h = harness();
  const job = h.add('delete the old sync folder');
  assert.equal(job.label, 'delete-the-old-sync-folder');
  assert.equal(h.store.edit(job.id, { label: '' }).job.label, 'delete-the-old-sync-folder');
  assert.equal(h.store.edit(job.id, { label: null }).job.label, 'delete-the-old-sync-folder');
});

test('label_reslugs_when_the_text_changed', () => {
  const h = harness();
  const job = h.add('check the forgejo mirror');
  h.store.edit(job.id, { text: 'archive the old backups' });
  assert.equal(h.store.edit(job.id, { label: '' }).job.label, 'archive-the-old-backups');
});

test('explicit_label_taken_by_another_is_deduped', () => {
  const h = harness();
  h.add('alpha task');
  const second = h.add('beta task');
  const after = h.store.edit(second.id, { label: 'alpha-task' }).job;
  assert.notEqual(after.label, 'alpha-task');
  assert.ok(after.label.startsWith('alpha-task-'));
});

test('redating_preserves_every_other_field', () => {
  const h = harness();
  const job = h.add('rich record', {
    every: '1w',
    until: '2026-12-01',
    workspace: 'elsewhere',
    context: 'some background',
    agent: 'codex',
    permission_mode: 'ask',
    origin: { tool: 'cli' },
  });
  const after = h.store.edit(job.id, { at: '2026-11-05 09:00' }).job;
  assert.equal(after.due, '2026-11-05T09:00:00');
  for (const field of [
    'id',
    'text',
    'context',
    'tz',
    'cwd',
    'workspace',
    'label',
    'every',
    'until',
    'status',
    'created_at',
    'origin',
    'agent',
    'permission_mode',
  ] as const) {
    assert.deepEqual(after[field], job[field], field);
  }
});

test('at_preserves_tz_and_tz_flag_keeps_the_wall_clock', () => {
  const h = harness();
  const job = h.add('zoned');
  assert.equal(h.store.edit(job.id, { at: '2026-11-05 09:00' }).job.tz, ZONE);
  const after = h.store.edit(job.id, { tz: 'America/Chicago' }).job;
  assert.equal(after.tz, 'America/Chicago');
  assert.equal(after.due, '2026-11-05T09:00:00');
});

test('bad_timezone_is_refused_and_store_untouched', () => {
  const h = harness();
  const job = h.add('zoned');
  const before = h.row(job.id);
  assert.throws(
    () => h.store.edit('zoned', { tz: 'Bad/Zone', text: 'changed' }),
    (e: unknown) => e instanceof Invalid && /unknown timezone "Bad\/Zone"/.test(e.message),
  );
  assert.deepEqual(h.row(job.id), before);
});

test('live_claim_refuses_unless_forced (Claimed)', () => {
  const h = harness();
  const job = h.add('claimed');
  assert.equal(h.store.claim(job.id, process.pid), true);
  assert.equal(h.store.claim(job.id, process.pid), false, 'a claimed job cannot be claimed again');
  assert.throws(
    () => h.store.edit(job.id, { text: 'nope' }),
    (e: unknown) => e instanceof Claimed && /dispatched right now/.test(e.message),
  );
  assert.equal(h.store.get(job.id).text, 'claimed');
  assert.equal(h.store.edit(job.id, { text: 'forced' }, { force: true }).job.text, 'forced');
  h.store.release(job.id);
  assert.equal(h.store.get(job.id).claim_pid, null);
});

test('stale_claim_does_not_wedge_editing', () => {
  const h = harness();
  const job = h.add('stale');
  h.set(job.id, {
    claim_pid: deadPid(),
    claim_at: h.clock.now.minus({ seconds: 660 }).toISO(),
  });
  const after = h.store.edit(job.id, { text: 'released' }).job;
  assert.equal(after.text, 'released');
  assert.equal(after.claim_pid, null);
  assert.equal(after.claim_at, null);
  assert.match(readFileSync(paths().log, 'utf8'), new RegExp(`cleared stale claim on ${job.id}`));
});

test('clearStaleClaims keeps a live pid and a fresh claim', () => {
  const h = harness();
  const live = h.add('live pid');
  const fresh = h.add('fresh claim');
  const stale = h.add('stale claim');
  const old = h.clock.now.minus({ seconds: 660 }).toISO();
  h.set(live.id, { claim_pid: process.pid, claim_at: old });
  h.set(fresh.id, { claim_pid: deadPid(), claim_at: h.clock.now.minus({ seconds: 60 }).toISO() });
  h.set(stale.id, { claim_pid: deadPid(), claim_at: old });
  assert.deepEqual(h.store.clearStaleClaims(), [stale.id]);
  assert.equal(h.store.get(live.id).claim_pid, process.pid);
  assert.notEqual(h.store.get(fresh.id).claim_pid, null);
});

test("every_under_an_hour_is_refused and '' clears it and also clears until", () => {
  const h = harness();
  const job = h.add('recurring', { every: '1w', until: '2026-12-01' });
  assert.throws(
    () => h.store.edit(job.id, { every: '30m' }),
    (e: unknown) => e instanceof Invalid && /every must be at least 1h/.test(e.message),
  );
  const res = h.store.edit(job.id, { every: '' });
  assert.equal(res.job.every, null);
  assert.equal(res.job.until, null, 'until is meaningless without every');
  assert.deepEqual(res.changed, ['every', 'until']);
});

test('context and workspace clear back to their defaults', () => {
  const h = harness();
  const job = h.add('ctx', { context: 'original', workspace: 'elsewhere' });
  const after = h.store.edit(job.id, { context: '', workspace: null }).job;
  assert.equal(after.context, null);
  assert.equal(after.workspace, 'cronbot');
});

test('cwd_must_exist (Invalid)', () => {
  const h = harness();
  assert.throws(
    () => h.store.create({ text: 'x', in: '1d', cwd: '/nope/definitely/not' }),
    (e: unknown) =>
      e instanceof Invalid && /--cwd \/nope\/definitely\/not is not a directory/.test(e.message),
  );
  const job = h.add('cwd test');
  assert.throws(() => h.store.edit(job.id, { cwd: '/nope/definitely/not' }), /is not a directory/);
  assert.throws(() => h.store.edit(job.id, { cwd: '' }), Invalid);
  assert.equal(h.store.get(job.id).cwd, h.cwd);
});

test('untrusted_cwd_warns_but_succeeds (warning code cwd_untrusted, per the job agent)', () => {
  const seen: [string, string][] = [];
  const h = harness({
    isTrusted: (agent, cwd) => {
      seen.push([agent, cwd]);
      return agent === 'claude';
    },
  });
  const trusted = h.store.create({ text: 'claude job', in: '1d', cwd: h.cwd });
  assert.deepEqual(trusted.warnings, []);
  assert.deepEqual(seen.at(-1), ['claude', h.cwd], 'a null agent means default_agent');

  const other = freshDir('untrusted-');
  const res = h.store.create({ text: 'codex job', in: '1d', cwd: other, agent: 'codex' });
  assert.equal(res.job.cwd, other);
  assert.equal(res.warnings.length, 1);
  assert.equal(res.warnings[0]?.code, 'cwd_untrusted');
  assert.match(res.warnings[0]?.message ?? '', /Codex has never run in .*folder-trust dialog/);

  const edited = h.store.edit(trusted.job.id, { agent: 'codex' });
  assert.equal(edited.warnings[0]?.code, 'cwd_untrusted');
  assert.deepEqual(h.store.edit(trusted.job.id, { agent: '' }).warnings, []);
});

test('editing_a_done_job_does_not_revive_it_unless_redated_into_the_future', () => {
  const h = harness();
  const job = h.add('finished');
  h.store.done(job.id);
  assert.equal(h.store.edit(job.id, { text: 'typo fixed' }).job.status, 'done');
  assert.equal(h.store.edit(job.id, { at: '2026-08-01 09:00' }).job.status, 'done');
  assert.equal(h.store.edit(job.id, { in: '2d' }).job.status, 'pending');
});

test('no_fields_is_an_error', () => {
  const h = harness();
  const job = h.add();
  assert.throws(
    () => h.store.edit(job.id, {}),
    (e: unknown) => e instanceof Invalid && /nothing to edit/.test(e.message),
  );
});

test('at_and_in_together_refused', () => {
  const h = harness();
  const job = h.add();
  assert.throws(
    () => h.store.edit(job.id, { at: '2026-11-05', in: '2d' }),
    (e: unknown) => e instanceof Invalid && /at most one/.test(e.message),
  );
});

test('editing_due_rephases_the_series', () => {
  const h = harness();
  const job = h.add('weekly', { every: '1w' });
  const res = h.store.edit(job.id, { at: '2026-09-07 07:30' });
  assert.equal(res.job.due, '2026-09-07T07:30:00');
  assert.equal(res.rephased, 'every 1w now runs from 07:30');
  assert.deepEqual(res.changed, ['due']);
  const oneOff = h.add('one-off');
  assert.equal(h.store.edit(oneOff.id, { in: '1d' }).rephased, null);
});

test('edit_of_due_every_or_tz_clears_retry_due', () => {
  const h = harness();
  const job = h.add('recurring', { every: '1d' });
  const retry = '2026-09-02T12:00:00';
  for (const patch of [{ in: '2d' }, { every: '2d' }, { tz: 'Europe/London' }]) {
    h.set(job.id, { retry_due: retry });
    assert.equal(h.store.edit(job.id, patch).job.retry_due, null, JSON.stringify(patch));
  }
  h.set(job.id, { retry_due: retry });
  assert.equal(h.store.edit(job.id, { text: 'other' }).job.retry_due, retry);
});

test('snooze_and_done_clear_retry_due', () => {
  const h = harness();
  const job = h.add('recurring', { every: '1d' });
  h.set(job.id, { retry_due: '2026-09-02T12:00:00' });
  assert.equal(h.store.snooze(job.id, '1d').retry_due, null);
  h.set(job.id, { retry_due: '2026-09-02T12:00:00' });
  assert.equal(h.store.done(job.id).retry_due, null);
});

test('snooze_base_is_max(due, now) and sets pending, clears claim and deferrals', () => {
  const h = harness();
  const job = h.add('snoozy');
  // Due in the future: snooze moves from due.
  assert.equal(h.store.snooze(job.id, '1d').due, '2026-09-05T10:00:00');
  // Overdue: snooze moves from now.
  h.clock.now = DateTime.fromISO('2026-09-10T14:30:00', { zone: ZONE });
  h.set(job.id, {
    status: 'done',
    claim_pid: process.pid,
    claim_at: h.clock.now.toISO(),
    deferrals: 4,
  });
  const after = h.store.snooze(job.id, '2h');
  assert.equal(after.due, '2026-09-10T16:30:00');
  assert.equal(after.status, 'pending');
  assert.equal(after.claim_pid, null);
  assert.equal(after.claim_at, null);
  assert.equal(after.deferrals, 0);
  assert.throws(() => h.store.snooze(job.id, 'soon'), /cannot parse duration/);
});

test("agent_field_validates ('claude'|'codex'|''→null)", () => {
  const h = harness();
  assert.throws(
    () => h.add('x', { agent: 'gemini' }),
    (e: unknown) => e instanceof Invalid && /unknown agent "gemini"/.test(e.message),
  );
  const job = h.add('x', { agent: 'codex' });
  assert.equal(job.agent, 'codex');
  assert.equal(h.store.edit(job.id, { agent: 'claude' }).job.agent, 'claude');
  assert.equal(h.store.edit(job.id, { agent: '' }).job.agent, null);
  h.store.edit(job.id, { agent: 'codex' });
  assert.equal(h.store.edit(job.id, { agent: null }).job.agent, null);
  assert.throws(() => h.store.edit(job.id, { agent: 'gemini' }), /unknown agent/);
});

test('nextFire_is_min_of_due_and_retry_due', () => {
  const h = harness();
  const job = h.add('recurring', { every: '1w' });
  assert.equal(h.store.nextFire(job).toMillis(), resolve(job.due, job.tz).toMillis());
  h.set(job.id, { retry_due: '2026-09-02T08:00:00' });
  const withRetry = h.store.get(job.id);
  assert.equal(naive(h.store.nextFire(withRetry)), '2026-09-02T08:00:00');
  h.set(job.id, { retry_due: '2026-10-02T08:00:00' });
  assert.equal(naive(h.store.nextFire(h.store.get(job.id))), job.due);
});

test('permission_mode_may_only_tighten', () => {
  const h = harness();
  // Claude's configured default is `auto`.
  assert.equal(h.add('stricter', { permission_mode: 'plan' }).permission_mode, 'plan');
  assert.equal(h.add('equal', { permission_mode: 'auto' }).permission_mode, 'auto');
  assert.throws(
    () => h.add('looser', { permission_mode: 'bypassPermissions' }),
    (e: unknown) => e instanceof Invalid && /a job may only tighten permissions/.test(e.message),
  );
  assert.throws(
    () => h.add('unknown', { permission_mode: 'read-only' }),
    (e: unknown) =>
      e instanceof Invalid && /unknown permission mode "read-only" for claude/.test(e.message),
  );
  // Codex's configured default is `approve-for-me`.
  assert.throws(
    () => h.add('codex looser', { agent: 'codex', permission_mode: 'bypass' }),
    /a job may only tighten permissions/,
  );

  const job = h.add('edited', { permission_mode: 'plan' });
  assert.throws(() => h.store.edit(job.id, { permission_mode: 'bypassPermissions' }), /tighten/);
  assert.equal(h.store.edit(job.id, { permission_mode: 'manual' }).job.permission_mode, 'manual');
  // Changing the agent re-validates the mode the job already has.
  assert.throws(
    () => h.store.edit(job.id, { agent: 'codex' }),
    (e: unknown) =>
      e instanceof Invalid && /unknown permission mode "manual" for codex/.test(e.message),
  );
  assert.equal(h.store.get(job.id).agent, null);
  const both = h.store.edit(job.id, { agent: 'codex', permission_mode: 'read-only' }).job;
  assert.equal(both.agent, 'codex');
  assert.equal(both.permission_mode, 'read-only');
  assert.equal(h.store.edit(job.id, { permission_mode: '' }).job.permission_mode, null);
});

// --- due selection -----------------------------------------------------------

test('awaiting_approval_jobs_are_never_selected_due', () => {
  const h = harness();
  const job = h.add('remote job');
  h.set(job.id, { status: 'awaiting_approval' });
  assert.deepEqual(h.store.selectDue(h.clock.now.plus({ days: 30 })), []);
  // Neither rescheduling nor snoozing approves it.
  assert.equal(h.store.edit(job.id, { in: '1d' }).job.status, 'awaiting_approval');
  assert.equal(h.store.snooze(job.id, '1d').status, 'awaiting_approval');
});

test('selectDue_excludes_claimed_deleted_done_and_jobs_with_a_running_run', () => {
  const h = harness();
  const later = h.add('later', { in: '3d' });
  const sooner = h.add('sooner', { in: '2d' });
  const retried = h.add('retried', { in: '4d', every: '1w' });
  h.set(retried.id, { retry_due: naive(h.clock.now.plus({ days: 1 })) });
  const ranBefore = h.add('ran before', { in: '5d' });
  insertRun(h.db, ranBefore.id, 'r1', 'nothing', '2026-09-01T09:05:00-04:00');
  const notYet = h.add('not yet', { in: '20d' });

  const claimed = h.add('claimed', { in: '1d' });
  h.store.claim(claimed.id, process.pid);
  const deleted = h.add('deleted', { in: '1d' });
  h.store.remove(deleted.id);
  const done = h.add('done', { in: '1d' });
  h.store.done(done.id);
  const running = h.add('running', { in: '1d' });
  insertRun(h.db, running.id, 'r2', 'running', null);

  const now = h.clock.now.plus({ days: 10 });
  assert.deepEqual(
    h.store.selectDue(now).map((j) => j.label),
    [retried.label, sooner.label, later.label, ranBefore.label],
  );
  assert.ok(!h.store.selectDue(now).some((j) => j.id === notYet.id));
  // The predicate is absolute: exactly at due counts.
  assert.deepEqual(
    h.store.selectDue(resolve(sooner.due, sooner.tz)).map((j) => j.id),
    [retried.id, sooner.id],
  );
});

// --- concurrency ---------------------------------------------------------------

test('concurrent_writers_do_not_lose_updates (two JobStore instances on one file)', async () => {
  const file = freshDbFile();
  const a = harness({ file });
  const b = harness({ file });
  const job = a.add('shared', { context: 'c0' });
  for (let i = 1; i <= 10; i++) {
    a.store.edit(job.id, { text: `text ${i}` });
    b.store.edit(job.id, { context: `context ${i}` });
  }
  const final = b.store.get(job.id);
  assert.equal(final.text, 'text 10');
  assert.equal(final.context, 'context 10');

  // A writer in another process holds the lock; an edit here waits for it
  // (busy_timeout) instead of failing, and both writes land. It holds for far
  // longer than the 200 ms checked below, because a busy CI machine can take a
  // while to see that it has started.
  const holder = spawn(
    process.execPath,
    [
      '-e',
      `const D = require('better-sqlite3');
       const db = new D(process.argv[1]);
       db.exec('BEGIN IMMEDIATE');
       db.prepare("UPDATE jobs SET workspace = 'from-other-process' WHERE id = ?").run(process.argv[2]);
       process.stdout.write('x');
       Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
       db.exec('COMMIT');`,
      file,
      job.id,
    ],
    { cwd: join(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'] },
  );
  await new Promise<void>((ok) => holder.stdout.once('data', () => ok()));
  const started = Date.now();
  a.store.edit(job.id, { label: 'after-wait' });
  assert.ok(Date.now() - started >= 200, 'the edit waited for the other writer');
  await new Promise((ok) => holder.once('exit', ok));
  const both = b.store.get(job.id);
  assert.equal(both.workspace, 'from-other-process');
  assert.equal(both.label, 'after-wait');
});

// --- prune ---------------------------------------------------------------------

test('prune tombstones done jobs whose last run ended over 90 days ago, and old briefs', () => {
  const h = harness();
  const now = h.clock.now;
  const old = h.add('old done');
  const recent = h.add('recent done');
  const noRuns = h.add('done without runs');
  const pending = h.add('old pending');
  for (const j of [old, recent, noRuns]) h.store.done(j.id);
  insertRun(h.db, old.id, 'o1', 'nothing', now.minus({ days: 200 }).toISO());
  insertRun(h.db, old.id, 'o2', 'nothing', now.minus({ days: 91 }).toISO());
  insertRun(h.db, recent.id, 'n1', 'nothing', now.minus({ days: 200 }).toISO());
  insertRun(h.db, recent.id, 'n2', 'nothing', now.minus({ days: 89 }).toISO());
  insertRun(h.db, pending.id, 'p1', 'nothing', now.minus({ days: 200 }).toISO());

  const briefs = paths().briefs;
  mkdirSync(briefs, { recursive: true });
  const stale = join(briefs, 'stale.md');
  const freshBrief = join(briefs, 'fresh.md');
  writeFileSync(stale, 'x');
  writeFileSync(freshBrief, 'x');
  const at = (days: number) => now.minus({ days }).toJSDate();
  utimesSync(stale, at(31), at(31));
  utimesSync(freshBrief, at(29), at(29));

  const res = h.store.prune(now);
  assert.deepEqual(res.tombstoned, [old.id]);
  assert.equal(res.briefsDeleted, 1);
  assert.equal(h.row(old.id).deleted_at, now.toISO({ suppressMilliseconds: true }));
  for (const j of [recent, noRuns, pending]) assert.equal(h.store.get(j.id).deleted_at, null);
  assert.ok(!existsSync(stale));
  assert.ok(existsSync(freshBrief));
  // Runs are kept as history.
  assert.deepEqual(h.db.raw.prepare('SELECT count(*) AS n FROM runs').get(), { n: 5 });
});

// --- log -----------------------------------------------------------------------

test('log appends timestamped lines and rotates past 1 MiB to the last 2000 lines', () => {
  const file = join(freshDir('log-'), 'cronbot.log');
  log('hello there', file);
  assert.match(readFileSync(file, 'utf8'), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2} hello there\n$/);
  const line = `${'x'.repeat(600)}\n`;
  writeFileSync(file, line.repeat(2000) + 'tail-a\n'.repeat(10));
  assert.ok(statSync(file).size > 1024 * 1024);
  rotateLog(file);
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 2000);
  assert.equal(lines.at(-1), 'tail-a');
  rotateLog(join(testRoot, 'missing', 'nothing.log'));
});

test('a trust check that throws is treated as trusted, after the job is saved', () => {
  const h = harness({
    isTrusted: () => {
      throw new Error('cannot read agent config');
    },
  });
  const res = h.store.create({ text: 'x', in: '1d', cwd: h.cwd });
  assert.deepEqual(res.warnings, []);
  assert.equal(h.store.get(res.job.id).id, res.job.id);
});

// --- finalizing a dispatch -------------------------------------------------------

test('finalizeDispatch: a defer counts up and reports exhaustion at 30, which finishes it as degraded', () => {
  const h = harness();
  const job = h.add('one off');
  const now = h.clock.now.plus({ days: 4 });
  let res = h.store.finalizeDispatch(job.id, 'defer', now);
  assert.equal(res.exhausted, false);
  assert.equal(res.job?.deferrals, 1);
  assert.equal(res.job?.status, 'pending');
  h.set(job.id, { deferrals: 29 });
  res = h.store.finalizeDispatch(job.id, 'defer', now);
  assert.equal(res.exhausted, true);
  assert.equal(res.job?.deferrals, 0);
  assert.equal(res.job?.status, 'done');
});

test('finalizeDispatch: a one-off stays pending only while its run is running', () => {
  const h = harness();
  const now = h.clock.now.plus({ days: 4 });
  for (const [outcome, status] of [
    ['running', 'pending'],
    ['skipped', 'done'],
    ['degraded', 'done'],
  ] as const) {
    const job = h.add(`one off ${outcome}`);
    h.set(job.id, { deferrals: 3 });
    const res = h.store.finalizeDispatch(job.id, outcome, now);
    assert.equal(res.job?.status, status, outcome);
    assert.equal(res.job?.deferrals, 0, outcome);
  }
});

test('finalizeDispatch: a series advances from the original due past now, keeping the time of day', () => {
  const h = harness();
  const job = h.add('weekly', { every: '1w' });
  h.set(job.id, { due: '2026-07-20T09:30:00' });
  const now = DateTime.fromISO('2026-09-01T10:00:00', { zone: ZONE });
  const res = h.store.finalizeDispatch(job.id, 'running', now);
  assert.equal(res.job?.due, '2026-09-07T09:30:00');
  assert.equal(res.job?.status, 'pending');
});

test('finalizeDispatch: a series past its until is done; a due retry is cleared, a future one kept', () => {
  const h = harness();
  const now = DateTime.fromISO('2026-09-01T10:00:00', { zone: ZONE });
  const ending = h.add('ending', { every: '1w', until: '2026-09-05' });
  h.set(ending.id, { due: '2026-09-01T09:00:00' });
  assert.equal(h.store.finalizeDispatch(ending.id, 'running', now).job?.status, 'done');

  const retried = h.add('retried', { every: '1w' });
  h.set(retried.id, { due: '2026-09-03T09:00:00', retry_due: '2026-09-01T08:00:00' });
  let job = h.store.finalizeDispatch(retried.id, 'running', now).job;
  assert.equal(job?.due, '2026-09-03T09:00:00');
  assert.equal(job?.retry_due, null);

  h.set(retried.id, { retry_due: '2026-09-02T08:00:00' });
  job = h.store.finalizeDispatch(retried.id, 'running', now).job;
  assert.equal(job?.retry_due, '2026-09-02T08:00:00');
});

test('finalizeDispatch: a tombstoned or missing job is left alone', () => {
  const h = harness();
  const job = h.add('gone');
  h.store.remove(job.id);
  assert.deepEqual(h.store.finalizeDispatch(job.id, 'skipped', h.clock.now), {
    job: null,
    exhausted: false,
  });
  assert.deepEqual(h.store.finalizeDispatch('j-nope', 'skipped', h.clock.now), {
    job: null,
    exhausted: false,
  });
});

// --- presets and preview -----------------------------------------------------

function errorOf(fn: () => unknown): { cls: string; message: string } {
  try {
    fn();
  } catch (e) {
    return { cls: (e as Error).constructor.name, message: (e as Error).message };
  }
  assert.fail('expected an error');
}

test('previewCreate rejects exactly what create rejects', () => {
  const h = harness();
  const base = { text: 'x', in: '1d', cwd: h.cwd, tz: ZONE };
  const bad = [
    { ...base, text: '' },
    { ...base, at: '2026-09-02 09:00' },
    { ...base, every: '30m' },
    { ...base, tz: 'Mars/Olympus' },
    { ...base, cwd: '' },
  ];
  for (const input of bad) {
    const fromCreate = errorOf(() => h.store.create(input));
    assert.equal(fromCreate.cls, 'Invalid', JSON.stringify(input));
    assert.deepEqual(
      errorOf(() => h.store.previewCreate(input)),
      fromCreate,
    );
  }
  assert.equal((h.db.raw.prepare('SELECT COUNT(*) AS n FROM jobs').get() as { n: number }).n, 0);
});

test('previewCreate inserts nothing', () => {
  const h = harness();
  const taken = h.add('daily standup');
  const { job, warnings } = h.store.previewCreate({
    text: 'daily standup',
    preset: 'next-9am',
    every: '1d',
    cwd: h.cwd,
    tz: ZONE,
  });
  assert.equal(job.id, 'preview');
  assert.equal(job.due, '2026-09-02T09:00:00');
  assert.equal(job.every, '1d');
  assert.equal(job.status, 'pending');
  assert.notEqual(job.label, taken.label);
  assert.deepEqual(warnings, []);
  const ids = h.db.raw.prepare('SELECT id FROM jobs').all() as { id: string }[];
  assert.deepEqual(
    ids.map((r) => r.id),
    [taken.id],
  );
});

test('create with preset tomorrow-9am uses the job tz', () => {
  const h = harness();
  // 10:00 in New York is 23:00 in Tokyo, so Tokyo's tomorrow is 09-02 there.
  const tokyo = h.add('tokyo', { in: undefined, preset: 'tomorrow-9am', tz: 'Asia/Tokyo' });
  assert.equal(tokyo.tz, 'Asia/Tokyo');
  assert.equal(tokyo.due, '2026-09-02T09:00:00');
  assert.equal(resolve(tokyo.due, tokyo.tz).toUTC().toISO(), '2026-09-02T00:00:00.000Z');
  const ny = h.add('ny', { in: undefined, preset: 'tomorrow-9am' });
  assert.equal(ny.due, '2026-09-02T09:00:00');
});

test('a preset with at or in is refused; without one the old messages stand', () => {
  const h = harness();
  const create = (extra: Record<string, unknown>) =>
    errorOf(() => h.store.create({ text: 'x', cwd: h.cwd, tz: ZONE, ...extra }));
  const only = 'pass only one of --at, --in or a preset';
  assert.deepEqual(create({ preset: 'in-1h', in: '1d' }), { cls: 'Invalid', message: only });
  assert.deepEqual(create({ preset: 'in-1h', at: '09:00' }), { cls: 'Invalid', message: only });
  assert.deepEqual(create({}), { cls: 'Invalid', message: 'pass exactly one of --at or --in' });
  assert.deepEqual(create({ preset: 'in-2h' }), {
    cls: 'Invalid',
    message:
      'unknown preset "in-2h". ' +
      'Use one of: in-1h, in-3h, in-1w, next-9am, tomorrow-9am, next-monday-9am',
  });

  const job = h.add('edited');
  const edit = (patch: Record<string, unknown>) => errorOf(() => h.store.edit(job.id, patch));
  assert.deepEqual(edit({ preset: 'in-1h', in: '1d' }), { cls: 'Invalid', message: only });
  assert.deepEqual(edit({ at: '09:00', in: '1d' }), {
    cls: 'Invalid',
    message: 'pass at most one of --at or --in',
  });
  const res = h.store.edit(job.id, { preset: 'in-1w' });
  assert.equal(res.job.due, '2026-09-08T10:00:00');
  assert.deepEqual(res.changed, ['due']);
});

test('previewEdit returns rephased and does not save', () => {
  const h = harness();
  const job = h.add('daily', { every: '1d' });
  const before = h.row(job.id);
  h.store.claim(job.id, process.pid);
  const res = h.store.previewEdit(job.id, { preset: 'next-monday-9am', text: 'weekly' });
  assert.equal(res.job.due, '2026-09-07T09:00:00');
  assert.equal(res.job.text, 'weekly');
  assert.equal(res.rephased, 'every 1d now runs from 09:00');
  assert.deepEqual(res.changed, ['text', 'due']);
  const after = h.row(job.id);
  assert.equal(after.due, before.due);
  assert.equal(after.text, before.text);
  assert.throws(() => h.store.previewEdit(job.id, {}), Invalid);
  assert.throws(() => h.store.previewEdit('j-nope', { text: 'x' }), NotFound);
});

// --- snoozeOccurrence --------------------------------------------------------

test('snoozeOccurrence on a daily 19:30 job keeps the series time', () => {
  const h = harness();
  const job = h.add('daily', { in: undefined, at: '19:30', every: '1d' });
  assert.equal(job.due, '2026-09-01T19:30:00');
  const until = DateTime.fromISO('2026-09-01T22:00:00', { zone: ZONE });
  const { job: snoozed, warnings } = h.store.snoozeOccurrence(job.id, until);
  assert.equal(snoozed.due, '2026-09-02T19:30:00');
  assert.equal(snoozed.retry_due, '2026-09-01T22:00:00');
  assert.deepEqual(warnings, []);
  assert.equal(h.row(job.id).retry_due, '2026-09-01T22:00:00');
  assert.equal(h.store.nextFire(snoozed).toISO(), until.toISO());

  // Snoozing again replaces the pending retry and leaves the series alone.
  const later = until.plus({ hours: 1 });
  const again = h.store.snoozeOccurrence(job.id, later).job;
  assert.equal(again.due, '2026-09-02T19:30:00');
  assert.equal(again.retry_due, '2026-09-01T23:00:00');
});

test('snoozeOccurrence on an overdue series skips to the first run after now', () => {
  const h = harness();
  const job = h.add('daily', { in: undefined, at: '19:30', every: '1d' });
  // Two days overdue, e.g. deferring while Herdr is down.
  h.set(job.id, { due: '2026-08-30T19:30:00' });
  const until = resolvePreset('in-1h', h.clock.now, ZONE);
  const { job: snoozed, warnings } = h.store.snoozeOccurrence(job.id, until);
  assert.equal(snoozed.due, '2026-09-01T19:30:00');
  assert.equal(snoozed.retry_due, '2026-09-01T11:00:00');
  assert.deepEqual(warnings, []);
  assert.equal(h.store.nextFire(snoozed).toISO(), until.toISO());

  // An older pending retry doesn't let the overdue series due survive.
  const stale = h.add('stale', { in: undefined, at: '19:30', every: '1d' });
  h.set(stale.id, { due: '2026-08-30T19:30:00', retry_due: '2026-08-30T08:00:00' });
  const restaled = h.store.snoozeOccurrence(stale.id, until).job;
  assert.equal(restaled.due, '2026-09-01T19:30:00');
  assert.equal(restaled.retry_due, '2026-09-01T11:00:00');
});

test('snoozeOccurrence on a one-off moves due', () => {
  const h = harness();
  const job = h.add('once');
  h.set(job.id, { deferrals: 3 });
  // The job's zone, not the instant's, writes the wall clock.
  const until = DateTime.fromISO('2026-09-05T16:00:00Z');
  const { job: snoozed, warnings } = h.store.snoozeOccurrence(job.id, until);
  assert.equal(snoozed.due, '2026-09-05T12:00:00');
  assert.equal(snoozed.retry_due, null);
  assert.equal(snoozed.deferrals, 0);
  assert.equal(snoozed.status, 'pending');
  assert.deepEqual(warnings, []);
});

test('snoozeOccurrence past later occurrences warns with the count', () => {
  const h = harness();
  const job = h.add('daily', { in: undefined, at: '19:30', every: '1d' });
  const { job: snoozed, warnings } = h.store.snoozeOccurrence(
    job.id,
    h.clock.now.plus({ weeks: 1 }),
  );
  assert.equal(snoozed.due, '2026-09-02T19:30:00');
  assert.equal(snoozed.retry_due, '2026-09-08T10:00:00');
  assert.deepEqual(warnings, [
    { code: 'warning', message: '6 scheduled run(s) of this series come before the snoozed one' },
  ]);
});

test('snoozeOccurrence when the skipped run was the last before until runs once then ends', () => {
  const h = harness();
  const job = h.add('ending', { in: undefined, at: '19:30', every: '1d', until: '2026-09-02' });
  const until = DateTime.fromISO('2026-09-01T22:00:00', { zone: ZONE });
  const { job: snoozed } = h.store.snoozeOccurrence(job.id, until);
  assert.equal(snoozed.due, '2026-09-01T22:00:00');
  assert.equal(snoozed.retry_due, null);
  assert.equal(snoozed.status, 'pending');
  const fired = h.store.finalizeDispatch(job.id, 'running', until.plus({ minutes: 1 })).job;
  assert.equal(fired?.status, 'done');
});

test('snoozeOccurrence of a run in a spring-forward gap skips to the next distinct run', () => {
  const h = harness();
  const job = h.add('hourly', { in: undefined, at: '2027-03-14 01:30', every: '1h' });
  const fired = DateTime.fromISO('2027-03-14T01:30:00', { zone: ZONE });
  h.clock.now = fired;
  const armed = h.store.finalizeDispatch(job.id, 'running', fired).job as Job;
  // The series is on wall 02:30, which reads as 03:30, and so does wall 03:30:
  // skipping the 03:30 run must land the series on 04:30, not on 03:30 again.
  assert.equal(armed.due, '2027-03-14T02:30:00');
  const until = DateTime.fromISO('2027-03-14T03:45:00', { zone: ZONE });
  const { job: snoozed, warnings } = h.store.snoozeOccurrence(job.id, until);
  assert.equal(snoozed.due, '2027-03-14T04:30:00');
  assert.equal(snoozed.retry_due, '2027-03-14T03:45:00');
  assert.deepEqual(warnings, []);
});

test('snoozeOccurrence refuses done, past times and claimed jobs', () => {
  const h = harness();
  const soon = h.clock.now.plus({ hours: 2 });

  const finished = h.add('finished');
  h.store.done(finished.id);
  assert.deepEqual(
    errorOf(() => h.store.snoozeOccurrence(finished.id, soon)),
    { cls: 'Invalid', message: "only a scheduled job's next run can be snoozed" },
  );

  const pending = h.add('pending');
  for (const when of [h.clock.now, h.clock.now.minus({ minutes: 1 })]) {
    assert.deepEqual(
      errorOf(() => h.store.snoozeOccurrence(pending.id, when)),
      {
        cls: 'Invalid',
        message: 'snooze time must be in the future',
      },
    );
  }

  assert.ok(h.store.claim(pending.id, process.pid));
  assert.throws(() => h.store.snoozeOccurrence(pending.id, soon), Claimed);
  assert.equal(h.row(pending.id).due, pending.due);
});

// --- kinds --------------------------------------------------------------------

test('a job is a check unless it is made as an ask', () => {
  const h = harness();
  assert.equal(h.add().kind, 'check');
  const ask = h.add('remind me to look at the deploy', { kind: 'ask' });
  assert.equal(ask.kind, 'ask');
  assert.equal(h.row(ask.id)['kind'], 'ask');
  assert.equal(h.store.get(ask.id).kind, 'ask');
});

test('an ask runs once: every and until are refused', () => {
  const h = harness();
  assert.throws(() => h.add('x', { kind: 'ask', every: '1d' }), Invalid);
  assert.throws(() => h.add('x', { kind: 'ask', until: '2026-12-01' }), Invalid);
  assert.throws(() => h.add('x', { kind: 'nope' }), Invalid);
});
