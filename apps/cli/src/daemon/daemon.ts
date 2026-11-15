import { statSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import { paths, setDaemonState } from '@cronbot/core';
import { type Ctx, errorText, runDoctor } from '@cronbot/dispatch';
import {
  createApp,
  drainInboxEvery,
  ensureToken,
  INBOX_DRAIN_MS,
  type Listening,
  listenAll,
  parseHosts,
} from '@cronbot/server';
import { serviceOptions } from '../commands/service.js';
import type { TickMessage } from './tick-worker.js';
import { type TickTimes, WATCHDOG_CHECK_MS, watchdogVerdict } from './watchdog.js';

/** What the daemon needs of its tick worker; tests pass a fake. */
export interface WorkerLike {
  // `any`, as node's Worker types its listeners: each event has its own payload.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(ev: 'message' | 'error' | 'exit', fn: (x: any) => void): void;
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

function spawnTickWorker(): WorkerLike {
  const { url, execArgv } = tickWorkerSpec();
  return new Worker(url, { execArgv });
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
}

const SIGNALS = ['SIGTERM', 'SIGINT'] as const;
/** After a signal, how long a clean shutdown may take before the process is ended anyway. */
const STOP_GRACE_MS = 5_000;

/**
 * `cronbot daemon` (spec §4): the HTTP API and web UI on every
 * `serve.hosts` address, the report mailbox drained every 2 s, and the tick
 * loop in a worker thread, watched from here. A watchdog verdict that fails,
 * or a worker that errors or exits, ends the process with 1 so the service
 * manager restarts it. Resolves once listening.
 */
export async function runDaemon(o: DaemonOptions): Promise<{ stop(): Promise<void> }> {
  const { ctx, log } = o;
  const now = o.now ?? (() => performance.now());
  const exit = o.exit ?? ((code: number): never => process.exit(code));

  const token = ensureToken();
  // As `serve` does: a hand-edited short token is refused rather than served.
  if (token.length < 32) {
    process.stderr.write(
      `cronbot daemon: the token in ${paths().token} is too short; ` +
        'delete the file to have a new one made. Refusing to serve.\n',
    );
    exit(1);
  }
  try {
    if (statSync(paths().token).mode & 0o077) {
      log(`warning: ${paths().token} should be mode 0600`);
    }
  } catch {
    // Read a moment ago; a race here is not worth failing over.
  }

  const options = serviceOptions();
  const app = createApp(ctx, token, {
    webDir: o.webDir,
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
  let listening: Listening;
  try {
    listening = await listenAll(app, parseHosts(ctx.config.serve.hosts), ctx.config.serve.port, {
      log,
    });
  } catch (e) {
    log(errorText(e));
    return exit(1);
  }
  const drain = drainInboxEvery(ctx, INBOX_DRAIN_MS, log);
  setDaemonState(ctx.db, { daemon_started_at: stamp(ctx) }, ctx.clock());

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

  const times: TickTimes = { lastStartMono: now(), inFlightSinceMono: null };
  let ticksSeen = 0;
  const worker = (o.spawnWorker ?? spawnTickWorker)();
  worker.on('message', (m: TickMessage) => {
    if (m.type === 'start') {
      times.lastStartMono = now();
      times.inFlightSinceMono = times.lastStartMono;
    } else if (m.type === 'end') {
      times.inFlightSinceMono = null;
      ticksSeen += 1;
      if (m.error !== undefined) log(`tick failed: ${m.error}`);
      else if (ticksSeen === 1) log('first tick finished');
    }
  });
  worker.on('error', (e: unknown) => fail(`the tick worker failed: ${errorText(e)}`));
  worker.on('exit', (code: number) => fail(`the tick worker exited (code ${String(code)})`));

  const watchdog = setInterval(() => {
    const verdict = watchdogVerdict(times, now());
    if (!verdict.ok)
      fail(`watchdog: ${verdict.reason}; exiting so the service restarts`, verdict.reason);
  }, WATCHDOG_CHECK_MS);

  let stopped: Promise<void> | undefined;
  const stop = (): Promise<void> =>
    (stopped ??= (async () => {
      stopping = true;
      clearInterval(watchdog);
      for (const s of SIGNALS) process.off(s, onSignal);
      drain.stop();
      await worker.terminate().catch(() => 0);
      await listening.close();
    })());
  function onSignal(signal: NodeJS.Signals): void {
    log(`${signal}: stopping`);
    // Whatever is still holding the loop open after this gets a grace period.
    setTimeout(() => exit(0), STOP_GRACE_MS).unref();
    void stop();
  }
  for (const s of SIGNALS) process.on(s, onSignal);

  return { stop };
}

function stamp(ctx: Ctx): string {
  return ctx
    .clock()
    .toUTC()
    .set({ millisecond: 0 })
    .toISO({ suppressMilliseconds: true }) as string;
}
