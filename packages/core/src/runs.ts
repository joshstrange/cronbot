import { sql } from 'kysely';
import { DateTime } from 'luxon';
import type { AgentName } from './config.js';
import { all, type Db, exec, first, type JobsTable, type RunsTable, transaction } from './db.js';
import { Forbidden, Invalid, NotFound } from './errors.js';
import { matchRef, newRunId } from './ids.js';
import { jobFromRow } from './job-rows.js';
import type { Job } from './jobs.js';
import { log } from './log.js';
import { advance, instant, naive, parseDuration, resolve } from './time.js';

/** `running` ends in one of the rest. `skipped`, `degraded` and `failed` are dispatch-level ends. */
export type RunState =
  'running' | 'needs_you' | 'nothing' | 'snoozed' | 'no_report' | 'skipped' | 'degraded' | 'failed';

/** States a dispatcher sets on a run (an agent never does). */
export type DispatchEnd = 'skipped' | 'degraded' | 'failed' | 'no_report';

export interface Run {
  id: string;
  job_id: string;
  /** The agent that actually ran. */
  agent: AgentName;
  /** The due wall clock this run was for (series due or retry_due). */
  occurrence: string;
  /** UTC instants, `YYYY-MM-DDTHH:MM:SSZ`, so they sort as text. */
  started_at: string;
  /** When the outcome was recorded. Null while running, and after needs-you (the agent carries on). */
  ended_at: string | null;
  state: RunState;
  /** When the tab was attached to the Herdr window; null for quiet runs. */
  promoted_at: string | null;
  reason: string | null;
  summary: string | null;
  /** For `snoozed`: the instant the agent asked to be tried again. */
  snooze_until: string | null;
  session_id: string | null;
  terminal: string | null;
  agent_name: string | null;
  tab_label: string | null;
  brief_path: string | null;
  /** Promotion attempts deferred because the Herdr window was closed. */
  promote_deferrals: number;
  /** When a process claimed this run's promotion (see `claimPromotion`); null when free. */
  promoting_at: string | null;
  /**
   * When cronbot gave up showing this run (its promotion failed for good, or
   * its terminal died first) and degraded it instead. Such a run is done
   * waiting: it is never promoted or degraded again.
   */
  gave_up_at: string | null;
  /** When the user dismissed this run from "waiting on you". */
  acknowledged_at: string | null;
  /** When the run's Herdr tab was seen closed. */
  tab_closed_at: string | null;
  /** UTC instant the backstop closes a quiet run's terminal. Null when no close is pending. */
  close_after: string | null;
  /**
   * UTC instant a held needs-you run is shown even if the agent never signals
   * that it is waiting (see `applyReport`). Null when no hold is pending.
   */
  promote_after: string | null;
  /** A run synthesised from a claude-reminders `fires[]` entry. */
  legacy: boolean;
  /** The agent's stop/waiting hook reported for it (it never reported itself). */
  hook_reported: boolean;
  /**
   * Whether this run's outcome may change its job (finish a one-off, move a
   * due, set a retry). False for a fire without `--consume`: a test run.
   */
  consume: boolean;
}

export interface LaunchFields {
  terminal: string | null;
  agent_name: string | null;
  tab_label: string | null;
  brief_path: string | null;
  session_id: string | null;
}

/**
 * What an agent says about its run. `if_unreported` is the adapter's stop or
 * waiting-on-input hook: it acts only on a run that is still `running`.
 * `session_id` is already extracted from the hook input by the caller.
 */
export interface Report {
  outcome: 'needs_you' | 'nothing' | 'snooze' | 'if_unreported';
  reason?: string;
  summary?: string;
  /** Duration `N(m|h|d|w|mo|y)`; required for `snooze`. */
  for?: string;
  session_id?: string;
}

/** Work the caller does after replying: show the run, or close its hidden terminal. */
export type Effect =
  { kind: 'promote' } | { kind: 'kill'; delayMs: typeof KILL_DELAY_MS } | { kind: 'closing' };

