import { testConfigDir, testHome, testRoot } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig, openDb, paths } from '@cronbot/core';
import { makeCtx, type Ctx } from '@cronbot/dispatch';
import { getPlatform } from '@cronbot/platform';
import { createApp, ensureToken, listenAll, type Listening } from '@cronbot/server';
import { useStubs } from '@cronbot/testkit';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

function cli(
  args: string[],
  opts: { stdin?: string; env?: Record<string, string | undefined> } = {},
): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', MAIN, ...args], {
      env: { ...process.env, ...opts.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(opts.stdin ?? '');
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

let listening: Listening;
let ctx: Ctx;
let cwd: string;
/** What the server would have started detached. Never the real spawner: it runs `cronbot fire`. */
const spawned: string[] = [];

before(async () => {
  useStubs();
  const port = await freePort();
  writeFileSync(join(testConfigDir, 'config.toml'), `[serve]\nport = ${port}\n`);
  ctx = makeCtx({ config: loadConfig(), db: openDb() });
  cwd = mkdtempSync(join(testHome, 'cwd-'));
  const app = createApp(ctx, ensureToken(), { spawnDetached: (command) => spawned.push(command) });
  listening = await listenAll(app, ['127.0.0.1'], port, {
    log: () => {},
  });
});

after(async () => {
  await listening.close();
});

const ID = '[0-9a-z-]+';

test('add prints the one-line summary, then --json prints the job', async () => {
  const r = await cli(['add', 'check the deploy', '--in', '2h', '--cwd', cwd]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(
    r.stdout,
    new RegExp(`^⏰ deploy - .+ at .+ \\(in 2h\\), in ${cwd}\\. \\(${ID}\\)\n$`),
  );

  const j = await cli([
    'add',
    'weekly sweep',
    '--at',
    '09:00',
    '--every',
    '1w',
    '--cwd',
    cwd,
    '--json',
  ]);
  assert.equal(j.code, 0, j.stderr);
  const job = JSON.parse(j.stdout) as {
    label: string;
    every: string;
    cwd: string;
    origin: { tool: string };
  };
  assert.equal(job.label, 'weekly-sweep');
  assert.equal(job.every, '1w');
  assert.equal(job.cwd, cwd);
  assert.equal(job.origin.tool, 'cli');

  const rep = await cli(['add', 'repeater', '--in', '3h', '--every', '2d', '--cwd', cwd]);
  assert.match(rep.stdout, /, repeating every 2d\. \(/);
});

test('add records the origin the CLI sends', async () => {
  const r = await cli(['add', 'origin probe', '--in', '1d', '--cwd', cwd, '--json'], {
    env: { CLAUDE_CODE_SESSION_ID: 'sess-42' },
  });
  const job = JSON.parse(r.stdout) as { origin: { tool: string; session_id: string; cwd: string } };
  assert.equal(job.origin.tool, 'cli');
  assert.equal(job.origin.session_id, 'sess-42');
  assert.equal(typeof job.origin.cwd, 'string');
});

test('add --context-stdin reads the context from stdin', async () => {
  const r = await cli(
    ['add', 'with context', '--in', '1d', '--cwd', cwd, '--context-stdin', '--json'],
    {
      stdin: '  background from a pipe\n',
    },
  );
  assert.equal(r.code, 0, r.stderr);
  assert.equal((JSON.parse(r.stdout) as { context: string }).context, 'background from a pipe');
});

test('ask sends the words and the cwd, and the server fires the ask hidden', async () => {
  const r = await cli(['ask', 'check', 'the', 'deploy', 'tomorrow', '--cwd', cwd, '--json']);
  assert.equal(r.code, 0, r.stderr);
  const job = JSON.parse(r.stdout) as { id: string; kind: string; text: string; cwd: string };
  assert.equal(job.kind, 'ask');
  assert.equal(job.text, 'check the deploy tomorrow');
  assert.equal(job.cwd, cwd);
  assert.ok(
    spawned.some((c) => c.endsWith(` fire ${job.id} --consume --quiet`)),
    spawned.join('\n'),
  );

  const plain = await cli(['ask', '--stdin', '--cwd', cwd], { stdin: 'look at the PR friday\n' });
  assert.equal(plain.code, 0, plain.stderr);
  assert.match(plain.stdout, /^An agent is scheduling it now \(j-[0-9a-z-]+\)\./);

  const none = await cli(['ask']);
  assert.equal(none.code, 1);
  assert.match(none.stderr, /say what to schedule/);
});

test('edit prints the summary, changed fields and the re-phase note', async () => {
  const made = await cli(['add', 'edit me', '--in', '5h', '--every', '1d', '--cwd', cwd, '--json']);
  const id = (JSON.parse(made.stdout) as { id: string }).id;

  const r = await cli(['edit', id, '--text', 'edited text', '--at', '2099-01-02 07:30']);
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.trimEnd().split('\n');
  assert.match(lines[0] ?? '', new RegExp(`^⏰ edit-me - .+, repeating every 1d\\. \\(${id}\\)$`));
  assert.equal(lines[1], '  changed: text, due');
  assert.equal(lines[2], '  re-phased: every 1d now runs from 07:30');

  const plain = await cli(['edit', id, '--context', 'more']);
  assert.equal(plain.stdout.trimEnd().split('\n').length, 2);

  const none = await cli(['edit', id]);
  assert.equal(none.code, 1);
  assert.match(none.stderr, /^cronbot: nothing to edit/);
});

test('list, next, show, snooze, done, rm', async () => {
  const empty = await cli(['list'], { env: {} });
  assert.equal(empty.code, 0);
  // Earlier tests created jobs; remove them all first to see the empty state.
  const all = JSON.parse((await cli(['list', '--json'])).stdout) as { id: string }[];
  assert.ok(all.length > 0);
  const rmAll = await cli(['rm', ...all.map((j) => j.id)]);
  assert.equal(rmAll.code, 0, rmAll.stderr);
  assert.equal(rmAll.stdout.trimEnd().split('\n').length, all.length);
  assert.match(rmAll.stdout, new RegExp(`^removed ${ID} \\([a-z0-9-]+\\)\n`));
  assert.deepEqual(await cli(['list']).then((r) => [r.code, r.stdout]), [0, 'No jobs.\n']);
  assert.deepEqual(await cli(['next']).then((r) => [r.code, r.stdout]), [0, 'No jobs.\n']);

  const a = JSON.parse(
    (await cli(['add', 'later one', '--in', '3d', '--every', '1w', '--cwd', cwd, '--json'])).stdout,
  ) as { id: string; label: string };
  const b = JSON.parse(
    (await cli(['add', 'sooner one', '--in', '2h', '--cwd', cwd, '--json'])).stdout,
  ) as { id: string; label: string };

  const l = await cli(['list']);
  const lines = l.stdout.trimEnd().split('\n');
  assert.equal(lines.length, 4);
  assert.match(
    lines[0] ?? '',
    new RegExp(`^${b.id}\\s+\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d  sooner-one$`),
  );
  assert.match(lines[1] ?? '', /^ {22} in 2h {12}sooner one$/);
  assert.match(
    lines[2] ?? '',
    new RegExp(`^${a.id}\\s+\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d  later-one$`),
  );
  assert.match(lines[3] ?? '', /^ {22} in 3d +later one {2}\[every 1w\]$/);

  const n = await cli(['next']);
  assert.match(n.stdout, /^⏰ sooner-one - .+ \(in 2h\)\nsooner one\n$/);

  const s = await cli(['show', a.id]);
  assert.equal((JSON.parse(s.stdout) as { id: string }).id, a.id);

  const sn = await cli(['snooze', b.id, '1d']);
  assert.match(sn.stdout, /^⏰ sooner-one snoozed to .+ \(in 1d\)\n$/);

  const d = await cli(['done', b.id]);
  assert.equal(d.stdout, `marked done: ${b.id} (sooner-one)\n`);
  const pending = await cli(['list']);
  assert.ok(!pending.stdout.includes(b.id));
  const everything = await cli(['list', '--all']);
  assert.match(everything.stdout, /\[done\]/);

  const rm = await cli(['rm', a.id]);
  assert.equal(rm.stdout, `removed ${a.id} (later-one)\n`);
});

function startRun(agent: 'claude' | 'codex' = 'claude'): { jobId: string; runId: string } {
  const { job } = ctx.jobs.create({ text: 'run host', in: '1h', cwd });
  const run = ctx.runs.start(job, job.due, agent);
  return { jobId: job.id, runId: run.id };
}

test('report uses $CRONBOT_RUN when --run is absent; runs lists it', async () => {
  const { jobId, runId } = startRun();
  const r = await cli(['report', 'nothing', '--reason', 'x'], { env: { CRONBOT_RUN: runId } });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, `run ${runId}: nothing\n`);

  const runs = await cli(['runs', jobId]);
  assert.equal(runs.code, 0, runs.stderr);
  assert.match(
    runs.stdout,
    new RegExp(`^${runId}\\s+nothing\\s+\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d  x\n$`),
  );
});

test('report spells outcomes needs-you and snooze DUR, and --run wins over the env', async () => {
  const a = startRun();
  const r = await cli(['report', 'needs-you', '--run', a.runId, '--summary', 'ready'], {
    env: { CRONBOT_RUN: 'not-a-run' },
  });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, `run ${a.runId}: needs_you\n`);

  const b = startRun();
  const s = await cli(['report', 'snooze', '2h', '--run', b.runId]);
  assert.equal(s.code, 0, s.stderr);
  assert.equal(s.stdout, `run ${b.runId}: snoozed\n`);

  const missing = await cli(['report', 'nothing']);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /^cronbot: no run id/);
  const noDur = await cli(['report', 'snooze', '--run', b.runId]);
  assert.equal(noDur.code, 1);
  assert.match(noDur.stderr, /^cronbot: snooze needs a duration/);
});

