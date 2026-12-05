import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DateTime } from 'luxon';
import { type Job, paths, relative, resolve } from '@cronbot/core';

export interface BriefOptions {
  now: DateTime;
  /** Shown as a blockquote under the header, e.g. "the original directory is gone". */
  cwdNote?: string;
  /** A command prefix, embedded verbatim before `report ...`. */
  cronbotBin: string;
  /** The user's configured name, or null to say "the user". */
  userName: string | null;
}

/** The brief for one run, as Markdown. Job text and context are copied verbatim. */
export function renderBrief(job: Job, runId: string, o: BriefOptions): string {
  const who = o.userName ?? 'the user';
  const setAt = job.created_at.slice(0, 10);
  let age = 'earlier';
  try {
    age = relative(resolve(job.created_at.slice(0, 19), job.tz), o.now);
  } catch {
    // An unparseable created_at is not worth failing a run over.
  }
  const origin = job.origin?.['cwd'];
  const originCwd = typeof origin === 'string' ? origin : '?';

  const lines = [`# Job: ${job.text}`, ''];
  lines.push(`- Set ${setAt} (${age}), from \`${originCwd}\``);
  lines.push(`- Due ${job.due} (${job.tz})`);
  if (job.every) lines.push(`- Recurs every ${job.every}`);
  lines.push(`- job id \`${job.id}\`, run id \`${runId}\``);
  if (o.cwdNote) lines.push('', `> **Note:** ${o.cwdNote}`);
  lines.push('', '## What was asked', '', job.text);
  if (job.context) lines.push('', '## Context captured at the time', '', job.context);
  lines.push(
    '',
    '## Your job',
    '',
    `1. Restate the ask in one sentence so ${who} can confirm you read it right.`,
    '2. Do the check. Look at the actual current state - git log, the files, the',
    `   services involved - and report what changed since ${setAt || 'then'}.`,
    '3. If the check leaves something genuinely open, collect every open question',
    '   and ask them together in one message. If it leaves nothing open, report',
    '   what you found and stop - do not invent a question.',
    '',
    'A report is a finished turn. If the check turns up something worth changing,',
    'say what and why before you change it.',
    '',
    '## How to finish',
    '',
    'Before you report, write a closing summary as a normal message: what you',
    'checked, what you found or changed (commits, versions, files), and anything',
    `${who} should know or do next. It is read later in cronbot's web UI, not live,`,
    'so make it stand on its own. Write it every time, and above all when',
    `nothing needs ${who}: it is the only record of what this run did.`,
    '',
    'Then end the run by reporting it, as your last action. Run exactly one of these:',
    '',
    '```',
    `${o.cronbotBin} report needs-you --run ${runId} --summary "..."   # before you ask ${who} anything`,
    `${o.cronbotBin} report nothing --run ${runId} --reason "..."      # nothing needs ${who}`,
    `${o.cronbotBin} report snooze 1d --run ${runId} --reason "..."    # check again later`,
    '```',
    '',
    'Keep `--reason` to one line; the closing summary carries the detail.',
    `A turn that ends without a report shows this run to ${who}, so report before you stop.`,
    '',
    'Do the whole job in one turn. To wait for something, prefer a foreground',
    'command that blocks until it is done over ending your turn to wait on a',
    'background command, Monitor or agent. If you do start background work, end',
    'the run only after it has finished and you have acted on its result.',
    '',
  );
  return lines.join('\n');
}

/** Writes the brief to `<briefs>/<jobId>-<runId>.md` and returns its path. */
export function writeBrief(job: Job, runId: string, o: BriefOptions): string {
  const dir = paths().briefs;
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${job.id}-${runId}.md`);
  writeFileSync(path, renderBrief(job, runId, o), 'utf8');
  return path;
}

/**
 * One line, containing no job text. It must not start with "/" or Claude Code
 * reads it as a slash command, so it opens with a word and the path comes after.
 */
export function promptFor(briefPath: string): string {
  return (
    `Start by reading ${briefPath} - that file is the job you are here for. ` +
    'Restate in one sentence what was asked, then actually check it against the ' +
    'current state of this directory and report what you found. Only ask if ' +
    'something is genuinely open, and then ask everything at once.'
  );
}

export function systemPrompt(agent: 'claude' | 'codex', userName: string | null): string {
  const who = userName ?? 'the user';
  const ask =
    agent === 'claude'
      ? 'put them in a single AskUserQuestion call'
      : 'ask them together in one message';
  return (
    `You were started by ${who}'s job scheduler to resurface one earlier decision. ` +
    'Read the brief you are given and do the check it asks for. Never ask a question ' +
    `for the sake of ending a turn. When you do need ${who}'s input, gather every open ` +
    `question first and ${ask} - do not ask one, go away and work, then come back ` +
    'with another. Ask every open question together in one message. When the check ' +
    'needs nothing from them, say what you found and stop; a report with no question ' +
    'is a complete answer. ' +
    'If an action you need is blocked or needs approval, run report needs-you and say what was blocked.'
  );
}