/**
 * How long a needs-you report may hold a hidden run's promotion while the
 * agent finishes its turn (writes its summary, asks its questions). The run
 * is shown as soon as the agent signals it is waiting, or by a tick once this
 * passes, whichever is first.
 */
export const PROMOTE_HOLD_MINUTES = 2;

/** How long a quiet run's terminal may outlive its report before the backstop closes it. */
export const QUIET_CLOSE_BACKSTOP_MINUTES = 5;

/** The agent's own `report` call must get its reply before its terminal goes. */
export const KILL_DELAY_MS = 1500;

/**
 * After the Stop report, how long a quiet run's close stays pending before a
 * tick may retry it. The close is cleared only once the terminal is confirmed
 * gone, so a restart inside the kill delay still leaves it for a tick; longer
 * than KILL_DELAY_MS, so a tick never kills before the hook has its reply.
 */
export const CLOSE_RETRY_MS = 10_000;

export const UNREPORTED_REASON = 'agent stopped without reporting';

/**
 * A promotion claim older than this is from a process that died mid-promotion.
 * Longer than any promotion takes (each Herdr call times out well within it).
 */
export const PROMOTION_CLAIM_STALE_SECONDS = 300;
export const SNOOZE_DROPPED = '(dropped: next scheduled run comes first)';

const OUTCOMES: readonly Report['outcome'][] = ['needs_you', 'nothing', 'snooze', 'if_unreported'];

/** A one-off whose run ends in one of these is finished (spec §6). */
const FINISHES_ONE_OFF: ReadonlySet<RunState> = new Set([
  'needs_you',
  'nothing',
  'no_report',
  'degraded',
  'skipped',
]);

/**
 * Whether a run is waiting on the user: asking for them (promoted, or
 * needs-you) and neither dismissed nor its tab closed. Imported legacy runs
 * never are. `RunStore.waiting` is the SQL twin of this.
 */
export function isWaiting(run: Run): boolean {
  return (
    !run.legacy &&
    run.acknowledged_at === null &&
    run.tab_closed_at === null &&
    (run.promoted_at !== null || run.state === 'needs_you')
  );
}

function instantOf(name: string, iso: string): string {
  const at = DateTime.fromISO(iso, { setZone: true });
  if (!at.isValid) throw new Invalid(`${name} must be an ISO instant, got "${iso}"`);
  return instant(at);
}

function toRun(row: RunsTable): Run {
  return {
    ...row,
    agent: row.agent as AgentName,
    state: row.state as RunState,
    legacy: row.legacy !== 0,
    hook_reported: row.hook_reported !== 0,
    consume: row.consume !== 0,
  };
}

function findRun(db: Db, id: string): Run | undefined {
  const row = first(db, db.selectFrom('runs').selectAll().where('id', '=', id));
  return row === undefined ? undefined : toRun(row);
}

/** Resolve a run reference: exact id, else a unique id prefix (or hex tail). */
function getRun(db: Db, ref: string): Run {
  const exact = findRun(db, ref);
  if (exact) return exact;
  const ids = all(db, db.selectFrom('runs').select('id'));
  return findRun(db, matchRef(ids, ref, 'run').id) as Run;
}

function mustRun(db: Db, id: string): Run {
  const run = findRun(db, id);
  if (!run) throw new NotFound(`no run "${id}"`);
  return run;
}

/** The job a run belongs to, unless it has been tombstoned. */
function liveJob(db: Db, id: string): Job | null {
  const row = first(
    db,
    db.selectFrom('jobs').selectAll().where('id', '=', id).where('deleted_at', 'is', null),
  );
  return row === undefined ? null : jobFromRow(row);
}

type JobPatch = Partial<Pick<JobsTable, 'due' | 'status' | 'retry_due' | 'deferrals'>>;

function patchJob(db: Db, job: Job, patch: JobPatch): Job {
  if (Object.keys(patch).length === 0) return job;
  exec(db, db.updateTable('jobs').set(patch).where('id', '=', job.id));
  return { ...job, ...patch } as Job;
}

type RunPatch = Partial<Omit<RunsTable, 'id' | 'job_id'>>;

