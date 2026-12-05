import { type Job, KILL_DELAY_MS, NotFound, type Run } from '@cronbot/core';
import { HerdrError } from '@cronbot/herdr';
import { findOnPath } from '@cronbot/platform';
import type { Ctx } from './ctx.js';
import { degrade, notify } from './degrade.js';

/** Promoted cronbot tabs one Herdr space may hold before another is refused. */
export const MAX_PROMOTED_PER_SPACE = 20;
/** Promotions deferred by a closed Herdr window (~30 min of ticks) before degrading. */
export const MAX_PROMOTE_DEFERRALS = 30;

/** Workspace name → its space id, shared by the promotions of one tick. */
export type SpaceCache = Map<string, { id: string; isNew: boolean }>;

export type PromoteOutcome = 'promoted' | 'deferred' | 'degraded';

export interface PromoteOptions {
  /** Shared space ids for the promotions of one tick. */
  spaces?: SpaceCache;
}

const TRANSIENT = new Set(['no_herdr', 'unreachable', 'timeout', 'unparseable']);

/** Herdr is closed or restarting, rather than refusing: try again later. */
export function isTransient(e: unknown): e is HerdrError {
  return e instanceof HerdrError && TRANSIENT.has(e.code);
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Turn keep off, then kill. Failures are logged and swallowed. True when the
 * terminal is confirmed gone: the kill succeeded, or hc no longer lists it.
 */
export async function closeTerminal(address: string, ctx: Ctx): Promise<boolean> {
  try {
    await ctx.herdr.keep(address, false);
  } catch (e) {
    ctx.log(`keep off ${address} failed: ${errorText(e)}`);
  }
  try {
    await ctx.herdr.kill(address);
    return true;
  } catch (e) {
    ctx.log(`kill ${address} failed: ${errorText(e)}`);
  }
  try {
    return !(await ctx.herdr.alive(address));
  } catch (e) {
    ctx.log(`cannot tell whether ${address} is gone: ${errorText(e)}`);
    return false;
  }
}

/**
 * Close a quiet run's terminal and, once it is confirmed gone, drop the run's
 * pending close. Otherwise `close_after` stays set and a later tick retries.
 */
export async function closeQuietRun(run: Run, ctx: Ctx): Promise<void> {
  if (run.terminal !== null && !(await closeTerminal(run.terminal, ctx))) {
    ctx.log(`close of run ${run.id} still pending: ${run.terminal} may be open; a tick retries`);
    return;
  }
  ctx.runs.clearClose(run.id);
}

/**
 * Close a quiet run's terminal after `delayMs`, so an agent's own `report`
 * call gets its reply first. Returns at once. The run's pending close is
 * cleared only once the terminal is confirmed gone.
 */
export function quietClose(run: Run, ctx: Ctx, delayMs = KILL_DELAY_MS): void {
  if (!run.terminal) return;
  setTimeout(() => {
    closeQuietRun(run, ctx).catch((e: unknown) => {
      ctx.log(`close of run ${run.id} failed: ${errorText(e)}`);
    });
  }, delayMs);
}

/**
 * A quiet report (`nothing`, `snooze`) leaves the terminal open until the
 * agent's turn ends. Relabel its tab `<label>#closing` so a launch of the same
 * job is not skipped meanwhile; the Stop report (or the tick backstop) then
 * closes it. A failed relabel gives up on waiting: the close is pended a few
 * seconds out (a tick retries it if this one is lost) and made after the usual delay.
 */
export async function armQuietClose(run: Run, ctx: Ctx): Promise<void> {
  if (!run.terminal) {
    ctx.runs.clearClose(run.id);
    return;
  }
  try {
    await ctx.herdr.label(run.terminal, { 'cronbot.tab': `${run.tab_label}#closing` });
  } catch (e) {
    ctx.log(`relabel ${run.terminal} failed: ${errorText(e)}`);
    ctx.runs.closeSoon(run.id);
    quietClose(run, ctx, KILL_DELAY_MS);
  }
}

function liveJob(ctx: Ctx, id: string): Job | null {
  try {
    return ctx.jobs.get(id);
  } catch (e) {
    if (e instanceof NotFound) return null;
    throw e;
  }
}

/**
 * Promotion failed for good. The run is marked given up (so it is never
 * promoted or degraded again), the hidden terminal is closed, a still-running
 * run ends `degraded` (finishing a one-off only when the run consumes it), and
 * the user is told once.
 */
async function giveUp(job: Job, run: Run, reason: string, ctx: Ctx): Promise<'degraded'> {
  ctx.log(`promote ${run.id} gave up: ${reason}`);
  // Marked first: even if the kill below fails, the run never waits again.
  ctx.runs.markGaveUp(run.id);
  if (run.terminal) await closeTerminal(run.terminal, ctx);
  const ended = ctx.runs.endIfRunning(run.id, 'degraded', reason) ?? ctx.runs.get(run.id);
  await degrade(job, ended, reason, ctx);
  return 'degraded';
}

/** Cosmetic, so it never fails a promotion: the terminal is already labelled and kept. */
async function nameTab(
  run: Run,
  tab: string,
  tabName: string,
  space: { id: string; isNew: boolean },
  workspace: string,
  ctx: Ctx,
): Promise<void> {
  let adopted = false;
  try {
    adopted = await ctx.herdr.waitAdopted(tab);
  } catch (e) {
    ctx.log(`${run.id}: waiting for tab ${tab} failed: ${errorText(e)}`);
  }
  if (!adopted) {
    ctx.log(`${run.id}: window never showed tab ${tab}; left unnamed`);
    return;
  }
  const renames: ['tab' | 'space', string, string][] = [['tab', tab, tabName]];
  if (space.isNew) renames.push(['space', space.id, workspace]);
  for (const [kind, id, name] of renames) {
    try {
      await ctx.herdr.rename(kind, id, name);
    } catch (e) {
      ctx.log(`${run.id}: ${kind}.rename ${id} failed: ${errorText(e)}`);
    }
  }
  if (space.isNew) ctx.log(`created space ${workspace} (${space.id})`);
}

/**
 * Show a hidden run in the Herdr window (spec §8.3): label its terminal into
 * the job's space with a freshly minted tab id (adoption, never `tab.new`,
 * so focus is never stolen), keep it, name the tab, record `promoted_at` and
 * send the "ready" notification that focuses the tab when clicked.
 *
 * A closed window defers (counted on the run) and degrades after
 * MAX_PROMOTE_DEFERRALS. A space already holding MAX_PROMOTED_PER_SPACE
 * cronbot tabs defers without limit: a tick shows the run once a tab closes.
 * Promoting a promoted run does nothing, and so does promoting a run another
 * process has claimed (`deferred`): the claim is
 * taken before any Herdr call, so a run is never promoted twice.
 */
export async function promote(
  runId: string,
  ctx: Ctx,
  { spaces = new Map() }: PromoteOptions = {},
): Promise<PromoteOutcome> {
  const run = ctx.runs.get(runId);
  if (run.promoted_at !== null) return 'promoted';
  if (!ctx.runs.claimPromotion(run.id)) {
    // Another process is promoting this run right now; it has it.
    ctx.log(`promote ${run.id}: already being promoted elsewhere`);
    return 'deferred';
  }
  try {
    return await promoteClaimed(run, ctx, spaces);
  } finally {
    // A success has already dropped the claim along with setting promoted_at.
    ctx.runs.releasePromotion(run.id);
  }
}

async function promoteClaimed(run: Run, ctx: Ctx, spaces: SpaceCache): Promise<PromoteOutcome> {
  const job = liveJob(ctx, run.job_id);
  if (job === null) {
    // The user removed the job; there is nobody to show it to.
    ctx.log(`promote ${run.id}: job ${run.job_id} is gone; closing its terminal`);
    ctx.runs.markGaveUp(run.id);
    if (run.terminal) await closeTerminal(run.terminal, ctx);
    ctx.runs.endIfRunning(run.id, 'degraded', 'job was removed');
    return 'degraded';
  }
  const address = run.terminal;
  if (!address) return giveUp(job, run, 'run has no terminal to show', ctx);

  const workspace = job.workspace;
  let space: { id: string; isNew: boolean };
  let tab: string;
  try {
    space = spaces.get(workspace) ?? (await ctx.herdr.spaceId(workspace));
    spaces.set(workspace, space);
    if (!space.isNew) {
      const open = await ctx.herdr.terminals({ cronbot: '1', 'herdr.space': space.id });
      if (open.length >= MAX_PROMOTED_PER_SPACE) {
        // Wait for room rather than drop the agent: each tick tries again
        // until a tab closes. Not counted against MAX_PROMOTE_DEFERRALS.
        ctx.runs.markPromoteDeferred(run.id);
        ctx.log(
          `promote ${run.id} deferred: ${open.length} cronbot tabs already open in ${workspace}`,
        );
        return 'deferred';
      }
    }
    tab = ctx.herdr.mintId('tb');
    await ctx.herdr.label(address, { 'herdr.space': space.id, 'herdr.tab': tab });
    await ctx.herdr.keep(address, true);
  } catch (e) {
    if (!isTransient(e)) return giveUp(job, run, errorText(e), ctx);
    const n = ctx.runs.bumpPromoteDeferral(run.id);
    if (n >= MAX_PROMOTE_DEFERRALS) {
      return giveUp(job, run, `promotion deferrals exhausted: ${errorText(e)}`, ctx);
    }
    ctx.log(`promote ${run.id} deferred (${n}/${MAX_PROMOTE_DEFERRALS}): ${errorText(e)}`);
    return 'deferred';
  }
  // Later promotions this tick join the space rather than mint a second one.
  spaces.set(workspace, { id: space.id, isNew: false });

  const tabName = run.tab_label ?? `${ctx.config.tab_prefix}${job.label}`;
  await nameTab(run, tab, tabName, space, workspace, ctx);
  ctx.runs.markPromoted(run.id);
  ctx.log(`promoted run ${run.id} of ${job.id} into ${workspace} (${address})`);
  // Without an absolute herdr-app the click would do nothing; a plain banner then.
  const app = findOnPath(ctx.herdr.appCommand());
  await notify(ctx, {
    title: `${ctx.config.tab_prefix}ready`,
    message: job.label,
    ...(app === null ? {} : { focusArgv: ctx.herdr.focusCommand(address, app) }),
    group: job.label,
  });
  return 'promoted';
}
