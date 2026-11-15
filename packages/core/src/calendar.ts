import { DateTime } from 'luxon';
import type { Job } from './jobs.js';
import { advance, naive, parseAt, resolve } from './time.js';

export type OccurrenceKind = 'repeat' | 'once' | 'retry';

export interface Occurrence {
  job_id: string;
  at: DateTime;
  kind: OccurrenceKind;
}

/** Series runs walked before giving up on reaching a range, far beyond any real calendar. */
const MAX_STEPS = 100_000;
/** `every` steps one `nextSeriesDue` takes before giving up (the dispatcher then fails the job). */
const MAX_SERIES_STEPS = 10_000;

/** The instant a series stops at (its `until`), or null when unset or unparseable. */
export function seriesLimit(job: Job, now: DateTime): DateTime | null {
  if (!job.until) return null;
  try {
    return parseAt(job.until, { now, zone: job.tz });
  } catch {
    // An unparseable until never stops the series (as in Python).
    return null;
  }
}

/**
 * The series run after `due`, as a naive wall clock in the job's tz (the form
 * `job.due` is stored in), or null when MAX_SERIES_STEPS steps don't get there.
 * This is the one place a series steps: the dispatcher, the calendar and
 * snoozeOccurrence all advance through it, so they can't drift.
 *
 * It adds `every` to the wall clock, not to the resolved instant, so a daily
 * 02:30 job is back at 02:30 after a spring-forward day reads it as 03:30. It
 * keeps stepping until the step resolves to an instant strictly after both
 * `due`'s own instant and `after`:
 * - a step can resolve to an instant already fired (wall 02:30 in the gap reads
 *   as 03:30, and so does the next hourly step, wall 03:30), and the
 *   dispatcher fires that instant once;
 * - an overdue series fires once and then resumes after now, so pass
 *   `after = now` to skip the runs it missed.
 */
export function nextSeriesDue(job: Job, due: string, after?: DateTime): string | null {
  let floor = resolve(due, job.tz);
  if (after !== undefined && after > floor) floor = after;
  // A wall clock in UTC, which has no DST, so `advance` is pure wall-clock arithmetic.
  let wall: DateTime = DateTime.fromISO(due, { zone: 'UTC' });
  for (let i = 0; i < MAX_SERIES_STEPS; i++) {
    wall = advance(wall, job.every as string);
    const next = naive(wall);
    if (resolve(next, job.tz) > floor) return next;
  }
  return null;
}

/**
 * A pending job's fire instants in the half-open range [from, to), soonest
 * first (a retry before a series run at the same instant), at most `limit`.
 * The series walks from its current due exactly as the dispatcher advances it:
 * the due always fires (once, even when overdue), then the series resumes
 * after now, and each later run fires while it is not past `until`.
 */
export function occurrences(
  job: Job,
  from: DateTime,
  to: DateTime,
  now: DateTime,
  limit = 500,
): Occurrence[] {
  if (job.status !== 'pending' || job.deleted_at !== null) return [];
  const out: Occurrence[] = [];
  const add = (at: DateTime, kind: OccurrenceKind) => {
    if (at >= from && at < to) out.push({ job_id: job.id, at, kind });
  };

  if (job.retry_due !== null) add(resolve(job.retry_due, job.tz), 'retry');

  if (job.every === null) {
    add(resolve(job.due, job.tz), 'once');
  } else {
    const end = seriesLimit(job, now);
    let due: string | null = job.due;
    for (let i = 0; due !== null && out.length <= limit && i < MAX_STEPS; i++) {
      const at = resolve(due, job.tz);
      if (at >= to || (i > 0 && end !== null && at > end)) break;
      add(at, 'repeat');
      due = nextSeriesDue(job, due, now);
    }
  }

  out.sort((a, b) => a.at.toMillis() - b.at.toMillis());
  return out.slice(0, limit);
}
