import { join } from 'node:path';
import type {
  NotifyOptions,
  Platform,
  PlatformDeps,
  ServiceFile,
  ServiceOptions,
} from './types.js';

/** Quote one word for a systemd ExecStart line. */
function word(s: string): string {
  const e = s.replace(/%/g, '%%').replace(/\$/g, '$$$$');
  return /^[A-Za-z0-9_@+=:,./-]+$/.test(e) ? e : `"${e.replace(/(["\\])/g, '\\$1')}"`;
}

function envLines(env: Record<string, string>): string[] {
  return Object.entries(env).map(([k, v]) => `Environment=${word(`${k}=${v}`)}`);
}

export function linuxPlatform(deps: PlatformDeps): Platform {
  const unitDir = (): string => join(deps.homeDir(), '.config', 'systemd', 'user');

  return {
    serviceFiles(o: ServiceOptions): ServiceFile[] {
      const exec = (verb: string): string =>
        `ExecStart=${[o.nodePath, o.cliPath, verb].map(word).join(' ')}`;
      const unit = (name: string, lines: string[]): ServiceFile => ({
        path: join(unitDir(), name),
        contents: lines.join('\n') + '\n',
      });
      return [
        unit('cronbot-serve.service', [
          '[Unit]',
          'Description=cronbot server',
          '',
          '[Service]',
          exec('serve'),
          ...envLines(o.env),
          'Restart=always',
          'RestartSec=10',
          '',
          '[Install]',
          'WantedBy=default.target',
        ]),
        unit('cronbot-tick.service', [
          '[Unit]',
          'Description=cronbot tick',
          '',
          '[Service]',
          'Type=oneshot',
          exec('tick'),
          ...envLines(o.env),
        ]),
        unit('cronbot-tick.timer', [
          '[Unit]',
          'Description=cronbot tick every minute',
          '',
          '[Timer]',
          'OnBootSec=60',
          'OnUnitActiveSec=60',
          'Persistent=true',
          'Unit=cronbot-tick.service',
          '',
          '[Install]',
          'WantedBy=timers.target',
        ]),
      ];
    },

    installCommands(): string[][] {
      return [
        ['systemctl', '--user', 'daemon-reload'],
        ['systemctl', '--user', 'enable', '--now', 'cronbot-serve.service', 'cronbot-tick.timer'],
      ];
    },

    uninstallCommands(): string[][] {
      return [
        ['systemctl', '--user', 'disable', '--now', 'cronbot-serve.service', 'cronbot-tick.timer'],
        ['systemctl', '--user', 'daemon-reload'],
      ];
    },

    restartHint(): string {
      return 'systemctl --user restart cronbot-serve.service';
    },

    async notify(o: NotifyOptions): Promise<void> {
      await deps.execFile('notify-send', [o.title, o.message]);
    },
  };
}