test('report --if-unreported --hook-stdin sends the hook payload verbatim', async () => {
  const claude = startRun('claude');
  const r = await cli(['report', '--if-unreported', '--run', claude.runId, '--hook-stdin'], {
    stdin: JSON.stringify({ session_id: 'claude-sess-1', hook_event_name: 'Stop' }),
  });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(ctx.runs.get(claude.runId).session_id, 'claude-sess-1');

  const codex = startRun('codex');
  const c = await cli(['report', '--if-unreported', '--run', codex.runId, '--hook-stdin'], {
    stdin: JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 'codex-thread-1' }),
  });
  assert.equal(c.code, 0, c.stderr);
  assert.equal(ctx.runs.get(codex.runId).session_id, 'codex-thread-1');
});

test('errors print "cronbot: <message>" on stderr and exit 1', async () => {
  const r = await cli(['show', 'no-such-job']);
  assert.equal(r.code, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^cronbot: .+\n$/);

  const both = await cli(['add', 'x', '--cwd', cwd]);
  assert.equal(both.code, 1);
  assert.match(both.stderr, /^cronbot: /);
});

test('with the server down every API command but report exits 1 with the restart hint', async () => {
  const dir = join(testRoot, 'down-config');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.toml'), `[serve]\nport = ${await freePort()}\n`);
  const hint = getPlatform().restartHint();
  const env = { CRONBOT_CONFIG_DIR: dir };
  const calls: string[][] = [
    ['add', 'x', '--in', '1h', '--cwd', cwd],
    ['edit', 'x', '--text', 'y'],
    ['list'],
    ['show', 'x'],
    ['next'],
    ['snooze', 'x', '1h'],
    ['rm', 'x'],
    ['done', 'x'],
    ['runs', 'x'],
  ];
  for (const args of calls) {
    const r = await cli(args, { env });
    assert.equal(r.code, 1, args.join(' '));
    assert.equal(
      r.stderr,
      `cronbot: the server is not running. Start it with: ${hint}\n`,
      args.join(' '),
    );
  }
  assert.ok(paths().token);
});

