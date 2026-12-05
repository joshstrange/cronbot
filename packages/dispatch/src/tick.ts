import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DateTime } from 'luxon';
import { Claimed, Forbidden, type Job, MAX_DEFERRALS, paths, type Run } from '@cronbot/core';
import { setupPath } from '@cronbot/platform';
import type { Ctx } from './ctx.js';
import { degrade } from './degrade.js';
import { drainInbox } from './inbox.js';
import {
  agentFor,
  agentNotFound,
  agentProgram,
  cwdFor,
  hcNameFor,
  launch,
  type LaunchResult,
  permissionModeFor,
  recordEnd,
  tabLabelFor,
} from './launch.js';
import {
  closeQuietRun,
  errorText,
  isTransient,
  promote,
  type PromoteOutcome,
  type SpaceCache,
} from './promote.js';

/** Jobs launched per tick; the rest roll forward. */
export const MAX_LAUNCHES_PER_TICK = 3;
/** Runs open at once (hidden or shown) before a tick launches nothing. */
export const MAX_RUNNING = 6;
/** A `running` run this old has not reported: the timeout backstop takes over. */
export const RUN_TIMEOUT_MINUTES = 30;
export const NO_REPORT_REASON = `no report after ${RUN_TIMEOUT_MINUTES} min`;

export interface TickReport {
  /** Another tick holds the lock; this one did nothing. */
  busy: boolean;
  dryRun: boolean;
  /** Runs the timeout backstop ended as `no_report`, and what became of each. */
  timedOut: { runId: string; jobId: string; action: PromoteOutcome | 'ended' }[];
  /** Promotions retried for runs still waiting to be shown. */
  promotions: { runId: string; outcome: PromoteOutcome }[];
  dispatched: {
    jobId: string;
    outcome: LaunchResult['outcome'];
    runId: string | null;
    detail: string;
  }[];
  /** What a dry run would do, one line each (also printed). */
  lines: string[];
}

export interface TickOptions {
  now?: DateTime;
  dryRun?: boolean;
  /** Where a dry run prints. Default: stdout. */
  print?: (line: string) => void;
}

export interface FireOptions {
  /** Launch hidden, like a scheduled run, instead of promoting at once. */
  quiet?: boolean;
  /** Count this as the job's dispatch: claim it and finalize it as a tick would. */
  consume?: boolean;
  now?: DateTime;
}

function emptyReport(dryRun: boolean): TickReport {
  return { busy: false, dryRun, timedOut: [], promotions: [], dispatched: [], lines: [] };
}

/**
 * A non-blocking exclusive lock on `file`, or null when another process (or
 * connection) holds it. SQLite's own file lock, so the OS drops it when its
 * holder dies and a crashed tick can never wedge the next one.
 */
export function tryLock(file: string): (() => void) | null {
  mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file, { timeout: 0 });
  try {
    db.exec('BEGIN EXCLUSIVE');
  } catch (e) {
    db.close();
    if ((e as { code?: string }).code === 'SQLITE_BUSY') return null;
    throw e;
  }
  return () => {
    try {
      db.exec('ROLLBACK');
    } finally {
      db.close();
    }
  };
}

/**
 * Apply a dispatch's outcome to its job (deferral count, series, retry,
 * one-off status). Deferrals that run out degrade the job once, recorded as
 * a `degraded` run, and the result says so.
 */
async function finalize(
  job: Job,
  res: LaunchResult,
  now: DateTime,
  ctx: Ctx,
): Promise<LaunchResult> {
  const { exhausted } = ctx.jobs.finalizeDispatch(job.id, res.outcome, now);
  if (res.outcome !== 'defer') return res;
  if (!exhausted) {
    ctx.log(`defer ${job.id}: ${res.detail}`);
    return res;
  }
  ctx.log(`${job.id} exhausted ${MAX_DEFERRALS} deferrals, degrading`);
  const detail = `deferrals exhausted: ${res.detail}`;
  // The job is already finalized; this run is only the record.
  const run = recordEnd(job, 'degraded', detail, ctx, true);
  await degrade(job, run, detail, ctx);
  return { outcome: 'degraded', run, detail };
}

async function launchSafely(
  job: Job,
  now: DateTime,
  ctx: Ctx,
  opts: Parameters<typeof launch>[3],
): Promise<LaunchResult> {
  try {
    return await launch(job, now, ctx, opts);
  } catch (e) {
    // Never lose the batch over one job.
    const detail = `unexpected: ${errorText(e)}`;
    await degrade(job, null, detail, ctx);
    return { outcome: 'degraded', detail };
  }
}

function isOlderThan(run: Run, cutoff: DateTime): boolean {
  const started = DateTime.fromISO(run.started_at, { setZone: true });
  return started.isValid && started <= cutoff;
}

function jobOf(ctx: Ctx, id: string): Job | null {
  try {
    return ctx.jobs.get(id);
  } catch {
    return null;
  }
}

