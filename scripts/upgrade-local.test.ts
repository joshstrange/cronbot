// scripts/upgrade-local.sh against a fake npm, a fake installed package and launcher in temp dirs, and a health
// server in this process. Nothing here touches the real npm, install, state dir, launchctl or systemctl.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), 'upgrade-local.sh');

// `npm view` fails until MISSING_CALLS calls have been made (always, if it is "forever"); `npm install -g` writes the
// package into the fake global root, with a main.js that records how it was called.
const FAKE_NPM = `#!/bin/sh
printf '%s\\n' "$*" >>"$STUB_DIR/npm.log"
case "$1" in
root) printf '%s\\n' "$FAKE_ROOT"; exit 0 ;;
view)
  n=$(cat "$STUB_DIR/view.count" 2>/dev/null || echo 0)
  echo $((n + 1)) >"$STUB_DIR/view.count"
  if [ "$MISSING_CALLS" = forever ] || [ "$n" -lt "$MISSING_CALLS" ]; then echo "npm error 404" >&2; exit 1; fi
  echo "\${2#cronbot@}"; exit 0 ;;
install)
  v="\${3#cronbot@}"
  mkdir -p "$FAKE_ROOT/cronbot/dist"
  printf '{"name":"cronbot","version":"%s"}\\n' "$v" >"$FAKE_ROOT/cronbot/package.json"
  cp "$STUB_DIR/main.js" "$FAKE_ROOT/cronbot/dist/main.js"
  exit 0 ;;
esac
exit 1
`;
const FAKE_MAIN = `require('node:fs').appendFileSync(process.env.STUB_DIR + '/main.log', process.argv.slice(2).join(' ') + '\\n');
`;

let root: string;
let stubDir: string;
let fakeRoot: string;
let stateDir: string;
let configDir: string;
let server: Server;
let health: { status: number; body: unknown };
let env: NodeJS.ProcessEnv;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'cronbot-upgrade-test-'));
  stubDir = join(root, 'stub');
  fakeRoot = join(root, 'lib', 'node_modules');
  stateDir = join(root, 'state');
  configDir = join(root, 'config');
  for (const d of [stubDir, fakeRoot, join(stateDir, 'bin'), configDir])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(stubDir, 'npm'), FAKE_NPM);
  chmodSync(join(stubDir, 'npm'), 0o755);
  writeFileSync(join(stubDir, 'main.js'), FAKE_MAIN);
  health = { status: 200, body: { ok: true, version: '0.1.1' } };
  server = createServer((req, res) => {
    if (req.url !== '/v1/health') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(health.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(health.body));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  writeFileSync(join(configDir, 'config.toml'), `[serve]\nport = ${port}\n`);
  env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    STUB_DIR: stubDir,
    FAKE_ROOT: fakeRoot,
    MISSING_CALLS: '0',
    NODE: process.execPath,
    NPM: join(stubDir, 'npm'),
    CRONBOT_STATE_DIR: stateDir,
    CRONBOT_CONFIG_DIR: configDir,
    UPGRADE_POLL_SECONDS: '0',
    UPGRADE_WAIT_SECONDS: '30',
    UPGRADE_HEALTH_SECONDS: '2',
  };
});

afterEach(async () => {
  await new Promise<void>((ok) => server.close(() => ok()));
  rmSync(root, { recursive: true, force: true });
});

/** The npm install of `version`, already on this machine, with a launcher pointing at it. */
function installedFromNpm(version: string): string {
  const dir = join(fakeRoot, 'cronbot');
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), `{"name":"cronbot","version":"${version}"}\n`);
  const main = join(dir, 'dist', 'main.js');
  writeFileSync(main, '');
  launcher(main);
  return main;
}

/** A checkout's build, with a launcher as `cronbot install` writes it from there. */
function devBuild(): string {
  const dir = join(root, 'checkout', 'apps', 'cli');
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"name":"cronbot","version":"0.0.0"}\n');
  const main = join(dir, 'dist', 'main.js');
  writeFileSync(main, '');
  launcher(main);
  return main;
}

function launcher(entry: string): void {
  writeFileSync(
    join(stateDir, 'bin', 'cronbot'),
    `#!/bin/sh\nexport CRONBOT_STATE_DIR="${stateDir}"\nexec "/usr/bin/node" "${entry}" "$@"\n`,
    { mode: 0o755 },
  );
}

