import { testConfigDir, testHome, testRoot } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DateTime } from 'luxon';
import { getDaemonState, loadConfig, openDb, openDbReadOnly, paths } from '@cronbot/core';
import { type Ctx, makeCtx, tryLock } from '@cronbot/dispatch';
import { type Stubs, useStubs } from '@cronbot/testkit';
import { runDaemon, type WorkerLike } from '../src/daemon/daemon.js';
import { webDir } from '../src/daemon/web-dir.js';
import {
  LONG_TICK_LIMIT_MS,
  NO_START_LIMIT_MS,
  WATCHDOG_CHECK_MS,
  watchdogVerdict,
} from '../src/daemon/watchdog.js';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const AGENT_STUB = fileURLToPath(new URL('../../../packages/testkit/stubs/agent', import.meta.url));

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

/** Poll `probe` until it returns something other than undefined, or fail after `ms`. */
async function until<T>(what: string, ms: number, probe: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const got = await probe().catch(() => undefined);
    if (got !== undefined) return got;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

let stubs: Stubs;
let port: number;
let ctx: Ctx;

before(async () => {
  stubs = useStubs();
  port = await freePort();
  writeFileSync(
    join(testConfigDir, 'config.toml'),
    `[serve]\nport = ${port}\n[agents.claude]\ncommand = "${AGENT_STUB}"\n[agents.codex]\ncommand = "${AGENT_STUB}"\n`,
  );
  // Doctor asks the service manager whether the daemon is loaded. These stand
  // in for it on the PATH every CLI widens (`~/bin`), so no test asks the real one.
  const bin = join(testHome, 'bin');
  mkdirSync(bin, { recursive: true });
  for (const name of ['launchctl', 'systemctl']) {
    writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n');
    chmodSync(join(bin, name), 0o755);
  }
  ctx = makeCtx({ config: loadConfig(), db: openDb() });
});

// --- the watchdog verdict -------------------------------------------------

test('watchdogVerdict is ok at 179 s without a start', () => {
  assert.equal(NO_START_LIMIT_MS, 180_000);
  assert.deepEqual(watchdogVerdict({ lastStartMono: 0, inFlightSinceMono: null }, 179_000), {
    ok: true,
  });
});

test('watchdogVerdict fails at 181 s', () => {
  assert.deepEqual(watchdogVerdict({ lastStartMono: 0, inFlightSinceMono: null }, 181_000), {
    ok: false,
    reason: 'no tick has started for 181 s',
  });
});

test('watchdogVerdict fails when one tick runs 901 s', () => {
  assert.equal(LONG_TICK_LIMIT_MS, 900_000);
  assert.deepEqual(watchdogVerdict({ lastStartMono: 0, inFlightSinceMono: 0 }, 899_000), {
    ok: true,
  });
  assert.deepEqual(watchdogVerdict({ lastStartMono: 0, inFlightSinceMono: 0 }, 901_000), {
    ok: false,
    reason: 'a tick has been running for 901 s',
  });
});

test('watchdogVerdict: a long wall-clock jump with little monotonic time is ok', () => {
  // A laptop asleep for an hour: the wall clock jumped 3600 s, but the
  // monotonic clock (which is all the verdict sees) moved only 40 s.
  const wallBefore = Date.parse('2026-11-15T10:00:00Z');
  const wallAfter = wallBefore + 3_600_000;
  const monoBefore = 5_000;
  const monoAfter = monoBefore + 40_000;
  assert.ok(wallAfter - wallBefore > NO_START_LIMIT_MS);
  assert.deepEqual(
    watchdogVerdict({ lastStartMono: monoBefore, inFlightSinceMono: null }, monoAfter),
    { ok: true },
  );
  assert.deepEqual(
    watchdogVerdict({ lastStartMono: monoBefore, inFlightSinceMono: monoBefore }, monoAfter),
    { ok: true },
  );
});

// --- runDaemon with a fake worker -----------------------------------------

class FakeWorker extends EventEmitter implements WorkerLike {
  terminated = false;
  async terminate(): Promise<number> {
    this.terminated = true;
    return 0;
  }
}

function harness() {
  let mono = 1_000;
  const exits: number[] = [];
  const logs: string[] = [];
  const worker = new FakeWorker();
  return {
    worker,
    exits,
    logs,
    advance: (ms: number) => (mono += ms),
    options: {
      ctx,
      webDir: null,
      log: (m: string) => void logs.push(m),
      spawnWorker: () => worker,
      now: () => mono,
      exit: ((code: number) => {
        exits.push(code);
      }) as (code: number) => never,
    },
  };
}

test('runDaemon exits 1 when the fake worker never starts a tick', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness();
  const daemon = await runDaemon(h.options);
  try {
    assert.ok(getDaemonState(ctx.db).daemon_started_at, 'daemon_started_at is set');
    h.advance(WATCHDOG_CHECK_MS);
    t.mock.timers.tick(WATCHDOG_CHECK_MS);
    assert.deepEqual(h.exits, [], 'healthy at 30 s');

    h.advance(181_000 - WATCHDOG_CHECK_MS);
    t.mock.timers.tick(WATCHDOG_CHECK_MS);
    assert.deepEqual(h.exits, [1]);
    assert.ok(
      h.logs.some((l) => l.includes('no tick has started for 181 s')),
      h.logs.join('\n'),
    );
    const state = getDaemonState(ctx.db);
    assert.equal(state.watchdog_reason, 'no tick has started for 181 s');
    assert.ok(state.watchdog_fired_at);
  } finally {
    await daemon.stop();
  }
  assert.ok(h.worker.terminated, 'stop terminates the worker');
});

