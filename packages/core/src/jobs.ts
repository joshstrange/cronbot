import { readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { DateTime } from 'luxon';
import { nextSeriesDue, occurrences, seriesLimit } from './calendar.js';
import { AGENTS, type AgentName, type Config, isAtLeastAsStrict } from './config.js';
import { all, type Db, exec, first, transaction } from './db.js';
import { Claimed, Invalid } from './errors.js';
import { matchRef, newJobId, slugify, uniqueSlug } from './ids.js';
import { jobFromRow, jobToRow } from './job-rows.js';
import { log } from './log.js';
import { paths } from './paths.js';
import {
  advance,
  durationSeconds,
  isValidZone,
  localTzName,
  naive,
  parseAt,
  parseDuration,
  type Preset,
  resolve,
  resolvePreset,
} from './time.js';

export const MIN_EVERY_SECONDS = 3600;
export const CLAIM_STALE_SECONDS = 600;
export const DONE_RETENTION_DAYS = 90;
export const BRIEF_RETENTION_DAYS = 30;
/** Deferred dispatches (Herdr unreachable) before a job is degraded instead. */
export const MAX_DEFERRALS = 30;

/** What a dispatch did: an agent is running, or it was skipped, degraded or deferred. */
export type DispatchOutcome = 'running' | 'skipped' | 'degraded' | 'defer';

export type JobStatus = 'pending' | 'done' | 'failed' | 'awaiting_approval';

/**
 * `check`: an ordinary job, whose run does the check its text describes.
 * `ask`: a request in plain words ("remind me to look at the deploy tomorrow
 * morning"). Its one run reads the request and schedules the `check` job it
 * describes, asking first when it can't tell what was meant.
 */
export const JOB_KINDS = ['check', 'ask'] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export interface Job {
  id: string;
  text: string;
  context: string | null;
  label: string;
  /** Naive wall clock `YYYY-MM-DDTHH:MM:SS`, resolved in `tz` only at comparison time. */
  due: string;
  tz: string;
  every: string | null;
  until: string | null;
  cwd: string;
  workspace: string;
  /** Null means `config.default_agent`. */
  agent: AgentName | null;
  /** Null means the agent's configured mode. Never looser than it. */
  permission_mode: string | null;
  status: JobStatus;
  origin: Record<string, unknown> | null;
  created_at: string;
  claim_pid: number | null;
  claim_at: string | null;
  deferrals: number;
  /** An extra one-off occurrence (naive, in `tz`) from an agent snooze on a recurring job. */
  retry_due: string | null;
  deleted_at: string | null;
  kind: JobKind;
}

export interface Warning {
  code: 'cwd_untrusted' | 'warning';
  message: string;
}

export interface CreateJob {
  text: string;
  at?: string;
  in?: string;
  /** A named first run, resolved in the job's zone. */
  preset?: Preset;
  cwd: string;
  /** IANA zone the wall clock is written in. Defaults to this host's zone. */
  tz?: string | null;
  workspace?: string | null;
  label?: string | null;
  every?: string | null;
  until?: string | null;
  context?: string | null;
  agent?: string | null;
  permission_mode?: string | null;
  origin?: Record<string, unknown> | null;
  /** Default `check`. An `ask` is always a one-off. */
  kind?: JobKind;
}

/** Absent leaves a field alone; `''` or `null` clears it. */
export type EditJob = Partial<{
  text: string;
  at: string;
  in: string;
  preset: Preset;
  tz: string | null;
  cwd: string;
  workspace: string | null;
  label: string | null;
  every: string | null;
  until: string | null;
  context: string | null;
  agent: string | null;
  permission_mode: string | null;
}>;

export interface EditResult {
  job: Job;
  changed: string[];
  rephased: string | null;
  warnings: Warning[];
}

/** Whether `agent` has trusted `cwd` (read-only; wired to the agent adapters by the caller). */
export type TrustCheck = (agent: AgentName, cwd: string) => boolean;

/** A create, validated and resolved: everything but the id and the label. */
type DraftJob = Omit<Job, 'id' | 'label'>;

/** An edit patch's row-independent checks, done once before the row is read. */
interface CheckedEdit {
  changed: string[];
  cwd: string | undefined;
  agent: AgentName | null | undefined;
}

const ONLY_ONE_START = 'pass only one of --at, --in or a preset';

const AGENT_TITLES: Record<AgentName, string> = { claude: 'Claude Code', codex: 'Codex' };

function isoSeconds(dt: DateTime): string {
  return dt.set({ millisecond: 0 }).toISO({ suppressMilliseconds: true }) as string;
}

function checkEvery(every: string): void {
  const { kind, n } = parseDuration(every);
  if (durationSeconds(kind, n) < MIN_EVERY_SECONDS) {
    throw new Invalid('--every must be at least 1h (a tab every few minutes is a tab bomb)');
  }
}

function checkZone(zone: string): void {
  if (!isValidZone(zone)) {
    throw new Invalid(`unknown timezone "${zone}". Use an IANA name, e.g. America/New_York.`);
  }
}

function checkAgent(agent: string | null | undefined): AgentName | null {
  if (!agent) return null;
  if (!(AGENTS as readonly string[]).includes(agent)) {
    throw new Invalid(`unknown agent "${agent}". Use one of: ${AGENTS.join(', ')}`);
  }
  return agent as AgentName;
}

function checkCwd(cwd: string | undefined): string {
  if (!cwd) throw new Invalid('cwd is required');
  const expanded = cwd === '~' || cwd.startsWith('~/') ? homedir() + cwd.slice(1) : cwd;
  const abs = resolvePath(expanded);
  let isDir: boolean;
  try {
    isDir = statSync(abs).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) throw new Invalid(`--cwd ${abs} is not a directory`);
  return abs;
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Every rule about a job's fields and lifecycle, over the `jobs` table. Each
 * mutation is one transaction that re-reads the row, so several stores (and
 * processes) on one file never lose each other's updates.
 */
export class JobStore {
  constructor(
    private readonly db: Db,
    private readonly clock: () => DateTime,
    private readonly config: Config,
    private readonly isTrusted: TrustCheck = () => true,
  ) {}

  // --- reading ---------------------------------------------------------------

  /** Resolve a reference (id, id prefix, hex tail, or label). Tombstoned jobs are never found. */
  get(ref: string, { includeDone = true }: { includeDone?: boolean } = {}): Job {
    let q = this.db.selectFrom('jobs').selectAll().where('deleted_at', 'is', null);
    if (!includeDone) q = q.where('status', '=', 'pending');
    return matchRef(all(this.db, q).map(jobFromRow), ref, 'job');
  }

  /** Pending jobs (every live job with `all`), pending first, then by resolved due. */
  list({ all: everything = false }: { all?: boolean } = {}): Job[] {
    let q = this.db.selectFrom('jobs').selectAll().where('deleted_at', 'is', null);
    if (!everything) q = q.where('status', '=', 'pending');
    const keyed = all(this.db, q).map((row) => {
      const job = jobFromRow(row);
      let at = Number.POSITIVE_INFINITY;
      try {
        at = resolve(job.due, job.tz).toMillis();
      } catch {
        // An unresolvable row sorts last rather than breaking the list.
      }
      return { job, pending: job.status === 'pending' ? 0 : 1, at };
    });
    keyed.sort((a, b) => a.pending - b.pending || a.at - b.at);
    return keyed.map((k) => k.job);
  }

  /** The earlier of `due` and `retry_due`. */
  nextFire(job: Job): DateTime {
    const due = resolve(job.due, job.tz);
    if (job.retry_due === null) return due;
    const retry = resolve(job.retry_due, job.tz);
    return retry < due ? retry : due;
  }

  /**
   * Due jobs, soonest first: pending, unclaimed, not deleted, with no `running`
   * run, and `nextFire(job) <= now`. The predicate is absolute, never "came due
   * since the last tick", so a machine asleep for days needs no catch-up.
   */
  selectDue(now: DateTime): Job[] {
    const rows = all(
      this.db,
      this.db
        .selectFrom('jobs')
        .selectAll()
        .where('status', '=', 'pending')
        .where('claim_pid', 'is', null)
        .where('deleted_at', 'is', null)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('runs')
                .select('runs.id')
                .whereRef('runs.job_id', '=', 'jobs.id')
                .where('runs.state', '=', 'running'),
            ),
          ),
        ),
    );
    const due: { job: Job; at: number }[] = [];
    for (const row of rows) {
      const job = jobFromRow(row);
      let at: number;
      try {
        at = this.nextFire(job).toMillis();
      } catch (e) {
        log(`cannot resolve ${job.id} (${job.due} ${job.tz}): ${(e as Error).message}`);
        continue;
      }
      if (at <= now.toMillis()) due.push({ job, at });
    }
    due.sort((a, b) => a.at - b.at);
    return due.map((d) => d.job);
  }

  // --- creating and editing ---------------------------------------------------

  create(input: CreateJob): { job: Job; warnings: Warning[] } {
    // Everything that can fail, fails before the transaction.
    const now = this.clock();
    const draft = this.draft(input, now);
    const job = transaction(this.db, () => {
      const id = newJobId((candidate) => this.exists(candidate), now);
      const job: Job = { id, label: this.newLabel(input, id), ...draft };
      exec(this.db, this.db.insertInto('jobs').values(jobToRow(job)));
      return job;
    });
    return { job, warnings: this.trustWarnings(job) };
  }

  /** What `create` would make, validated exactly as `create` does, without inserting it. */
  previewCreate(input: CreateJob): { job: Job; warnings: Warning[] } {
    const draft = this.draft(input, this.clock());
    const id = 'preview';
    const job: Job = { id, label: this.newLabel(input, id), ...draft };
    return { job, warnings: this.trustWarnings(job) };
  }

  /**
   * Change a job in place, keeping its id. Identity and history (id,
   * created_at, origin, runs) are not editable; status and deferrals move only
   * as a consequence of rescheduling, as snooze moves them.
   */
  edit(ref: string, patch: EditJob, { force = false }: { force?: boolean } = {}): EditResult {
    // Everything that can be checked without the row fails before the transaction.
    const checked = this.checkEdit(patch);
    const now = this.clock();
    let rephased: string | null = null;
    const job = transaction(this.db, () => {
      this.clearStaleClaims();
      const job = this.get(ref);
      if (job.claim_pid !== null && !force) {
        throw new Claimed(
          `${job.id} is being dispatched right now (pid ${job.claim_pid}, since ${job.claim_at}). ` +
            'Retry in a minute, or pass --force.',
        );
      }
      rephased = this.applyEdit(job, patch, checked, now);
      this.save(job);
      return job;
    });
    return { job, changed: checked.changed, rephased, warnings: this.trustWarnings(job) };
  }

  /** What `edit` would make of the job, without the claim check and without saving. */
  previewEdit(ref: string, patch: EditJob): EditResult {
    const checked = this.checkEdit(patch);
    const job = this.get(ref);
    const rephased = this.applyEdit(job, patch, checked, this.clock());
    return { job, changed: checked.changed, rephased, warnings: this.trustWarnings(job) };
  }

  // --- lifecycle --------------------------------------------------------------

  /** Push the due out by `dur` from whichever is later, the due or now. */
  snooze(ref: string, dur: string): Job {
    parseDuration(dur);
    const now = this.clock();
    return transaction(this.db, () => {
      const job = this.get(ref);
      const due = resolve(job.due, job.tz);
      const base = due > now ? due : now.setZone(job.tz);
      job.due = naive(advance(base, dur));
      if (job.status !== 'awaiting_approval') job.status = 'pending';
      job.claim_pid = null;
      job.claim_at = null;
      job.deferrals = 0;
      job.retry_due = null;
      this.save(job);
      return job;
    });
  }

  /**
   * Move only a pending job's next run to the instant `until`. A one-off's due
   * moves. A series skips its next occurrence and runs once at the new time as
   * a retry, keeping its time of day; a pending retry that comes before a
   * not-yet-due series run is the next run, so it is the one replaced. An
   * overdue series due fires now, so it is the run skipped, and the series
   * resumes at its first run after now. When the skipped occurrence was the
   * series' last before the job's own `until`, the job instead runs once at
   * the new time and ends. Warns when series runs come before the new time.
   */
  snoozeOccurrence(ref: string, until: DateTime): { job: Job; warnings: Warning[] } {
    const now = this.clock();
    if (until <= now) throw new Invalid('snooze time must be in the future');
    const job = transaction(this.db, () => {
      this.clearStaleClaims();
      const job = this.get(ref);
      if (job.status !== 'pending') {
        throw new Invalid("only a scheduled job's next run can be snoozed");
      }
      if (job.claim_pid !== null) {
        throw new Claimed(
          `${job.id} is being dispatched right now (pid ${job.claim_pid}, since ${job.claim_at}). ` +
            'Retry in a minute.',
        );
      }
      const wall = naive(until.setZone(job.tz));
      job.deferrals = 0;
      if (job.every === null) {
        job.due = wall;
        job.retry_due = null;
      } else if (
        job.retry_due !== null &&
        resolve(job.retry_due, job.tz) < resolve(job.due, job.tz) &&
        resolve(job.due, job.tz) > now
      ) {
        job.retry_due = wall;
      } else {
        // The run after the skipped one, as the dispatcher would arm it: after
        // now when the skipped run is overdue.
        const stepped = nextSeriesDue(job, job.due, now);
        const end = seriesLimit(job, now);
        if (stepped === null || (end !== null && resolve(stepped, job.tz) > end)) {
          job.due = wall;
          job.retry_due = null;
        } else {
          job.due = stepped;
          job.retry_due = wall;
        }
      }
      this.save(job);
      return job;
    });
    const skipped = occurrences(job, now, until, now).filter((o) => o.kind === 'repeat').length;
    const warnings: Warning[] =
      skipped > 0
        ? [
            {
              code: 'warning',
              message: `${skipped} scheduled run(s) of this series come before the snoozed one`,
            },
          ]
        : [];
    return { job, warnings };
  }

  done(ref: string): Job {
    return transaction(this.db, () => {
      const job = this.get(ref);
      job.status = 'done';
      job.claim_pid = null;
      job.claim_at = null;
      job.retry_due = null;
      this.save(job);
      return job;
    });
  }

  /** Tombstone a job. It disappears from lists and lookups; its runs stay as history. */
  remove(ref: string): Job {
    const now = this.clock();
    return transaction(this.db, () => {
      const job = this.get(ref);
      job.deleted_at = isoSeconds(now);
      this.save(job);
      return job;
    });
  }

  // --- dispatching ------------------------------------------------------------

  /**
   * Record what one dispatch of a job did to its schedule, in one transaction
   * on the re-read row (spec §8.5; Python's `finalize`):
   *
   * - `defer` counts a deferral. At MAX_DEFERRALS the count resets and the
   *   dispatch is finished as `degraded`, and `exhausted` tells the caller to
   *   degrade; below it, nothing else changes.
   * - Otherwise deferrals reset. A recurring job whose series due has passed
   *   advances from that original due (never from now) to the first
   *   occurrence after now, and is done once that passes `until`; a
   *   `retry_due` that has passed is cleared. A one-off stays pending only
   *   while its run is `running`, and is otherwise done.
   *
   * Only pending, live jobs change. The claim is left for the caller to release.
   */
  finalizeDispatch(
    id: string,
    outcome: DispatchOutcome,
    now: DateTime,
  ): { job: Job | null; exhausted: boolean } {
    return transaction(this.db, () => {
      const row = first(
        this.db,
        this.db.selectFrom('jobs').selectAll().where('id', '=', id).where('deleted_at', 'is', null),
      );
      if (row === undefined) return { job: null, exhausted: false };
      const job = jobFromRow(row);
      if (job.status !== 'pending') return { job, exhausted: false };

      let exhausted = false;
      if (outcome === 'defer') {
        job.deferrals += 1;
        if (job.deferrals < MAX_DEFERRALS) {
          this.save(job);
          return { job, exhausted };
        }
        exhausted = true;
        outcome = 'degraded';
      }
      job.deferrals = 0;

      if (job.every === null) {
        if (outcome !== 'running') job.status = 'done';
      } else {
        this.advanceSeries(job, now);
        if (job.retry_due !== null && resolve(job.retry_due, job.tz) <= now) job.retry_due = null;
      }
      this.save(job);
      return { job, exhausted };
    });
  }

  // --- dispatch claims --------------------------------------------------------

  /** Claim a job for dispatch. False when someone else already holds it. */
  claim(id: string, pid: number): boolean {
    const now = this.clock();
    return (
      exec(
        this.db,
        this.db
          .updateTable('jobs')
          .set({ claim_pid: pid, claim_at: isoSeconds(now) })
          .where('id', '=', id)
          .where('claim_pid', 'is', null),
      ) === 1
    );
  }

  release(id: string): void {
    exec(
      this.db,
      this.db.updateTable('jobs').set({ claim_pid: null, claim_at: null }).where('id', '=', id),
    );
  }

  /**
   * A dispatcher killed mid-flight leaves a claim behind. When its pid is gone
   * and the claim is older than CLAIM_STALE_SECONDS, the job goes back in the
   * queue. Returns the ids released.
   */
  clearStaleClaims(): string[] {
    const now = this.clock();
    return transaction(this.db, () => {
      const claimed = all(
        this.db,
        this.db
          .selectFrom('jobs')
          .select(['id', 'claim_pid', 'claim_at'])
          .where('claim_pid', 'is not', null),
      );
      const cleared: string[] = [];
      for (const { id, claim_pid: pid, claim_at: at } of claimed) {
        const claimedAt = at === null ? null : DateTime.fromISO(at, { setZone: true });
        const age =
          claimedAt?.isValid === true
            ? (now.toMillis() - claimedAt.toMillis()) / 1000
            : CLAIM_STALE_SECONDS + 1;
        if (isAlive(pid as number) || age <= CLAIM_STALE_SECONDS) continue;
        this.release(id);
        log(`cleared stale claim on ${id} (pid ${pid})`);
        cleared.push(id);
      }
      return cleared;
    });
  }

  // --- housekeeping -----------------------------------------------------------

  /**
   * Tombstone done jobs whose last run ended more than DONE_RETENTION_DAYS ago,
   * and delete brief files older than BRIEF_RETENTION_DAYS. Runs are kept.
   */
  prune(now: DateTime): { tombstoned: string[]; briefsDeleted: number } {
    const tombstoned = transaction(this.db, () => {
      const rows = all(
        this.db,
        this.db
          .selectFrom('jobs')
          .innerJoin('runs', 'runs.job_id', 'jobs.id')
          .select(['jobs.id as id', 'runs.started_at as started_at', 'runs.ended_at as ended_at'])
          .where('jobs.status', '=', 'done')
          .where('jobs.deleted_at', 'is', null),
      );
      const last = new Map<string, number>();
      for (const row of rows) {
        const at = DateTime.fromISO(row.ended_at ?? row.started_at, { setZone: true });
        if (!at.isValid) continue;
        last.set(row.id, Math.max(last.get(row.id) ?? 0, at.toMillis()));
      }
      const out: string[] = [];
      for (const [id, at] of last) {
        if (Math.floor((now.toMillis() - at) / 86_400_000) <= DONE_RETENTION_DAYS) continue;
        exec(
          this.db,
          this.db
            .updateTable('jobs')
            .set({ deleted_at: isoSeconds(now) })
            .where('id', '=', id),
        );
        out.push(id);
      }
      return out.sort();
    });

    let briefsDeleted = 0;
    const cutoff = now.toMillis() - BRIEF_RETENTION_DAYS * 86_400_000;
    const dir = paths().briefs;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      names = [];
    }
    for (const name of names) {
      const file = join(dir, name);
      try {
        if (statSync(file).mtimeMs < cutoff) {
          rmSync(file);
          briefsDeleted += 1;
        }
      } catch {
        // Gone already, or not ours to remove.
      }
    }
    return { tombstoned, briefsDeleted };
  }

  // --- internals --------------------------------------------------------------

  /** Move a recurring job's passed series due to its first occurrence after now (in place). */
  private advanceSeries(job: Job, now: DateTime): void {
    if (resolve(job.due, job.tz) > now) return;
    const next = nextSeriesDue(job, job.due, now);
    if (next === null) {
      job.status = 'failed';
      log(`${job.id}: could not advance past now, marking failed`);
      return;
    }
    const limit = seriesLimit(job, now);
    if (limit !== null && resolve(next, job.tz) > limit) {
      job.status = 'done';
      return;
    }
    job.due = next;
    log(`${job.id} re-armed for ${job.due}`);
  }

  /**
   * Validate and resolve a create: the fields of the job it makes, except the
   * id and label, which need the table. Shared by `create` and `previewCreate`.
   */
  private draft(input: CreateJob, now: DateTime): DraftJob {
    if (!input.text || !input.text.trim()) throw new Invalid('text is required');
    if (input.preset) {
      if (input.at || input.in) throw new Invalid(ONLY_ONE_START);
    } else if (Boolean(input.at) === Boolean(input.in)) {
      throw new Invalid('pass exactly one of --at or --in');
    }
    const zone = input.tz || localTzName();
    checkZone(zone);
    const due = input.preset
      ? resolvePreset(input.preset, now, zone)
      : input.at
        ? parseAt(input.at, { now, zone })
        : advance(now, input.in as string).setZone(zone);
    // A first run earlier today is allowed (it runs at once; previews warn). One more
    // than a day gone is almost always a wrong year or date, and would also run at
    // once, so it is refused. `cronbot fire` is how to run something now.
    if (input.at && due < now.minus({ days: 1 })) {
      throw new Invalid(
        `--at ${input.at} is more than a day in the past (${due.setZone(zone).toFormat('yyyy-MM-dd HH:mm')}); ` +
          'check the date, or add it for later and run it now with cronbot fire',
      );
    }
    const kind = input.kind ?? 'check';
    if (!(JOB_KINDS as readonly string[]).includes(kind)) {
      throw new Invalid(`unknown job kind "${kind}"; use one of: ${JOB_KINDS.join(', ')}`);
    }
    if (kind === 'ask' && (input.every || input.until)) {
      throw new Invalid('an ask runs once: it cannot take --every or --until');
    }
    if (input.every) checkEvery(input.every);
    if (input.until) parseAt(input.until, { now, zone });
    const cwd = checkCwd(input.cwd);
    const agent = checkAgent(input.agent);
    const permissionMode = input.permission_mode || null;
    if (permissionMode !== null) this.checkPermissionMode(agent, permissionMode);
    return {
      text: input.text,
      context: input.context || null,
      due: naive(due),
      tz: zone,
      every: input.every || null,
      until: input.until || null,
      cwd,
      workspace: input.workspace || this.config.default_workspace,
      agent,
      permission_mode: permissionMode,
      status: 'pending',
      origin: input.origin ?? null,
      created_at: isoSeconds(now),
      claim_pid: null,
      claim_at: null,
      deferrals: 0,
      retry_due: null,
      deleted_at: null,
      kind,
    };
  }

  private newLabel(input: CreateJob, id: string): string {
    return uniqueSlug(this.takenLabels(), input.label || slugify(input.text), id);
  }

  /** The checks on an edit patch that need no row, and the fields it changes. */
  private checkEdit(patch: EditJob): CheckedEdit {
    if (patch.preset) {
      if (patch.at || patch.in) throw new Invalid(ONLY_ONE_START);
    } else if (patch.at && patch.in) {
      throw new Invalid('pass at most one of --at or --in');
    }
    if (patch.every) checkEvery(patch.every);
    if (patch.tz) checkZone(patch.tz);
    const cwd = patch.cwd === undefined ? undefined : checkCwd(patch.cwd);
    if (patch.text !== undefined && (typeof patch.text !== 'string' || !patch.text.trim())) {
      throw new Invalid('text must be a non-empty string');
    }
    const agent = patch.agent === undefined ? undefined : checkAgent(patch.agent);

    const changed = (
      [
        ['text', patch.text !== undefined],
        ['due', Boolean(patch.at || patch.in || patch.preset)],
        ['tz', patch.tz !== undefined],
        ['cwd', patch.cwd !== undefined],
        ['workspace', patch.workspace !== undefined],
        ['label', patch.label !== undefined],
        ['every', patch.every !== undefined],
        ['until', patch.until !== undefined],
        ['context', patch.context !== undefined],
        ['agent', patch.agent !== undefined],
        ['permission_mode', patch.permission_mode !== undefined],
      ] as const
    )
      .filter(([, given]) => given)
      .map(([name]) => name as string);
    if (changed.length === 0) {
      throw new Invalid(
        'nothing to edit; pass at least one of --text/--at/--in/--tz/--cwd/--workspace/' +
          '--label/--every/--until/--context/--agent/--permission-mode',
      );
    }
    return { changed, cwd, agent };
  }

  /**
   * Apply a checked patch to `job` in place, without saving. Returns the
   * rephase note when a series' first run moved. May add `until` to
   * `checked.changed` when dropping `every` drops it too.
   */
  private applyEdit(job: Job, patch: EditJob, checked: CheckedEdit, now: DateTime): string | null {
    const { changed, cwd, agent } = checked;
    let rephased: string | null = null;

    // The job's own zone, not this host's: an edit from another timezone must
    // not silently re-zone a wall clock chosen on purpose. `tz` moves it.
    const zone = patch.tz || job.tz || localTzName();

    if (patch.text !== undefined) job.text = patch.text;
    if (patch.every !== undefined) {
      job.every = patch.every || null;
      job.retry_due = null;
      if (!job.every && job.until) {
        // `until` is a stopping rule for a repeat that no longer exists.
        job.until = null;
        if (!changed.includes('until')) changed.push('until');
      }
    }
    if (patch.at || patch.in || patch.preset) {
      const due = patch.preset
        ? resolvePreset(patch.preset, now, zone)
        : patch.in
          ? advance(now, patch.in).setZone(zone)
          : parseAt(patch.at as string, { now, zone });
      job.due = naive(due);
      job.deferrals = 0;
      job.retry_due = null;
      // Redating into the future revives a finished job, but never approves one.
      if ((job.status === 'done' || job.status === 'failed') && due > now) {
        job.status = 'pending';
      }
      if (job.every) rephased = `every ${job.every} now runs from ${job.due.slice(11, 16)}`;
    }
    if (patch.tz !== undefined) {
      job.tz = zone;
      job.retry_due = null;
    }
    if (patch.context !== undefined) job.context = patch.context || null;
    if (cwd !== undefined) job.cwd = cwd;
    if (patch.workspace !== undefined) {
      job.workspace = patch.workspace || this.config.default_workspace;
    }
    if (patch.until !== undefined) {
      if (patch.until) parseAt(patch.until, { now, zone });
      job.until = patch.until || null;
    }
    if (patch.label !== undefined) {
      job.label = uniqueSlug(this.takenLabels(job.id), patch.label || slugify(job.text), job.id);
    }
    if (agent !== undefined) job.agent = agent;
    if (patch.permission_mode !== undefined) job.permission_mode = patch.permission_mode || null;
    if ((agent !== undefined || patch.permission_mode !== undefined) && job.permission_mode) {
      this.checkPermissionMode(job.agent, job.permission_mode);
    }
    return rephased;
  }

  private exists(id: string): boolean {
    return (
      first(this.db, this.db.selectFrom('jobs').select('id').where('id', '=', id)) !== undefined
    );
  }

  /** Labels held by live jobs that are not done, optionally ignoring one job. */
  private takenLabels(excludeId?: string): Set<string> {
    let q = this.db
      .selectFrom('jobs')
      .select('label')
      .where('deleted_at', 'is', null)
      .where('status', '!=', 'done');
    if (excludeId !== undefined) q = q.where('id', '!=', excludeId);
    return new Set(all(this.db, q).map((r) => r.label));
  }

  private save(job: Job): void {
    const { id, ...fields } = jobToRow(job);
    exec(this.db, this.db.updateTable('jobs').set(fields).where('id', '=', id));
  }

  private effectiveAgent(agent: AgentName | null): AgentName {
    return agent ?? this.config.default_agent;
  }

  /** A job may set a mode equal to or stricter than its agent's configured one, never looser. */
  private checkPermissionMode(agent: AgentName | null, mode: string): void {
    const name = this.effectiveAgent(agent);
    const configured = this.config.agents[name].permission_mode;
    if (!isAtLeastAsStrict(name, mode, configured)) {
      throw new Invalid(
        `${name} permission mode "${mode}" is looser than the configured "${configured}"; ` +
          'a job may only tighten permissions',
      );
    }
  }

  private trustWarnings(job: Job): Warning[] {
    const agent = this.effectiveAgent(job.agent);
    try {
      if (this.isTrusted(agent, job.cwd)) return [];
    } catch {
      // Cannot tell. The job is already saved; do not fail the call on a guess.
      return [];
    }
    return [
      {
        code: 'cwd_untrusted',
        message:
          `${AGENT_TITLES[agent]} has never run in ${job.cwd}, so it will open on the ` +
          `folder-trust dialog when this fires. Run \`${agent}\` there once.`,
      },
    ];
  }
}