function patchRun(db: Db, run: Run, patch: RunPatch): Run {
  if (Object.keys(patch).length > 0) {
    exec(db, db.updateTable('runs').set(patch).where('id', '=', run.id));
  }
  return mustRun(db, run.id);
}

/**
 * A one-off finishes when its run lands in a finishing state, unless the run
 * does not consume the job. Never un-approves.
 */
function finishOneOff(db: Db, job: Job | null, run: Run, state: RunState): Job | null {
  if (job === null || !run.consume) return job;
  if (job.every !== null || !FINISHES_ONE_OFF.has(state)) return job;
  if (job.status !== 'pending') return job;
  return patchJob(db, job, { status: 'done' });
}

/**
 * The runs table: one row per dispatch attempt that got as far as a decision.
 * The setters take an exact run id (the dispatcher's own); `get` takes a ref.
 */
export class RunStore {
  constructor(
    private readonly db: Db,
    private readonly clock: () => DateTime,
  ) {}

  /**
   * A new `running` run. `consume` (default true) says whether its outcome may
   * change the job; a fire without `--consume` passes false.
   */
  start(
    job: Job,
    occurrence: string,
    agent: AgentName,
    { consume = true }: { consume?: boolean } = {},
  ): Run {
    const now = this.clock();
    return transaction(this.db, () => {
      const id = newRunId((candidate) => findRun(this.db, candidate) !== undefined);
      const row: RunsTable = {
        id,
        job_id: job.id,
        agent,
        occurrence,
        started_at: instant(now),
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
        legacy: 0,
        hook_reported: 0,
        consume: consume ? 1 : 0,
      };
      exec(this.db, this.db.insertInto('runs').values(row));
      return toRun(row);
    });
  }

  /**
   * A dispatcher-written end: `skipped`, `degraded`, `failed`, or `no_report`
   * from the timeout backstop. A one-off finishes on any of them but `failed`,
   * unless the run does not consume its job.
   */
  end(id: string, state: DispatchEnd, reason: string): Run {
    const now = this.clock();
    return transaction(this.db, () => {
      const run = mustRun(this.db, id);
      finishOneOff(this.db, liveJob(this.db, run.job_id), run, state);
      return patchRun(this.db, run, { state, reason, ended_at: instant(now) });
    });
  }

  /**
   * `end`, but only while the run is still `running`, checked in the same
   * transaction. Null when the run already has an outcome (a report that
   * landed first wins).
   */
  endIfRunning(id: string, state: DispatchEnd, reason: string): Run | null {
    return transaction(this.db, () => {
      if (mustRun(this.db, id).state !== 'running') return null;
      return this.end(id, state, reason);
    });
  }

  /**
   * Delete a run that never started anything (a launch that was deferred
   * after its row was written): a deferral is a counter, not a run (spec §6).
   */
  discard(id: string): void {
    const changed = exec(this.db, this.db.deleteFrom('runs').where('id', '=', id));
    if (changed === 0) throw new NotFound(`no run "${id}"`);
  }

  get(ref: string): Run {
    return getRun(this.db, ref);
  }

  /** A job's runs, newest first. */
  listForJob(jobId: string, limit = 50): Run[] {
    return all(
      this.db,
      this.db
        .selectFrom('runs')
        .selectAll()
        .where('job_id', '=', jobId)
        .orderBy('started_at', 'desc')
        .orderBy(sql`rowid`, 'desc')
        .limit(limit),
    ).map(toRun);
  }

