import { performance } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import { paths, setDaemonState } from '@cronbot/core';
import { type Ctx, errorText, runDoctor, tryLock } from '@cronbot/dispatch';
import {
  BIND_RETRY_MS,
  checkedToken,
  createApp,
  drainInboxEvery,
  INBOX_DRAIN_MS,
  type Listening,
  listenAll,
  parseHosts,
} from '@cronbot/server';
import { serviceOptions } from '../service-paths.js';
import { skillSource } from '../skill.js';
import type { TickControl, TickMessage, TickWorkerData } from './tick-worker.js';
import { type TickTimes, WATCHDOG_CHECK_MS, watchdogVerdict } from './watchdog.js';

/** What the daemon needs of its tick worker; tests pass a fake. */
export interface WorkerLike {
  // `any`, as node's Worker types its listeners: each event has its own payload.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(ev: 'message' | 'error' | 'exit', fn: (x: any) => void): void;
  postMessage(m: TickControl): void;
  terminate(): Promise<number>;
}

/**
 * Where the tick worker's entry is. From source (`daemon.ts`, run through
 * tsx) the worker needs tsx too; built or bundled, it is plain JS next to
 * this module (the bundle's `dist/tick-worker.js` sits beside `dist/main.js`).
 */
export function tickWorkerSpec(): { url: URL; execArgv: string[] } {
  if (import.meta.url.endsWith('.ts')) {
    return { url: new URL('./tick-worker.ts', import.meta.url), execArgv: ['--import', 'tsx'] };
  }
  return { url: new URL('./tick-worker.js', import.meta.url), execArgv: [] };
}

function skillSourceOrNull(): string | null {
  try {
    return skillSource();
  } catch {
    return null;
  }
}

function spawnTickWorker(): WorkerLike {
  const { url, execArgv } = tickWorkerSpec();
  // The skill an ask's brief points at, found here: a worker's argv is not the CLI's.
  const workerData: TickWorkerData = { skillPath: skillSourceOrNull() };
  return new Worker(url, { execArgv, workerData });
}

export interface DaemonOptions {
  ctx: Ctx;
  /** The built web UI, or null to serve the "not built" page. */
  webDir: string | null;
  log: (m: string) => void;
  spawnWorker?: () => WorkerLike;
  /** The monotonic clock in ms. Default `performance.now`. */
  now?: () => number;
  exit?: (code: number) => never;
  /** How often a failed bind is tried again. Default BIND_RETRY_MS. */
  bindRetryMs?: number;
  /** The version `initialize` reports over MCP. */
  version?: string;
}

const SIGNALS = ['SIGTERM', 'SIGINT'] as const;
/**
 * On stop, how long a tick in flight may take to finish before the worker is
 * ended anyway. Cutting a tick off between launching a job and recording it
 * can dispatch that job twice. The launchd plist sets ExitTimeOut to 30, so
 * launchd outwaits this grace (its default of 20 s would not).
 */
export const TICK_STOP_GRACE_MS = 20_000;
/** After a signal and the tick's grace, how long the rest of shutdown may take. */
const STOP_GRACE_MS = 5_000;

/**
 * `cronbot daemon` (spec §4): the tick loop in a worker thread, watched from
 * here, the report mailbox drained every 2 s, and the HTTP API and web UI on
 * every `serve.hosts` address. A watchdog verdict that fails, or a worker
 * that errors or exits, ends the process with 1 so the service manager
 * restarts it. Only one daemon runs per state dir: it takes `daemon.lock`
 * first, and a second daemon logs that one is running and exits 1.
 *
 * Scheduling never depends on HTTP: the worker starts before the servers bind,
 * and a bind that fails (the port taken, a host that does not resolve) is
 * logged, recorded as `http_error` for doctor, and tried again every
 * `bindRetryMs` while ticks go on. Resolves after the first bind attempt.
 */
