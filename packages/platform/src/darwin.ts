import { join } from 'node:path';
import type {
  NotifyOptions,
  Platform,
  PlatformDeps,
  ServiceFile,
  ServiceOptions,
} from './types.js';

const SERVE_LABEL = 'com.cronbot.serve';
const TICK_LABEL = 'com.cronbot.tick';
export const TERMINAL_NOTIFIERS = [
  '/opt/homebrew/bin/terminal-notifier',
  '/usr/local/bin/terminal-notifier',
] as const;
const OSASCRIPT = '/usr/bin/osascript';

const xml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const str = (s: string, pad: string): string => `${pad}<string>${xml(s)}</string>`;

function shellQuote(s: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

function plist(o: {
  label: string;
  args: string[];
  log: string;
  env: Record<string, string>;
  extra: string[];
}): string {
  const env = Object.entries(o.env)
    .map(([k, v]) => `        <key>${xml(k)}</key>\n${str(v, '        ')}`)
    .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '    <key>Label</key>',
    str(o.label, '    '),
    '    <key>ProgramArguments</key>',
    '    <array>',
    ...o.args.map((a) => str(a, '        ')),
    '    </array>',
    ...o.extra,
    '    <key>StandardOutPath</key>',
    str(o.log, '    '),
    '    <key>StandardErrorPath</key>',
    str(o.log, '    '),
    '    <key>EnvironmentVariables</key>',
    '    <dict>',
    env,
    '    </dict>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

export function darwinPlatform(deps: PlatformDeps): Platform {
  const agentsDir = (): string => join(deps.homeDir(), 'Library', 'LaunchAgents');
  const domain = (): string => `gui/${deps.uid()}`;

  return {
    serviceFiles(o: ServiceOptions): ServiceFile[] {
      return [
        {
          path: join(agentsDir(), `${SERVE_LABEL}.plist`),
          contents: plist({
            label: SERVE_LABEL,
            args: [o.nodePath, o.cliPath, 'serve'],
            log: join(o.stateDir, 'launchd-serve.log'),
            env: o.env,
            // Resident server: restart on any exit, at most once per 10s.
            extra: [
              '    <key>RunAtLoad</key>',
              '    <true/>',
              '    <key>KeepAlive</key>',
              '    <true/>',
              '    <key>ThrottleInterval</key>',
              '    <integer>10</integer>',
            ],
          }),
        },
        {
          path: join(agentsDir(), `${TICK_LABEL}.plist`),
          contents: plist({
            label: TICK_LABEL,
            args: [o.nodePath, o.cliPath, 'tick'],
            log: join(o.stateDir, 'launchd-tick.log'),
            env: o.env,
            extra: [
              '    <key>StartInterval</key>',
              '    <integer>60</integer>',
              '    <key>RunAtLoad</key>',
              '    <true/>',
              '    <key>ProcessType</key>',
              '    <string>Background</string>',
              '    <key>LowPriorityIO</key>',
              '    <true/>',
              '    <key>Nice</key>',
              '    <integer>10</integer>',
            ],
          }),
        },
      ];
    },

    installCommands(files: ServiceFile[]): string[][] {
      // bootout first so a re-install replaces a loaded job; its failure when
      // nothing is loaded is expected and the caller should ignore it.
      return files.flatMap((f) => {
        const label = f.path.replace(/^.*\//, '').replace(/\.plist$/, '');
        return [
          ['launchctl', 'bootout', `${domain()}/${label}`],
          ['launchctl', 'bootstrap', domain(), f.path],
        ];
      });
    },

    uninstallCommands(): string[][] {
      return [SERVE_LABEL, TICK_LABEL].map((l) => ['launchctl', 'bootout', `${domain()}/${l}`]);
    },

    restartHint(): string {
      return `launchctl kickstart -k ${domain()}/${SERVE_LABEL}`;
    },

    async notify(o: NotifyOptions): Promise<void> {
      const notifier = TERMINAL_NOTIFIERS.find((c) => deps.exists(c));
      if (o.focusArgv && o.focusArgv.length > 0 && notifier) {
        try {
          await deps.execFile(notifier, [
            '-title',
            o.title,
            '-message',
            o.message,
            '-sound',
            'Glass',
            // Grouped per job so two notifications in one tick do not replace
            // each other and lose a click target.
            '-group',
            `cronbot/${o.group ?? 'default'}`,
            '-execute',
            o.focusArgv.map(shellQuote).join(' '),
          ]);
          return;
        } catch {
          // fall through to osascript: unclickable beats silent
        }
      }
      // `on run argv`: text travels as arguments, never inside the script.
      await deps.execFile(OSASCRIPT, [
        '-e',
        'on run argv',
        '-e',
        'display notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"',
        '-e',
        'end run',
        o.title,
        o.message,
      ]);
    },
  };
}
