import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import type { Job, Run } from '@cronbot/core';
import { shellQuote } from '@cronbot/agents';
import type { NotifyOptions } from '@cronbot/platform';
import type { Ctx } from './ctx.js';
import { cwdFor } from './cwd.js';

const PUSH_TIMEOUT_MS = 30_000;

const NOTES_HEADER =
  '# cronbot\n\nJobs that could not start an agent in Herdr. Newest first.\n\n## Undelivered\n\n';

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Best effort: a notification that fails is logged, never thrown. */
export async function notify(ctx: Ctx, o: NotifyOptions): Promise<void> {
  try {
    await ctx.platform.notify(o);
  } catch (e) {
    ctx.log(`notify "${o.title}" failed: ${message(e)}`);
  }
}

/** Runs `config.push_command` with the job as JSON on stdin. */
function push(job: Job, reason: string, ctx: Ctx): Promise<void> {
  const command = ctx.config.push_command;
  if (!command) return Promise.resolve();
  const payload = JSON.stringify({ job_id: job.id, text: job.text, cwd: job.cwd, reason });
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('/bin/sh', ['-c', command], {
        stdio: ['pipe', 'ignore', 'ignore'],
        timeout: PUSH_TIMEOUT_MS,
      });
    } catch (e) {
      ctx.log(`push_command failed for ${job.id}: ${message(e)}`);
      return resolve();
    }
    child.on('error', (e) => {
      ctx.log(`push_command failed for ${job.id}: ${message(e)}`);
      resolve();
    });
    child.on('close', (code, signal) => {
      if (code !== 0) {
        ctx.log(`push_command for ${job.id} exited ${code ?? signal}`);
      }
      resolve();
    });
    // A command that never reads stdin closes the pipe early; that is its business.
    child.stdin.on('error', () => {});
    child.stdin.end(payload);
  });
}

function expandHome(path: string): string {
  return path === '~' || path.startsWith('~/') ? homedir() + path.slice(1) : path;
}

/**
 * The durable trace that survives a dismissed notification: an entry in
 * `config.notes_file`, newest first, inserted under the first `## ` heading.
 */
function appendNote(job: Job, reason: string, resume: string | null, ctx: Ctx): void {
  const file = ctx.config.notes_file;
  if (!file) return;
  const path = expandHome(file);
  const stamp = ctx.clock().toLocal().setLocale('en-US').toFormat('yyyy-MM-dd HH:mm');
  const entry =
    `- **${stamp}** - ${job.text}\n` +
    `  - due ${job.due}, ${reason}\n` +
    (resume === null ? '' : `  - resume: \`${resume}\`\n`) +
    `  - \`cd ${job.cwd}\` then \`cronbot show ${job.id}\`\n`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    let body: string;
    try {
      body = readFileSync(path, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      body = NOTES_HEADER;
    }
    let idx = body.indexOf('## ');
    if (idx < 0) {
      body = `${body.trimEnd()}\n\n## Undelivered\n\n`;
      idx = body.indexOf('## ');
    }
    const nl = body.indexOf('\n', idx);
    const cut = nl < 0 ? body.length : nl + 1;
    writeFileSync(path, `${body.slice(0, cut)}\n${entry}${body.slice(cut)}`);
  } catch (e) {
    ctx.log(`notes file failed for ${job.id}: ${message(e)}`);
  }
}

/**
 * Tell the user a job could not be shown: `push_command`, a notification and
 * a `notes_file` entry, whichever are configured, all of them every time.
 * When the run's agent had started, each one also says how to resume it.
 * Fire once, degrade once: this never retries and never throws. The run's
 * state is the caller's to set.
 */
export async function degrade(job: Job, run: Run | null, reason: string, ctx: Ctx): Promise<void> {
  const resume = resumeCommand(job, run, ctx);
  ctx.log(`degrade ${job.id}${run ? ` (run ${run.id})` : ''}: ${reason}`);
  await push(job, resume === null ? reason : `${reason}\nresume: ${resume}`, ctx);
  await notify(ctx, {
    title: `${ctx.config.tab_prefix}${job.label}: couldn't open a tab`,
    message: `${reason}\n${job.text}${resume === null ? '' : `\nresume: ${resume}`}`,
  });
  appendNote(job, reason, resume, ctx);
}

/**
 * How to pick up the agent's session by hand, when an agent was started for
 * this run (a needs-you agent killed by a promotion that gave up is waiting
 * with its questions). Null when no agent ever started.
 */
export function resumeCommand(job: Job, run: Run | null, ctx: Ctx): string | null {
  if (run === null || run.terminal === null) return null;
  if (run.session_id === null) {
    // Codex reports its session id only with its first turn's notify.
    return `the session id is not known yet; see cronbot runs ${job.id}`;
  }
  try {
    const command = ctx.agents(run.agent).resumeCommand(run.session_id);
    return `cd ${shellQuote(cwdFor(job).cwd)} && ${command}`;
  } catch (e) {
    ctx.log(`no resume command for run ${run.id}: ${message(e)}`);
    return null;
  }
}
