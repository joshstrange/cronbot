import { testRoot, testStateDir } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DateTime } from 'luxon';
import { loadConfig } from '../src/config.js';
import { type Db, openDb } from '../src/db.js';
import { Forbidden, Invalid, NotFound } from '../src/errors.js';
import { type Job, JobStore } from '../src/jobs.js';
import {
  applyReport,
  assertMayMutate,
  CLOSE_RETRY_MS,
  KILL_DELAY_MS,
  PROMOTE_HOLD_MINUTES,
  QUIET_CLOSE_BACKSTOP_MINUTES,
  type Report,
  type Run,
  isWaiting,
  RunStore,
} from '../src/runs.js';
import { advance, instant, naive } from '../src/time.js';

const ZONE = 'America/New_York';
const NOT_PROMOTED =
  'has not been promoted; an agent may only snooze this occurrence: ' +
  'cronbot report snooze <dur> --reason "…"';

let dbCount = 0;

interface Harness {
  db: Db;
  jobs: JobStore;
  runs: RunStore;
  clock: { now: DateTime };
  now: () => DateTime;
  oneOff(extra?: Record<string, unknown>): Job;
  recurring(extra?: Record<string, unknown>): Job;
  started(job: Job): Run;
  report(run: Run, r: Report): ReturnType<typeof applyReport>;
  jobRow(id: string): Job & { deleted_at: string | null };
  setRun(id: string, fields: Record<string, string | number | null>): void;
}

