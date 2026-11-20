import { applyReport, type Effect, type Run } from '@cronbot/core';
import type { Report } from '@cronbot/protocol';
import type { Ctx } from './ctx.js';
import { armQuietClose, errorText, promote, quietClose } from './promote.js';

export interface HandleReportOptions {
  /**
   * Start the effects on a later turn of the event loop and resolve at once,
   * so an HTTP reply goes out before anything happens to the agent's
   * terminal. Without it, the runner resolves once the effects have run (a
   * kill still waits out its own delay).
   */
  deferEffects: boolean;
}

export interface HandledReport {
  /** `ignored`: the hook payload was about another session; nothing changed. */
  status: 'applied' | 'ignored';
  run: Run;
  /** Show the run, or close its hidden terminal. Never throws; failures are logged. */
  runEffects(): Promise<void>;
}

async function applyEffects(run: Run, effects: Effect[], ctx: Ctx): Promise<void> {
  for (const effect of effects) {
    if (effect.kind === 'promote') {
      try {
        await promote(run.id, ctx);
      } catch (e) {
        ctx.log(`promote ${run.id} after report failed: ${errorText(e)}`);
      }
    } else if (effect.kind === 'kill') {
      quietClose(run, ctx, effect.delayMs);
    } else if (effect.kind === 'closing') {
      await armQuietClose(run, ctx);
    }
  }
}

/**
 * Apply an agent's report to its run (spec §8.2, §8.4), however it arrived:
 * over HTTP or through the mailbox. A `hook_raw` payload is read by the run's
 * own agent adapter: one about another session makes the report a no-op, and
 * one carrying a session id records it. Throws `NotFound` for an unknown run
 * and `Invalid` for a report core refuses.
 */
export function handleReport(
  ctx: Ctx,
  runRef: string,
  body: Report,
  { deferEffects }: HandleReportOptions,
): HandledReport {
  const { hook_raw, session_id, ...report } = body;
  let sessionId = session_id;
  if (hook_raw !== undefined) {
    const run = ctx.runs.get(runRef);
    const hook = ctx.agents(run.agent).parseHookInput(hook_raw);
    if (hook.ignore) {
      ctx.log(`report on ${run.id} ignored: the hook payload is about another session`);
      return { status: 'ignored', run, runEffects: async () => {} };
    }
    sessionId = hook.sessionId ?? sessionId;
  }
  const { run, effects } = applyReport(ctx.db, ctx.clock, runRef, {
    ...report,
    ...(sessionId ? { session_id: sessionId } : {}),
  });
  const runEffects = async (): Promise<void> => {
    if (effects.length === 0) return;
    if (!deferEffects) return applyEffects(run, effects, ctx);
    setTimeout(() => void applyEffects(run, effects, ctx), 0);
  };
  return { status: 'applied', run, runEffects };
}
