// A job's schedule as one sentence, from the fields the job already carries. Display only: due
// times and recurrence are the server's job, so this reads the instants it resolved.
import type { Job } from '@cronbot/protocol';
import { everyText, formatDay, formatTime } from './format';

/** Units of a day or longer repeat at a time of day; minutes and hours do not. */
const DAILY_OR_LONGER = /^\d+(d|w|mo|y)$/;

/** Browser-local calendar days from the day of `nowIso` to the day of `iso`. */
function dayOffset(iso: string, nowIso: string): number {
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((day(new Date(iso)) - day(new Date(nowIso))) / 86_400_000);
}

/** "today at 7:30pm", "tomorrow at 9:00am" or "Mon Nov 23 at 8:00am". */
function dayAndTime(iso: string, nowIso: string): string {
  const offset = dayOffset(iso, nowIso);
  const day = offset === 0 ? 'today' : offset === 1 ? 'tomorrow' : formatDay(iso);
  return `${day} at ${formatTime(iso)}`;
}

/** A naive `YYYY-MM-DD[THH:MM…]` wall clock as "Tue Dec 1": its own date, whatever the zone. */
function untilDay(until: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(until);
  if (!m) return until;
  return formatDay(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toISOString());
}

/**
 * "Runs every day at 7:30pm. Next run today at 7:30pm.", "Runs once, today at 7:30pm." or, for a
 * job that will not run, why not ("Done. It won't run again.").
 */
export function scheduleSentence(job: Job, now: string): string {
  switch (job.status) {
    case 'done':
      return "Done. It won't run again.";
    case 'failed':
      return "Failed. It won't run again.";
    case 'awaiting_approval':
      return 'Waiting for approval before it runs.';
    case 'pending':
      break;
  }

  const next = job.derived.next_fire_instant;
  if (!next) {
    const why = job.derived.error?.trim().replace(/\.$/, '');
    return why ? `Can't work out when it runs next: ${why}.` : "Can't work out when it runs next.";
  }

  if (!job.every) return `Runs once, ${dayAndTime(next, now)}.`;

  // The series' own time of day: a one-off retry may come first, so it is not always the next run.
  const series = job.derived.due_instant ?? next;
  const repeat = DAILY_OR_LONGER.test(job.every)
    ? `${everyText(job.every)} at ${formatTime(series)}`
    : everyText(job.every);
  const until = job.until ? ` until ${untilDay(job.until)}` : '';
  return `Runs ${repeat}${until}. Next run ${dayAndTime(next, now)}.`;
}