test('runDaemon stays up while the worker ticks, and a started tick resets the clock', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness();
  const daemon = await runDaemon(h.options);
  try {
    for (let i = 0; i < 10; i++) {
      h.worker.emit('message', { type: 'start' });
      h.advance(1_000);
      h.worker.emit('message', { type: 'end' });
      h.advance(59_000);
      t.mock.timers.tick(WATCHDOG_CHECK_MS);
    }
    assert.deepEqual(h.exits, []);
  } finally {
    await daemon.stop();
  }
  assert.deepEqual(h.exits, [], 'the worker exiting on stop is not a failure');
});

test('runDaemon exits 1 when the worker errors', async () => {
  const h = harness();
  const daemon = await runDaemon(h.options);
  try {
    h.worker.emit('error', new Error('worker boom'));
    assert.deepEqual(h.exits, [1]);
    assert.ok(
      h.logs.some((l) => l.includes('worker boom')),
      h.logs.join('\n'),
    );
  } finally {
    await daemon.stop();
  }
});

test('runDaemon exits 1 when the worker exits on its own', async () => {
  const h = harness();
  const daemon = await runDaemon(h.options);
  try {
    h.worker.emit('exit', 3);
    assert.deepEqual(h.exits, [1]);
  } finally {
    await daemon.stop();
  }
});

// --- webDir ----------------------------------------------------------------