/** Env for a CLI whose server is down, with its own state dir (and so its own mailbox). */
async function serverDown(): Promise<{ env: Record<string, string>; inbox: string }> {
  const config = mkdtempSync(join(testRoot, 'down-config-'));
  const state = mkdtempSync(join(testRoot, 'down-state-'));
  writeFileSync(join(config, 'config.toml'), `[serve]\nport = ${await freePort()}\n`);
  return {
    env: { CRONBOT_CONFIG_DIR: config, CRONBOT_STATE_DIR: state },
    inbox: join(state, 'inbox'),
  };
}

test('cli: report with the server down writes one mailbox file with the exact body and exits 0', async () => {
  const { env, inbox } = await serverDown();
  const hook = JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 'th-1' });
  const r = await cli(
    ['report', '--if-unreported', '--hook-stdin', '--summary', 'sum', '--reason', 'why'],
    { env: { ...env, CRONBOT_RUN: 'run-1' }, stdin: hook },
  );
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, '');
  const files = readdirSync(inbox);
  assert.equal(files.length, 1);
  const file = join(inbox, files[0] as string);
  assert.equal(r.stderr, `cronbot: server unreachable; report queued in the mailbox (${file})\n`);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    run: 'run-1',
    body: { outcome: 'if_unreported', reason: 'why', summary: 'sum', hook_raw: hook },
  });

  const s = await cli(['report', 'snooze', '2h', '--run', 'run-2'], { env });
  assert.equal(s.code, 0, s.stderr);
  const second = readdirSync(inbox).find((f) => f.startsWith('run-2-')) as string;
  assert.deepEqual(JSON.parse(readFileSync(join(inbox, second), 'utf8')), {
    run: 'run-2',
    body: { outcome: 'snooze', for: '2h' },
  });
});