  /**
   * Runs newest first, optionally in one or more states, of one job, started
   * at or after `since` and before `until` (ISO instants), and strictly older
   * than the run `before` (an id cursor, in the same order).
   */
  list({
    state,
    since,
    until,
    job,
    before,
    limit = 100,
  }: {
    state?: RunState | readonly RunState[];
    since?: string;
    until?: string;
    job?: string;
    before?: string;
    limit?: number;
  } = {}): Run[] {
    let q = this.db.selectFrom('runs').selectAll();
    if (state !== undefined) {
      const states = typeof state === 'string' ? [state] : [...state];
      if (states.length === 0) return [];
      q = q.where('state', 'in', states);
    }
    if (since !== undefined) q = q.where('started_at', '>=', instantOf('since', since));
    if (until !== undefined) q = q.where('started_at', '<', instantOf('until', until));
    if (job !== undefined) q = q.where('job_id', '=', job);
    if (before !== undefined) {
      const cursor = mustRun(this.db, before);
      const rowid = first(
        this.db,
        this.db
          .selectFrom('runs')
          .select(sql<number>`rowid`.as('rowid'))
          .where('id', '=', before),
      )?.rowid as number;
      q = q.where((eb) =>
        eb.or([
          eb('started_at', '<', cursor.started_at),
          eb.and([eb('started_at', '=', cursor.started_at), eb(sql`rowid`, '<', rowid)]),
        ]),
      );
    }
    return all(
      this.db,
      q
        .orderBy('started_at', 'desc')
        .orderBy(sql`rowid`, 'desc')
        .limit(limit),
    ).map(toRun);
  }

  /** Runs waiting on the user, newest first: the SQL twin of `isWaiting`. */
  waiting(): Run[] {
    return all(this.db, this.waitingQuery()).map(toRun);
  }

  /** `waiting()` restricted to runs whose tab was shown and whose terminal is known. */
  waitingWithTab(): Run[] {
    return all(
      this.db,
      this.waitingQuery().where('promoted_at', 'is not', null).where('terminal', 'is not', null),
    ).map(toRun);
  }

  private waitingQuery() {
    return this.db
      .selectFrom('runs')
      .selectAll()
      .where('legacy', '=', 0)
      .where('acknowledged_at', 'is', null)
      .where('tab_closed_at', 'is', null)
      .where((eb) => eb.or([eb('promoted_at', 'is not', null), eb('state', '=', 'needs_you')]))
      .orderBy('started_at', 'desc')
      .orderBy(sql`rowid`, 'desc');
  }

  /** Dismiss a run from "waiting on you". Idempotent: the first time is kept. */
  acknowledge(id: string): Run {
    const now = this.clock();
    return transaction(this.db, () => {
      const run = mustRun(this.db, id);
      if (run.acknowledged_at !== null) return run;
      return patchRun(this.db, run, { acknowledged_at: instant(now) });
    });
  }

  /** Unpromoted runs whose close backstop has passed, oldest first. */
  closingDue(now: DateTime): Run[] {
    return all(
      this.db,
      this.db
        .selectFrom('runs')
        .selectAll()
        .where('close_after', 'is not', null)
        .where('close_after', '<=', instant(now))
        .where('promoted_at', 'is', null)
        .orderBy('close_after', 'asc')
        .orderBy(sql`rowid`, 'asc'),
    ).map(toRun);
  }

  /** Pend a run's close a few seconds out (CLOSE_RETRY_MS), for a tick to retry. */
  closeSoon(id: string): void {
    this.update(id, { close_after: instant(this.clock().plus({ milliseconds: CLOSE_RETRY_MS })) });
  }

  /** Drop a run's pending close: its terminal is confirmed gone. */
  clearClose(id: string): void {
    this.update(id, { close_after: null });
  }

  /** Record that the run's tab was seen closed; the first time is kept. */
  markTabClosed(id: string): void {
    const now = this.clock();
    transaction(this.db, () => {
      const run = mustRun(this.db, id);
      if (run.tab_closed_at === null) patchRun(this.db, run, { tab_closed_at: instant(now) });
    });
  }

  /**
   * A job's run history at a glance: counts by state over all its runs, and
   * the newest `n` states, newest first.
   */
  summary(jobId: string, n = 30): { counts: Partial<Record<RunState, number>>; last: RunState[] } {
    const counts: Partial<Record<RunState, number>> = {};
    const rows = all(
      this.db,
      this.db
        .selectFrom('runs')
        .select(['state', sql<number>`count(*)`.as('n')])
        .where('job_id', '=', jobId)
        .groupBy('state'),
    );
    for (const row of rows) counts[row.state as RunState] = row.n;
    const last = all(
      this.db,
      this.db
        .selectFrom('runs')
        .select('state')
        .where('job_id', '=', jobId)
        .orderBy('started_at', 'desc')
        .orderBy(sql`rowid`, 'desc')
        .limit(n),
    ).map((r) => r.state as RunState);
    return { counts, last };
  }

