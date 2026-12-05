import { DateTime, IANAZone } from 'luxon';
import { Invalid } from './errors.js';

/** A UTC instant as `YYYY-MM-DDTHH:MM:SSZ`, so stored instants sort as text. */
export function instant(dt: DateTime): string {
  return dt.toUTC().set({ millisecond: 0 }).toISO({ suppressMilliseconds: true }) as string;
}

export type DurKind = 'm' | 'h' | 'd' | 'w' | 'mo' | 'y';

/** The hour a date-only `--at` (or `until`) means. */
const DEFAULT_HOUR = 9;
/** The hour of the 9am presets. */
const PRESET_HOUR = 9;
const DUR_RE = /^(\d+)(mo|m|h|d|w|y)$/;
const MS_PER_MINUTE = 60_000;
const DAY_MS = 86_400_000;
const NAIVE_FORMAT = "yyyy-MM-dd'T'HH:mm:ss";

export function parseDuration(s: string): { kind: DurKind; n: number } {
  const raw = (s ?? '').trim();
  // Units are case-insensitive except a bare capital M, which could mean a minute
  // or a month: it is refused, never guessed.
  if (/^\d+M$/.test(raw)) {
    throw new Invalid(`"${raw}" is ambiguous. Use m for minutes (30m) or mo for months (1mo).`);
  }
  const m = DUR_RE.exec(raw.toLowerCase());
  if (!m) {
    throw new Invalid(
      `cannot parse duration "${s}". Use N + m|h|d|w|mo|y, e.g. 30m, 6h, 3d, 2w, 1mo, 1y.`,
    );
  }
  return { kind: m[2] as DurKind, n: Number(m[1]) };
}

const SECONDS: Record<DurKind, number> = {
  m: 60,
  h: 3600,
  d: 86400,
  w: 604800,
  mo: 28 * 86400,
  y: 365 * 86400,
};

/** Lower-bound seconds, for validating `every`. */
export function durationSeconds(kind: DurKind, n: number): number {
  return SECONDS[kind] * n;
}

export function isValidZone(z: string): boolean {
  return typeof z === 'string' && z !== '' && IANAZone.isValidZone(z);
}

export function localTzName(): string {
  try {
    const z = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return z && isValidZone(z) ? z : 'UTC';
  } catch {
    return 'UTC';
  }
}