test('cli: report on a 4xx does not write the mailbox and exits 1', async () => {
  const r = await cli(['report', 'nothing', '--run', 'no-such-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /^cronbot: .*no-such-run.*\n$/);
  assert.equal(r.stderr.includes('mailbox'), false);
  let queued: string[] = [];
  try {
    queued = readdirSync(paths().inbox).filter((f) => f.endsWith('.json'));
  } catch {
    // No mailbox at all is fine too.
  }
  assert.deepEqual(queued, []);
});

test('cli: the mailbox file is written atomically (no .tmp left behind; name pattern)', async () => {
  const { env, inbox } = await serverDown();
  const before = Date.now();
  const r = await cli(['report', 'needs-you', '--run', 'abc123'], { env });
  assert.equal(r.code, 0, r.stderr);
  const files = readdirSync(inbox);
  assert.equal(files.length, 1, files.join(', '));
  const m = /^abc123-(\d+)-[0-9a-f]{6}\.json$/.exec(files[0] as string);
  assert.ok(m, files[0]);
  assert.ok(Number(m[1]) >= before && Number(m[1]) <= Date.now());
  assert.ok(!files.some((f) => f.startsWith('.') || f.endsWith('.tmp')));
});

test('cli: a report that can be neither sent nor queued prints both errors and exits 1', async () => {
  const { env, inbox } = await serverDown();
  // A file where the mailbox dir should be: the write fails, as in a sandbox that forbids it.
  mkdirSync(join(inbox, '..'), { recursive: true });
  writeFileSync(inbox, '');
  const r = await cli(['report', 'nothing', '--run', 'r1'], { env });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /^cronbot: the server is not running\. Start it with: .*\n/);
  assert.match(r.stderr, /\ncronbot: cannot queue the report in the mailbox \(.+inbox\): .+\n$/);
});

test('fire runs the dispatcher in-process and tick dry-runs', async () => {
  const { job } = ctx.jobs.create({ text: 'fire me', in: '1h', cwd });
  const f = await cli(['fire', job.id, '--quiet']);
  assert.match(f.stdout, new RegExp(`^${job.id}: [a-z]+ `));
  const t = await cli(['tick', '--dry-run']);
  assert.equal(t.code, 0, t.stderr);
});

/** A CLI env whose config lists `hosts`, on the test server's port. */
function uiEnv(hosts: string[]): Record<string, string> {
  const dir = mkdtempSync(join(testHome, 'ui-config-'));
  const list = hosts.map((h) => `"${h}"`).join(', ');
  writeFileSync(
    join(dir, 'config.toml'),
    `[serve]\nport = ${ctx.config.serve.port}\nhosts = [${list}]\n`,
  );
  return { CRONBOT_CONFIG_DIR: dir };
}

function codeIn(out: string): string {
  const m = /\/ui\/login\?code=([\w-]+)/.exec(out);
  assert.ok(m, out);
  return m[1] as string;
}

test('ui prints one link per host and a QR for the first non-loopback host', async () => {
  const r = await cli(['ui'], { env: uiEnv(['127.0.0.1', '192.0.2.10']) });
  assert.equal(r.code, 0, r.stderr);
  const port = ctx.config.serve.port;
  assert.match(
    r.stdout,
    /^Open one of these on the device to sign in \(one use, valid 10 minutes\):\n/,
  );
  const code = codeIn(r.stdout);
  assert.ok(r.stdout.includes(`http://127.0.0.1:${port}/ui/login?code=${code}`));
  assert.ok(r.stdout.includes(`http://192.0.2.10:${port}/ui/login?code=${code}`));
  assert.match(r.stdout, /[█▀▄]/);
});

test('ui --open with no loopback host says so and launches nothing', async () => {
  const r = await cli(['ui', '--open'], { env: uiEnv(['192.0.2.10']) });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /no loopback host in serve\.hosts to open/);
});