  /** Every run still `running`, oldest first. */
  running(): Run[] {
    return all(
      this.db,
      this.db
        .selectFrom('runs')
        .selectAll()
        .where('state', '=', 'running')
        .orderBy('started_at', 'asc')
        .orderBy(sql`rowid`, 'asc'),
    ).map(toRun);
  }

  setLaunch(id: string, fields: LaunchFields): void {
    const { terminal, agent_name, tab_label, brief_path, session_id } = fields;
    this.update(id, { terminal, agent_name, tab_label, brief_path, session_id });
  }

  setSession(id: string, session_id: string): void {
    this.update(id, { session_id });
  }

  /** Record the first promotion (and drop the claim); a repeat keeps the original time. */
  markPromoted(id: string): void {
    const now = this.clock();
    transaction(this.db, () => {
      const run = mustRun(this.db, id);
      const at = run.promoted_at ?? instant(now);
      patchRun(this.db, run, { promoted_at: at, promoting_at: null, promote_after: null });
    });
  }

  /**
   * Claim the right to promote an unpromoted run, before any Herdr call: one
   * conditional UPDATE, so of two processes (the server's report effect and a
   * tick) exactly one wins. A claim older than PROMOTION_CLAIM_STALE_SECONDS
   * is a dead holder's and may be taken over. False for the loser.
   */
  claimPromotion(id: string): boolean {
    const now = this.clock();
    const stale = instant(now.minus({ seconds: PROMOTION_CLAIM_STALE_SECONDS }));
    return (
      exec(
        this.db,
        this.db
          .updateTable('runs')
          .set({ promoting_at: instant(now) })
          .where('id', '=', id)
          .where('promoted_at', 'is', null)
          .where((eb) => eb.or([eb('promoting_at', 'is', null), eb('promoting_at', '<', stale)])),
      ) === 1
    );
  }

  /**
   * Record that showing this run was given up for a degrade. True only for
   * the first caller on an unpromoted run, so the user is told once.
   */
  markGaveUp(id: string): boolean {
    const now = this.clock();
    return (
      exec(
        this.db,
        this.db
          .updateTable('runs')
          .set({ gave_up_at: instant(now) })
          .where('id', '=', id)
          .where('promoted_at', 'is', null)
          .where('gave_up_at', 'is', null),
      ) === 1
    );
  }

  /**
   * Unpromoted runs still waiting to be shown, oldest first: a needs-you or
   * no-report outcome, or a run still `running` whose promotion was asked
   * for and deferred (a fire with the window closed). Not one given up on,
   * and not a needs-you run whose hold (`promote_after`) is still running at
   * `now`: its agent is still writing, and its turn end shows it.
   */
  waitingToShow(now: DateTime): Run[] {
    return all(
      this.db,
      this.db
        .selectFrom('runs')
        .selectAll()
        .where('promoted_at', 'is', null)
        .where('gave_up_at', 'is', null)
        .where('terminal', 'is not', null)
        .where((eb) =>
          eb.or([eb('promote_after', 'is', null), eb('promote_after', '<=', instant(now))]),
        )
        .where((eb) =>
          eb.or([
            eb('state', 'in', ['needs_you', 'no_report']),
            eb.and([eb('state', '=', 'running'), eb('promote_deferrals', '>', 0)]),
          ]),
        )
        .orderBy('started_at', 'asc')
        .orderBy(sql`rowid`, 'asc'),
    ).map(toRun);
  }

  /** Give up a promotion claim (the promotion deferred or failed). */
  releasePromotion(id: string): void {
    exec(this.db, this.db.updateTable('runs').set({ promoting_at: null }).where('id', '=', id));
  }

