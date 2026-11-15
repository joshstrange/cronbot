import { testHome } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { isAtLeastAsStrict, loadConfig, PERMISSION_ORDER } from '../src/config.js';
import {
  Ambiguous,
  Busy,
  Claimed,
  ConfigError,
  CronbotError,
  Forbidden,
  Invalid,
  NotFound,
} from '../src/errors.js';
import { paths } from '../src/paths.js';

const configFile = paths().configFile;
const write = (text: string) => writeFileSync(configFile, text);
const isConfigError = (pattern: RegExp) => (e: unknown) =>
  e instanceof ConfigError && pattern.test(e.message) && e.message.includes(configFile);

afterEach(() => rmSync(configFile, { force: true }));

function assertDefaults(c: ReturnType<typeof loadConfig>) {
  assert.equal(c.default_agent, 'claude');
  assert.equal(c.default_workspace, 'cronbot');
  assert.equal(c.tab_prefix, '⏰ ');
  assert.deepEqual(c.serve, { port: 7477, hosts: ['127.0.0.1'] });
  assert.equal(c.push_command, null);
  assert.equal(c.notes_file, null);
  assert.equal(c.compat.claude_reminders_api, false);
  assert.equal(c.user_name, null);
  assert.deepEqual(c.agents, {
    claude: { command: 'claude', args: ['--chrome'], permission_mode: 'auto', allow_bypass: false },
    codex: { command: 'codex', args: [], permission_mode: 'approve-for-me' },
  });
}

test('missing file gives defaults', () => {
  assertDefaults(loadConfig());
});

test('empty file gives defaults', () => {
  write('');
  assertDefaults(loadConfig());
});

test('defaults are fresh on every load', () => {
  loadConfig().agents.claude.args.push('--mutated');
  assert.deepEqual(loadConfig().agents.claude.args, ['--chrome']);
});

test('an explicit file path is honoured', () => {
  const other = join(testHome, 'other.toml');
  writeFileSync(other, 'default_workspace = "elsewhere"\n');
  assert.equal(loadConfig(other).default_workspace, 'elsewhere');
});

test('unknown key fails naming key and file', () => {
  write('defualt_agent = "codex"\n');
  assert.throws(() => loadConfig(), isConfigError(/defualt_agent/));
});

test('unknown nested key fails naming its dotted path', () => {
  write('[serve]\nprot = 1\n');
  assert.throws(() => loadConfig(), isConfigError(/serve\.prot/));
});

test('bad value fails naming key', () => {
  write('default_agent = "gpt"\n');
  assert.throws(() => loadConfig(), isConfigError(/default_agent/));
});

test('bad nested value fails naming its dotted path', () => {
  write('[serve]\nport = "high"\n');
  assert.throws(() => loadConfig(), isConfigError(/serve\.port/));
});

test('invalid TOML fails naming the file', () => {
  write('default_agent = \n');
  assert.throws(() => loadConfig(), isConfigError(/./));
});

test('claude bypassPermissions without allow_bypass is a ConfigError naming agents.claude.permission_mode', () => {
  write('[agents.claude]\npermission_mode = "bypassPermissions"\n');
  assert.throws(() => loadConfig(), isConfigError(/agents\.claude\.permission_mode/));
});

test('claude bypassPermissions with allow_bypass loads', () => {
  write('[agents.claude]\npermission_mode = "bypassPermissions"\nallow_bypass = true\n');
  const c = loadConfig().agents.claude;
  assert.equal(c.permission_mode, 'bypassPermissions');
  assert.equal(c.allow_bypass, true);
});

test('unknown permission mode for an agent fails naming the key', () => {
  write('[agents.codex]\npermission_mode = "auto"\n');
  assert.throws(() => loadConfig(), isConfigError(/agents\.codex\.permission_mode/));
});

test('permission order: strictest first, compared per agent', () => {
  assert.deepEqual(PERMISSION_ORDER.claude, [
    'plan',
    'dontAsk',
    'manual',
    'acceptEdits',
    'auto',
    'bypassPermissions',
  ]);
  assert.deepEqual(PERMISSION_ORDER.codex, ['read-only', 'ask', 'approve-for-me', 'bypass']);
  assert.equal(isAtLeastAsStrict('claude', 'manual', 'auto'), true);
  assert.equal(isAtLeastAsStrict('claude', 'auto', 'auto'), true);
  assert.equal(isAtLeastAsStrict('claude', 'bypassPermissions', 'auto'), false);
  assert.equal(isAtLeastAsStrict('codex', 'read-only', 'approve-for-me'), true);
  assert.equal(isAtLeastAsStrict('codex', 'bypass', 'approve-for-me'), false);
});

test('permission order: an unknown mode is Invalid, never "stricter"', () => {
  assert.throws(() => isAtLeastAsStrict('codex', 'plan', 'approve-for-me'), Invalid);
  assert.throws(() => isAtLeastAsStrict('claude', 'auto', 'nope'), Invalid);
});

