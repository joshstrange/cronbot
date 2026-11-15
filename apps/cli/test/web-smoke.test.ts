import { testConfigDir, testHome } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { useStubs } from '@cronbot/testkit';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const AGENT_STUB = fileURLToPath(new URL('../../../packages/testkit/stubs/agent', import.meta.url));
const SPA_INDEX = fileURLToPath(new URL('../../web/dist/spa/index.html', import.meta.url));
const SKIP = existsSync(SPA_INDEX) ? false : 'web UI not built; run npm run build:web';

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let port: number;
let daemon: ChildProcess | undefined;
let output = '';
const base = () => `http://127.0.0.1:${port}`;

function cli(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', MAIN, ...args], {
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b: Buffer) => (stdout += b.toString()));
    child.stderr.on('data', (b: Buffer) => (stderr += b.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

before(async () => {
  if (SKIP) return;
  useStubs();
  port = await freePort();
  writeFileSync(
    join(testConfigDir, 'config.toml'),
    `[serve]\nhosts = ["127.0.0.1"]\nport = ${port}\n[agents.claude]\ncommand = "${AGENT_STUB}"\n[agents.codex]\ncommand = "${AGENT_STUB}"\n`,
  );
  // The real webDir() finds apps/web/dist/spa; inherit the testkit env.
  const env = { ...process.env };
  delete env.CRONBOT_WEB_DIR;
  daemon = spawn(process.execPath, ['--import', 'tsx', MAIN, 'daemon'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  daemon.stdout?.on('data', (d: Buffer) => (output += d.toString()));
  daemon.stderr?.on('data', (d: Buffer) => (output += d.toString()));
  const deadline = Date.now() + 15_000;
  for (;;) {
    const ok = await fetch(`${base()}/v1/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) break;
    if (Date.now() > deadline) throw new Error(`daemon did not start: ${output}`);
    await sleep(100);
  }
});

after(async () => {
  const d = daemon;
  if (d === undefined || d.exitCode !== null || d.signalCode !== null) return;
  const exited = new Promise<void>((r) => d.once('exit', () => r()));
  d.kill('SIGTERM');
  const timer = setTimeout(() => d.kill('SIGKILL'), 5_000);
  await exited;
  clearTimeout(timer);
});

test('the packaged web UI serves, signs in, and drives the API', { skip: SKIP }, async () => {
  // 1. the SPA shell
  const shell = await fetch(`${base()}/ui/`);
  assert.equal(shell.status, 200);
  assert.match(await shell.text(), /id="?q-app"?/);

  // 2. cronbot ui prints a login link
  const ui = await cli(['ui']);
  assert.equal(ui.code, 0, ui.stderr);
  const link = /(http:\/\/\S+\/ui\/login\?code=\S+)/.exec(ui.stdout)?.[1];
  assert.ok(link, `a login link in: ${ui.stdout}`);

  // 3. GET shows the confirm page; the POST redeems the code (ruling C9)
  const confirm = await fetch(link);
  assert.equal(confirm.status, 200);
  const code = new URL(link).searchParams.get('code') ?? '';
  const login = await fetch(`${base()}/ui/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { Origin: base(), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code }).toString(),
  });
  assert.equal(login.status, 302);
  assert.equal(login.headers.get('location'), '/ui/');
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  assert.match(cookie, /^cronbot_session=.+/);

  // 4. the cookie alone reads
  const list = await fetch(`${base()}/v1/jobs`, { headers: { Cookie: cookie } });
  assert.equal(list.status, 200);

  // 5. a cookie write needs the same Origin and X-Cronbot-UI
  const cwd = mkdtempSync(join(testHome, 'smoke-'));
  const created = await fetch(`${base()}/v1/jobs`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      Origin: base(),
      'X-Cronbot-UI': '1',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text: 'smoke job', in: '3d', cwd }),
  });
  assert.equal(created.status, 201, await created.clone().text());
  const body = (await created.json()) as { job?: { id: string }; id?: string };
  const id = body.job?.id ?? body.id;
  assert.ok(id, 'created job id');

  // 6. a deep link falls back to index.html
  const deep = await fetch(`${base()}/ui/jobs/${id}`);
  assert.equal(deep.status, 200);
  assert.equal(await deep.text(), readFileSync(SPA_INDEX, 'utf8'));
});