test('webDir prefers CRONBOT_WEB_DIR', () => {
  const dir = mkdtempSync(join(testRoot, 'web-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html>');
  const before = process.env['CRONBOT_WEB_DIR'];
  try {
    process.env['CRONBOT_WEB_DIR'] = dir;
    assert.equal(webDir(), dir);
    // A dir without index.html is not a built UI; the next candidate is tried.
    const empty = mkdtempSync(join(testRoot, 'web-empty-'));
    process.env['CRONBOT_WEB_DIR'] = empty;
    assert.notEqual(webDir(), empty);
  } finally {
    if (before === undefined) delete process.env['CRONBOT_WEB_DIR'];
    else process.env['CRONBOT_WEB_DIR'] = before;
  }
});

// --- the real `cronbot daemon` ----------------------------------------------

interface Daemon {
  child: ChildProcess;
  output(): string;
}

function startDaemon(command = 'daemon'): Daemon {
  // Inherits process.env: the testkit state and config dirs, CRONBOT_NOTIFY=off
  // and the stub hc / herdr-app, so it never touches the real Herdr.
  const child = spawn(process.execPath, ['--import', 'tsx', MAIN, command], {
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (d: Buffer) => (output += d.toString()));
  child.stderr?.on('data', (d: Buffer) => (output += d.toString()));
  return { child, output: () => output };
}

async function stopDaemon(d: Daemon): Promise<void> {
  if (d.child.exitCode !== null || d.child.signalCode !== null) return;
  const exited = new Promise<void>((r) => d.child.once('exit', () => r()));
  d.child.kill('SIGTERM');
  const timer = setTimeout(() => d.child.kill('SIGKILL'), 5_000);
  await exited;
  clearTimeout(timer);
}

const base = () => `http://127.0.0.1:${port}`;
const token = () => readFileSync(paths().token, 'utf8').trim();

async function healthy(d: Daemon): Promise<void> {
  await until(`/v1/health (daemon output: ${d.output()})`, 10_000, async () => {
    const res = await fetch(`${base()}/v1/health`);
    const body = (await res.json()) as { ok: boolean };
    return body.ok ? true : undefined;
  });
}

/** Forget what an earlier daemon in this file recorded, so the next tick seen is a new one. */
const forgetDaemonState = () => ctx.db.raw.prepare(`delete from daemon_state`).run();

async function tickFinished(): Promise<string> {
  return until('a tick to finish', 10_000, async () => {
    const db = openDbReadOnly();
    if (db === null) return undefined;
    try {
      return getDaemonState(db).tick_finished_at;
    } finally {
      await db.destroy();
    }
  });
}

test('cronbot daemon serves /v1/health and records a tick within 10 s', async () => {
  forgetDaemonState();
  const d = startDaemon();
  try {
    await healthy(d);
    await tickFinished();
    const db = openDbReadOnly();
    assert.ok(db);
    try {
      const state = getDaemonState(db);
      assert.ok(state.daemon_started_at);
      assert.ok(state.tick_started_at);
      assert.equal(state.tick_error, undefined, state.tick_error);
    } finally {
      await db.destroy();
    }
  } finally {
    await stopDaemon(d);
  }
  assert.equal(d.child.exitCode, 0, `SIGTERM stops it cleanly: ${d.output()}`);
});

test('the daemon answers GET /v1/doctor with real checks and keeps its store open', async () => {
  const d = startDaemon();
  try {
    await healthy(d);
    const auth = { Authorization: `Bearer ${token()}` };
    const res = await fetch(`${base()}/v1/doctor`, { headers: auth });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      checks: { name: string; level: string }[];
      daemon: { started_at: string | null };
    };
    const names = body.checks.map((c) => c.name);
    for (const name of [
      'database integrity',
      'services installed',
      'daemon loaded',
      'daemon heartbeat',
      'hc server status',
      'claude binary',
    ]) {
      assert.ok(names.includes(name), `${name} in ${names.join(', ')}`);
    }
    assert.ok(body.daemon.started_at);
    // Review Focus 2: doctor must not have closed the daemon's database.
    const jobs = await fetch(`${base()}/v1/jobs`, { headers: auth });
    assert.equal(jobs.status, 200);
  } finally {
    await stopDaemon(d);
  }
});

test('cronbot serve says it is deprecated and runs the daemon', async () => {
  const d = startDaemon('serve');
  try {
    await healthy(d);
    assert.match(d.output(), /^cronbot serve is deprecated; running cronbot daemon$/m);
  } finally {
    await stopDaemon(d);
  }
});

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

test('a manual cronbot tick while the daemon runs reports busy or runs, never overlaps', async () => {
  const cwd = mkdtempSync(join(testHome, 'proj-'));
  // Due four minutes ago: created against a clock five minutes behind.
  const past = makeCtx({
    config: ctx.config,
    db: ctx.db,
    clock: () => DateTime.now().minus({ minutes: 5 }),
  });
  const { job } = past.jobs.create({ text: 'overlap probe', in: '1m', cwd });
  const runsOf = () =>
    (
      ctx.db.raw.prepare(`select count(*) as n from runs where job_id = ?`).get(job.id) as {
        n: number;
      }
    ).n;
  const hcRuns = () => stubs.calls().filter((c) => c[0] === 'hc' && c[1] === 'run').length;
  const hcRunsBefore = hcRuns();

  // A tick in progress (as the daemon's would be) holds the lock: a manual
  // tick is busy and dispatches nothing.
  const release = tryLock(join(paths().stateDir, 'tick.lock'));
  assert.ok(release);
  try {
    const busy = await cli(['tick']);
    assert.equal(busy.code, 0, busy.stderr);
    assert.equal(busy.stdout, '');
    assert.equal(runsOf(), 0);
  } finally {
    release();
  }

  // The daemon's first tick and a manual one race for the same due job.
  forgetDaemonState();
  const d = startDaemon();
  try {
    const manual = await cli(['tick']);
    assert.equal(manual.code, 0, manual.stderr);
    for (const line of manual.stdout.split('\n').filter(Boolean)) {
      assert.match(line, new RegExp(`^${job.id}: [a-z_]+ `), manual.stdout);
    }
    await healthy(d);
    await tickFinished();
    await until('the job to be dispatched', 10_000, async () => (runsOf() > 0 ? true : undefined));
    assert.equal(runsOf(), 1, 'dispatched exactly once');
    assert.equal(hcRuns() - hcRunsBefore, 1, 'one hc run');
  } finally {
    await stopDaemon(d);
  }
});
