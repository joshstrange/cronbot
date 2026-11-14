import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DateTime } from 'luxon';
import {
  type AgentName,
  type Config,
  type DispatchEnd,
  type Job,
  paths,
  resolve,
  type Run,
} from '@cronbot/core';
import type { AgentAdapter } from '@cronbot/agents';
import { findOnPath } from '@cronbot/platform';
import { promptFor, systemPrompt, writeBrief } from './brief.js';
import type { Ctx } from './ctx.js';
import { degrade } from './degrade.js';
import { closeTerminal, errorText, isTransient, promote, type SpaceCache } from './promote.js';

export interface LaunchResult {
  /** `defer`: Herdr was unreachable; try again next tick. */
  outcome: 'running' | 'skipped' | 'degraded' | 'defer';
  run?: Run;
  detail: string;
}

export interface LaunchOptions {
  /** Show the run in the Herdr window right away (a manual fire). */
  promote: boolean;
  /**
   * Whether this dispatch counts as the job's own (a tick, `fire --consume`),
   * recorded on the run so its outcome may finish or move the job (spec §6).
   * False for a fire without `--consume`, which must leave the job as it was.
   */
  consume: boolean;
  /** Shared space ids for the promotions of one tick. */
  spaces?: SpaceCache;
}

/** The pinned hc name slug length (from the Python source). */
export const HC_NAME_SLUG = 17;

/** hc terminal names are 1-32 chars of [a-z0-9_-]. */
export const HC_NAME_MAX = 32;

export function agentFor(job: Job, config: Config): AgentName {
  return job.agent ?? config.default_agent;
}

/** The job's own permission mode, else its agent's configured one. */
export function permissionModeFor(job: Job, config: Config): string {
  return job.permission_mode ?? config.agents[agentFor(job, config)].permission_mode;
}

/**
 * `<prefix><label>`, plus ` MMDD` for a recurring job: the pile-up guard keys
 * on this label, so a constant one would let yesterday's open tab silently
 * suppress today's check. One-offs keep the bare label: their open tab holds
 * the same unanswered ask, so skipping is right.
 */
export function tabLabelFor(job: Job, now: DateTime, config: Config): string {
  const base = `${config.tab_prefix}${job.label}`;
  return job.every ? `${base} ${now.toFormat('MMdd')}` : base;
}

/**
 * `cron-<slug>-<MMDDHHmm><suffix>`, with a free-text label folded into hc's
 * alphabet. The slug is at most 17 chars, so the plain name is at most 31. The
 * name_taken retry passes `suffix` `-2`, and the slug gives up whatever the
 * suffix would push past hc's 32-char limit (one char at most).
 */
export function hcNameFor(label: string, now: DateTime, suffix = ''): string {
  const stamp = `-${now.toFormat('MMddHHmm')}${suffix}`;
  const room = Math.min(HC_NAME_SLUG, HC_NAME_MAX - 'cron-'.length - stamp.length);
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .slice(0, room)
      .replace(/^-+|-+$/g, '') || 'x';
  return `cron-${slug}${stamp}`;
}

