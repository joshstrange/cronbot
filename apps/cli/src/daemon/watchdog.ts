/** How often the daemon's main thread asks for a verdict. */
export const WATCHDOG_CHECK_MS = 30_000;
/** No tick has started for this long: the tick loop has stopped scheduling. */
export const NO_START_LIMIT_MS = 180_000;
/** One tick has run for this long: it is stuck. */
export const LONG_TICK_LIMIT_MS = 900_000;

/**
 * What the main thread knows about the worker's ticks, in monotonic
 * milliseconds (`performance.now()`). The monotonic clock doesn't advance
 * while macOS or Linux is asleep, so a laptop that slept for an hour shows
 * no gap here and never trips the watchdog; no wall-clock comparison is needed.
 */
export interface TickTimes {
  /**
   * When the loop last showed it was alive: the later of the last tick's start
   * and its end, or when the daemon started before any tick did. Measured from
   * the end too, so a long tick that just finished is not taken for a stall.
   */
  lastSeenMono: number;
  /** When the tick now running started; null between ticks. */
  inFlightSinceMono: number | null;
}

const seconds = (ms: number): number => Math.round(ms / 1000);

/**
 * Whether the tick loop is healthy at `nowMono`. While a tick runs only its
 * own length counts: a legitimately long tick is not a stopped loop. Between
 * ticks, the next must start within NO_START_LIMIT_MS of the last one ending.
 */
export function watchdogVerdict(
  t: TickTimes,
  nowMono: number,
): { ok: true } | { ok: false; reason: string } {
  if (t.inFlightSinceMono !== null) {
    const running = nowMono - t.inFlightSinceMono;
    if (running > LONG_TICK_LIMIT_MS) {
      return { ok: false, reason: `a tick has been running for ${seconds(running)} s` };
    }
    return { ok: true };
  }
  const idle = nowMono - t.lastSeenMono;
  if (idle > NO_START_LIMIT_MS) {
    return { ok: false, reason: `no tick has started for ${seconds(idle)} s` };
  }
  return { ok: true };
}