function harness(): Harness {
  dbCount += 1;
  const db = openDb(join(testStateDir, `runs-${dbCount}.db`));
  const clock = { now: DateTime.fromISO('2026-09-01T10:00:00', { zone: ZONE }) };
  const now = () => clock.now;
  const jobs = new JobStore(db, now, loadConfig());
  const runs = new RunStore(db, now);
  const cwd = mkdtempSync(join(testRoot, 'cwd-'));
  return {
    db,
    jobs,
    runs,
    clock,
    now,
    oneOff(extra = {}) {
      return jobs.create({ text: 'check the thing', in: '3d', cwd, tz: ZONE, ...extra }).job;
    },
    recurring(extra = {}) {
      return jobs.create({ text: 'weekly check', in: '3d', every: '1w', cwd, tz: ZONE, ...extra })
        .job;
    },
    started(job) {
      return runs.start(job, job.due, 'claude');
    },
    report(run, r) {
      return applyReport(db, now, run.id, r);
    },
    jobRow(id) {
      const row = db.raw.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Record<
        string,
        unknown
      >;
      return row as unknown as Job & { deleted_at: string | null };
    },
    setRun(id, fields) {
      const keys = Object.keys(fields);
      db.raw
        .prepare(`UPDATE runs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
        .run(...keys.map((k) => fields[k] ?? null), id);
    },
  };
}

// --- the run store -------------------------------------------------------------

test('start records a running run for the occurrence, with every field', () => {
  const h = harness();
  const job = h.oneOff();
  const run = h.runs.start(job, job.due, 'codex');
  assert.match(run.id, /^[0-9a-f]{8}$/);
  assert.deepEqual(run, {
    id: run.id,
    job_id: job.id,
    agent: 'codex',
    occurrence: job.due,
    started_at: '2026-09-01T14:00:00Z',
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
  });
  assert.deepEqual(h.runs.get(run.id), run);
  assert.equal(h.runs.start(job, job.due, 'claude', { consume: false }).consume, false);
});

test('get resolves a unique id prefix, and refuses unknown or ambiguous refs', () => {
  const h = harness();
  const job = h.oneOff();
  const run = h.started(job);
  assert.equal(h.runs.get(run.id.slice(0, 5)).id, run.id);
  assert.throws(() => h.runs.get('zzzzzzzz'), NotFound);
});

test('end records a dispatch-level end with its reason', () => {
  const h = harness();
  const job = h.recurring();
  const run = h.started(job);
  h.clock.now = h.clock.now.plus({ minutes: 1 });
  const ended = h.runs.end(run.id, 'degraded', 'tab could not open');
  assert.equal(ended.state, 'degraded');
  assert.equal(ended.reason, 'tab could not open');
  assert.equal(ended.ended_at, '2026-09-01T14:01:00Z');
  assert.throws(() => h.runs.end('nope', 'failed', 'x'), NotFound);
});

test('end of a non-consuming run records the end and leaves a one-off pending', () => {
  const h = harness();
  const job = h.oneOff();
  const run = h.runs.start(job, job.due, 'claude', { consume: false });
  const ended = h.runs.end(run.id, 'skipped', 'tab already open');
  assert.equal(ended.state, 'skipped');
  assert.equal(h.jobs.get(job.id).status, 'pending');
});

test('endIfRunning ends a running run, finishing a one-off, and returns it', () => {
  const h = harness();
  const job = h.oneOff();
  const run = h.started(job);
  h.clock.now = h.clock.now.plus({ minutes: 31 });
  const ended = h.runs.endIfRunning(run.id, 'no_report', 'no report in 30 min');
  assert.ok(ended);
  assert.equal(ended.state, 'no_report');
  assert.equal(ended.reason, 'no report in 30 min');
  assert.equal(ended.ended_at, '2026-09-01T14:31:00Z');
  assert.equal(h.jobs.get(job.id).status, 'done');
});

test('endIfRunning on a non-consuming run ends it but leaves the one-off pending', () => {
  const h = harness();
  const job = h.oneOff();
  const run = h.runs.start(job, job.due, 'claude', { consume: false });
  const ended = h.runs.endIfRunning(run.id, 'degraded', 'space is full');
  assert.equal(ended?.state, 'degraded');
  assert.equal(ended?.reason, 'space is full');
  assert.equal(h.jobs.get(job.id).status, 'pending');
});

test('endIfRunning leaves a run that already reported alone and returns null', () => {
  const h = harness();
  const job = h.recurring();
  const run = h.started(job);
  h.report(run, { outcome: 'nothing', reason: 'quiet week' });
  assert.equal(h.runs.endIfRunning(run.id, 'no_report', 'no report in 30 min'), null);
  const after = h.runs.get(run.id);
  assert.equal(after.state, 'nothing');
  assert.equal(after.reason, 'quiet week');
  assert.throws(() => h.runs.endIfRunning('nope', 'no_report', 'x'), NotFound);
});

test('claimPromotion: one claim at a time, none once promoted, a stale one taken over', () => {
  const h = harness();
  const run = h.started(h.oneOff());
  assert.equal(h.runs.claimPromotion(run.id), true);
  assert.equal(h.runs.claimPromotion(run.id), false, 'held');
  h.clock.now = h.clock.now.plus({ seconds: 301 });
  assert.equal(h.runs.claimPromotion(run.id), true, 'stale: its holder died');
  h.runs.releasePromotion(run.id);
  assert.equal(h.runs.get(run.id).promoting_at, null);
  assert.equal(h.runs.claimPromotion(run.id), true, 'released');
  h.runs.markPromoted(run.id);
  assert.equal(h.runs.get(run.id).promoting_at, null, 'promoting drops the claim');
  assert.equal(h.runs.claimPromotion(run.id), false, 'already promoted');
});

test('waitingToShow: unpromoted needs-you/no-report runs, and running ones with a deferred promotion', () => {
  const h = harness();
  const mk = (fields: Record<string, string | number | null>) => {
    const run = h.started(h.recurring({ text: `w${JSON.stringify(fields)}` }));
    h.setRun(run.id, { terminal: 't1', ...fields });
    return run.id;
  };
  const needs = mk({ state: 'needs_you' });
  const noReport = mk({ state: 'no_report' });
  const deferredFire = mk({ promote_deferrals: 1 });
  mk({ state: 'running' }); // hidden, nobody asked to show it
  mk({ state: 'needs_you', promoted_at: '2026-09-01T14:00:00Z' });
  mk({ state: 'needs_you', terminal: null });
  const gaveUp = mk({ state: 'needs_you' });
  assert.equal(h.runs.markGaveUp(gaveUp), true);
  assert.equal(h.runs.markGaveUp(gaveUp), false, 'once');
  // A held needs-you waits out its hold; one whose hold has passed is shown.
  const now = h.clock.now;
  mk({ state: 'needs_you', promote_after: instant(now.plus({ seconds: 1 })) });
  const holdPassed = mk({ state: 'needs_you', promote_after: instant(now) });
  assert.deepEqual(
    h.runs.waitingToShow(now).map((r) => r.id),
    [needs, noReport, deferredFire, holdPassed],
  );
});

test('discard deletes a run that never started anything', () => {
  const h = harness();
  const job = h.oneOff();
  const run = h.started(job);
  h.runs.discard(run.id);
  assert.deepEqual(h.runs.listForJob(job.id), []);
  assert.throws(() => h.runs.discard(run.id), NotFound);
});

test('listForJob is newest first; list filters by state and since; running lists open runs', () => {
  const h = harness();
  const a = h.recurring();
  const b = h.recurring({ text: 'other' });
  const r1 = h.started(a);
  h.clock.now = h.clock.now.plus({ hours: 1 });
  const r2 = h.started(b);
  h.clock.now = h.clock.now.plus({ hours: 1 });
  const r3 = h.started(a);
  h.runs.end(r1.id, 'skipped', 'tab already open');

  assert.deepEqual(
    h.runs.listForJob(a.id).map((r) => r.id),
    [r3.id, r1.id],
  );
  assert.deepEqual(
    h.runs.listForJob(a.id, 1).map((r) => r.id),
    [r3.id],
  );
  assert.deepEqual(
    h.runs.list().map((r) => r.id),
    [r3.id, r2.id, r1.id],
  );
  assert.deepEqual(
    h.runs.list({ state: 'skipped' }).map((r) => r.id),
    [r1.id],
  );
  assert.deepEqual(
    h.runs.list({ state: ['running', 'skipped'], limit: 2 }).map((r) => r.id),
    [r3.id, r2.id],
  );
  // `since` is an instant in any offset.
  assert.deepEqual(
    h.runs.list({ since: '2026-09-01T11:00:00-04:00' }).map((r) => r.id),
    [r3.id, r2.id],
  );
  assert.throws(() => h.runs.list({ since: 'yesterday' }), Invalid);
  assert.deepEqual(
    h.runs
      .running()
      .map((r) => r.id)
      .sort(),
    [r2.id, r3.id].sort(),
  );
});

test('setLaunch, setSession, markPromoted and bumpPromoteDeferral record dispatcher facts', () => {
  const h = harness();
  const run = h.started(h.oneOff());
  h.runs.setLaunch(run.id, {
    terminal: 'w1:t2',
    agent_name: 'cron-check-the-thing-09011000',
    tab_label: '⏰ check-the-thing',
    brief_path: '/home/test/briefs/x.md',
    session_id: null,
  });
  h.runs.setSession(run.id, 'sess-1');
  assert.equal(h.runs.bumpPromoteDeferral(run.id), 1);
  assert.equal(h.runs.bumpPromoteDeferral(run.id), 2);
  h.clock.now = h.clock.now.plus({ minutes: 2 });
  h.runs.markPromoted(run.id);
  h.clock.now = h.clock.now.plus({ minutes: 2 });
  h.runs.markPromoted(run.id); // a second promotion keeps the first time
  const got = h.runs.get(run.id);
  assert.equal(got.terminal, 'w1:t2');
  assert.equal(got.agent_name, 'cron-check-the-thing-09011000');
  assert.equal(got.tab_label, '⏰ check-the-thing');
  assert.equal(got.brief_path, '/home/test/briefs/x.md');
  assert.equal(got.session_id, 'sess-1');
  assert.equal(got.promote_deferrals, 2);
  assert.equal(got.promoted_at, '2026-09-01T14:02:00Z');
  assert.throws(() => h.runs.setSession('nope', 's'), NotFound);
  assert.throws(() => h.runs.markPromoted('nope'), NotFound);
  assert.throws(() => h.runs.bumpPromoteDeferral('nope'), NotFound);
});

// --- applyReport ------------------------------------------------------------------

test('needs_you_on_running: state needs_you, promotion held, recurring job untouched', () => {
  const h = harness();
  const job = h.recurring();
  const run = h.started(job);
  const out = h.report(run, { outcome: 'needs_you', summary: 'two PRs want review' });
  assert.equal(out.run.state, 'needs_you');
  assert.equal(out.run.summary, 'two PRs want review');
  assert.equal(out.run.ended_at, null, 'the agent carries on after needs-you');
  // Not shown yet: the agent reports before it writes its summary or asks.
  assert.deepEqual(out.effects, []);
  assert.equal(out.run.promote_after, instant(h.clock.now.plus({ minutes: PROMOTE_HOLD_MINUTES })));
  assert.deepEqual(out.job, job);
  assert.deepEqual(h.jobs.get(job.id), job);
});

test('a held needs-you is promoted by the agent waiting signal, once', () => {
  const h = harness();
  const run = h.started(h.recurring());
  const held = h.report(run, { outcome: 'needs_you', summary: 'pick a box' }).run;
  h.clock.now = h.clock.now.plus({ seconds: 12 });
  const out = h.report(run, { outcome: 'if_unreported', session_id: 'sess-1' });
  assert.deepEqual(out.effects, [{ kind: 'promote' }]);
  assert.deepEqual(out.run, { ...held, promote_after: null, session_id: 'sess-1' });
  assert.equal(out.run.reason, null, 'the agent did report; the hook only shows it');
  assert.equal(out.run.hook_reported, false);
  // A second signal (Stop after the question) finds nothing left to do.
  assert.deepEqual(h.report(run, { outcome: 'if_unreported' }).effects, []);
});

test('a repeated needs-you keeps the first hold', () => {
  const h = harness();
  const run = h.started(h.recurring());
  const first = h.report(run, { outcome: 'needs_you' }).run;
  h.clock.now = h.clock.now.plus({ minutes: 1 });
  const again = h.report(run, { outcome: 'needs_you', summary: 'more' });
  assert.deepEqual(again.effects, []);
  assert.equal(again.run.promote_after, first.promote_after);
});

test('a held needs-you taken back with nothing or snooze closes quietly, hold cleared', () => {
  const h = harness();
  const job = h.recurring();
  for (const second of [
    { outcome: 'nothing', reason: 'found it after all' },
    { outcome: 'snooze', for: '1d', reason: 'later' },
  ] as Report[]) {
    const run = h.started(job);
    h.report(run, { outcome: 'needs_you' });
    const out = h.report(run, second);
    assert.deepEqual(out.effects, [{ kind: 'closing' }]);
    assert.equal(out.run.promote_after, null);
    assert.ok(!h.runs.waitingToShow(h.clock.now.plus({ hours: 1 })).some((r) => r.id === run.id));
  }
});

test('nothing_on_running_oneoff: state nothing, ended_at set, job done, effects [closing]', () => {
  const h = harness();
  const job = h.oneOff();
  const run = h.started(job);
  h.clock.now = h.clock.now.plus({ minutes: 5 });
  const out = h.report(run, { outcome: 'nothing', reason: 'no new email since Tue' });
  assert.equal(out.run.state, 'nothing');
  assert.equal(out.run.reason, 'no new email since Tue');
  assert.equal(out.run.ended_at, '2026-09-01T14:05:00Z');
  assert.equal(out.job?.status, 'done');
  assert.equal(h.jobs.get(job.id).status, 'done');
  assert.deepEqual(out.effects, [{ kind: 'closing' }]);
  assert.equal(KILL_DELAY_MS, 1500);
});

test('nothing_on_running_recurring: job due unchanged (already advanced at dispatch), effects [closing]', () => {
  const h = harness();
  const job = h.recurring();
  const run = h.started(job);
  const out = h.report(run, { outcome: 'nothing', reason: 'quiet week' });
  assert.equal(out.run.state, 'nothing');
  assert.deepEqual(h.jobs.get(job.id), job);
  assert.equal(out.job?.status, 'pending');
  assert.deepEqual(out.effects, [{ kind: 'closing' }]);
});

test('snooze_oneoff_moves_due_to_now_plus_D: due = naive(now+1d), status pending, effects [closing]', () => {
  const h = harness();
  const job = h.oneOff();
  const run = h.started(job);
  const out = h.report(run, { outcome: 'snooze', for: '1d', reason: 'PR still in review' });
  const until = advance(h.clock.now, '1d');
  assert.equal(out.run.state, 'snoozed');
  assert.equal(out.run.reason, 'PR still in review');
  assert.equal(out.run.snooze_until, '2026-09-02T14:00:00Z');
  assert.notEqual(out.run.ended_at, null);
  assert.equal(out.job?.due, naive(until));
  assert.equal(out.job?.status, 'pending');
  assert.equal(out.job?.retry_due, null);
  assert.deepEqual(h.jobs.get(job.id), out.job);
  assert.deepEqual(out.effects, [{ kind: 'closing' }]);
});

test('the job a report returns has the shape JobStore returns, origin included', () => {
  const h = harness();
  const job = h.oneOff({ origin: { source: 'test', n: 1 } });
  const out = h.report(h.started(job), { outcome: 'snooze', for: '1d' });
  assert.deepEqual(out.job?.origin, { source: 'test', n: 1 });
  assert.deepEqual(out.job, h.jobs.get(job.id));
});

test('snooze_recurring_sets_retry_due_only: retry_due = now+1d, due unchanged', () => {
  const h = harness();
  const job = h.recurring();
  const run = h.started(job);
  const out = h.report(run, { outcome: 'snooze', for: '1d', reason: 'not yet' });
  assert.equal(out.job?.retry_due, naive(advance(h.clock.now, '1d')));
  assert.equal(out.job?.due, job.due);
  assert.equal(out.job?.status, 'pending');
  assert.equal(out.run.reason, 'not yet');
  assert.deepEqual(out.effects, [{ kind: 'closing' }]);
});

test('snooze_recurring_dropped_when_at_or_after_next_series_due', () => {
  const h = harness();
  // Next series occurrence is exactly now + 1d.
  const job = h.recurring({ in: '1d' });
  const run = h.started(job);
  const out = h.report(run, { outcome: 'snooze', for: '1d', reason: 'later' });
  assert.equal(out.job?.retry_due, null);
  assert.equal(out.job?.due, job.due);
  assert.ok(out.run.reason?.endsWith('(dropped: next scheduled run comes first)'));
  assert.ok(out.run.reason?.startsWith('later'));
  assert.equal(out.run.state, 'snoozed');

  // Strictly after, with an earlier retry_due already set: that is cleared too.
  const job2 = h.recurring({ in: '1d', text: 'second' });
  h.db.raw
    .prepare('UPDATE jobs SET retry_due = ? WHERE id = ?')
    .run('2026-09-01T12:00:00', job2.id);
  const out2 = h.report(h.started(job2), { outcome: 'snooze', for: '3d' });
  assert.equal(out2.job?.retry_due, null);
  assert.equal(out2.run.reason, '(dropped: next scheduled run comes first)');
});

test('snooze_requires_for: Invalid, and nothing is recorded', () => {
  const h = harness();
  const run = h.started(h.oneOff());
  assert.throws(() => h.report(run, { outcome: 'snooze' }), Invalid);
  assert.throws(() => h.report(run, { outcome: 'snooze', for: 'soon' }), Invalid);
  assert.throws(() => h.report(run, { outcome: 'bogus' } as unknown as Report), Invalid);
  assert.equal(h.runs.get(run.id).state, 'running');
});

test("if_unreported_on_running: state needs_you, reason 'agent stopped without reporting', effects [promote]", () => {
  const h = harness();
  const run = h.started(h.recurring());
  const out = h.report(run, { outcome: 'if_unreported' });
  assert.equal(out.run.state, 'needs_you');
  assert.equal(out.run.reason, 'agent stopped without reporting');
  assert.equal(out.run.hook_reported, true);
  assert.deepEqual(out.effects, [{ kind: 'promote' }]);
});

test('if_unreported_on_reported_run: no change, no effects', () => {
  const h = harness();
  const job = h.recurring();
  // A needs-you is shown by its if_unreported: see the held needs-you tests.
  for (const first of [
    { outcome: 'nothing', reason: 'quiet' },
    { outcome: 'snooze', for: '1d', reason: 'later' },
  ] as Report[]) {
    const run = h.started(job);
    const before = h.report(run, first);
    const jobBefore = h.jobRow(job.id);
    h.clock.now = h.clock.now.plus({ minutes: 1 });
    let out = h.report(run, { outcome: 'if_unreported' });
    // The Stop that ends a quiet run's turn closes it; the close stays
    // pending until the caller confirms the terminal gone.
    const retry = instant(h.clock.now.plus({ milliseconds: CLOSE_RETRY_MS }));
    assert.deepEqual(out.effects, [{ kind: 'kill', delayMs: 1500 }]);
    assert.deepEqual(out.run, { ...before.run, close_after: retry });
    h.runs.clearClose(run.id);
    out = h.report(run, { outcome: 'if_unreported' });
    assert.deepEqual(out.run, { ...before.run, close_after: null });
    assert.deepEqual(out.effects, []);
    assert.deepEqual(h.jobRow(job.id), jobBefore);
  }
});

test('if_unreported on a reported run fills in a missing session id and nothing else', () => {
  const h = harness();
  const run = h.started(h.recurring());
  h.report(run, { outcome: 'needs_you' });
  h.runs.markPromoted(run.id);
  const before = h.runs.get(run.id);
  const out = h.report(run, { outcome: 'if_unreported', session_id: 'sess-9' });
  assert.deepEqual(out.run, { ...before, session_id: 'sess-9' });
  assert.deepEqual(out.effects, []);
  const again = h.report(run, { outcome: 'if_unreported', session_id: 'sess-other' });
  assert.equal(again.run.session_id, 'sess-9');
});

test('reports_record_session_id_when_given', () => {
  const h = harness();
  const job = h.recurring();
  for (const r of [
    { outcome: 'needs_you' },
    { outcome: 'nothing' },
    { outcome: 'snooze', for: '1h' },
    { outcome: 'if_unreported' },
  ] as Report[]) {
    const run = h.started(job);
    const out = h.report(run, { ...r, session_id: `sess-${r.outcome}` });
    assert.equal(out.run.session_id, `sess-${r.outcome}`);
    assert.equal(h.runs.get(run.id).session_id, `sess-${r.outcome}`);
  }
  const quiet = h.report(h.started(job), { outcome: 'nothing' });
  assert.equal(quiet.run.session_id, null);
});

test('oneoff_done_on_needs_you_nothing_no_report: status done when run ends in those states', () => {
  const h = harness();
  for (const r of [
    { outcome: 'needs_you' },
    { outcome: 'nothing' },
    { outcome: 'if_unreported' },
  ] as Report[]) {
    const job = h.oneOff({ text: `one-off ${r.outcome}` });
    const out = h.report(h.started(job), r);
    assert.equal(out.job?.status, 'done', r.outcome);
    assert.equal(h.jobs.get(job.id).status, 'done', r.outcome);
  }
  // no_report comes from the dispatcher's timeout backstop.
  const timedOut = h.oneOff({ text: 'one-off no_report' });
  const run = h.runs.end(h.started(timedOut).id, 'no_report', 'agent did not report in 30 min');
  assert.equal(run.state, 'no_report');
  assert.equal(h.jobs.get(timedOut.id).status, 'done');
  // A dispatch-level failure is not one of those: the one-off stays pending.
  const failed = h.oneOff({ text: 'one-off failed' });
  h.runs.end(h.started(failed).id, 'failed', 'spawn failed');
  assert.equal(h.jobs.get(failed.id).status, 'pending');
  // A recurring job never finishes on a run outcome.
  const rec = h.recurring();
  h.report(h.started(rec), { outcome: 'needs_you' });
  assert.equal(h.jobs.get(rec.id).status, 'pending');
});

test('a non-consuming run never changes its job, whatever it ends in', () => {
  const h = harness();
  const cases: [string, (run: Run) => void][] = [
    ['needs_you', (run) => h.report(run, { outcome: 'needs_you' })],
    ['nothing', (run) => h.report(run, { outcome: 'nothing' })],
    ['if_unreported', (run) => h.report(run, { outcome: 'if_unreported' })],
    ['snooze', (run) => h.report(run, { outcome: 'snooze', for: '1d' })],
    ['no_report', (run) => h.runs.endIfRunning(run.id, 'no_report', 'timed out')],
    ['skipped', (run) => h.runs.end(run.id, 'skipped', 'tab already open')],
    ['degraded', (run) => h.runs.endIfRunning(run.id, 'degraded', 'gave up')],
  ];
  for (const [name, finish] of cases) {
    for (const job of [
      h.oneOff({ text: `once ${name}` }),
      h.recurring({ text: `every ${name}` }),
    ]) {
      const before = h.jobRow(job.id);
      const run = h.runs.start(job, job.due, 'claude', { consume: false });
      finish(run);
      assert.deepEqual(
        h.jobRow(job.id),
        before,
        `${name} on ${job.every ? 'recurring' : 'one-off'}`,
      );
    }
  }
  // The snooze is still recorded on the run.
  const job = h.recurring({ text: 'snoozed test' });
  const out = h.report(h.runs.start(job, job.due, 'claude', { consume: false }), {
    outcome: 'snooze',
    for: '1d',
  });
  assert.equal(out.run.state, 'snoozed');
  assert.equal(out.run.snooze_until, '2026-09-02T14:00:00Z');
  assert.equal(out.job?.retry_due, null);
});

// --- Review Focus 1: a report after promotion never kills ---------------------------

test('report_after_timeout_promotion: state nothing, effects [] (no kill)', () => {
  const h = harness();
  const job = h.recurring();
  const run = h.started(job);
  h.setRun(run.id, {
    state: 'no_report',
    promoted_at: '2026-09-01T14:30:00Z',
    reason: 'agent did not report in 30 min',
  });
  h.clock.now = h.clock.now.plus({ minutes: 40 });
  const out = h.report(run, { outcome: 'nothing', reason: 'checked, all quiet' });
  assert.equal(out.run.state, 'nothing');
  assert.equal(out.run.reason, 'checked, all quiet');
  assert.equal(out.run.promoted_at, '2026-09-01T14:30:00Z');
  assert.deepEqual(out.effects, []);
});

test('second_report_after_promotion_snooze_applies_without_kill', () => {
  const h = harness();
  const job = h.oneOff();
  const run = h.started(job);
  const first = h.report(run, { outcome: 'needs_you', summary: 'which branch?' });
  assert.deepEqual(first.effects, [], 'held until the agent waits');
  h.runs.markPromoted(run.id);
  h.clock.now = h.clock.now.plus({ minutes: 10 });
  const out = h.report(run, { outcome: 'snooze', for: '2d', reason: 'user said Thursday' });
  assert.equal(out.run.state, 'snoozed');
  assert.equal(
    out.run.summary,
    'which branch?',
    'an earlier summary survives a report without one',
  );
  assert.deepEqual(out.effects, []);
  assert.equal(out.job?.status, 'pending');
  assert.equal(out.job?.due, naive(advance(h.clock.now, '2d')));
  // A third report is recorded too, still without a kill.
  const third = h.report(run, { outcome: 'nothing', reason: 'done after all' });
  assert.equal(third.run.state, 'nothing');
  assert.deepEqual(third.effects, []);
});

test('a manual fire promotes at launch, so even a first nothing never kills', () => {
  const h = harness();
  const run = h.started(h.recurring());
  h.runs.markPromoted(run.id);
  assert.deepEqual(h.report(run, { outcome: 'nothing' }).effects, []);
  const run2 = h.started(h.recurring({ text: 'two' }));
  h.runs.markPromoted(run2.id);
  assert.deepEqual(h.report(run2, { outcome: 'if_unreported' }).effects, []);
  assert.deepEqual(h.report(h.runs.get(run2.id), { outcome: 'needs_you' }).effects, []);
});

test('a needs-you run whose promotion is still pending is killed by a later nothing', () => {
  const h = harness();
  const run = h.started(h.recurring());
  h.report(run, { outcome: 'needs_you' });
  // Promotion deferred (window closed); the agent then decides it was nothing.
  const out = h.report(run, { outcome: 'nothing', reason: 'resolved itself' });
  assert.deepEqual(out.effects, [{ kind: 'closing' }]);
  assert.notEqual(out.run.ended_at, null);
});

test('a quiet report arms the close: close_after = now + 5 min, effects [closing]', () => {
  const h = harness();
  assert.equal(QUIET_CLOSE_BACKSTOP_MINUTES, 5);
  const want = instant(h.clock.now.plus({ minutes: 5 }));
  for (const r of [{ outcome: 'nothing' }, { outcome: 'snooze', for: '1d' }] as Report[]) {
    const out = h.report(h.started(h.recurring()), r);
    assert.equal(out.run.close_after, want);
    assert.deepEqual(out.effects, [{ kind: 'closing' }]);
  }
});

test('the Stop report on a closing run yields kill and keeps the close pending a few seconds', () => {
  const h = harness();
  const run = h.started(h.recurring());
  h.report(run, { outcome: 'nothing', reason: 'quiet' });
  const out = h.report(run, { outcome: 'if_unreported', session_id: 's1' });
  assert.deepEqual(out.effects, [{ kind: 'kill', delayMs: 1500 }]);
  // Cleared only once the terminal is confirmed gone; a restart before then
  // leaves it for the next tick. Never before the hook has had its reply.
  assert.ok(CLOSE_RETRY_MS > KILL_DELAY_MS);
  assert.equal(out.run.close_after, instant(h.clock.now.plus({ milliseconds: CLOSE_RETRY_MS })));
  assert.equal(out.run.state, 'nothing');
  assert.equal(out.run.session_id, 's1');
});

test('a second Stop report while the close is pending yields kill again', () => {
  const h = harness();
  const run = h.started(h.recurring());
  h.report(run, { outcome: 'nothing' });
  h.report(run, { outcome: 'if_unreported' });
  const out = h.report(run, { outcome: 'if_unreported' });
  assert.deepEqual(out.effects, [{ kind: 'kill', delayMs: KILL_DELAY_MS }]);
  assert.notEqual(out.run.close_after, null);
});

test('a Stop report after the close was confirmed is a no-op', () => {
  const h = harness();
  const run = h.started(h.recurring());
  h.report(run, { outcome: 'nothing' });
  h.report(run, { outcome: 'if_unreported' });
  h.runs.clearClose(run.id);
  const out = h.report(run, { outcome: 'if_unreported' });
  assert.deepEqual(out.effects, []);
  assert.equal(out.run.close_after, null);
});

test('closeSoon sets close_after a few seconds out', () => {
  const h = harness();
  const run = h.started(h.recurring());
  h.report(run, { outcome: 'nothing' });
  h.runs.closeSoon(run.id);
  assert.equal(
    h.runs.get(run.id).close_after,
    instant(h.clock.now.plus({ milliseconds: CLOSE_RETRY_MS })),
  );
});

test('an explicit report while the close is pending is refused and changes nothing', () => {
  const h = harness();
  const job = h.recurring();
  const run = h.started(job);
  h.report(run, { outcome: 'nothing', reason: 'quiet' });
  const runBefore = h.runs.get(run.id);
  const jobBefore = h.jobRow(job.id);
  for (const r of [
    { outcome: 'needs_you' },
    { outcome: 'nothing' },
    { outcome: 'snooze', for: '1h' },
  ] as Report[]) {
    assert.throws(
      () => h.report(run, r),
      (e) => e instanceof Invalid && /already reported nothing; a run reports once/.test(e.message),
    );
  }
  assert.deepEqual(h.runs.get(run.id), runBefore);
  const jobAfter = h.jobRow(job.id);
  assert.equal(jobAfter.due, jobBefore.due);
  assert.equal(jobAfter.retry_due, jobBefore.retry_due);
  assert.equal(jobAfter.status, jobBefore.status);
});

test('a refused report names the outcome as the CLI spells it', () => {
  const h = harness();
  const run = h.started(h.recurring());
  h.report(run, { outcome: 'snooze', for: '1d' });
  assert.throws(
    () => h.report(run, { outcome: 'nothing' }),
    (e) => e instanceof Invalid && /already reported snooze; a run reports once/.test(e.message),
  );
});

test('a promoted run never arms a close', () => {
  const h = harness();
  const run = h.started(h.recurring());
  h.runs.markPromoted(run.id);
  const out = h.report(run, { outcome: 'nothing' });
  assert.deepEqual(out.effects, []);
  assert.equal(out.run.close_after, null);
});

test('closingDue returns only unpromoted runs past close_after, oldest first; clearClose removes one', () => {
  const h = harness();
  const a = h.started(h.recurring({ text: 'a' }));
  const b = h.started(h.recurring({ text: 'b' }));
  const c = h.started(h.recurring({ text: 'c' }));
  const d = h.started(h.recurring({ text: 'd' }));
  h.setRun(a.id, { close_after: '2026-09-01T14:03:00Z' });
  h.setRun(b.id, { close_after: '2026-09-01T14:01:00Z' });
  h.setRun(c.id, { close_after: '2026-09-01T14:09:00Z' });
  h.setRun(d.id, { close_after: '2026-09-01T14:02:00Z', promoted_at: '2026-09-01T14:00:30Z' });
  h.clock.now = h.clock.now.plus({ minutes: 5 });
  assert.deepEqual(
    h.runs.closingDue(h.now()).map((r) => r.id),
    [b.id, a.id],
  );
  h.runs.clearClose(b.id);
  assert.equal(h.runs.get(b.id).close_after, null);
  assert.deepEqual(
    h.runs.closingDue(h.now()).map((r) => r.id),
    [a.id],
  );
});

test('a report on an ended, unpromoted run is recorded and yields no effects', () => {
  const h = harness();
  const run = h.started(h.recurring());
  h.runs.end(run.id, 'skipped', 'tab already open');
  const out = h.report(run, { outcome: 'nothing', reason: 'late' });
  assert.equal(out.run.state, 'nothing');
  assert.equal(out.run.reason, 'late');
  assert.deepEqual(out.effects, []);
  const again = h.report(run, { outcome: 'needs_you' });
  assert.equal(again.run.state, 'needs_you');
  assert.deepEqual(again.effects, []);
});

// --- Review Focus 2: deleted or edited while running -------------------------------

test('report_on_tombstoned_job_records_and_has_no_job_effects', () => {
  const h = harness();
  const job = h.oneOff();
  const run = h.started(job);
  h.jobs.remove(job.id);
  const before = h.jobRow(job.id);
  const out = h.report(run, { outcome: 'nothing', reason: 'quiet' });
  assert.equal(out.run.state, 'nothing');
  assert.equal(out.job, null);
  assert.deepEqual(h.jobRow(job.id), before, 'the tombstoned row is not touched');
  assert.equal(before.status, 'pending');
  // The terminal is still a live hidden agent, so it is still closed.
  assert.deepEqual(out.effects, [{ kind: 'closing' }]);
});

test('snooze_report_on_deleted_job_changes_nothing_on_job', () => {
  const h = harness();
  for (const job of [h.oneOff(), h.recurring()]) {
    const run = h.started(job);
    h.jobs.remove(job.id);
    const before = h.jobRow(job.id);
    const out = h.report(run, { outcome: 'snooze', for: '1d', reason: 'later' });
    assert.equal(out.run.state, 'snoozed');
    assert.equal(out.job, null);
    assert.deepEqual(h.jobRow(job.id), before);
  }
});

test('a report on a job edited mid-run applies to the edited job', () => {
  const h = harness();
  const job = h.recurring();
  const run = h.started(job);
  const edited = h.jobs.edit(job.id, { text: 'renamed', at: '2026-09-10 08:00' }).job;
  const out = h.report(run, { outcome: 'snooze', for: '1d' });
  assert.equal(out.job?.text, 'renamed');
  assert.equal(out.job?.due, edited.due);
  assert.equal(out.job?.retry_due, naive(advance(h.clock.now, '1d')));
  // An edit of due after that clears the retry, as any schedule change does.
  assert.equal(h.jobs.edit(job.id, { in: '2d' }).job.retry_due, null);
});

// --- the series guard ------------------------------------------------------------------

test('assertMayMutate: no run ref is fine', () => {
  const h = harness();
  const job = h.oneOff();
  h.started(job);
  assert.doesNotThrow(() => assertMayMutate(h.db, undefined, job.id, 'snooze'));
  assert.doesNotThrow(() => assertMayMutate(h.db, '', job.id, 'snooze'));
});

test('assertMayMutate: an unpromoted run of the same job is Forbidden for snooze/edit/done/rm', () => {
  const h = harness();
  const job = h.oneOff();
  const run = h.started(job);
  for (const verb of ['snooze', 'edit', 'done', 'rm']) {
    assert.throws(
      () => assertMayMutate(h.db, run.id, job.id, verb),
      (e: unknown) =>
        e instanceof Forbidden && e.message === `run ${run.id} ${NOT_PROMOTED}` && e.status === 403,
    );
  }
  // Still refused after the run reported, while it was never promoted.
  h.report(run, { outcome: 'nothing' });
  assert.throws(() => assertMayMutate(h.db, run.id, job.id, 'edit'), Forbidden);
});

test('assertMayMutate: a promoted run may change its job', () => {
  const h = harness();
  const job = h.recurring();
  const run = h.started(job);
  h.runs.markPromoted(run.id);
  for (const verb of ['snooze', 'edit', 'done', 'rm']) {
    assert.doesNotThrow(() => assertMayMutate(h.db, run.id, job.id, verb));
  }
});

test('assertMayMutate: a run of a different job, or an unknown run, does not guard this job', () => {
  const h = harness();
  const mine = h.oneOff();
  const other = h.oneOff({ text: 'other job' });
  const run = h.started(other);
  assert.doesNotThrow(() => assertMayMutate(h.db, run.id, mine.id, 'edit'));
  assert.doesNotThrow(() => assertMayMutate(h.db, 'deadbeef', mine.id, 'edit'));
});

// --- waiting, paging and summaries ---------------------------------------------

function fixture(h: Harness) {
  const job = h.oneOff();
  const mk = (fields: Record<string, string | number | null>) => {
    const run = h.runs.start(job, job.due, 'claude');
    if (Object.keys(fields).length > 0) h.setRun(run.id, fields);
    h.clock.now = h.clock.now.plus({ minutes: 1 });
    return h.runs.get(run.id);
  };
  return { job, mk };
}

test('waiting includes promoted and needs_you runs', () => {
  const h = harness();
  const { mk } = fixture(h);
  const promoted = mk({ promoted_at: '2026-09-01T14:00:00Z' });
  const needs = mk({ state: 'needs_you' });
  mk({});
  mk({ state: 'nothing' });
  assert.deepEqual(
    h.runs.waiting().map((r) => r.id),
    [needs.id, promoted.id],
  );
});

test('waiting excludes acknowledged, tab-closed and legacy runs', () => {
  const h = harness();
  const { mk } = fixture(h);
  const kept = mk({ state: 'needs_you' });
  mk({ state: 'needs_you', acknowledged_at: '2026-09-01T15:00:00Z' });
  mk({ state: 'needs_you', tab_closed_at: '2026-09-01T15:00:00Z' });
  mk({ state: 'needs_you', legacy: 1 });
  mk({ promoted_at: '2026-09-01T14:00:00Z', terminal: null, legacy: 1 });
  assert.deepEqual(
    h.runs.waiting().map((r) => r.id),
    [kept.id],
  );
});

test('isWaiting agrees with waiting() for every fixture run', () => {
  const h = harness();
  const { mk } = fixture(h);
  mk({ state: 'needs_you' });
  mk({ state: 'needs_you', acknowledged_at: '2026-09-01T15:00:00Z' });
  mk({ state: 'needs_you', tab_closed_at: '2026-09-01T15:00:00Z' });
  mk({ state: 'needs_you', legacy: 1 });
  mk({ promoted_at: '2026-09-01T14:00:00Z', legacy: 1 });
  mk({ promoted_at: '2026-09-01T14:00:00Z' });
  mk({ state: 'nothing' });
  mk({});
  const waiting = new Set(h.runs.waiting().map((r) => r.id));
  const every = h.runs.list({ limit: 100 });
  assert.equal(every.length, 8);
  for (const run of every) assert.equal(isWaiting(run), waiting.has(run.id), run.id);
});

test('waitingWithTab needs a promotion and a terminal', () => {
  const h = harness();
  const { mk } = fixture(h);
  const shown = mk({ promoted_at: '2026-09-01T14:00:00Z', terminal: 't1' });
  mk({ promoted_at: '2026-09-01T14:00:00Z' });
  mk({ state: 'needs_you', terminal: 't2' });
  assert.deepEqual(
    h.runs.waitingWithTab().map((r) => r.id),
    [shown.id],
  );
});

test('list filters by job and pages with before', () => {
  const h = harness();
  const { job, mk } = fixture(h);
  const other = h.recurring();
  h.runs.start(other, other.due, 'claude');
  const ids = [1, 2, 3, 4, 5].map(() => mk({}).id);
  const newest = ids.slice().reverse();
  const page1 = h.runs.list({ job: job.id, limit: 2 });
  assert.deepEqual(
    page1.map((r) => r.id),
    newest.slice(0, 2),
  );
  const page2 = h.runs.list({ job: job.id, limit: 2, before: page1[1]?.id as string });
  assert.deepEqual(
    page2.map((r) => r.id),
    newest.slice(2, 4),
  );
  const page3 = h.runs.list({ job: job.id, limit: 2, before: page2[1]?.id as string });
  assert.deepEqual(
    page3.map((r) => r.id),
    newest.slice(4),
  );
});

test('list pages across runs sharing a started_at', () => {
  const h = harness();
  const job = h.oneOff();
  const ids = [1, 2, 3].map(() => h.runs.start(job, job.due, 'claude').id).reverse();
  const first = h.runs.list({ limit: 1 });
  assert.deepEqual(
    h.runs.list({ before: first[0]?.id as string }).map((r) => r.id),
    ids.slice(1),
  );
});

test('list with an unknown before is NotFound', () => {
  const h = harness();
  assert.throws(() => h.runs.list({ before: 'deadbeef' }), NotFound);
});

test('list until is exclusive', () => {
  const h = harness();
  const { mk } = fixture(h);
  const a = mk({});
  const b = mk({});
  assert.deepEqual(
    h.runs.list({ until: b.started_at }).map((r) => r.id),
    [a.id],
  );
});

test('summary counts by state and returns the newest 30 states', () => {
  const h = harness();
  const { job, mk } = fixture(h);
  for (let i = 0; i < 35; i++) mk({ state: i % 5 === 0 ? 'failed' : 'nothing' });
  mk({ state: 'needs_you' });
  const s = h.runs.summary(job.id);
  assert.deepEqual(s.counts, { failed: 7, nothing: 28, needs_you: 1 });
  assert.equal(s.last.length, 30);
  assert.equal(s.last[0], 'needs_you');
  assert.equal(h.runs.summary(job.id, 2).last.length, 2);
  assert.deepEqual(h.runs.summary('nojob'), { counts: {}, last: [] });
});

test('acknowledge keeps the first timestamp', () => {
  const h = harness();
  const { mk } = fixture(h);
  const run = mk({ state: 'needs_you' });
  const first = h.runs.acknowledge(run.id);
  assert.equal(first.acknowledged_at, '2026-09-01T14:01:00Z');
  h.clock.now = h.clock.now.plus({ hours: 1 });
  assert.equal(h.runs.acknowledge(run.id).acknowledged_at, '2026-09-01T14:01:00Z');
  assert.equal(h.runs.waiting().length, 0);
  assert.throws(() => h.runs.acknowledge('deadbeef'), NotFound);
});

test('markTabClosed takes a run off waiting and keeps the first time', () => {
  const h = harness();
  const { mk } = fixture(h);
  const run = mk({ state: 'needs_you' });
  h.runs.markTabClosed(run.id);
  const at = h.runs.get(run.id).tab_closed_at;
  assert.equal(at, '2026-09-01T14:01:00Z');
  h.clock.now = h.clock.now.plus({ hours: 1 });
  h.runs.markTabClosed(run.id);
  assert.equal(h.runs.get(run.id).tab_closed_at, at);
  assert.equal(h.runs.waiting().length, 0);
});