  /**
   * Mark a promotion deferred, spending at most one deferral: a run still
   * `running` is then retried by `waitingToShow`, which looks for a count
   * above zero. A count already above zero is left as it is.
   */
  markPromoteDeferred(id: string): void {
    exec(
      this.db,
      this.db
        .updateTable('runs')
        .set({ promote_deferrals: 1 })
        .where('id', '=', id)
        .where('promote_deferrals', '=', 0),
    );
  }

  /** One more deferred promotion; the new count. */
  bumpPromoteDeferral(id: string): number {
    return transaction(this.db, () => {
      const run = mustRun(this.db, id);
      return patchRun(this.db, run, { promote_deferrals: run.promote_deferrals + 1 })
        .promote_deferrals;
    });
  }

  private update(id: string, patch: RunPatch): void {
    const changed = exec(this.db, this.db.updateTable('runs').set(patch).where('id', '=', id));
    if (changed === 0) throw new NotFound(`no run "${id}"`);
  }
}

function checkReport(r: Report): void {
  if (!OUTCOMES.includes(r.outcome)) {
    throw new Invalid(`unknown outcome "${String(r.outcome)}". Use one of: ${OUTCOMES.join(', ')}`);
  }
  if (r.outcome === 'snooze') {
    if (!r.for) throw new Invalid('snooze needs a duration, e.g. cronbot report snooze 1d');
    parseDuration(r.for);
  }
}

/**
 * Record an agent's report on its run and apply what it means for the job, in
 * one transaction. Returns the effects the caller runs after replying:
 *
 * - `promote` for a stop or wait without a report on an unpromoted, open run;
 * - nothing yet for needs-you on an unpromoted, open run: its promotion is held
 *   (`promote_after`, PROMOTE_HOLD_MINUTES out) until the agent's stop or
 *   waiting signal, which then yields `promote`; a tick shows it once the hold
 *   passes. So the tab appears with the agent's summary or question on it;
 * - `closing` for nothing/snooze on an unpromoted, open run: the close is
 *   deferred to the agent's turn end (see `close_after`), and the run reports once;
 * - `kill` for the Stop report that ends that turn, so the hidden agent goes away.
 *   `close_after` moves to CLOSE_RETRY_MS out and is cleared only once the
 *   caller confirms the terminal gone, so a lost kill is retried by a tick.
 *
 * A promoted run never yields `closing` or `kill`: the user may be looking at it. A run that
 * already ended without being shown (a late report after `skipped`, say) is
 * recorded and yields nothing. A tombstoned job is never changed, and neither
 * is the job of a run that does not consume it (a fire without `--consume`).
 */
