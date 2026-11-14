import { homedir } from 'node:os';
import { join } from 'node:path';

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