/**
 * The timeout backstop (spec §8.4) for one run: it becomes `no_report`
 * (finishing a one-off the run consumes), unless a report landed first. An
 * unpromoted run is then promoted while its terminal lives, or degraded once
 * it is gone. A promoted run was already shown, so it only gets its state.
 */
async function backstop(
  run: Run,
  live: Set<string>,
  ctx: Ctx,
  spaces: SpaceCache,
): Promise<TickReport['timedOut'][number] | null> {
  const ended = ctx.runs.endIfRunning(run.id, 'no_report', NO_REPORT_REASON);
  if (ended === null) return null;
  const entry = { runId: run.id, jobId: run.job_id };
  ctx.log(`run ${run.id} of ${run.job_id}: ${NO_REPORT_REASON}`);
  if (ended.promoted_at !== null) return { ...entry, action: 'ended' };
  if (ended.terminal !== null && live.has(ended.terminal)) {
    return { ...entry, action: await promote(run.id, ctx, { spaces }) };
  }
  await surfaceDead(ended, `${NO_REPORT_REASON} and its terminal is gone`, ctx);
  return { ...entry, action: 'degraded' };
}

/**
 * A run waiting to be shown whose terminal is gone (herdr-core restarted, the
 * machine rebooted) can never be shown: degrade it once, so it is not silent.
 */
async function surfaceDead(run: Run, reason: string, ctx: Ctx): Promise<boolean> {
  if (!ctx.runs.markGaveUp(run.id)) return false;
  const job = jobOf(ctx, run.job_id);
  if (job !== null) await degrade(job, run, reason, ctx);
  return true;
}

function deadReason(run: Run): string {
  if (run.state === 'needs_you') {
    return `needs you${run.reason ? ` (${run.reason})` : ''}, but its terminal is gone`;
  }
  return `${run.reason ?? NO_REPORT_REASON}, and its terminal is gone`;
}

async function tickLocked(ctx: Ctx, now: DateTime): Promise<TickReport> {
  const report = emptyReport(false);
  // Reports mailed while the server was down (or unreachable from an agent's
  // sandbox) land before the backstop could time their runs out.
  await drainInbox(ctx);
  // Quiet runs whose Stop report never came, or whose kill was lost (to a
  // restart, or a hc failure). One not confirmed closed waits for the next tick.
  for (const run of ctx.runs.closingDue(now)) await closeQuietRun(run, ctx);
  ctx.jobs.clearStaleClaims();
  const spaces: SpaceCache = new Map();

  const cutoff = now.minus({ minutes: RUN_TIMEOUT_MINUTES });
  const overdue = ctx.runs.running().filter((run) => isOlderThan(run, cutoff));
  const waiting = () => ctx.runs.waitingToShow(now);
  const withTab = ctx.runs.waitingWithTab();
  // Only ask hc which terminals live when some run needs the answer.
  let live: Set<string> | null = null;
  if (overdue.length > 0 || waiting().length > 0 || withTab.length > 0) {
    try {
      live = new Set((await ctx.herdr.terminals({ cronbot: '1' })).map((t) => t.address));
    } catch (e) {
      // Without hc nothing can be told alive or dead; the backstop waits a tick.
      ctx.log(`tick: cannot list terminals, promotions wait: ${errorText(e)}`);
    }
  }
  if (live !== null) {
    // A shown run whose tab is gone no longer waits on the user. Only a
    // successful listing proves a tab gone; a hc failure stamps nothing.
    for (const run of withTab) {
      if (run.terminal !== null && !live.has(run.terminal)) ctx.runs.markTabClosed(run.id);
    }
    const handled = new Set<string>();
    for (const run of overdue) {
      const res = await backstop(run, live, ctx, spaces);
      if (res === null) continue;
      handled.add(run.id);
      report.timedOut.push(res);
    }
    for (const run of waiting()) {
      if (handled.has(run.id)) continue;
      if (!live.has(run.terminal as string)) {
        // A still-running one is the backstop's to settle when it times out.
        if (run.state === 'running') continue;
        if (await surfaceDead(run, deadReason(run), ctx)) {
          report.promotions.push({ runId: run.id, outcome: 'degraded' });
        }
        continue;
      }
      report.promotions.push({ runId: run.id, outcome: await promote(run.id, ctx, { spaces }) });
    }
  }

  const room = Math.min(MAX_LAUNCHES_PER_TICK, MAX_RUNNING - ctx.runs.running().length);
  const due = room > 0 ? ctx.jobs.selectDue(now).slice(0, room) : [];
  const claimed = due.filter((job) => ctx.jobs.claim(job.id, process.pid));
  try {
    if (claimed.length > 0) {
      ctx.log(`dispatching ${claimed.length}: ${claimed.map((j) => j.id).join(', ')}`);
    }
    for (const job of claimed) {
      let res = await launchSafely(job, now, ctx, { promote: false, consume: true });
      res = await finalize(job, res, now, ctx);
      ctx.log(`${job.id} -> ${res.outcome} ${res.detail}`);
      report.dispatched.push({
        jobId: job.id,
        outcome: res.outcome,
        runId: res.run?.id ?? null,
        detail: res.detail,
      });
    }
    ctx.jobs.prune(now);
  } finally {
    for (const job of claimed) ctx.jobs.release(job.id);
  }
  return report;
}

