import { testConfigDir, testHome, testStateDir } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { basename, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig, openDb, paths } from '@cronbot/core';
import { makeCtx, type Ctx } from '@cronbot/dispatch';
import { getPlatform } from '@cronbot/platform';
import { createApp, ensureToken, listenAll, type Listening } from '@cronbot/server';
import { useServiceStubs, useStubs } from '@cronbot/testkit';
import { waitUntilUnloaded } from '../src/commands/service.js';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const AGENT_STUB = fileURLToPath(new URL('../../../packages/testkit/stubs/agent', import.meta.url));

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

function cli(args: string[], env: Record<string, string | undefined> = {}): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', MAIN, ...args], {
      env: { ...process.env, CRONBOT_DRY_INSTALL: '1', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

const shim = (): string => join(paths().binDir, 'cronbot');
const serviceFiles = () =>
  getPlatform().serviceFiles({ nodePath: '', cliPath: '', stateDir: '', env: {} });

let listening: Listening | undefined;
let ctx: Ctx;
let cwd: string;
let port: number;

before(async () => {
  useStubs();
  port = await freePort();
  writeFileSync(
    join(testConfigDir, 'config.toml'),
    `[serve]\nport = ${port}\n[agents.claude]\ncommand = "${AGENT_STUB}"\n[agents.codex]\ncommand = "${AGENT_STUB}"\n`,
  );
  cwd = join(testHome, 'proj');
  mkdirSync(cwd);
  useServiceStubs(testHome);
  ctx = makeCtx({ config: loadConfig(), db: openDb() });
});

after(async () => {
  await listening?.close();
});

test('install writes the shim, service files and token, prints the commands, and is idempotent', async () => {
  const r = await cli(['install']);
  assert.equal(r.code, 0, r.stderr);

  assert.equal(statSync(shim()).mode & 0o777, 0o755);
  const body = readFileSync(shim(), 'utf8');
  assert.match(body, /^#!\/bin\/sh\n/);
  assert.ok(body.includes(`exec "${process.execPath}" "${realpathSync(MAIN)}" "$@"`), body);

  for (const f of serviceFiles()) {
    const text = readFileSync(f.path, 'utf8');
    assert.ok(text.includes(process.execPath), f.path);
    assert.ok(text.includes(realpathSync(MAIN)), f.path);
    assert.ok(r.stdout.includes(f.path), 'announces each file written');
  }
  const token = readFileSync(paths().token, 'utf8').trim();
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.ok(!serviceFiles().some((f) => readFileSync(f.path, 'utf8').includes(token)));

  const commands = getPlatform().installCommands(serviceFiles());
  assert.match(r.stdout, /dry run: commands are shown, not executed/);
  for (const c of commands) assert.ok(r.stdout.includes(`$ ${c.join(' ')}\n`), c.join(' '));

  const again = await cli(['install']);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(readFileSync(shim(), 'utf8'), body);
  assert.equal(readFileSync(paths().token, 'utf8').trim(), token);
});

test('doctor prints every check, in order, and passes once everything is in place', async () => {
  await cli(['install']);
  listening = await listenAll(createApp(ctx, ensureToken()), ['127.0.0.1'], port, {
    log: () => {},
  });
  const r = await cli(['doctor']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const lines = r.stdout.trimEnd().split('\n');
  for (const l of lines) assert.match(l, /^(ok {2}|warn|FAIL) {2}/, l);
  const names = [
    'config',
    'state dir',
    'database integrity',
    'jobs',
    'timezones',
    'claude trusted cwds',
    'codex trusted cwds',
    'stuck runs',
    'server',
    'services installed',
    'daemon loaded',
    'daemon heartbeat',
    'watchdog',
    'shim',
    'skill',
    'hc server status',
    'herdr-app',
    'claude binary',
    'codex binary',
  ];
  const seen = lines.map((l) =>
    l
      .slice(6)
      .replace(/ {2,}.*$/, '')
      .trimEnd(),
  );
  assert.deepEqual(seen, names, r.stdout);
  assert.ok(!lines.some((l) => l.startsWith('FAIL')), r.stdout);
});

test('doctor does not create a missing database', async () => {
  const state = join(testHome, 'fresh-state');
  mkdirSync(state, { recursive: true });
  const db = join(state, basename(paths().db));
  const r = await cli(['doctor'], { CRONBOT_STATE_DIR: state });
  assert.equal(existsSync(db), false, `doctor created ${db}`);
  assert.match(r.stdout, /^warn {2}database\s+no database yet/m);
});

test('doctor with an unreadable database prints one FAIL database line and no "no database yet"', async () => {
  const state = join(testHome, 'corrupt-state');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, basename(paths().db)), 'this is not a sqlite database'.repeat(100));
  const r = await cli(['doctor'], { CRONBOT_STATE_DIR: state });
  const lines = r.stdout.split('\n').filter((l) => /^\S+\s+database\b/.test(l));
  assert.equal(lines.length, 1, r.stdout);
  assert.match(lines[0] as string, /^FAIL {2}database\s+\S/);
  assert.doesNotMatch(r.stdout, /no database yet/);
  assert.equal(r.code, 1);
});

test('doctor with a database that cannot be opened prints one FAIL database line', async () => {
  const state = join(testHome, 'locked-state');
  mkdirSync(state, { recursive: true });
  const file = join(state, basename(paths().db));
  writeFileSync(file, 'x');
  chmodSync(file, 0o000);
  try {
    const r = await cli(['doctor'], { CRONBOT_STATE_DIR: state });
    const lines = r.stdout.split('\n').filter((l) => /^\S+\s+database\b/.test(l));
    assert.equal(lines.length, 1, r.stdout);
    assert.match(lines[0] as string, /^FAIL {2}database\s+\S/);
    assert.doesNotMatch(r.stdout, /no database yet/);
  } finally {
    chmodSync(file, 0o600);
  }
});

test('doctor warns on an nvm node path in the shim and on untrusted cwds and stuck runs', async () => {
  const original = readFileSync(shim(), 'utf8');
  // The shim's node must exist for the nvm warning to be the finding.
  const nvmDir = join(testHome, '.nvm', 'versions', 'node', 'v24.0.0', 'bin');
  mkdirSync(nvmDir, { recursive: true });
  writeFileSync(join(nvmDir, 'node'), '');
  writeFileSync(shim(), `#!/bin/sh\nexec "${join(nvmDir, 'node')}" "/x/main.js" "$@"\n`);

  writeFileSync(join(testHome, '.claude.json'), JSON.stringify({ projects: {} }));
  const { job } = ctx.jobs.create({ text: 'untrusted one', in: '2d', cwd });
  const run = ctx.runs.start(job, job.due, 'claude');
  ctx.db.raw
    .prepare(`update runs set started_at = '2020-01-01T00:00:00Z' where id = ?`)
    .run(run.id);

  const r = await cli(['doctor']);
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /warn {2}shim\s.*nvm/);
  assert.match(r.stdout, /warn {2}claude trusted cwds\s.*untrusted-one/);
  assert.match(r.stdout, /warn {2}stuck runs\s.*running for over 30 min/);
  writeFileSync(shim(), original);
});

