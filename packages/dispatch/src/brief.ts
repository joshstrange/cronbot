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
  /** An ask's brief: folders the agent has run in, most recently used first. */
  folders?: string[];
  /** An ask's brief: the cronbot skill's SKILL.md, when this build ships one. */
  skillPath?: string | null;
}

/** `who` at the start of a sentence. */
function cap(who: string): string {
  return `${who[0]?.toUpperCase() ?? ''}${who.slice(1)}`;
}

/** How many known folders an ask's brief lists. */
export const ASK_FOLDERS = 40;

/** The brief for one run, as Markdown. Job text and context are copied verbatim. */
export function renderBrief(job: Job, runId: string, o: BriefOptions): string {
  if (job.kind === 'ask') return renderAskBrief(job, runId, o);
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

/**
 * The brief for an ask's run. The agent's job is to schedule what was asked,
 * not to do it: one `cronbot add`, then a quiet report naming what it made.
 */
export function renderAskBrief(job: Job, runId: string, o: BriefOptions): string {
  const who = o.userName ?? 'the user';
  const bin = o.cronbotBin;
  const tool = typeof job.origin?.['tool'] === 'string' ? job.origin['tool'] : 'the API';
  const nowLocal = o.now.setZone(job.tz);
  const folders = (o.folders ?? []).slice(0, ASK_FOLDERS);

  const lines = [`# Ask: schedule a follow-up`, ''];
  lines.push(`- Asked ${job.created_at.replace('T', ' ').slice(0, 16)}, through ${tool}`);
  lines.push(`- It is now ${nowLocal.toFormat('cccc yyyy-MM-dd HH:mm')} (${job.tz})`);
  lines.push(`- You started in \`${job.cwd}\``);
  lines.push(`- job id \`${job.id}\`, run id \`${runId}\``);
  lines.push('', `## What ${who} asked for`, '', job.text);
  if (job.context) lines.push('', '## Also given', '', job.context);
  lines.push(
    '',
    '## Your job',
    '',
    `${cap(who)} wrote this instead of opening a session to say it, so there is no`,
    'conversation behind it. You are not here to do what it asks. You are here to',
    'schedule it: turn it into a cronbot job that a future agent will run at the',
    'right time, then stop. Make one job, or one per follow-up when it plainly asks',
    'for several.',
    '',
  );
  if (o.skillPath) {
    lines.push(
      `1. Read ${o.skillPath}. It is how a cronbot job is written: the times,`,
      '   the folder, the context, the flags. Follow it, with the differences below.',
    );
  } else {
    lines.push(
      `1. Read \`${bin} add --help\`. Pass times as absolute values only: \`--at\``,
      '   with YYYY-MM-DD or "YYYY-MM-DD HH:MM", or `--in` with a number and one of',
      '   m h d w mo y. cronbot never parses English.',
    );
  }
  lines.push(
    `2. Run cronbot as \`${bin}\`, never as a bare \`cronbot\`.`,
    `3. Resolve every time from the "now" above, in ${job.tz}.`,
    '4. Pick the folder the future agent starts in, and pass it as `--cwd`. Do not',
    '   use `pwd`: that is only where you started. Use the project the request names,',
    '   matched against the folders below; else the folder you started in.',
    '5. Write the context from the request and from a short look at what it names:',
    "   the repo's recent `git log`, a PR with `gh pr view`, a file it mentions. Name",
    '   what you found. Never invent a detail, and do not do the check itself now.',
    `   Quote ${who}'s words exactly, and say what you took them to mean, so the`,
    `   future agent can tell ${who} if that reading looks wrong by then.`,
    '6. Read the line `add` prints. If the time is not what was asked, fix it at',
    '   once with `edit`.',
    '',
    '## Guess; do not ask',
    '',
    `${cap(who)} sent this so as not to have to explain it. Your job is to work out`,
    'what was meant, not to have it explained. A vague request ("that thing", "the',
    'deploy", "next week") is normal: find the likeliest meaning and schedule it.',
    '',
    '- Look around before deciding anything is unclear: the folder you started in',
    '  (`git status`, the branch, uncommitted work, the last few commits), the jobs',
    `  already scheduled (\`${bin} list\`), and what the request names. "That thing"`,
    '  usually means whatever is in progress where the request came from.',
    '- A time with more than one reading: take the likeliest (a bare "next week" is',
    '  its Monday at 09:00) and name it in your summary. Never ask about the time.',
    '- The folder: the project the request names, else the folder you started in.',
    '  Never ask about the folder.',
    '- A guess you are not sure of is still a guess to schedule. Say what you',
    '  guessed in the summary and the `--reason`.',
    '',
    `Ask only when you have looked and still have no reasonable guess at all about`,
    `what to check. Then ask one question, about only that, with your best`,
    'candidates as the options. Anything you would mark "recommended" is not a',
    'question: use it.',
    '',
    `To ask, run the needs-you report below first, then ask. When ${who} answers,`,
    'schedule the job and report again with `nothing`.',
  );
  if (folders.length > 0) {
    lines.push('', '## Folders the agent has run in, most recent first', '');
    for (const f of folders) lines.push(`- \`${f}\``);
  }
  lines.push(
    '',
    '## How to finish',
    '',
    'Write a closing summary as a normal message: the line `add` printed for each',
    'job, the folder you chose and why, and every guess you made. It is read later',
    `in cronbot's web UI, not live, so make it stand on its own.`,
    '',
    'Then end the run by reporting it, as your last action. Run exactly one of these:',
    '',
    '```',
    `${bin} report nothing --run ${runId} --reason "Scheduled <label> for <when> (<job id>); guessed <...>"`,
    `${bin} report needs-you --run ${runId} --summary "..."   # before you ask ${who} anything`,
    '```',
    '',
    `A turn that ends without a report shows this run to ${who}, so report before you stop.`,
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
export function promptFor(briefPath: string, kind: Job['kind'] = 'check'): string {
  if (kind === 'ask') {
    return (
      `Start by reading ${briefPath} - that file is a request to schedule a follow-up ` +
      'with cronbot. Schedule it as the file says, and do not do the follow-up itself. ' +
      'Work out what was meant and schedule your best guess; ask only if you have no ' +
      'reasonable guess at all, and then ask one question.'
    );
  }
  return (
    `Start by reading ${briefPath} - that file is the job you are here for. ` +
    'Restate in one sentence what was asked, then actually check it against the ' +
    'current state of this directory and report what you found. Only ask if ' +
    'something is genuinely open, and then ask everything at once.'
  );
}

export function systemPrompt(
  agent: 'claude' | 'codex',
  userName: string | null,
  kind: Job['kind'] = 'check',
): string {
  const who = userName ?? 'the user';
  const ask =
    agent === 'claude'
      ? 'put them in a single AskUserQuestion call'
      : 'ask them together in one message';
  if (kind === 'ask') {
    const askOne =
      agent === 'claude' ? 'ask one question with AskUserQuestion' : 'ask one question';
    return (
      `You were started by ${who}'s job scheduler to turn one request, written in plain ` +
      'words, into a scheduled cronbot job. Read the brief you are given and schedule ' +
      'what it asks for; do not do the follow-up itself. A vague request is normal: ' +
      'look around, schedule the likeliest reading, and say what you guessed. Never ask ' +
      'about the time or the folder. Ask only when you have no reasonable guess at all ' +
      `about what to check, and then ${askOne}. ` +
      'If an action you need is blocked or needs approval, run report needs-you and say what was blocked.'
    );
  }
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
