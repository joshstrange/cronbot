import { DateTime } from 'luxon';
import { human, relative, resolve } from '@cronbot/core';
import type { Job, Run } from '@cronbot/protocol';

/** The job's due time as an instant, or null when its zone or wall clock no longer resolves. */
export function dueOf(job: Job): DateTime | null {
  try {
    return resolve(job.due, job.tz);
  } catch {
    return null;
  }
}

function when(job: Job, now: DateTime): { human: string; relative: string } {
  const due = dueOf(job);
  return due
    ? { human: human(due), relative: relative(due, now) }
    : { human: job.due, relative: 'invalid time' };
}

/** `⏰ label - Sat Nov 14 at 9:00am (in 2h), in /cwd[, repeating every X]. (id)` */
export function jobLine(job: Job, now: DateTime, prefix: string): string {
  const w = when(job, now);
  const extra = job.every ? `, repeating every ${job.every}` : '';
  return `${prefix}${job.label} - ${w.human} (${w.relative}), in ${job.cwd}${extra}. (${job.id})`;
}

/** Two lines per job, as the Python `remind list` printed them. */
export function listLines(jobs: Job[], now: DateTime): string[] {
  const lines: string[] = [];
  for (const job of jobs) {
    const due = dueOf(job);
    const flags: string[] = [];
    if (job.every) flags.push(`every ${job.every}`);
    if (job.status !== 'pending') flags.push(job.status);
    if (job.deferrals) flags.push(`deferred x${job.deferrals}`);
    const stamp = due ? due.toFormat('yyyy-MM-dd HH:mm') : job.due;
    const rel = due ? relative(due, now) : 'invalid time';
    lines.push(`${job.id.padEnd(22)} ${stamp}  ${job.label}`);
    lines.push(
      `${''.padEnd(22)} ${rel.padEnd(16)} ${job.text.slice(0, 70)}` +
        (flags.length ? `  [${flags.join(', ')}]` : ''),
    );
  }
  return lines;
}

/** `⏰ label - when (relative)` then the job text. */
export function nextLines(job: Job, now: DateTime, prefix: string): string[] {
  const w = when(job, now);
  return [`${prefix}${job.label} - ${w.human} (${w.relative})`, job.text];
}

export function snoozedLine(job: Job, now: DateTime, prefix: string): string {
  const w = when(job, now);
  return `${prefix}${job.label} snoozed to ${w.human} (${w.relative})`;
}

/** An instant as local time, `yyyy-MM-dd HH:mm`, like `list` shows times. */
function stamp(iso: string): string {
  const dt = DateTime.fromISO(iso).toLocal();
  return dt.isValid ? dt.toFormat('yyyy-MM-dd HH:mm') : iso;
}

/** One line per run: id, state, start time, reason. */
export function runLine(run: Run): string {
  const reason = run.reason ?? run.summary ?? '';
  return `${run.id.padEnd(22)} ${run.state.padEnd(9)} ${stamp(run.started_at)}${reason ? `  ${reason}` : ''}`;
}

export function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}