/** The due wall clock this dispatch is for: the earlier of the series due and `retry_due`. */
export function occurrenceOf(job: Job): string {
  if (job.retry_due === null) return job.due;
  try {
    return resolve(job.retry_due, job.tz) < resolve(job.due, job.tz) ? job.retry_due : job.due;
  } catch {
    return job.due;
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The directory to start in, falling back to home (with a note for the brief) when it is gone. */
export function cwdFor(job: Job): { cwd: string; note?: string } {
  if (job.cwd && isDir(job.cwd)) return { cwd: job.cwd };
  return {
    cwd: homedir(),
    note:
      `The directory this job was created in (\`${job.cwd}\`) no longer exists, so this ` +
      'run started in your home directory instead. That may itself be the thing worth ' +
      'asking about.',
  };
}

/** A trust check that cannot tell is not a reason to refuse (the adapters say the same). */
function trusted(adapter: AgentAdapter, cwd: string): boolean {
  try {
    return adapter.isTrusted(cwd);
  } catch {
    return true;
  }
}

/**
 * The agent's program as an absolute path, or null. hc starts it from Herdr's
 * environment, whose PATH (a GUI-launched app's) may lack where it lives.
 */
export function agentProgram(agent: AgentName, config: Config): string | null {
  return findOnPath(config.agents[agent].command);
}

/** The degrade reason for an agent program that is nowhere on PATH. */
export function agentNotFound(agent: AgentName, config: Config): string {
  const command = config.agents[agent].command;
  return (
    `agent binary not found: "${command}" is not on PATH; ` +
    `install ${agent} or set agents.${agent}.command to its absolute path`
  );
}

/** The address of a live terminal already holding this tab label (current or legacy labels). */
async function openTab(tabLabel: string, ctx: Ctx): Promise<string | null> {
  const guards: Record<string, string>[] = [
    { cronbot: '1', 'cronbot.tab': tabLabel },
    { remind: '1', 'remind.tab': tabLabel },
  ];
  for (const labels of guards) {
    const hits = await ctx.herdr.terminals(labels);
    if (hits[0]) return hits[0].address;
  }
  return null;
}

/** The live terminal hc started for this run, if any, found by its `cronbot.run` label. */
async function startedTerminal(
  runId: string,
  ctx: Ctx,
): Promise<{ address: string; name: string | null } | null> {
  try {
    const hit = (await ctx.herdr.terminals({ cronbot: '1', 'cronbot.run': runId }))[0];
    if (!hit) return null;
    return { address: hit.address, name: typeof hit.name === 'string' ? hit.name : null };
  } catch (e) {
    ctx.log(`cannot look for run ${runId}'s terminal: ${errorText(e)}`);
    return null;
  }
}

/** Record a dispatch that ended before any agent started. */
export function recordEnd(
  job: Job,
  state: DispatchEnd,
  reason: string,
  ctx: Ctx,
  consume: boolean,
): Run {
  const run = ctx.runs.start(job, occurrenceOf(job), agentFor(job, ctx.config), { consume });
  return ctx.runs.end(run.id, state, reason);
}

/**
 * Start a job's agent hidden (spec §8.1): a `running` run, its brief, and an
 * hc terminal with only cronbot labels, so the Herdr window never sees it.
 * No notification. Needs only hc, never the window.
 *
 * - An open terminal with the same tab label (or the legacy `remind.tab`) → skipped.
 * - A cwd the job's agent has not trusted → degraded, with the agent's help text.
 * - An agent program not found on PATH → degraded (never a run that cannot start).
 * - Herdr unreachable → defer, and no run is kept. When `hc run` itself fails
 *   transiently, a terminal it started anyway (found by its `cronbot.run`
 *   label) is adopted as this run's instead.
 * - Anything else that fails → degraded.
 *
 * Holds no transaction across a Herdr call.
 */
export async function launch(
  job: Job,
  now: DateTime,
  ctx: Ctx,
  opts: LaunchOptions,
): Promise<LaunchResult> {
  const { consume } = opts;
  const agentName = agentFor(job, ctx.config);
  const adapter = ctx.agents(agentName);
  const tabLabel = tabLabelFor(job, now, ctx.config);
  const { cwd, note } = cwdFor(job);

  const failed = async (detail: string, run?: Run): Promise<LaunchResult> => {
    const ended = run
      ? ctx.runs.end(run.id, 'degraded', detail)
      : recordEnd(job, 'degraded', detail, ctx, consume);
    await degrade(job, ended, detail, ctx);
    return { outcome: 'degraded', run: ended, detail };
  };

  if (!trusted(adapter, cwd)) return failed(adapter.untrustedHelp(cwd));
  const program = agentProgram(agentName, ctx.config);
  if (program === null) return failed(agentNotFound(agentName, ctx.config));

  try {
    const open = await openTab(tabLabel, ctx);
    if (open !== null) {
      const detail = `tab already open (${open})`;
      return { outcome: 'skipped', run: recordEnd(job, 'skipped', detail, ctx, consume), detail };
    }
  } catch (e) {
    // Herdr closed or just restarted: temporary, so "rebooted at 8:55, due at 9:00" still runs.
    if (isTransient(e)) return { outcome: 'defer', detail: errorText(e) };
    return failed(errorText(e));
  }

  const run = ctx.runs.start(job, occurrenceOf(job), agentName, { consume });
  const userName = ctx.config.user_name;
  let brief: string;
  let started: ReturnType<AgentAdapter['launch']>;
  try {
    brief = writeBrief(job, run.id, {
      now,
      ...(note === undefined ? {} : { cwdNote: note }),
      cronbotBin: ctx.cronbotBin,
      userName,
    });
    started = adapter.launch({
      runId: run.id,
      cwd,
      prompt: promptFor(brief),
      systemPrompt: systemPrompt(agentName, userName),
      cronbotBin: ctx.cronbotBin,
      runDir: join(paths().runsDir, run.id),
      permissionMode: permissionModeFor(job, ctx.config),
      command: program,
      // The dirs this dispatcher uses, so the agent's report reaches the same
      // server with the same token, whatever environment hc starts it in.
      env: { CRONBOT_STATE_DIR: paths().stateDir, CRONBOT_CONFIG_DIR: paths().configDir },
    });
  } catch (e) {
    return failed(errorText(e), run);
  }

  let address: string;
  let name: string;
  try {
    const terminal = await ctx.herdr.run({
      name: hcNameFor(job.label, now),
      retryName: hcNameFor(job.label, now, '-2'),
      cwd,
      labels: {
        cronbot: '1',
        'cronbot.job': job.id,
        'cronbot.run': run.id,
        'cronbot.tab': tabLabel,
      },
      argv: started.argv,
      rm: true,
    });
    address = terminal.address;
    name = terminal.name;
  } catch (e) {
    if (!isTransient(e)) return failed(errorText(e), run);
    // The answer was lost (a timeout, output that is not JSON), but the agent
    // may be running anyway, with this run's id: adopt it, or its reports and
    // questions land on a run nobody looks at.
    const orphan = await startedTerminal(run.id, ctx);
    if (orphan === null) {
      // Nothing started; the job is deferred, and a deferral is not a run (spec §6).
      ctx.runs.discard(run.id);
      return { outcome: 'defer', detail: errorText(e) };
    }
    ctx.log(
      `hc run for ${run.id} failed (${errorText(e)}), but ${orphan.address} started; adopted`,
    );
    address = orphan.address;
    name = orphan.name ?? hcNameFor(job.label, now);
  }
  try {
    ctx.runs.setLaunch(run.id, {
      terminal: address,
      agent_name: name,
      tab_label: tabLabel,
      brief_path: brief,
      session_id: started.sessionId,
    });
  } catch (e) {
    await closeTerminal(address, ctx);
    return failed(errorText(e), run);
  }

  ctx.log(`launched ${job.id} as run ${run.id}, hidden (${name} at ${address})`);
  let detail = `run=${run.id} terminal=${address} name=${name}`;
  if (opts.promote) {
    const promoted = await promote(run.id, ctx, opts.spaces ? { spaces: opts.spaces } : {});
    detail += ` promote=${promoted}`;
    if (promoted === 'degraded') {
      return { outcome: 'degraded', run: ctx.runs.get(run.id), detail };
    }
  }
  return { outcome: 'running', run: ctx.runs.get(run.id), detail };
}