const log = (name: string): string =>
  existsSync(join(stubDir, name)) ? readFileSync(join(stubDir, name), 'utf8') : '';

function upgrade(...args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((ok) => {
    const p = spawn('bash', [SCRIPT, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d: Buffer) => (out += d.toString()));
    p.stderr.on('data', (d: Buffer) => (out += d.toString()));
    p.on('close', (code) => ok({ code: code ?? -1, out }));
  });
}
const lastLine = (out: string): string => out.trimEnd().split('\n').pop() ?? '';

describe('upgrade-local.sh', () => {
  test('waits for npm to have the version, then installs it and checks the daemon', async () => {
    installedFromNpm('0.1.0');
    env.MISSING_CALLS = '2';
    const r = await upgrade('0.1.1');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /waiting for npm to have cronbot@0\.1\.1/);
    assert.equal(log('view.count').trim(), '3');
    assert.match(log('npm.log'), /^install -g cronbot@0\.1\.1$/m);
    // install --skill ran from the newly installed package, not from any cronbot on PATH.
    assert.equal(log('main.log').trim(), 'install --skill');
    assert.equal(lastLine(r.out), 'upgraded: 0.1.0 -> 0.1.1');
    assert.match(r.out, /using node .*npm /);
  });

  test('a leading v on the version is fine', async () => {
    installedFromNpm('0.1.0');
    const r = await upgrade('v0.1.1');
    assert.equal(lastLine(r.out), 'upgraded: 0.1.0 -> 0.1.1');
  });

  test('a dev build is left alone: nothing installed, exit 0, one line saying so', async () => {
    devBuild();
    const r = await upgrade('0.1.1');
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(log('npm.log'), /^install/m);
    assert.equal(log('main.log'), '');
    assert.match(r.out, /--force/);
    assert.match(lastLine(r.out), /^skipped: dev build at .*checkout.*apps\/cli\/dist\/main\.js$/);
  });

  test('--force installs over a dev build', async () => {
    devBuild();
    const r = await upgrade('0.1.1', '--force');
    assert.equal(r.code, 0, r.out);
    assert.match(log('npm.log'), /^install -g cronbot@0\.1\.1$/m);
    assert.equal(log('main.log').trim(), 'install --skill');
    assert.equal(lastLine(r.out), 'upgraded: 0.0.0 -> 0.1.1');
  });

  test('a version that never appears fails, and changes nothing', async () => {
    installedFromNpm('0.1.0');
    env.MISSING_CALLS = 'forever';
    env.UPGRADE_WAIT_SECONDS = '1';
    env.UPGRADE_POLL_SECONDS = '1';
    const r = await upgrade('0.1.1');
    assert.equal(r.code, 1, r.out);
    assert.match(lastLine(r.out), /^failed: cronbot@0\.1\.1 never appeared on npm/);
    assert.doesNotMatch(log('npm.log'), /^install/m);
    assert.equal(log('main.log'), '');
  });

  test('an unhealthy daemon fails loudly and names the version to go back to', async () => {
    installedFromNpm('0.1.0');
    health = { status: 503, body: { ok: false, store: 'broken' } };
    const r = await upgrade('0.1.1');
    assert.equal(r.code, 1, r.out);
    assert.match(lastLine(r.out), /^failed: the daemon didn't answer ok/);
    assert.match(r.out, /previous version was 0\.1\.0/);
    assert.match(r.out, /npm install -g cronbot@0\.1\.0/);
  });

  test('a daemon that is up but still reports the old version fails', async () => {
    installedFromNpm('0.1.0');
    health = { status: 200, body: { ok: true, version: '0.1.0' } };
    const r = await upgrade('0.1.1');
    assert.equal(r.code, 1, r.out);
    assert.match(lastLine(r.out), /^failed: the daemon .* reports 0\.1\.0, not 0\.1\.1/);
  });

  test('an argument that is not a version is refused', async () => {
    const r = await upgrade('latest');
    assert.equal(r.code, 1);
    assert.match(lastLine(r.out), /^failed: not a version: latest/);
  });
});
