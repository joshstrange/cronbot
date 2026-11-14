import { testConfigDir, testHome, testRoot } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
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

before(async () => {
  useStubs();
  const port = await freePort();
  writeFileSync(join(testConfigDir, 'config.toml'), `[serve]\nport = ${port}\n`);
  ctx = makeCtx({ config: loadConfig(), db: openDb() });
  cwd = mkdtempSync(join(testHome, 'cwd-'));
  listening = await listenAll(createApp(ctx, ensureToken()), ['127.0.0.1'], port, {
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
    new RegExp(`^⏰ deploy - .+ at .+ \\(in 1h\\), in ${cwd}\\. \\(${ID}\\)\n$`),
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
    env: { CLAUDE_SESSION_ID: 'sess-42' },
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
  assert.match(lines[1] ?? '', /^ {22} in 1h {12}sooner one$/);
  assert.match(
    lines[2] ?? '',
    new RegExp(`^${a.id}\\s+\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d  later-one$`),
  );
  assert.match(lines[3] ?? '', /^ {22} in 2d +later one {2}\[every 1w\]$/);

  const n = await cli(['next']);
  assert.match(n.stdout, /^⏰ sooner-one - .+ \(in 1h\)\nsooner one\n$/);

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

test('with the server down every API command exits 1 with the restart hint', async () => {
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
    ['report', 'nothing', '--run', 'r1'],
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

test('fire runs the dispatcher in-process and tick dry-runs', async () => {
  const { job } = ctx.jobs.create({ text: 'fire me', in: '1h', cwd });
  const f = await cli(['fire', job.id, '--quiet']);
  assert.match(f.stdout, new RegExp(`^${job.id}: [a-z]+ `));
  const t = await cli(['tick', '--dry-run']);
  assert.equal(t.code, 0, t.stderr);
});