test('agents table sets command and extra args', () => {
  write('[agents.codex]\ncommand = "/opt/codex"\nargs = ["--model","x"]\n');
  assert.deepEqual(loadConfig().agents.codex, {
    command: '/opt/codex',
    args: ['--model', 'x'],
    permission_mode: 'approve-for-me',
  });
});

test('claude args can drop the --chrome default', () => {
  write('[agents.claude]\nargs = []\n');
  assert.deepEqual(loadConfig().agents.claude.args, []);
});

test('top-level settings load', () => {
  write(
    [
      'default_agent = "codex"',
      'default_workspace = "work"',
      'tab_prefix = ""',
      'push_command = "/home/test/bin/push"',
      'notes_file = "/home/test/notes.md"',
      'user_name = "Sam"',
      '[serve]',
      'port = 8080',
      'hosts = ["127.0.0.1", "::1"]',
      '[compat]',
      'claude_reminders_api = true',
      '',
    ].join('\n'),
  );
  const c = loadConfig();
  assert.equal(c.default_agent, 'codex');
  assert.equal(c.default_workspace, 'work');
  assert.equal(c.tab_prefix, '');
  assert.equal(c.push_command, '/home/test/bin/push');
  assert.equal(c.notes_file, '/home/test/notes.md');
  assert.equal(c.user_name, 'Sam');
  assert.deepEqual(c.serve, { port: 8080, hosts: ['127.0.0.1', '::1'] });
  assert.equal(c.compat.claude_reminders_api, true);
});

test('errors carry code and status', () => {
  const cases: [CronbotError, number, string][] = [
    [new NotFound('x'), 404, 'not_found'],
    [new Ambiguous('x'), 409, 'ambiguous_id'],
    [new Claimed('x'), 409, 'claimed'],
    [new Invalid('x'), 400, 'bad_request'],
    [new Forbidden('x'), 403, 'forbidden'],
    [new Busy('x'), 423, 'locked'],
    [new ConfigError('x'), 500, 'config'],
  ];
  for (const [e, status, code] of cases) {
    assert.ok(e instanceof CronbotError && e instanceof Error);
    assert.equal(e.status, status);
    assert.equal(e.code, code);
    assert.equal(e.message, 'x');
    assert.equal(e.name, e.constructor.name);
  }
});

function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const apply = (v: Record<string, string | undefined>) => {
    for (const [k, val] of Object.entries(v)) {
      if (val === undefined) delete process.env[k];
      else process.env[k] = val;
    }
  };
  apply(vars);
  try {
    fn();
  } finally {
    apply(saved);
  }
}

test('paths honour overrides and XDG', () => {
  withEnv(
    { CRONBOT_STATE_DIR: '/home/test/override-state', XDG_STATE_HOME: '/home/test/xdg-state' },
    () => {
      const p = paths();
      assert.equal(p.stateDir, '/home/test/override-state');
      assert.equal(p.db, '/home/test/override-state/cronbot.db');
      assert.equal(p.token, '/home/test/override-state/serve.token');
      assert.equal(p.log, '/home/test/override-state/cronbot.log');
      assert.equal(p.briefs, '/home/test/override-state/briefs');
      assert.equal(p.runsDir, '/home/test/override-state/runs');
      assert.equal(p.binDir, '/home/test/override-state/bin');
      assert.equal(p.inbox, '/home/test/override-state/inbox');
    },
  );
  withEnv({ CRONBOT_STATE_DIR: undefined, XDG_STATE_HOME: '/home/test/xdg-state' }, () => {
    assert.equal(paths().stateDir, '/home/test/xdg-state/cronbot');
  });
  withEnv({ CRONBOT_STATE_DIR: undefined, XDG_STATE_HOME: undefined }, () => {
    assert.equal(paths().stateDir, join(testHome, '.local/state/cronbot'));
  });
  withEnv({ CRONBOT_STATE_DIR: '', XDG_STATE_HOME: 'relative/ignored' }, () => {
    assert.equal(paths().stateDir, join(testHome, '.local/state/cronbot'));
  });

  withEnv(
    { CRONBOT_CONFIG_DIR: '/home/test/override-config', XDG_CONFIG_HOME: '/home/test/xdg-config' },
    () => {
      assert.equal(paths().configDir, '/home/test/override-config');
      assert.equal(paths().configFile, '/home/test/override-config/config.toml');
    },
  );
  withEnv({ CRONBOT_CONFIG_DIR: undefined, XDG_CONFIG_HOME: '/home/test/xdg-config' }, () => {
    assert.equal(paths().configFile, '/home/test/xdg-config/cronbot/config.toml');
  });
  withEnv({ CRONBOT_CONFIG_DIR: undefined, XDG_CONFIG_HOME: undefined }, () => {
    assert.equal(paths().configFile, join(testHome, '.config/cronbot/config.toml'));
  });
});

test('paths are absolute even for a relative override', () => {
  withEnv({ CRONBOT_STATE_DIR: 'rel/state' }, () => {
    assert.equal(paths().stateDir, join(process.cwd(), 'rel/state'));
  });
});