export async function runDaemon(o: DaemonOptions): Promise<{ stop(): Promise<void> }> {
  const { ctx, log } = o;
  const now = o.now ?? (() => performance.now());
  const exit = o.exit ?? ((code: number): never => process.exit(code));

  const token = checkedToken('cronbot daemon', exit);

  // One daemon per state dir, before any side effect. The OS drops the lock
  // with its holder, so a crashed daemon never blocks the next.
  const release = tryLock(paths().daemonLock);
  if (release === null) {
    log(`another cronbot daemon is already running (it holds ${paths().daemonLock}); exiting`);
    return exit(1);
  }

  const options = serviceOptions();
  const app = createApp(ctx, token, {
    webDir: o.webDir,
    ...(o.version !== undefined && { version: o.version }),
    doctor: (c) =>
      runDoctor({
        config: c.config,
        db: c.db,
        agents: c.agents,
        herdr: c.herdr,
        platform: c.platform,
        now: c.clock(),
        serviceOptions: options,
      }),
  });
  // A stale http_error from an earlier run is not this one's.
  setDaemonState(ctx.db, { daemon_started_at: stamp(ctx), http_error: null }, ctx.clock());

  let stopping = false;
  let failed = false;
  /**
   * Log why and end the process: the service manager restarts it. A watchdog
   * firing is also recorded, for doctor.
   */
  const fail = (why: string, watchdogReason?: string): void => {
    if (stopping || failed) return;
    failed = true;
    log(why);
    if (watchdogReason !== undefined) {
      try {
        setDaemonState(
          ctx.db,
          { watchdog_fired_at: stamp(ctx), watchdog_reason: watchdogReason },
          ctx.clock(),
        );
      } catch (e) {
        log(`recording the watchdog firing failed: ${errorText(e)}`);
      }
    }
    exit(1);
  };

  // Declared before the worker and the servers exist: a signal that lands
  // early must still stop cleanly, so the handlers go in first.
  const started: {
    worker?: WorkerLike;
    watchdog?: NodeJS.Timeout;
    drain?: { stop(): void };
  } = {};
  let listening: Listening | null = null;
  let retry: NodeJS.Timeout | undefined;
  let workerStopped: () => void = () => {};
  const workerIdle = new Promise<void>((resolve) => (workerStopped = resolve));
  let stopped: Promise<void> | undefined;
  const stop = (): Promise<void> =>
    (stopped ??= (async () => {
      stopping = true;
      clearInterval(started.watchdog);
      clearTimeout(retry);
      for (const s of SIGNALS) process.off(s, onSignal);
      started.drain?.stop();
      try {
        await stopWorker();
        await listening?.close();
      } finally {
        release();
      }
    })());
  /** No new ticks; a tick in flight gets TICK_STOP_GRACE_MS to finish. */
  async function stopWorker(): Promise<void> {
    // A signal before the worker exists has nothing to wait for.
    const { worker } = started;
    if (worker === undefined) return;
    let grace: NodeJS.Timeout | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      grace = setTimeout(() => resolve(true), TICK_STOP_GRACE_MS);
    });
    try {
      worker.postMessage({ type: 'stop' });
    } catch {
      // A worker that is already gone has nothing in flight.
      workerStopped();
    }
    const late = await Promise.race([workerIdle.then(() => false), timedOut]);
    clearTimeout(grace);
    if (late) {
      log(`a tick is still running after ${seconds(TICK_STOP_GRACE_MS)} s; ending it`);
    }
    await worker.terminate().catch(() => 0);
  }
  function onSignal(signal: NodeJS.Signals): void {
    log(`${signal}: stopping`);
    // Whatever is still holding the loop open after this gets a grace period.
    setTimeout(() => exit(0), TICK_STOP_GRACE_MS + STOP_GRACE_MS).unref();
    void stop();
  }
  for (const s of SIGNALS) process.on(s, onSignal);

  const times: TickTimes = { lastSeenMono: now(), inFlightSinceMono: null };
  let ticksSeen = 0;
  const w = (o.spawnWorker ?? spawnTickWorker)();
  started.worker = w;
  w.on('message', (m: TickMessage) => {
    if (m.type === 'start') {
      times.lastSeenMono = now();
      times.inFlightSinceMono = times.lastSeenMono;
    } else if (m.type === 'end') {
      times.lastSeenMono = now();
      times.inFlightSinceMono = null;
      ticksSeen += 1;
      if (m.error !== undefined) log(`tick failed: ${m.error}`);
      else if (ticksSeen === 1) log('first tick finished');
    } else if (m.type === 'stopped') {
      workerStopped();
    }
  });
  // A worker that errored or exited has no tick left to wait for.
  w.on('error', (e: unknown) => {
    workerStopped();
    fail(`the tick worker failed: ${errorText(e)}`);
  });
  w.on('exit', (code: number) => {
    workerStopped();
    fail(`the tick worker exited (code ${String(code)})`);
  });

  started.watchdog = setInterval(() => {
    const verdict = watchdogVerdict(times, now());
    if (!verdict.ok)
      fail(`watchdog: ${verdict.reason}; exiting so the service restarts`, verdict.reason);
  }, WATCHDOG_CHECK_MS);

  started.drain = drainInboxEvery(ctx, INBOX_DRAIN_MS, log);

  // HTTP, bound after scheduling is under way and retried until it binds.
  const hosts = parseHosts(ctx.config.serve.hosts);
  const retryMs = o.bindRetryMs ?? BIND_RETRY_MS;
  let lastError: string | null = null;
  const bind = async (): Promise<void> => {
    let bound: Listening;
    try {
      bound = await listenAll(app, hosts, ctx.config.serve.port, { log });
    } catch (e) {
      const why = errorText(e);
      // Logged when it changes, not every attempt; doctor reads the latest.
      if (why !== lastError) {
        log(`${why}; ticks go on, and binding is retried every ${seconds(retryMs)} s`);
        lastError = why;
      }
      try {
        setDaemonState(ctx.db, { http_error: why }, ctx.clock());
      } catch (err) {
        log(`recording the bind failure failed: ${errorText(err)}`);
      }
      if (!stopping) retry = setTimeout(() => void bind(), retryMs);
      return;
    }
    if (stopping) {
      await bound.close();
      return;
    }
    listening = bound;
    if (lastError !== null) log('the HTTP server is up');
    try {
      setDaemonState(ctx.db, { http_error: null }, ctx.clock());
    } catch (err) {
      log(`clearing the bind failure failed: ${errorText(err)}`);
    }
  };
  await bind();

  return { stop };
}

const seconds = (ms: number): number => Math.round(ms / 1000);

function stamp(ctx: Ctx): string {
  return ctx
    .clock()
    .toUTC()
    .set({ millisecond: 0 })
    .toISO({ suppressMilliseconds: true }) as string;
}
