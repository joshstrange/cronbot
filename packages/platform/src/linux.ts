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
      return [
        {
          path: join(unitDir(), 'cronbot.service'),
          contents:
            [
              '[Unit]',
              'Description=cronbot daemon',
              '',
              '[Service]',
              `ExecStart=${[o.nodePath, o.cliPath, 'daemon'].map(word).join(' ')}`,
              ...envLines(o.env),
              'Restart=always',
              'RestartSec=10',
              'KillMode=mixed',
              'TimeoutStopSec=30',
              '',
              '[Install]',
              'WantedBy=default.target',
            ].join('\n') + '\n',
        },
      ];
    },

    installCommands(): string[][] {
      return [
        ['systemctl', '--user', 'daemon-reload'],
        ['systemctl', '--user', 'enable', '--now', 'cronbot.service'],
      ];
    },

    uninstallCommands(): string[][] {
      return [
        ['systemctl', '--user', 'disable', '--now', 'cronbot.service'],
        ['systemctl', '--user', 'daemon-reload'],
      ];
    },

    legacyServicePaths(): string[] {
      return ['cronbot-serve.service', 'cronbot-tick.service', 'cronbot-tick.timer'].map((n) =>
        join(unitDir(), n),
      );
    },

    legacyUninstallCommands(): string[][] {
      return [
        ['systemctl', '--user', 'disable', '--now', 'cronbot-serve.service', 'cronbot-tick.timer'],
        ['systemctl', '--user', 'daemon-reload'],
      ];
    },

    async serviceLoaded(): Promise<boolean> {
      try {
        await deps.execFile('systemctl', ['--user', 'is-active', '--quiet', 'cronbot.service']);
        return true;
      } catch {
        return false;
      }
    },

    restartHint(): string {
      return 'systemctl --user restart cronbot.service';
    },

    async notify(o: NotifyOptions): Promise<void> {
      await deps.execFile('notify-send', [o.title, o.message]);
    },
  };
}