test('doctor FAILs and exits 1 on an unresolvable timezone', async () => {
  const { job } = ctx.jobs.create({ text: 'bad zone', in: '3d', cwd });
  ctx.db.raw.prepare(`update jobs set tz = 'Not/AZone' where id = ?`).run(job.id);
  const r = await cli(['doctor']);
  assert.equal(r.code, 1, r.stdout);
  assert.match(r.stdout, /FAIL {2}timezones\s.*Not\/AZone/);
});

test('doctor FAILs when the server is down', async () => {
  await listening?.close();
  listening = undefined;
  const r = await cli(['doctor']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /FAIL {2}server\s/);
});

test('install writes only the daemon service', async () => {
  const r = await cli(['install']);
  assert.equal(r.code, 0, r.stderr);
  const files = serviceFiles();
  assert.equal(files.length, 1);
  assert.match(files[0]!.path, /(com\.cronbot\.daemon\.plist|cronbot\.service)$/);
  assert.match(readFileSync(files[0]!.path, 'utf8'), /daemon/);
  const wrote = r.stdout.split('\n').filter((l) => l.startsWith('wrote '));
  assert.deepEqual(wrote, [`wrote ${shim()}`, `wrote ${files[0]!.path}`]);
});

test('uninstall removes the service files and the shim but keeps the database and config', async () => {
  assert.ok(existsSync(paths().db));
  const r = await cli(['uninstall']);
  assert.equal(r.code, 0, r.stderr);
  for (const f of serviceFiles()) assert.equal(existsSync(f.path), false, f.path);
  assert.equal(existsSync(shim()), false);
  assert.ok(existsSync(paths().db));
  assert.ok(existsSync(paths().configFile));
  assert.ok(existsSync(testStateDir));
  for (const c of getPlatform().uninstallCommands()) {
    assert.ok(r.stdout.includes(`$ ${c.join(' ')}\n`), `${c.join(' ')} in ${r.stdout}`);
  }
});

test('install pins the resolved state and config dirs into the services and the shim', async () => {
  // XDG dirs from the installing shell; launchd and hc never see those variables.
  const xdg = join(testHome, 'xdg');
  const state = join(xdg, 'state', 'cronbot');
  const config = join(xdg, 'config', 'cronbot');
  const r = await cli(['install'], {
    CRONBOT_STATE_DIR: undefined,
    CRONBOT_CONFIG_DIR: undefined,
    XDG_STATE_HOME: join(xdg, 'state'),
    XDG_CONFIG_HOME: join(xdg, 'config'),
  });
  assert.equal(r.code, 0, r.stderr);
  for (const f of serviceFiles()) {
    const text = readFileSync(f.path, 'utf8');
    assert.ok(text.includes(state) && text.includes('CRONBOT_STATE_DIR'), f.path);
    assert.ok(text.includes(config) && text.includes('CRONBOT_CONFIG_DIR'), f.path);
  }
  const shimFile = join(state, 'bin', 'cronbot');
  const seen = spawnSync(
    '/bin/sh',
    [
      '-c',
      `eval "$(grep '^export ' "$0")"; printf '%s\\n%s' "$CRONBOT_STATE_DIR" "$CRONBOT_CONFIG_DIR"`,
      shimFile,
    ],
    { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } },
  );
  assert.equal(seen.stdout, `${state}\n${config}`);
});

