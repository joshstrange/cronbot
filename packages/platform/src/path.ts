import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

/**
 * launchd and systemd hand us a minimal PATH without ~/.local/bin or ~/bin,
 * which is where user-installed tools live. Put the usual dirs first, keep
 * whatever was already there, drop duplicates.
 */
export function setupPath(): void {
  const home = homedir();
  const parts = [
    join(home, '.local', 'bin'),
    join(home, 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ];
  for (const p of (process.env['PATH'] ?? '').split(':')) {
    if (p && !parts.includes(p)) parts.push(p);
  }
  process.env['PATH'] = parts.join(':');
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The absolute path `command` runs as: itself when absolute, else the first
 * executable file of that name on `path` (default: this process's PATH, which
 * `setupPath` has usually widened). Null when there is none.
 *
 * Anything handed to another process to run (hc starts agents from Herdr's
 * own environment; a notification click runs from launchd's) must be resolved
 * here first: a bare name would be looked up on that process's PATH instead.
 */
export function findOnPath(command: string, path = process.env['PATH'] ?? ''): string | null {
  const candidates = isAbsolute(command)
    ? [command]
    : path
        .split(delimiter)
        .filter((d) => isAbsolute(d))
        .map((d) => join(d, command));
  return candidates.find(isExecutableFile) ?? null;
}
