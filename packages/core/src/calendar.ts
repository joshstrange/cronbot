import { DateTime } from 'luxon';
import type { Job } from './jobs.js';
import { advance, naive, parseAt, resolve } from './time.js';

export type OccurrenceKind = 'repeat' | 'once' | 'retry';

export interface Occurrence {
  job_id: string;
  at: DateTime;
  kind: OccurrenceKind;
}

/** Steps walked before giving up on reaching a range, far beyond any real calendar. */
const MAX_STEPS = 100_000;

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
 * A series' wall clock (a naive `due`) as a DateTime in UTC, which has no DST,
 * so stepping it is pure wall-clock arithmetic. Step this, not the resolved
 * instant: 02:30 in a spring-forward gap resolves to 03:30, and stepping that
 * instant would carry 03:30 into every later occurrence.
 */
export function seriesWall(due: string): DateTime {
  return DateTime.fromISO(due, { zone: 'UTC' });
}

/** One step of a series: `every` added to a series wall clock (see `seriesWall`). */
export function stepSeries(job: Job, dt: DateTime): DateTime {
  return advance(dt, job.every as string);
}

/**
 * The series' next wall clock after `wall`: `every` steps until it resolves to
 * an instant strictly after `wall`'s. A step can resolve to an instant already
 * fired: wall 02:30 in a spring-forward gap reads as 03:30, and so does the
 * next hourly step, wall 03:30. The dispatcher fires that instant once, so the
 * series skips the repeat. Null when no step gets past it within MAX_STEPS.
 */
export function nextSeriesWall(job: Job, wall: DateTime): DateTime | null {
  const prev = resolve(naive(wall), job.tz);
  let next = wall;
  for (let i = 0; i < MAX_STEPS; i++) {
    next = stepSeries(job, next);
    if (resolve(naive(next), job.tz) > prev) return next;
  }
  return null;
}

/**
 * A pending job's fire instants in the half-open range [from, to), soonest
 * first (a retry before a series run at the same instant), at most `limit`.
 * The series walks from its current due exactly as the dispatcher advances it:
 * the due always fires, and each later step fires while it is not past `until`.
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
    let wall: DateTime | null = seriesWall(job.due);
    let at = resolve(job.due, job.tz);
    for (let i = 0; at < to && out.length <= limit && i < MAX_STEPS; i++) {
      if (i > 0 && end !== null && at > end) break;
      add(at, 'repeat');
      wall = nextSeriesWall(job, wall);
      if (wall === null) break;
      at = resolve(naive(wall), job.tz);
    }
  }

  out.sort((a, b) => a.at.toMillis() - b.at.toMillis());
  return out.slice(0, limit);
}