// --- the skill ---------------------------------------------------------------

/** The repo's skills/cronbot: what a checkout links (an installed package links its own copy). */
const SKILL_SOURCE = fileURLToPath(new URL('../../../skills/cronbot', import.meta.url));
const claudeSkill = (): string => join(testHome, '.claude', 'skills', 'cronbot');
const codexSkill = (): string => join(testHome, '.codex', 'skills', 'cronbot');
function freshAgentHomes(): void {
  for (const dir of ['.claude', '.codex']) {
    rmSync(join(testHome, dir), { recursive: true, force: true });
    mkdirSync(join(testHome, dir), { recursive: true });
  }
}

test('install without a terminal does not link the skill, and says how to', async () => {
  freshAgentHomes();
  const r = await cli(['install']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /skill: not linked \(no terminal to ask\); run cronbot install --skill/);
  assert.equal(existsSync(claudeSkill()), false);
});

test('install --skill links the skill into Claude Code and Codex, and re-running is fine', async () => {
  freshAgentHomes();
  for (let i = 0; i < 2; i++) {
    const r = await cli(['install', '--skill']);
    assert.equal(r.code, 0, r.stderr);
  }
  for (const link of [claudeSkill(), codexSkill()]) {
    assert.ok(lstatSync(link).isSymbolicLink(), link);
    assert.equal(readlinkSync(link), SKILL_SOURCE);
    assert.ok(existsSync(join(link, 'SKILL.md')));
  }
  const again = await cli(['install']);
  assert.match(again.stdout, /skill: ~\/\.claude\/skills\/cronbot is linked/);
});

test('install links only into the agents that are installed', async () => {
  freshAgentHomes();
  rmSync(join(testHome, '.codex'), { recursive: true, force: true });
  const r = await cli(['install', '--skill']);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(lstatSync(claudeSkill()).isSymbolicLink());
  assert.equal(existsSync(join(testHome, '.codex')), false, 'never creates an agent dir');
});

test('install refreshes a stale skill link without asking, and leaves a real copy alone', async () => {
  freshAgentHomes();
  mkdirSync(join(testHome, '.claude', 'skills'), { recursive: true });
  symlinkSync(join(testHome, 'old-node', 'cronbot', 'skills', 'cronbot'), claudeSkill());
  mkdirSync(codexSkill(), { recursive: true });
  writeFileSync(join(codexSkill(), 'SKILL.md'), 'my own\n');

  const r = await cli(['install']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readlinkSync(claudeSkill()), SKILL_SOURCE, 'the dangling link was repointed');
  assert.match(
    r.stdout,
    /skill: ~\/\.codex\/skills\/cronbot exists and isn't cronbot's link; left alone/,
  );
  assert.equal(readFileSync(join(codexSkill(), 'SKILL.md'), 'utf8'), 'my own\n');
});

test('install --no-skill never links', async () => {
  freshAgentHomes();
  const r = await cli(['install', '--no-skill']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(existsSync(claudeSkill()), false);
  assert.doesNotMatch(r.stdout, /skill:/);
});

test("doctor reports the skill link, and uninstall removes only cronbot's", async () => {
  freshAgentHomes();
  await cli(['install', '--skill']);
  const ok = await cli(['doctor']);
  assert.match(ok.stdout, /^ok {4}skill {2,}claude: linked; codex: linked$/m);

  rmSync(codexSkill());
  const missing = await cli(['doctor']);
  assert.match(missing.stdout, /^warn {2}skill .*codex: not linked/m);

  // A link to someone else's skill is not cronbot's to remove.
  const other = join(testHome, 'elsewhere');
  mkdirSync(other, { recursive: true });
  symlinkSync(other, codexSkill());
  const r = await cli(['uninstall']);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes(`removed ${claudeSkill()}`));
  assert.equal(existsSync(claudeSkill()), false);
  assert.equal(readlinkSync(codexSkill()), other);
  // Put back what other tests expect.
  rmSync(codexSkill());
  await cli(['install', '--no-skill']);
});

test('a re-install waits for the old daemon to be gone before it starts the new one', async () => {
  // Still shutting down for the first two looks.
  let looks = 0;
  assert.equal(await waitUntilUnloaded(() => Promise.resolve(++looks <= 2), 5000, 1), true);
  assert.equal(looks, 3);

  // One that never goes away does not hang the install.
  assert.equal(await waitUntilUnloaded(() => Promise.resolve(true), 20, 1), false);
});
