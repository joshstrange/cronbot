import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import type { Job, Run } from '@cronbot/core';
import type { NotifyOptions } from '@cronbot/platform';
import type { Ctx } from './ctx.js';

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
function appendNote(job: Job, reason: string, ctx: Ctx): void {
  const file = ctx.config.notes_file;
  if (!file) return;
  const path = expandHome(file);
  const stamp = ctx.clock().toLocal().setLocale('en-US').toFormat('yyyy-MM-dd HH:mm');
  const entry =
    `- **${stamp}** - ${job.text}\n` +
    `  - due ${job.due}, ${reason}\n` +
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
 * Fire once, degrade once: this never retries and never throws. The run's
 * state is the caller's to set.
 */
export async function degrade(job: Job, run: Run | null, reason: string, ctx: Ctx): Promise<void> {
  ctx.log(`degrade ${job.id}${run ? ` (run ${run.id})` : ''}: ${reason}`);
  await push(job, reason, ctx);
  await notify(ctx, { title: `${ctx.config.tab_prefix}job (no tab)`, message: job.text });
  appendNote(job, reason, ctx);
}
