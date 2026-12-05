// Store records as the wire shapes in @cronbot/protocol. Routes build every
// job and run they return here.
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isWaiting, type Job, relative, resolve, type Run } from '@cronbot/core';
import type { Ctx } from '@cronbot/dispatch';
import type {
  Derived,
  Job as JobJson,
  Origin,
  PermissionMode,
  Run as RunJson,
} from '@cronbot/protocol';

export type { JobJson, RunJson };

type DateTime = ReturnType<Ctx['clock']>;

/** `YYYY-MM-DDTHH:MM:SS±HH:MM` in the instant's own zone (Python's `isoformat(timespec="seconds")`). */
export function isoSeconds(dt: DateTime): string {
  return dt.setLocale('en-US').toFormat("yyyy-MM-dd'T'HH:mm:ssZZ");
}

/** The server's idea of now, in this host's zone, for `now` fields. */
export function nowStamp(ctx: Ctx): string {
  return isoSeconds(ctx.clock().toLocal());
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isTrusted(job: Job, ctx: Ctx): boolean {
  if (!job.cwd) return false;
  try {
    return ctx.agents(job.agent ?? ctx.config.default_agent).isTrusted(job.cwd);
  } catch {
    // Cannot tell; the adapters never block on a guess, and neither does this.
    return true;
  }
}

/**
 * The read-only `derived` block, computed on every response and never stored.
 * `due_instant` is the very resolve the dispatcher compares with, so a client
 * that displays it cannot disagree with when the job fires. One row whose
 * zone will not resolve gets `error` instead of the time fields; the rest of
 * a list is unaffected.
 */
export function derive(job: Job, ctx: Ctx): Derived {
  let times: Omit<Derived, 'cwd_exists' | 'cwd_trusted' | 'cwd_display'>;
  try {
    const due = resolve(job.due, job.tz);
    const next = ctx.jobs.nextFire(job);
    const now = ctx.clock();
    times = {
      due_instant: isoSeconds(due),
      due_epoch_ms: due.toMillis(),
      next_fire_instant: isoSeconds(next),
      next_fire_epoch_ms: next.toMillis(),
      relative: relative(due, now),
      overdue: due <= now && job.status === 'pending',
    };
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    times = { error: `${err.name}: ${err.message}` };
  }
  return {
    ...times,
    cwd_exists: isDir(job.cwd),
    cwd_trusted: isTrusted(job, ctx),
    cwd_display: homeRelative(job.cwd),
  };
}

/** `path` with the home dir written as `~`, for showing. */
export function homeRelative(path: string): string {
  const home = homedir();
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** A job as the API returns it: the stored fields, `claim` as `{ pid, at }`, and `derived`. */
export function decorateJob(job: Job, ctx: Ctx): JobJson {
  return {
    id: job.id,
    text: job.text,
    context: job.context,
    label: job.label,
    due: job.due,
    tz: job.tz,
    every: job.every,
    until: job.until,
    cwd: job.cwd,
    workspace: job.workspace,
    status: job.status,
    origin: job.origin as Origin | null,
    created_at: job.created_at,
    claim: job.claim_pid === null ? null : { pid: job.claim_pid, at: job.claim_at ?? '' },
    deferrals: job.deferrals,
    agent: job.agent,
    permission_mode: job.permission_mode as PermissionMode | null,
    retry_due: job.retry_due,
    deleted_at: job.deleted_at,
    kind: job.kind,
    derived: derive(job, ctx),
  };
}

/** A run as the API returns it. Dispatcher bookkeeping (`promote_deferrals`, `hook_reported`) stays internal. */
export function serializeRun(
  run: Run,
): RunJson & { acknowledged_at: string | null; tab_closed_at: string | null; waiting: boolean } {
  return {
    id: run.id,
    job_id: run.job_id,
    agent: run.agent,
    occurrence: run.occurrence,
    started_at: run.started_at,
    ended_at: run.ended_at,
    state: run.state,
    promoted_at: run.promoted_at,
    reason: run.reason,
    summary: run.summary,
    snooze_until: run.snooze_until,
    session_id: run.session_id,
    terminal: run.terminal,
    agent_name: run.agent_name,
    tab_label: run.tab_label,
    brief_path: run.brief_path,
    acknowledged_at: run.acknowledged_at,
    tab_closed_at: run.tab_closed_at,
    waiting: isWaiting(run),
  };
}