export function applyReport(
  db: Db,
  clock: () => DateTime,
  runRef: string,
  r: Report,
): { run: Run; job: Job | null; effects: Effect[] } {
  checkReport(r);
  const now = clock();
  return transaction(db, () => {
    const run = getRun(db, runRef);
    let job = liveJob(db, run.job_id);
    const open = run.ended_at === null;
    const hidden = run.promoted_at === null && open;

    if (r.outcome !== 'if_unreported' && run.close_after !== null) {
      const said = run.state === 'snoozed' ? 'snooze' : run.state;
      throw new Invalid(`run ${run.id} already reported ${said}; a run reports once`);
    }

    if (r.outcome === 'if_unreported' && run.state !== 'running') {
      if (run.state === 'needs_you' && run.promote_after !== null && hidden) {
        // The agent reported needs-you earlier and is now waiting on the user
        // (its turn ended, or it is asking): show it, with its words on screen.
        const fill = r.session_id && run.session_id === null ? { session_id: r.session_id } : {};
        return {
          run: patchRun(db, run, { ...fill, promote_after: null }),
          job,
          effects: [{ kind: 'promote' }],
        };
      }
      if (run.close_after !== null && run.promoted_at === null) {
        // The turn ended after a quiet report: now the hidden terminal can go.
        // The close stays pending until the kill is confirmed (a restart in
        // the kill delay leaves it for a tick); a repeated Stop kills again.
        const fill = r.session_id && run.session_id === null ? { session_id: r.session_id } : {};
        const retry = instant(now.plus({ milliseconds: CLOSE_RETRY_MS }));
        return {
          run: patchRun(db, run, { ...fill, close_after: retry }),
          job,
          effects: [{ kind: 'kill', delayMs: KILL_DELAY_MS }],
        };
      }
      // The agent already said its piece. Only a session id still adds anything.
      const fill = r.session_id && run.session_id === null ? { session_id: r.session_id } : {};
      return { run: patchRun(db, run, fill), job, effects: [] };
    }

    const patch: RunPatch = {};
    if (r.session_id) patch.session_id = r.session_id;
    if (r.summary !== undefined) patch.summary = r.summary;
    const effects: Effect[] = [];

    switch (r.outcome) {
      case 'needs_you':
      case 'if_unreported': {
        patch.state = 'needs_you';
        if (r.outcome === 'if_unreported') {
          patch.reason = UNREPORTED_REASON;
          patch.hook_reported = 1;
          // The agent is stopping or waiting right now: show it at once.
          if (hidden) effects.push({ kind: 'promote' });
        } else {
          patch.reason = r.reason ?? null;
          // The agent reports before it writes its summary or asks, so hold
          // the promotion until it signals it is waiting (if_unreported,
          // above) or the hold runs out (a tick). A repeat keeps the first hold.
          if (hidden) {
            patch.promote_after =
              run.promote_after ?? instant(now.plus({ minutes: PROMOTE_HOLD_MINUTES }));
          }
        }
        job = finishOneOff(db, job, run, 'needs_you');
        break;
      }
      case 'nothing': {
        patch.state = 'nothing';
        patch.reason = r.reason ?? null;
        if (open) patch.ended_at = instant(now);
        if (hidden) {
          patch.close_after = instant(now.plus({ minutes: QUIET_CLOSE_BACKSTOP_MINUTES }));
          // A needs-you the agent took back before anyone saw it.
          patch.promote_after = null;
          effects.push({ kind: 'closing' });
        }
        job = finishOneOff(db, job, run, 'nothing');
        break;
      }
      case 'snooze': {
        const dur = r.for as string;
        let reason = r.reason ?? null;
        if (job !== null) {
          const until = advance(now.setZone(job.tz), dur);
          patch.snooze_until = instant(until);
          if (!run.consume) {
            // A test run's snooze is only recorded; the job is not its to move.
          } else if (job.every === null) {
            job = patchJob(db, job, {
              due: naive(until),
              status: job.status === 'awaiting_approval' ? job.status : 'pending',
              deferrals: 0,
              retry_due: null,
            });
          } else if (until >= resolve(job.due, job.tz)) {
            job = patchJob(db, job, { retry_due: null });
            reason = reason ? `${reason} ${SNOOZE_DROPPED}` : SNOOZE_DROPPED;
          } else {
            job = patchJob(db, job, { retry_due: naive(until) });
          }
        } else {
          patch.snooze_until = instant(advance(now, dur));
        }
        patch.state = 'snoozed';
        patch.reason = reason;
        if (open) patch.ended_at = instant(now);
        if (hidden) {
          patch.close_after = instant(now.plus({ minutes: QUIET_CLOSE_BACKSTOP_MINUTES }));
          // A needs-you the agent took back before anyone saw it.
          patch.promote_after = null;
          effects.push({ kind: 'closing' });
        }
        break;
      }
    }

    return { run: patchRun(db, run, patch), job, effects };
  });
}

/**
 * The series guard (spec §8.4). A request made from inside a run that has not
 * been promoted may not snooze, edit, finish or remove that run's own job; an
 * agent working alone may only snooze its occurrence through `report`.
 */
export function assertMayMutate(
  db: Db,
  runRef: string | undefined,
  jobId: string,
  verb: string,
): void {
  if (!runRef) return;
  const run = findRun(db, runRef);
  if (!run || run.job_id !== jobId || run.promoted_at !== null) return;
  log(`refused ${verb} on ${jobId} from unpromoted run ${run.id}`);
  throw new Forbidden(
    `run ${run.id} has not been promoted; an agent may only snooze this occurrence: ` +
      'cronbot report snooze <dur> --reason "…"',
  );
}
