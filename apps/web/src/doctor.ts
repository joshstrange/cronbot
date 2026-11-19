// How the daemon's doctor checks read on screen. Pure, so it is unit tested.
import type { DoctorResponse } from '@cronbot/protocol';
import { formatWhen } from './format';

/** The daemon's heartbeat, as the doctor reports it. */
type DaemonHealth = DoctorResponse['daemon'];

/** A heartbeat older than this means the daemon has stopped ticking. */
export const STALE_MS = 180_000;

/** The doctor's check names, as `cronbot doctor` prints them, in words a person reads. */
const TITLES: Record<string, string> = {
  database: 'Database',
  'database integrity': 'Database',
  jobs: 'Jobs',
  timezones: 'Time zones',
  'claude trusted cwds': 'Claude trusted folders',
  'codex trusted cwds': 'Codex trusted folders',
  'stuck runs': 'Stuck runs',
  'services installed': 'Services installed',
  'daemon loaded': 'Daemon loaded',
};

/** A check's title: a known name in sentence case, else the name with its first letter capitalised. */
export function checkTitle(name: string): string {
  const known = TITLES[name.trim().toLowerCase()];
  if (known) return known;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * Whether the daemon is ticking, and when it last did: the later of its tick start and finish.
 * `checkedAt` is the epoch ms the doctor answered; a heartbeat older than STALE_MS then is stale.
 */
export function daemonTicking(
  daemon: DaemonHealth | null,
  checkedAt: number,
): { ticking: boolean; lastTick: string | null } {
  const times = [daemon?.tick_started_at, daemon?.tick_finished_at]
    .filter((t): t is string => !!t)
    .map((t) => Date.parse(t))
    .filter(Number.isFinite);
  if (!times.length) return { ticking: false, lastTick: null };
  const last = Math.max(...times);
  return { ticking: checkedAt - last <= STALE_MS, lastTick: new Date(last).toISOString() };
}

/** "Last tick today 7:30pm", or "No tick yet": the one wording both screens use. */
export function lastTickText(lastTick: string | null, checkedAt: number): string {
  return lastTick === null
    ? 'No tick yet'
    : `Last tick ${formatWhen(lastTick, new Date(checkedAt).toISOString())}`;
}