test('ui with only a loopback host prints no QR', async () => {
  const r = await cli(['ui'], { env: uiEnv(['127.0.0.1']) });
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /[█▀▄]/);
});

test('ui skips 0.0.0.0 with a note and brackets IPv6', async () => {
  const r = await cli(['ui'], { env: uiEnv(['0.0.0.0', '::1', '2001:db8::1']) });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes("(listening on all interfaces: use this computer's address)"));
  assert.ok(!r.stdout.includes('http://0.0.0.0'));
  assert.match(r.stdout, /http:\/\/\[::1\]:\d+\/ui\/login\?code=/);
  assert.match(r.stdout, /http:\/\/\[2001:db8::1\]:\d+\/ui\/login\?code=/);
});

test('the printed code signs in once', async () => {
  const r = await cli(['ui'], { env: uiEnv(['127.0.0.1']) });
  const code = codeIn(r.stdout);
  const base = `http://127.0.0.1:${ctx.config.serve.port}`;
  const page = await fetch(`${base}/ui/login?code=${code}`);
  assert.equal(page.status, 200);
  const post = (): Promise<Response> =>
    fetch(`${base}/ui/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code }),
    });
  const first = await post();
  assert.equal(first.status, 302);
  assert.match(first.headers.get('set-cookie') ?? '', /^cronbot_session=/);
  assert.equal((await post()).status, 400);
});

test('ui --revoke-all reports the count', async () => {
  const r = await cli(['ui', '--revoke-all'], { env: uiEnv(['127.0.0.1']) });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^revoked \d+ sign-ins\n$/);
  assert.ok(!r.stdout.includes('code='));
  const again = await cli(['ui', '--revoke-all'], { env: uiEnv(['127.0.0.1']) });
  assert.equal(again.stdout, 'revoked 0 sign-ins\n');
});
