// The app's four destinations and which one a route belongs to. The active destination is decided
// by route name, never by path prefix: `/` is a prefix of every path.

export type Destination = 'upcoming' | 'activity' | 'calendar' | 'settings';

export const DESTINATIONS: readonly { name: Destination; label: string; icon: string }[] = [
  { name: 'upcoming', label: 'Upcoming', icon: 'schedule' },
  { name: 'activity', label: 'Activity', icon: 'history' },
  { name: 'calendar', label: 'Calendar', icon: 'calendar_month' },
  { name: 'settings', label: 'Settings', icon: 'settings' },
];

const OWNER: Record<string, Destination> = {
  upcoming: 'upcoming',
  job: 'upcoming',
  activity: 'activity',
  'activity-job': 'activity',
  calendar: 'calendar',
  'calendar-job': 'calendar',
  settings: 'settings',
};

/** The destination a route belongs to; null for pages outside the four (a job form, sign-in). */
export function activeDestination(
  routeName: string | symbol | null | undefined,
): Destination | null {
  if (typeof routeName !== 'string') return null;
  return Object.hasOwn(OWNER, routeName) ? (OWNER[routeName] ?? null) : null;
}