/** What a tick would do, read-only: no lock, no writes, no launches. */
async function dryRun(ctx: Ctx, now: DateTime, print: (line: string) => void): Promise<TickReport> {
  const report = emptyReport(true);
  const say = (line: string) => {
    report.lines.push(line);
    print(line);
  };
  say(`now: ${now.toISO({ suppressMilliseconds: true })}`);
  const running = ctx.runs.running();
  const cutoff = now.minus({ minutes: RUN_TIMEOUT_MINUTES });
  for (const run of running) {
    if (isOlderThan(run, cutoff)) say(`  would time out run ${run.id} of ${run.job_id}`);
  }
  const room = Math.max(0, Math.min(MAX_LAUNCHES_PER_TICK, MAX_RUNNING - running.length));
  const due = ctx.jobs.selectDue(now);
  if (due.length === 0) {
    say('nothing due.');
    return report;
  }
  say(`${due.length} due, would dispatch ${Math.min(due.length, room)} this run:`);
  for (const job of due.slice(0, room)) {
    const agent = agentFor(job, ctx.config);
    const { cwd, note } = cwdFor(job);
    const tabLabel = tabLabelFor(job, now, ctx.config);
    let trusted = true;
    try {
      trusted = ctx.agents(agent).isTrusted(cwd);
    } catch {
      // As in launch: a check that cannot tell does not refuse.
    }
    if (!trusted) {
      say(`  would DEGRADE ${job.id}: ${cwd} is not trusted by ${agent}`);
      continue;
    }
    if (agentProgram(agent, ctx.config) === null) {
      say(`  would DEGRADE ${job.id}: ${agentNotFound(agent, ctx.config)}`);
      continue;
    }
    try {
      const open = [
        ...(await ctx.herdr.terminals({ cronbot: '1', 'cronbot.tab': tabLabel })),
        ...(await ctx.herdr.terminals({ remind: '1', 'remind.tab': tabLabel })),
      ];
      if (open[0]) {
        say(`  would SKIP ${job.id}: tab already open (${open[0].address})`);
        continue;
      }
    } catch (e) {
      say(`  would ${isTransient(e) ? 'DEFER' : 'DEGRADE'} ${job.id}: ${errorText(e)}`);
      continue;
    }
    say(`  would fire ${job.id}`);
    say(`    agent      ${agent} (${permissionModeFor(job, ctx.config)})`);
    say(`    tab label  ${tabLabel}`);
    say(`    cwd        ${cwd}${note ? ' (original directory is gone)' : ''}`);
    say(`    hc name    ${hcNameFor(job.label, now)}`);
  }
  return report;
}

/**
 * One dispatcher pass (spec §8): drain the report mailbox, clear stale claims, run the timeout
 * backstop, retry pending promotions, then launch due jobs hidden, up to
 * MAX_LAUNCHES_PER_TICK and while fewer than MAX_RUNNING runs are open, and
 * finalize each. A tick already running elsewhere makes this one a silent
 * no-op (`busy`).
 */
export async function tick(ctx: Ctx, opts: TickOptions = {}): Promise<TickReport> {
  setupPath();
  const now = opts.now ?? ctx.clock();
  if (opts.dryRun) {
    return dryRun(ctx, now, opts.print ?? ((line) => process.stdout.write(`${line}\n`)));
  }
  const release = tryLock(join(paths().stateDir, 'tick.lock'));
  if (release === null) return { ...emptyReport(false), busy: true };
  try {
    return await tickLocked(ctx, now);
  } finally {
    release();
  }
}

/**
 * Run a job now (spec §8.5). It is promoted at launch, since a manual fire is
 * usually someone wanting to see it, unless `quiet`. Without `consume` the
 * job itself is left as it was; with it, the fire counts as the job's
 * dispatch, as a tick would finalize it.
 */
export async function fire(ref: string, ctx: Ctx, opts: FireOptions = {}): Promise<LaunchResult> {
  const { quiet = false, consume = false } = opts;
  setupPath();
  const now = opts.now ?? ctx.clock();
  const job = ctx.jobs.get(ref);
  if (job.status === 'awaiting_approval') {
    throw new Forbidden(`${job.id} is awaiting approval; it cannot run until it is approved`);
  }
  if (consume && !ctx.jobs.claim(job.id, process.pid)) {
    throw new Claimed(
      `${job.id} is being dispatched right now (pid ${job.claim_pid}, since ${job.claim_at}). Retry in a minute.`,
    );
  }
  try {
    let res = await launchSafely(job, now, ctx, { promote: !quiet, consume });
    if (consume) res = await finalize(job, res, now, ctx);
    ctx.log(`fire ${job.id} -> ${res.outcome} ${res.detail}`);
    return res;
  } finally {
    if (consume) ctx.jobs.release(job.id);
  }
}
