// How the daemon's doctor checks read on screen. Pure, so it is unit tested.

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
