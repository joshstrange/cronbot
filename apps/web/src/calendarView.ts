// How the calendar names its days and colours its entries. Pure, so the grid and the agenda agree.
import { formatTime } from './format';
import { STATUS, type StatusToken } from './outcomes';
import { runStatus } from './runs';
import type { Entry } from './stores/calendar';

const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/** The local date of a `YYYY-MM-DD` day key, at midnight. */
function dayDate(key: string): Date {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
}

/** "Monday 23 November". */
export function longDay(key: string): string {
  const d = dayDate(key);
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** "Today", "Tomorrow", else the long date. Both arguments are `YYYY-MM-DD` day keys. */
export function dayHeading(key: string, todayKey: string): string {
  if (key === todayKey) return 'Today';
  const tomorrow = dayDate(todayKey);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (dayDate(key).getTime() === tomorrow.getTime()) return 'Tomorrow';
  return longDay(key);
}

/** What a planned occurrence is, in words: it has no outcome yet, so it reads as its kind. */
const KINDS: Record<Exclude<Entry['kind'], 'run'>, { token: StatusToken; word: string }> = {
  repeat: { token: 'accent', word: 'repeats' },
  once: { token: 'accent', word: 'runs once' },
  retry: { token: 'neutral', word: 'retry' },
};

/**
 * An entry's colour token and its word. A run that happened reads as its status (a legacy run as
 * imported, never the attention colour); a planned occurrence reads as its kind and is `planned`,
 * which the screens draw as an outline rather than a fill.
 */
export function entryLook(
  e: Entry,
  legacy = false,
): { token: StatusToken; word: string; planned: boolean } {
  if (e.kind === 'run') {
    if (!e.state) return { token: 'neutral', word: 'run', planned: false };
    const look = STATUS[runStatus(e.state, legacy)];
    return { token: look.token, word: look.label, planned: false };
  }
  return { ...KINDS[e.kind], planned: true };
}

/** "November 2026". `month` is 1 to 12. */
export function monthTitle(year: number, month: number): string {
  return `${MONTHS[month - 1]} ${year}`;
}

/** "7:30p", "1:30a": the time in a month cell, short so the label keeps the room. */
export function cellTime(iso: string): string {
  return formatTime(iso).replace(/m$/, '');
}
