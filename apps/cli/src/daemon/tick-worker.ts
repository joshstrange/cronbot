/**
 * The daemon's tick loop, in a worker thread so a busy HTTP handler on the
 * main thread can never delay it (spec §4.2). It has its own context, and so
 * its own database connection. It ticks at once, then at each minute
 * boundary plus 1 s. Each tick posts `start` and `end` to the main thread
 * (the watchdog's input) and records its heartbeat in `daemon_state`.
 */
import { parentPort } from 'node:worker_threads';
import { setDaemonState } from '@cronbot/core';
import { errorText, makeCtx, tick } from '@cronbot/dispatch';
import { setupPath } from '@cronbot/platform';

export type TickMessage = { type: 'start' } | { type: 'end'; error?: string };

const MINUTE_MS = 60_000;
const OFFSET_MS = 1_000;

/** Milliseconds from `nowMs` to the next minute boundary plus 1 s. */
export function msToNextTick(nowMs: number): number {
  const next = Math.floor((nowMs - OFFSET_MS) / MINUTE_MS) * MINUTE_MS + MINUTE_MS + OFFSET_MS;
  return next - nowMs;
}

function main(port: NonNullable<typeof parentPort>): void {
  setupPath();
  const ctx = makeCtx();
  const post = (m: TickMessage): void => port.postMessage(m);
  const stamp = (): string =>
    ctx.clock().toUTC().set({ millisecond: 0 }).toISO({ suppressMilliseconds: true }) as string;

  const once = async (): Promise<void> => {
    post({ type: 'start' });
    let error: string | undefined;
    try {
      setDaemonState(ctx.db, { tick_started_at: stamp() }, ctx.clock());
      await tick(ctx);
    } catch (e) {
      // Recorded and reported; the loop goes on to the next minute.
      error = errorText(e);
    }
    try {
      setDaemonState(ctx.db, { tick_finished_at: stamp(), tick_error: error ?? null }, ctx.clock());
    } catch (e) {
      error ??= `recording the heartbeat failed: ${errorText(e)}`;
    }
    post(error === undefined ? { type: 'end' } : { type: 'end', error });
  };

  const loop = async (): Promise<void> => {
    await once();
    setTimeout(() => void loop(), msToNextTick(Date.now()));
  };
  void loop();
}

if (parentPort) main(parentPort);
