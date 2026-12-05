import { testHome, testRoot } from '@cronbot/testkit/env';
import { loadConfig, Invalid, type Config } from '@cronbot/core';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse as parseToml } from 'smol-toml';
import { getAdapter, type AgentAdapter } from '../src/index.js';

// The agents' own config locations must come from HOME (the temp test home),
// never from a real CODEX_HOME / CLAUDE_CONFIG_DIR in the caller's env.
delete process.env.CODEX_HOME;
delete process.env.CLAUDE_CONFIG_DIR;

const claudeJson = join(testHome, '.claude.json');
const codexToml = join(testHome, '.codex', 'config.toml');
const STUB_AGENT = resolve(dirname(fileURLToPath(import.meta.url)), '../../testkit/stubs/agent');

const RUN = 'r-abc123';
const BIN = '"/opt/node/bin/node" "/opt/cronbot/dist/main.js"';
const HOOK_CMD = `${BIN} report --if-unreported --run ${RUN} --hook-stdin`;
const INBOX = '/home/test/state/inbox';

let seq = 0;
function freshDir(name: string): string {
  const dir = join(testRoot, `${name}-${++seq}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function config(patch: (c: Config) => void = () => {}): Config {
  const c = loadConfig(join(testRoot, 'no-such-config.toml'));
  patch(c);
  return c;
}

function launchOpts(over: Partial<Parameters<AgentAdapter['launch']>[0]> = {}) {
  return {
    runId: RUN,
    cwd: '/home/test/project',
    prompt: 'Read the brief and do the job.',
    systemPrompt: 'You are running a scheduled job.\nReport with "cronbot report".',
    cronbotBin: BIN,
    runDir: freshDir('run'),
    permissionMode: 'auto',
    inboxDir: INBOX,
    ...over,
  };
}

/** Every value that follows `flag` in argv. */
function valuesOf(argv: string[], flag: string): string[] {
  return argv.flatMap((a, i) => (a === flag && i + 1 < argv.length ? [argv[i + 1]!] : []));
}

/**
 * Runs `script` with sh -c, where the cronbot prefix is a fake that records
 * its argv and stdin, and returns what the fake saw.
 */
function runHookScript(argv: string[], stdin: string): { args: string[]; stdin: string } {
  const dir = freshDir('fakebin');
  const out = join(dir, 'out.json');
  const fake = join(dir, 'fake-cronbot');
  writeFileSync(
    fake,
    `#!/bin/sh\nnode -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>require("fs").writeFileSync(process.argv[1],JSON.stringify({args:process.argv.slice(2),stdin:s})))' "${out}" "$@"\n`,
  );
  chmodSync(fake, 0o755);
  const [cmd, ...rest] = argv;
  execFileSync(
    cmd!,
    rest.map((a) => a.replaceAll(BIN, `'${fake}'`)),
    { input: stdin },
  );
  return JSON.parse(readFileSync(out, 'utf8')) as { args: string[]; stdin: string };
}

function mtimeGuard(file: string, call: string) {
  assert.ok(existsSync(file), `${file} should exist for this check`);
  const before = statSync(file).mtimeMs;
  const content = readFileSync(file, 'utf8');
  return () => {
    assert.equal(statSync(file).mtimeMs, before, `${call} changed the mtime of ${file}`);
    assert.equal(readFileSync(file, 'utf8'), content, `${call} changed ${file}`);
  };
}

/** Calls every adapter method, checking the agent's config file is untouched after each. */
function exerciseWithoutWriting(adapter: AgentAdapter, file: string, mode: string) {
  const calls: [string, () => unknown][] = [
    ['isTrusted', () => adapter.isTrusted('/home/test/project')],
    ['trustedDirs', () => adapter.trustedDirs()],
    ['launch', () => adapter.launch(launchOpts({ permissionMode: mode }))],
    ['resumeCommand', () => adapter.resumeCommand('abc')],
    ['untrustedHelp', () => adapter.untrustedHelp('/home/test/project')],
    ['parseHookInput', () => adapter.parseHookInput('{}')],
  ];
  for (const [name, call] of calls) {
    const check = mtimeGuard(file, name);
    call();
    check();
  }
}

