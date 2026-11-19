// Display formatting for instants the server sent, in the browser's zone. Nothing here parses a
// naive due or a timezone: due times, recurrence and presets are the server's job.

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/** "7:30pm". */
export function formatTime(iso: string): string {
  const d = new Date(iso);
  const h = d.getHours();
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${h % 12 || 12}:${mm}${h < 12 ? 'am' : 'pm'}`;
}

/** "Sun Nov 15". */
export function formatDay(iso: string): string {
  const d = new Date(iso);
  return `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

/** Browser-local calendar days from the day of `nowIso` to the day of `iso`. */
function dayOffset(iso: string, nowIso: string): number {
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((day(new Date(iso)) - day(new Date(nowIso))) / 86_400_000);
}

/** "today", "tomorrow" or "Mon Nov 23": the day of `iso` as seen from the day of `nowIso`. */
export function dayWord(iso: string, nowIso: string): string {
  const offset = dayOffset(iso, nowIso);
  return offset === 0 ? 'today' : offset === 1 ? 'tomorrow' : formatDay(iso);
}

/** "today 7:30pm", "tomorrow 9:00am" or "Mon Nov 23 8:00am". */
export function formatWhen(iso: string, nowIso: string): string {
  return `${dayWord(iso, nowIso)} ${formatTime(iso)}`;
}

/** An agent's display name: "Claude Code" or "Codex"; any other name as it is. */
export function agentName(agent: string): string {
  if (agent === 'claude') return 'Claude Code';
  if (agent === 'codex') return 'Codex';
  return agent;
}

export type DayGroup = 'Today' | 'Tomorrow' | 'This week' | 'Later';

/** Today (overdue included), Tomorrow, This week (the next 7 days) or Later. */
export function dayGroup(iso: string, nowIso: string): DayGroup {
  const offset = dayOffset(iso, nowIso);
  if (offset <= 0) return 'Today';
  if (offset === 1) return 'Tomorrow';
  if (offset < 7) return 'This week';
  return 'Later';
}

const UNITS: Record<string, readonly [one: string, many: string]> = {
  m: ['minute', 'minutes'],
  h: ['hour', 'hours'],
  d: ['day', 'days'],
  w: ['week', 'weeks'],
  mo: ['month', 'months'],
  y: ['year', 'years'],
};

/** "1d" → "every day", "2h" → "every 2 hours". */
export function everyText(every: string): string {
  const m = /^(\d+)(mo|m|h|d|w|y)$/.exec(every);
  const unit = m && UNITS[m[2] as string];
  if (!m || !unit) return `every ${every}`;
  const n = Number(m[1]);
  return n === 1 ? `every ${unit[0]}` : `every ${n} ${unit[1]}`;
}
