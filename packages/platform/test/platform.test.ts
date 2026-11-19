import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findOnPath, getPlatform, setupPath, type PlatformDeps } from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const golden = join(here, '..', 'test', 'golden');

const opts = {
  nodePath: '/opt/test/node',
  cliPath: '/opt/test/cronbot/cli.js',
  stateDir: '/home/test/.local/state/cronbot',
  env: { PATH: '/usr/bin:/bin', HOME: '/home/test' },
};

type Call = { file: string; args: string[] };
function stubs(present: string[] = [], failFirst = false) {
  const calls: Call[] = [];
  const deps: Partial<PlatformDeps> = {
    execFile: async (file, args) => {
      calls.push({ file, args });
      if (failFirst && calls.length === 1) throw new Error('boom');
    },
    exists: (p) => present.includes(p),
    homeDir: () => '/home/test',
    uid: () => 501,
  };
  return { calls, deps };
}

function checkGolden(os: string, files: { path: string; contents: string }[]) {
  for (const f of files) {
    const g = join(golden, os, f.path.replace(/^.*\//, ''));
    if (process.env['UPDATE_GOLDEN']) {
      mkdirSync(dirname(g), { recursive: true });
      writeFileSync(g, f.contents);
    }
    assert.equal(f.contents, readFileSync(g, 'utf8'), g);
  }
}

describe('darwin service files', () => {
  const p = getPlatform('darwin', stubs().deps);
  const files = p.serviceFiles(opts);

  test('one daemon plist at the LaunchAgents path, matching golden', () => {
    assert.deepEqual(
      files.map((f) => f.path),
      ['/home/test/Library/LaunchAgents/com.cronbot.daemon.plist'],
    );
    checkGolden('darwin', files);
  });

  test('daemon is KeepAlive+RunAtLoad with a 10s throttle', () => {
    const c = files[0]!.contents;
    assert.match(c, /<key>KeepAlive<\/key>\s*<true\/>/);
    assert.match(c, /<key>RunAtLoad<\/key>\s*<true\/>/);
    assert.match(c, /<key>ThrottleInterval<\/key>\s*<integer>10<\/integer>/);
    assert.match(c, /<key>ExitTimeOut<\/key>\s*<integer>30<\/integer>/);
    assert.match(
      c,
      /<string>\/opt\/test\/node<\/string>\s*<string>\/opt\/test\/cronbot\/cli.js<\/string>\s*<string>daemon<\/string>/,
    );
    assert.match(c, /<key>StandardOutPath<\/key>\s*<string>[^<]*launchd-daemon\.log<\/string>/);
    assert.match(c, /<key>StandardErrorPath<\/key>\s*<string>[^<]*launchd-daemon\.log<\/string>/);
    assert.doesNotMatch(c, /StartInterval/);
  });

  test('escapes XML in values', () => {
    const f = p.serviceFiles({ ...opts, env: { X: 'a&b<c>' } });
    assert.match(f[0]!.contents, /a&amp;b&lt;c&gt;/);
  });

  test('install, uninstall and restart hint', () => {
    assert.deepEqual(p.installCommands(files), [
      ['launchctl', 'bootout', 'gui/501/com.cronbot.daemon'],
      ['launchctl', 'bootstrap', 'gui/501', files[0]!.path],
    ]);
    assert.deepEqual(p.uninstallCommands(), [
      ['launchctl', 'bootout', 'gui/501/com.cronbot.daemon'],
    ]);
    assert.equal(p.restartHint(), 'launchctl kickstart -k gui/501/com.cronbot.daemon');
  });

  test('legacy paths and commands match the piece-1 services', () => {
    assert.deepEqual(p.legacyServicePaths(), [
      '/home/test/Library/LaunchAgents/com.cronbot.serve.plist',
      '/home/test/Library/LaunchAgents/com.cronbot.tick.plist',
    ]);
    assert.deepEqual(p.legacyUninstallCommands(), [
      ['launchctl', 'bootout', 'gui/501/com.cronbot.serve'],
      ['launchctl', 'bootout', 'gui/501/com.cronbot.tick'],
    ]);
  });

  test('serviceLoaded is true on exit 0 and false otherwise', async () => {
    const { calls, deps } = stubs();
    assert.equal(await getPlatform('darwin', deps).serviceLoaded(), true);
    assert.deepEqual(calls, [{ file: 'launchctl', args: ['print', 'gui/501/com.cronbot.daemon'] }]);
    const failing = stubs([], true);
    assert.equal(await getPlatform('darwin', failing.deps).serviceLoaded(), false);
  });
});

describe('linux service files', () => {
  const p = getPlatform('linux', stubs().deps);
  const files = p.serviceFiles(opts);

  test('one service unit at the systemd user path, matching golden', () => {
    assert.deepEqual(
      files.map((f) => f.path),
      ['/home/test/.config/systemd/user/cronbot.service'],
    );
    checkGolden('linux', files);
  });

  test('required directives', () => {
    const c = files[0]!.contents;
    assert.match(c, /^Restart=always$/m);
    assert.match(c, /^RestartSec=10$/m);
    assert.match(c, /^KillMode=mixed$/m);
    assert.match(c, /^TimeoutStopSec=30$/m);
    assert.match(c, /^ExecStart=\/opt\/test\/node \/opt\/test\/cronbot\/cli\.js daemon$/m);
    assert.match(c, /^WantedBy=default\.target$/m);
  });

  test('quotes paths with spaces', () => {
    const f = p.serviceFiles({ ...opts, nodePath: '/opt/my node/node' });
    assert.match(f[0]!.contents, /^ExecStart="\/opt\/my node\/node" /m);
  });

  test('install, uninstall and restart hint', () => {
    assert.deepEqual(p.installCommands(files), [
      ['systemctl', '--user', 'daemon-reload'],
      ['systemctl', '--user', 'enable', '--now', 'cronbot.service'],
    ]);
    assert.deepEqual(p.uninstallCommands(), [
      ['systemctl', '--user', 'disable', '--now', 'cronbot.service'],
      ['systemctl', '--user', 'daemon-reload'],
    ]);
    assert.equal(p.restartHint(), 'systemctl --user restart cronbot.service');
  });

  test('legacy paths and commands match the piece-1 services', () => {
    assert.deepEqual(p.legacyServicePaths(), [
      '/home/test/.config/systemd/user/cronbot-serve.service',
      '/home/test/.config/systemd/user/cronbot-tick.service',
      '/home/test/.config/systemd/user/cronbot-tick.timer',
    ]);
    assert.deepEqual(p.legacyUninstallCommands(), [
      ['systemctl', '--user', 'disable', '--now', 'cronbot-serve.service', 'cronbot-tick.timer'],
      ['systemctl', '--user', 'daemon-reload'],
    ]);
  });

  test('serviceLoaded is true on exit 0 and false otherwise', async () => {
    const { calls, deps } = stubs();
    assert.equal(await getPlatform('linux', deps).serviceLoaded(), true);
    assert.deepEqual(calls, [
      { file: 'systemctl', args: ['--user', 'is-active', '--quiet', 'cronbot.service'] },
    ]);
    const failing = stubs([], true);
    assert.equal(await getPlatform('linux', failing.deps).serviceLoaded(), false);
  });
});

test('service files carry no token or secret', () => {
  for (const os of ['darwin', 'linux']) {
    for (const f of getPlatform(os, stubs().deps).serviceFiles(opts)) {
      assert.doesNotMatch(f.contents, /token|secret|password/i);
    }
  }
});

test('unsupported platform throws', () => {
  assert.throws(() => getPlatform('win32'), /unsupported/);
});

describe('setupPath', () => {
  const saved = process.env['PATH'];
  afterEach(() => {
    process.env['PATH'] = saved;
  });

  test('puts the standard dirs first, keeps existing, no duplicates', () => {
    process.env['PATH'] = '/usr/bin:/custom/bin::/opt/homebrew/bin:/custom/bin';
    setupPath();
    const parts = process.env['PATH']!.split(':');
    const home = process.env['HOME']!;
    assert.deepEqual(parts.slice(0, 8), [
      `${home}/.local/bin`,
      `${home}/bin`,
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin',
    ]);
    assert.deepEqual(parts.slice(8), ['/custom/bin']);
    assert.equal(new Set(parts).size, parts.length);
  });

  test('works with an empty PATH', () => {
    delete process.env['PATH'];
    setupPath();
    assert.equal(process.env['PATH']!.split(':').length, 8);
  });
});

describe('findOnPath', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cronbot-which-')));
  const a = join(dir, 'a');
  const b = join(dir, 'b');
  mkdirSync(a);
  mkdirSync(b);
  const tool = (d: string, name: string, mode: number) => {
    writeFileSync(join(d, name), '#!/bin/sh\n');
    chmodSync(join(d, name), mode);
    return join(d, name);
  };
  tool(a, 'plain', 0o644);
  const found = tool(b, 'plain', 0o755);
  mkdirSync(join(a, 'adir'));
  const path = `${a}:${b}`;

  test('a bare name resolves to the first executable file on PATH, absolute', () => {
    assert.equal(findOnPath('plain', path), found, 'a non-executable file is skipped');
    assert.equal(findOnPath('adir', path), null, 'a directory is not a command');
    assert.equal(findOnPath('missing', path), null);
    assert.equal(findOnPath('plain', ''), null);
  });

  test('an absolute path is taken as is when it is executable', () => {
    assert.equal(findOnPath(found, ''), found);
    assert.equal(findOnPath(join(a, 'plain'), path), null);
  });

  test('defaults to the process PATH', () => {
    const saved = process.env['PATH'];
    process.env['PATH'] = path;
    try {
      assert.equal(findOnPath('plain'), found);
    } finally {
      process.env['PATH'] = saved;
    }
  });
});

describe('darwin notify', () => {
  const brew = '/opt/homebrew/bin/terminal-notifier';
  const intel = '/usr/local/bin/terminal-notifier';

  test('terminal-notifier with -execute and per-group -group', async () => {
    const { calls, deps } = stubs([brew]);
    await getPlatform('darwin', deps).notify({
      title: 'T',
      message: 'M',
      focusArgv: ['/opt/test/herdr', 'do', 'agent.focus', '--terminal', 'a b'],
      group: 'job1',
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.file, brew);
    const a = calls[0]!.args;
    assert.equal(a[a.indexOf('-group') + 1], 'cronbot/job1');
    assert.equal(a[a.indexOf('-title') + 1], 'T');
    assert.equal(a[a.indexOf('-message') + 1], 'M');
    assert.equal(a[a.indexOf('-execute') + 1], "/opt/test/herdr do agent.focus --terminal 'a b'");
  });

  test('falls back to /usr/local/bin when homebrew path is absent', async () => {
    const { calls, deps } = stubs([intel]);
    await getPlatform('darwin', deps).notify({ title: 'T', message: 'M', focusArgv: ['x'] });
    assert.equal(calls[0]!.file, intel);
    assert.ok(calls[0]!.args.includes('cronbot/default'));
  });

  test('osascript when there is no focusArgv, text passed as args', async () => {
    const { calls, deps } = stubs([brew]);
    const evil = 'He said "hi" \\ end run';
    await getPlatform('darwin', deps).notify({ title: 'T"', message: evil });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.file, '/usr/bin/osascript');
    const a = calls[0]!.args;
    assert.deepEqual(a.slice(-2), ['T"', evil]);
    assert.ok(a.includes('on run argv'));
    assert.ok(!a.slice(0, -2).some((s) => s.includes(evil)));
  });

  test('osascript when terminal-notifier is not installed', async () => {
    const { calls, deps } = stubs([]);
    await getPlatform('darwin', deps).notify({ title: 'T', message: 'M', focusArgv: ['x'] });
    assert.equal(calls[0]!.file, '/usr/bin/osascript');
  });

  test('osascript when terminal-notifier fails', async () => {
    const { calls, deps } = stubs([brew], true);
    await getPlatform('darwin', deps).notify({ title: 'T', message: 'M', focusArgv: ['x'] });
    assert.deepEqual(
      calls.map((c) => c.file),
      [brew, '/usr/bin/osascript'],
    );
  });
});

test('linux notify uses notify-send', async () => {
  const { calls, deps } = stubs();
  await getPlatform('linux', deps).notify({
    title: 'T',
    message: 'M',
    focusArgv: ['x'],
    group: 'g',
  });
  assert.deepEqual(calls, [{ file: 'notify-send', args: ['T', 'M'] }]);
});

test('golden dir exists', () => {
  assert.ok(existsSync(golden));
});

test('CRONBOT_NOTIFY=off makes notify a no-op on both platforms', async () => {
  const saved = process.env.CRONBOT_NOTIFY;
  process.env.CRONBOT_NOTIFY = 'off';
  try {
    for (const os of ['darwin', 'linux']) {
      const { calls, deps } = stubs(['/opt/homebrew/bin/terminal-notifier']);
      await getPlatform(os, deps).notify({ title: 'T', message: 'M', focusArgv: ['x'] });
      assert.deepEqual(calls, [], os);
    }
  } finally {
    if (saved === undefined) delete process.env.CRONBOT_NOTIFY;
    else process.env.CRONBOT_NOTIFY = saved;
  }
});