afterEach(() => {
  rmSync(claudeJson, { force: true });
  rmSync(join(testHome, '.codex'), { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------------

describe('claude launch', () => {
  test('argv is command, mode, config args, session, settings, system prompt, prompt', () => {
    const o = launchOpts({ permissionMode: 'manual' });
    const { argv, env, sessionId } = getAdapter('claude', config()).launch(o);
    assert.match(
      sessionId ?? '',
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    // The agent itself comes first, never an `env` wrapper: Herdr names a
    // terminal's agent after the program it starts.
    assert.deepEqual(env, { CRONBOT_RUN: RUN });
    assert.deepEqual(argv, [
      'claude',
      '--permission-mode',
      'manual',
      '--chrome',
      '--session-id',
      sessionId,
      '--settings',
      join(o.runDir, 'claude-settings.json'),
      '--append-system-prompt',
      o.systemPrompt,
      o.prompt,
    ]);
  });

  test('--chrome arrives through config args and can be removed', () => {
    const c = config((c) => {
      c.agents.claude.args = ['--model', 'opus'];
      c.agents.claude.command = '/home/test/bin/claude';
    });
    const { argv } = getAdapter('claude', c).launch(launchOpts());
    assert.ok(!argv.includes('--chrome'));
    assert.deepEqual(argv.slice(0, 5), [
      '/home/test/bin/claude',
      '--permission-mode',
      'auto',
      '--model',
      'opus',
    ]);
  });

  test('--allow-dangerously-skip-permissions only with allow_bypass, before config args', () => {
    const off = getAdapter('claude', config()).launch(launchOpts()).argv;
    assert.ok(!off.includes('--allow-dangerously-skip-permissions'));
    const c = config((c) => {
      c.agents.claude.allow_bypass = true;
    });
    const on = getAdapter('claude', c).launch(launchOpts()).argv;
    assert.deepEqual(on.slice(1, 5), [
      '--permission-mode',
      'auto',
      '--allow-dangerously-skip-permissions',
      '--chrome',
    ]);
  });

  test('each session id is fresh', () => {
    const a = getAdapter('claude', config());
    assert.notEqual(a.launch(launchOpts()).sessionId, a.launch(launchOpts()).sessionId);
  });

  for (const mode of ['plan', 'dontAsk', 'manual', 'acceptEdits', 'auto']) {
    test(`permission mode ${mode} maps to --permission-mode ${mode}`, () => {
      const { argv } = getAdapter('claude', config()).launch(launchOpts({ permissionMode: mode }));
      assert.deepEqual(valuesOf(argv, '--permission-mode'), [mode]);
    });
  }

  test('permission mode bypassPermissions maps to --permission-mode bypassPermissions', () => {
    const c = config((c) => {
      c.agents.claude.allow_bypass = true;
      c.agents.claude.permission_mode = 'bypassPermissions';
    });
    const { argv } = getAdapter('claude', c).launch(
      launchOpts({ permissionMode: 'bypassPermissions' }),
    );
    assert.deepEqual(valuesOf(argv, '--permission-mode'), ['bypassPermissions']);
    assert.ok(argv.includes('--allow-dangerously-skip-permissions'));
  });

  test('a mode looser than the configured one is refused', () => {
    const a = getAdapter('claude', config());
    assert.throws(() => a.launch(launchOpts({ permissionMode: 'bypassPermissions' })), Invalid);
  });

  test('a caller-resolved command replaces the configured one in argv, for both agents', () => {
    for (const agent of ['claude', 'codex'] as const) {
      const mode = agent === 'claude' ? 'auto' : 'ask';
      const { argv } = getAdapter(agent, config()).launch(
        launchOpts({ permissionMode: mode, command: '/opt/test/bin/agent' }),
      );
      assert.equal(argv[0], '/opt/test/bin/agent', agent);
    }
  });

  test('an unknown mode is refused', () => {
    const a = getAdapter('claude', config());
    assert.throws(() => a.launch(launchOpts({ permissionMode: 'approve-for-me' })), Invalid);
  });

  test('settings file wires Stop, Notification and AskUserQuestion to report --if-unreported', () => {
    const o = launchOpts();
    getAdapter('claude', config()).launch(o);
    const settings = JSON.parse(readFileSync(join(o.runDir, 'claude-settings.json'), 'utf8'));
    const expected = [{ hooks: [{ type: 'command', command: HOOK_CMD }] }];
    assert.deepEqual(settings.hooks, {
      Stop: expected,
      Notification: expected,
      // Only before AskUserQuestion: asking is waiting on the user.
      PreToolUse: [{ matcher: 'AskUserQuestion', ...expected[0] }],
    });
  });

  test('settings file allows exactly one command: cronbot report, by the prefix the brief uses', () => {
    for (const cronbotBin of [BIN, '/home/test/.local/state/cronbot/bin/cronbot']) {
      const o = launchOpts({ cronbotBin, permissionMode: 'manual' });
      getAdapter('claude', config()).launch(o);
      const settings = JSON.parse(readFileSync(join(o.runDir, 'claude-settings.json'), 'utf8'));
      assert.deepEqual(Object.keys(settings).sort(), ['hooks', 'permissions']);
      assert.deepEqual(settings.permissions, { allow: [`Bash(${cronbotBin} report:*)`] });
    }
  });

  test('the hook command hands the hook JSON to cronbot on stdin', () => {
    const o = launchOpts();
    getAdapter('claude', config()).launch(o);
    const settings = JSON.parse(readFileSync(join(o.runDir, 'claude-settings.json'), 'utf8'));
    const payload = '{"session_id":"s-1","hook_event_name":"Stop"}';
    const seen = runHookScript(['/bin/sh', '-c', settings.hooks.Stop[0].hooks[0].command], payload);
    assert.deepEqual(seen, {
      args: ['report', '--if-unreported', '--run', RUN, '--hook-stdin'],
      stdin: payload,
    });
  });

  test('the settings file is created along with a missing run dir', () => {
    const runDir = join(freshDir('parent'), 'runs', RUN);
    getAdapter('claude', config()).launch(launchOpts({ runDir }));
    assert.ok(existsSync(join(runDir, 'claude-settings.json')));
  });

  test('an odd run id is shell-quoted in the hook command', () => {
    const o = launchOpts({ runId: "it's $HOME" });
    getAdapter('claude', config()).launch(o);
    const settings = JSON.parse(readFileSync(join(o.runDir, 'claude-settings.json'), 'utf8'));
    const seen = runHookScript(['/bin/sh', '-c', settings.hooks.Stop[0].hooks[0].command], '');
    assert.deepEqual(seen.args, [
      'report',
      '--if-unreported',
      '--run',
      "it's $HOME",
      '--hook-stdin',
    ]);
  });

  test('the argv runs with its env: CRONBOT_RUN is set and the agent gets the args', async () => {
    const log = join(freshDir('stub'), 'agent.log');
    const c = config((c) => {
      c.agents.claude.command = STUB_AGENT;
    });
    const o = launchOpts();
    const { argv, env } = getAdapter('claude', c).launch(o);
    const child = spawn(argv[0]!, argv.slice(1), {
      env: { ...process.env, STUB_AGENT_LOG: log, ...env },
      stdio: 'ignore',
    });
    try {
      for (let i = 0; i < 100 && !existsSync(log); i++) await new Promise((r) => setTimeout(r, 50));
      const seen = JSON.parse(readFileSync(log, 'utf8').trim());
      assert.equal(seen.cronbot_run, RUN);
      assert.deepEqual(seen.argv, argv.slice(1));
      assert.equal(child.exitCode, null, 'the stub agent keeps running until killed');
    } finally {
      child.kill();
    }
  });
});

describe('claude trust', () => {
  const write = (projects: unknown) => writeFileSync(claudeJson, JSON.stringify({ projects }));

  test('true for a projects[cwd] entry with hasTrustDialogAccepted', () => {
    write({ '/home/test/project': { hasTrustDialogAccepted: true } });
    assert.equal(getAdapter('claude', config()).isTrusted('/home/test/project'), true);
  });

  test('true when the realpath of cwd is the trusted entry', () => {
    const real = freshDir('real');
    const link = join(freshDir('links'), 'proj');
    symlinkSync(real, link);
    write({ [real]: { hasTrustDialogAccepted: true } });
    assert.equal(getAdapter('claude', config()).isTrusted(link), true);
  });

  test('false when the entry is missing or not accepted', () => {
    write({
      '/home/test/other': { hasTrustDialogAccepted: true },
      '/home/test/project': { hasTrustDialogAccepted: false },
    });
    const a = getAdapter('claude', config());
    assert.equal(a.isTrusted('/home/test/project'), false);
    assert.equal(a.isTrusted('/home/test/nowhere'), false);
  });

  test('true when ~/.claude.json is missing', () => {
    assert.equal(getAdapter('claude', config()).isTrusted('/home/test/project'), true);
  });

  test('true when ~/.claude.json is not JSON', () => {
    writeFileSync(claudeJson, '{ not json');
    assert.equal(getAdapter('claude', config()).isTrusted('/home/test/project'), true);
  });

  test('trustedDirs skips nonexistent paths and dedupes by realpath', () => {
    const a = freshDir('alpha');
    const b = freshDir('beta');
    const linkToA = join(freshDir('links'), 'alpha-link');
    symlinkSync(a, linkToA);
    write({
      [b]: { hasTrustDialogAccepted: true },
      [a]: { hasTrustDialogAccepted: true, lastStartTime: 2000 },
      [linkToA]: { hasTrustDialogAccepted: true, lastStartTime: 1000 },
      '/home/test/gone': { hasTrustDialogAccepted: true },
      [freshDir('untrusted')]: { hasTrustDialogAccepted: false },
    });
    assert.deepEqual(getAdapter('claude', config()).trustedDirs(), [
      { path: a, last_used_ms: 2000 },
      { path: b, last_used_ms: null },
    ]);
  });

  test('trustedDirs is empty when ~/.claude.json is unreadable', () => {
    writeFileSync(claudeJson, 'nope');
    assert.deepEqual(getAdapter('claude', config()).trustedDirs(), []);
  });

  test('resume command and untrusted help', () => {
    const a = getAdapter('claude', config());
    assert.equal(a.resumeCommand('1234-abcd'), 'claude --resume 1234-abcd');
    assert.match(a.untrustedHelp('/home/test/project'), /\/home\/test\/project/);
    assert.match(a.untrustedHelp('/home/test/project'), /`claude`/);
  });

  test('hook input yields the session id', () => {
    const a = getAdapter('claude', config());
    assert.deepEqual(a.parseHookInput('{"session_id":"s-1","hook_event_name":"Stop"}'), {
      sessionId: 's-1',
      ignore: false,
    });
    assert.deepEqual(a.parseHookInput('garbage'), { sessionId: null, ignore: false });
  });

  test('a Stop or idle notice with background work still running is busy; other signals are not', () => {
    const sid = 'bg-0001-session';
    const dir = join(testHome, '.claude', 'projects', '-work-proj');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${sid}.jsonl`);
    const started = {
      type: 'user',
      message: { role: 'user', content: [] },
      toolUseResult: { backgroundTaskId: 'bhx', stdout: '', stderr: '' },
    };
    writeFileSync(file, `${JSON.stringify(started)}\n`);
    const a = getAdapter('claude', config());
    const hook = (o: object): string => JSON.stringify({ session_id: sid, ...o });
    try {
      const stop = a.parseHookInput(hook({ hook_event_name: 'Stop' }));
      assert.equal(stop.busy, '1 background task still running (bhx)');
      assert.equal(stop.sessionId, sid);
      assert.equal(stop.ignore, false);
      assert.match(
        a.parseHookInput(
          hook({ hook_event_name: 'Notification', notification_type: 'idle_prompt' }),
        ).busy ?? '',
        /bhx/,
      );
      // Needs the user whatever is running.
      for (const other of [
        { hook_event_name: 'Notification', notification_type: 'permission_prompt' },
        { hook_event_name: 'Notification' },
        { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion' },
      ]) {
        assert.equal(a.parseHookInput(hook(other)).busy, undefined, JSON.stringify(other));
      }
      // Once the work ends, a Stop is a Stop.
      const done = {
        type: 'user',
        message: {
          role: 'user',
          content:
            '<task-notification>\n<task-id>bhx</task-id>\n<status>completed</status>\n</task-notification>',
        },
      };
      writeFileSync(file, `${JSON.stringify(started)}\n${JSON.stringify(done)}\n`);
      assert.equal(a.parseHookInput(hook({ hook_event_name: 'Stop' })).busy, undefined);
      // No transcript: nothing known, so the signal stands.
      const gone = JSON.stringify({ session_id: 'no-such-session', hook_event_name: 'Stop' });
      assert.deepEqual(a.parseHookInput(gone), { sessionId: 'no-such-session', ignore: false });
      // The hook's transcript_path is read first, wherever it lives, if it is this session's file.
      const elsewhere = join(freshDir('other-config'), `${sid}.jsonl`);
      writeFileSync(elsewhere, `${JSON.stringify(started)}\n`);
      rmSync(file);
      const viaPath = hook({ hook_event_name: 'Stop', transcript_path: elsewhere });
      assert.match(a.parseHookInput(viaPath).busy ?? '', /bhx/);
      const wrongName = hook({
        hook_event_name: 'Stop',
        transcript_path: join(dirname(elsewhere), 'x.jsonl'),
      });
      assert.equal(a.parseHookInput(wrongName).busy, undefined);
    } finally {
      rmSync(join(testHome, '.claude'), { recursive: true, force: true });
    }
  });

  test('never writes ~/.claude.json', () => {
    write({ '/home/test/project': { hasTrustDialogAccepted: true } });
    exerciseWithoutWriting(getAdapter('claude', config()), claudeJson, 'auto');
  });
});

// ---------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------

/** The value of each `-c key=value` override in argv, keyed by key. */
function overrides(argv: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const kv of valuesOf(argv, '-c')) {
    const eq = kv.indexOf('=');
    const key = kv.slice(0, eq);
    out[key] = parseToml(`v = ${kv.slice(eq + 1)}`).v;
  }
  return out;
}

describe('codex launch', () => {
  test('argv is command, mode flags, config args, overrides, prompt; no session id', () => {
    const c = config((c) => {
      c.agents.codex.args = ['--model', 'x'];
    });
    const o = launchOpts({ permissionMode: 'approve-for-me' });
    const { argv, env, sessionId } = getAdapter('codex', c).launch(o);
    assert.equal(sessionId, null);
    assert.deepEqual(env, { CRONBOT_RUN: RUN });
    assert.deepEqual(argv.slice(0, 6), [
      'codex',
      '--approve-for-me',
      '--add-dir',
      INBOX,
      '--model',
      'x',
    ]);
    assert.equal(argv[6], '-c');
    assert.match(argv[7]!, /^developer_instructions=/);
    assert.equal(argv[8], '-c');
    assert.match(argv[9]!, /^notify=/);
    assert.equal(argv.at(-1), o.prompt);
    // The CRONBOT_RUN shell_environment_policy.set override follows notify.
    assert.equal(argv[10], '-c');
    assert.equal(argv.length, 13);
  });

  test('codex launch passes every CRONBOT_* env var via -c shell_environment_policy.set.<NAME>', () => {
    const env = { CRONBOT_STATE_DIR: '/state/dir', CRONBOT_CONFIG_DIR: '/config/dir' };
    const started = getAdapter('codex', config()).launch(
      launchOpts({ permissionMode: 'ask', env }),
    );
    const argv = started.argv;
    const cs = valuesOf(argv, '-c');
    assert.ok(cs.includes(`shell_environment_policy.set.CRONBOT_RUN="${RUN}"`));
    assert.ok(cs.includes('shell_environment_policy.set.CRONBOT_STATE_DIR="/state/dir"'));
    assert.ok(cs.includes('shell_environment_policy.set.CRONBOT_CONFIG_DIR="/config/dir"'));
    // And the process environment, which the notify command needs too.
    assert.deepEqual(started.env, {
      CRONBOT_RUN: RUN,
      CRONBOT_STATE_DIR: '/state/dir',
      CRONBOT_CONFIG_DIR: '/config/dir',
    });
    assert.equal(argv[0], 'codex');
  });

  test('codex env values are TOML-escaped', () => {
    const weird = '/tmp/a b/"q"\\back';
    const { argv } = getAdapter('codex', config()).launch(
      launchOpts({ permissionMode: 'ask', env: { CRONBOT_STATE_DIR: weird } }),
    );
    const kv = valuesOf(argv, '-c').find((v) =>
      v.startsWith('shell_environment_policy.set.CRONBOT_STATE_DIR='),
    )!;
    assert.equal(parseToml(`v = ${kv.slice(kv.indexOf('=') + 1)}`).v, weird);
  });

  test('claude launch unchanged', () => {
    const { argv } = getAdapter('claude', config()).launch(
      launchOpts({ permissionMode: 'auto', env: { CRONBOT_STATE_DIR: '/s' } }),
    );
    assert.ok(!argv.some((a) => a.includes('shell_environment_policy')));
    assert.ok(!argv.includes('-c'));
  });

  test('the system prompt is a developer_instructions override, verbatim', () => {
    const systemPrompt = 'Line one.\n"quoted" \\ back `tick` $HOME ⏰\tend';
    const { argv } = getAdapter('codex', config()).launch(
      launchOpts({ systemPrompt, permissionMode: 'ask' }),
    );
    assert.equal(overrides(argv).developer_instructions, systemPrompt);
  });

  test('notify hands the turn-complete JSON to report --if-unreported on stdin', () => {
    const { argv } = getAdapter('codex', config()).launch(launchOpts({ permissionMode: 'ask' }));
    const notify = overrides(argv).notify as string[];
    assert.ok(Array.isArray(notify));
    assert.ok(
      notify.some((part) => part.includes(HOOK_CMD)),
      'notify runs the report command',
    );
    // Codex appends one JSON argument to the notify argv.
    const payload = '{"type":"agent-turn-complete","thread-id":"t-1"}';
    const seen = runHookScript([...notify, payload], '');
    assert.deepEqual(seen, {
      args: ['report', '--if-unreported', '--run', RUN, '--hook-stdin'],
      stdin: payload,
    });
  });

  const MODES: [string, string[]][] = [
    ['read-only', ['-s', 'read-only', '-a', 'on-request']],
    ['ask', ['-s', 'workspace-write', '-a', 'on-request']],
    ['approve-for-me', ['--approve-for-me']],
    ['bypass', ['--dangerously-bypass-approvals-and-sandbox']],
  ];
  for (const [mode, flags] of MODES) {
    test(`permission mode ${mode} maps to ${flags.join(' ')}`, () => {
      const c = config((c) => {
        c.agents.codex.permission_mode = 'bypass';
      });
      const { argv } = getAdapter('codex', c).launch(launchOpts({ permissionMode: mode }));
      assert.deepEqual(argv.slice(1, 1 + flags.length), flags);
      const all = ['-s', '-a', '--approve-for-me', '--dangerously-bypass-approvals-and-sandbox'];
      const rest = argv.slice(1 + flags.length);
      for (const f of all) assert.ok(!rest.includes(f), `${f} appears only in the mode flags`);
    });
  }

  test('codex approve-for-me and ask add --add-dir <inbox>; read-only and bypass do not; claude unaffected', () => {
    const c = config((c) => {
      c.agents.codex.permission_mode = 'bypass';
      c.agents.claude.permission_mode = 'bypassPermissions';
      c.agents.claude.allow_bypass = true;
    });
    const codex = (mode: string) =>
      getAdapter('codex', c).launch(launchOpts({ permissionMode: mode })).argv;
    // The workspace-write sandbox blocks the server's loopback port, so the
    // agent's `cronbot report` falls back to the mailbox, which must be writable.
    for (const mode of ['approve-for-me', 'ask']) {
      assert.deepEqual(valuesOf(codex(mode), '--add-dir'), [INBOX], mode);
    }
    // read-only can't write anywhere; bypass has no sandbox to open.
    for (const mode of ['read-only', 'bypass']) {
      assert.ok(!codex(mode).includes('--add-dir'), mode);
    }
    for (const mode of ['manual', 'auto', 'bypassPermissions']) {
      const argv = getAdapter('claude', c).launch(launchOpts({ permissionMode: mode })).argv;
      assert.ok(!argv.includes('--add-dir'), mode);
      assert.ok(!argv.includes(INBOX), mode);
    }
  });

  test('a mode looser than the configured one is refused', () => {
    const a = getAdapter('codex', config());
    assert.throws(() => a.launch(launchOpts({ permissionMode: 'bypass' })), Invalid);
  });

  test('an unknown mode is refused', () => {
    const a = getAdapter('codex', config());
    assert.throws(() => a.launch(launchOpts({ permissionMode: 'auto' })), Invalid);
  });

  test('launch writes nothing into the run dir', () => {
    const o = launchOpts({ permissionMode: 'ask' });
    getAdapter('codex', config()).launch(o);
    assert.deepEqual(execFileSync('ls', ['-A', o.runDir]).toString(), '');
  });
});

describe('codex trust', () => {
  const write = (toml: string) => {
    mkdirSync(dirname(codexToml), { recursive: true });
    writeFileSync(codexToml, toml);
  };

  test('true for [projects."<cwd>"] trust_level = "trusted"', () => {
    write('model = "x"\n\n[projects."/home/test/project"]\ntrust_level = "trusted"\n');
    assert.equal(getAdapter('codex', config()).isTrusted('/home/test/project'), true);
  });

  test('true when the realpath of cwd is the trusted entry', () => {
    const real = freshDir('real');
    const link = join(freshDir('links'), 'proj');
    symlinkSync(real, link);
    write(`[projects.${JSON.stringify(real)}]\ntrust_level = "trusted"\n`);
    assert.equal(getAdapter('codex', config()).isTrusted(link), true);
  });

  test('false when the entry is missing or not trusted', () => {
    write(
      '[projects."/home/test/other"]\ntrust_level = "trusted"\n' +
        '[projects."/home/test/project"]\ntrust_level = "untrusted"\n',
    );
    const a = getAdapter('codex', config());
    assert.equal(a.isTrusted('/home/test/project'), false);
    assert.equal(a.isTrusted('/home/test/nowhere'), false);
  });

  test('true when config.toml is missing', () => {
    assert.equal(getAdapter('codex', config()).isTrusted('/home/test/project'), true);
  });

  test('true when config.toml is not TOML', () => {
    write('[projects\n = = =');
    assert.equal(getAdapter('codex', config()).isTrusted('/home/test/project'), true);
  });

  test('CODEX_HOME moves the config file', () => {
    const home = freshDir('codex-home');
    writeFileSync(
      join(home, 'config.toml'),
      '[projects."/home/test/elsewhere"]\ntrust_level = "trusted"\n',
    );
    write('[projects."/home/test/project"]\ntrust_level = "trusted"\n');
    process.env.CODEX_HOME = home;
    try {
      const a = getAdapter('codex', config());
      assert.equal(a.isTrusted('/home/test/elsewhere'), true);
      assert.equal(a.isTrusted('/home/test/project'), false);
    } finally {
      delete process.env.CODEX_HOME;
    }
  });

  test('trustedDirs skips nonexistent paths and dedupes by realpath', () => {
    const a = freshDir('alpha');
    const b = freshDir('beta');
    const linkToA = join(freshDir('links'), 'alpha-link');
    symlinkSync(a, linkToA);
    const entry = (p: string, level = 'trusted') =>
      `[projects.${JSON.stringify(p)}]\ntrust_level = "${level}"\n`;
    write(
      entry(b) +
        entry(a) +
        entry(linkToA) +
        entry('/home/test/gone') +
        entry(freshDir('u'), 'untrusted'),
    );
    assert.deepEqual(getAdapter('codex', config()).trustedDirs(), [
      { path: a, last_used_ms: null },
      { path: b, last_used_ms: null },
    ]);
  });

  test('trustedDirs is empty when config.toml is unreadable', () => {
    write('[[[');
    assert.deepEqual(getAdapter('codex', config()).trustedDirs(), []);
  });

  test('resume command and untrusted help', () => {
    const a = getAdapter('codex', config());
    assert.equal(a.resumeCommand('01a1-thread'), 'codex resume 01a1-thread');
    assert.match(a.untrustedHelp('/home/test/project'), /\/home\/test\/project/);
    assert.match(a.untrustedHelp('/home/test/project'), /`codex`/);
  });

  test('notify input yields the thread id as the session id', () => {
    const a = getAdapter('codex', config());
    const turn = {
      type: 'agent-turn-complete',
      'thread-id': 't-1',
      'turn-id': 'u-1',
      'input-messages': ['Read the brief and do the job.'],
      'last-assistant-message': 'Done.',
    };
    assert.deepEqual(a.parseHookInput(JSON.stringify(turn)), { sessionId: 't-1', ignore: false });
    assert.deepEqual(a.parseHookInput('garbage'), { sessionId: null, ignore: false });
  });

  test("notify input from the TUI's own title-generation turn is ignored", () => {
    const a = getAdapter('codex', config());
    const titleTurn = {
      type: 'agent-turn-complete',
      'thread-id': 't-title',
      'input-messages': [
        'Generate a concise, single-line task title of at most 36 characters and under five words where possible.\n\nUser prompt:\nRead the brief.',
      ],
      'last-assistant-message': '{"title":"Read the brief"}',
    };
    assert.deepEqual(a.parseHookInput(JSON.stringify(titleTurn)), {
      sessionId: null,
      ignore: true,
    });
    const reworded = { ...titleTurn, 'input-messages': ['Name this task.'] };
    assert.equal(a.parseHookInput(JSON.stringify(reworded)).ignore, true);
  });

  test('never writes ~/.codex/config.toml', () => {
    write('[projects."/home/test/project"]\ntrust_level = "trusted"\n');
    exerciseWithoutWriting(getAdapter('codex', config()), codexToml, 'approve-for-me');
  });
});

describe('getAdapter', () => {
  test('returns the named adapter', () => {
    assert.equal(getAdapter('claude', config()).name, 'claude');
    assert.equal(getAdapter('codex', config()).name, 'codex');
  });

  test('an unknown agent is Invalid', () => {
    assert.throws(() => getAdapter('gpt' as 'codex', config()), Invalid);
  });
});