interface WallFields {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/**
 * Wall clock + zone -> instant with Python zoneinfo fold=0 semantics:
 * an ambiguous time takes its first occurrence; a nonexistent time is read with
 * the offset in effect before the gap (so 02:30 in the spring gap is 03:30).
 */
function fromWall(w: WallFields, zone: string): DateTime {
  const z = IANAZone.create(zone);
  const guess = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  const before = z.offset(guess - DAY_MS);
  const after = z.offset(guess + DAY_MS);
  const valid = [...new Set([before, after])]
    .map((o) => guess - o * MS_PER_MINUTE)
    .filter((t) => z.offset(t) === (guess - t) / MS_PER_MINUTE);
  const instant = valid.length > 0 ? Math.min(...valid) : guess - before * MS_PER_MINUTE;
  return DateTime.fromMillis(instant, { zone });
}

function wallOf(dt: DateTime): WallFields {
  return {
    year: dt.year,
    month: dt.month,
    day: dt.day,
    hour: dt.hour,
    minute: dt.minute,
    second: dt.second,
  };
}

/** Wall-clock arithmetic (as Python's aware datetime + timedelta): DST never shifts the wall clock. */
function addWall(dt: DateTime, d: Parameters<DateTime['plus']>[0]): DateTime {
  const shifted = DateTime.fromObject(wallOf(dt), { zone: 'UTC' }).plus(d);
  return fromWall(wallOf(shifted), dt.zoneName ?? 'UTC');
}

/** Calendar month arithmetic, clamped to the last valid day. */
export function addMonths(dt: DateTime, n: number): DateTime {
  const idx = dt.month - 1 + n;
  const year = dt.year + Math.floor(idx / 12);
  const month = (((idx % 12) + 12) % 12) + 1;
  const day = Math.min(dt.day, DateTime.utc(year, month, 1).daysInMonth ?? 28);
  return fromWall({ ...wallOf(dt), year, month, day }, dt.zoneName ?? 'UTC');
}

export function advance(dt: DateTime, spec: string): DateTime {
  const { kind, n } = parseDuration(spec);
  switch (kind) {
    case 'm':
      return addWall(dt, { minutes: n });
    case 'h':
      return addWall(dt, { hours: n });
    case 'd':
      return addWall(dt, { days: n });
    case 'w':
      return addWall(dt, { weeks: n });
    case 'mo':
      return addMonths(dt, n);
    case 'y':
      return addMonths(dt, 12 * n);
  }
}

/** Named first-run times. The server resolves them in the job's zone; clients send only the name. */
export const PRESETS = [
  'in-1h',
  'in-3h',
  'in-1w',
  'next-9am',
  'tomorrow-9am',
  'next-monday-9am',
] as const;
export type Preset = (typeof PRESETS)[number];

const MONDAY = 1;

/** 09:00 on `date`'s calendar day plus `days`, in `zone`. */
function nineAm(date: DateTime, days: number, zone: string): DateTime {
  const day = DateTime.fromObject(
    { year: date.year, month: date.month, day: date.day },
    { zone: 'UTC' },
  ).plus({ days });
  return fromWall(
    { year: day.year, month: day.month, day: day.day, hour: PRESET_HOUR, minute: 0, second: 0 },
    zone,
  );
}

export function resolvePreset(p: Preset, now: DateTime, zone: string): DateTime {
  const local = now.setZone(zone);
  switch (p) {
    case 'in-1h':
      return advance(local, '1h');
    case 'in-3h':
      return advance(local, '3h');
    case 'in-1w':
      return advance(local, '1w');
    case 'next-9am': {
      const today = nineAm(local, 0, zone);
      return today > local ? today : nineAm(local, 1, zone);
    }
    case 'tomorrow-9am':
      return nineAm(local, 1, zone);
    case 'next-monday-9am': {
      const days = (MONDAY - local.weekday + 7) % 7;
      const cand = nineAm(local, days, zone);
      return cand > local ? cand : nineAm(local, days + 7, zone);
    }
    default:
      throw new Invalid(`unknown preset "${String(p)}". Use one of: ${PRESETS.join(', ')}`);
  }
}

const DATE_TIME_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/;
const DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const TIME_RE = /^(\d{1,2}):(\d{1,2})$/;

function validWall(w: WallFields): boolean {
  return DateTime.fromObject(w, { zone: 'UTC' }).isValid;
}

/**
 * Deliberately unambiguous forms only; English is the model's job.
 * `zone` is the zone the wall clock is written in; `now` is the reference for HH:MM.
 */
export function parseAt(s: string, opts: { now: DateTime; zone: string }): DateTime {
  const { zone } = opts;
  const now = opts.now.setZone(zone);
  const text = (s ?? '').trim();

  const fail = () =>
    new Invalid(
      `cannot parse "${s}". Use YYYY-MM-DD, 'YYYY-MM-DD HH:MM', or HH:MM. Relative phrasing belongs in --in.`,
    );

  let m = DATE_TIME_RE.exec(text);
  if (m) {
    const w = {
      year: Number(m[1]),
      month: Number(m[2]),
      day: Number(m[3]),
      hour: Number(m[4]),
      minute: Number(m[5]),
      second: Number(m[6] ?? 0),
    };
    if (!validWall(w)) throw fail();
    return fromWall(w, zone);
  }
  m = DATE_RE.exec(text);
  if (m) {
    const w = {
      year: Number(m[1]),
      month: Number(m[2]),
      day: Number(m[3]),
      hour: DEFAULT_HOUR,
      minute: 0,
      second: 0,
    };
    if (!validWall(w)) throw fail();
    return fromWall(w, zone);
  }
  m = TIME_RE.exec(text);
  if (!m) throw fail();
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 23 || minute > 59) throw fail();
  const cand = fromWall({ ...wallOf(now), hour, minute, second: 0 }, zone);
  return cand <= now ? addWall(cand, { days: 1 }) : cand;
}

export function naive(dt: DateTime): string {
  return dt.setLocale('en-US').toFormat(NAIVE_FORMAT);
}

/** Wall clock + zone -> an instant, computed only at comparison time. */
export function resolve(due: string, tz: string): DateTime {
  const parsed = DateTime.fromISO(due, { zone: 'UTC' });
  if (!parsed.isValid) throw new Invalid(`invalid due time "${due}"`);
  if (!isValidZone(tz)) throw new Invalid(`invalid time zone "${tz}"`);
  return fromWall(wallOf(parsed), tz);
}

export function human(dt: DateTime): string {
  return dt
    .setLocale('en-US')
    .toFormat("ccc LLL d 'at' h:mma")
    .replace('AM', 'am')
    .replace('PM', 'pm');
}

export function relative(dt: DateTime, ref: DateTime): string {
  const diff = (dt.toMillis() - ref.toMillis()) / 1000;
  const past = diff < 0;
  const secs = Math.abs(diff);
  // Round to the nearest unit, so 2d23h59m reads "in 3d", not "in 2d".
  const m = Math.round(secs / 60);
  let out: string;
  if (m < 60) out = `${m}m`;
  else {
    const h = Math.round(secs / 3600);
    out = h < 24 ? `${h}h` : `${Math.round(secs / 86400)}d`;
  }
  return past ? `${out} ago` : `in ${out}`;
}
