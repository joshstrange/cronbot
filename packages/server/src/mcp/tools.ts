// The two MCP tools, as plain functions over the job store. The transport
// (routes/mcp.ts) maps JSON-RPC onto these; nothing here knows about HTTP
// framing. `add_job` validates through the same `parseCreate` as POST /v1/jobs.
import { isAbsolute } from 'node:path';
import { CronbotError } from '@cronbot/core';
import type { Ctx } from '@cronbot/dispatch';
import { HttpError, isBusy } from '../http.js';
import { parseCreate } from '../routes/jobs.js';
import { jobCwds } from '../routes/options.js';
import { decorateJob, type JobJson } from '../serialize.js';

export const LIST_JOBS = 'list_jobs';
export const ADD_JOB = 'add_job';

export const MCP_INSTRUCTIONS =
  'Each job starts a coding-agent session on this machine at a set time, in a set directory. Schedule one only when the user asks for it.';

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, boolean>;
}

export interface ToolResult {
  text: string;
  isError: boolean;
}

export const toolDefinitions: readonly McpToolDef[] = [
  {
    name: LIST_JOBS,
    description:
      "Read what the user has scheduled to come back to. Each job starts a coding-agent session on the user's machine at a set time, in a set directory. Use it when they ask what they are meant to be following up on, or before scheduling something, to avoid scheduling it twice. The listing ends with the directories a job can open in.",
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        all: {
          type: 'boolean',
          description:
            'Include finished and failed ones. Omit for the default: what is still coming.',
        },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: ADD_JOB,
    description: [
      "Schedule a future coding-agent session to follow up on something. At the given time a session opens on the user's machine, in `cwd`, already reading the brief you write in `context`.",
      'That future agent has NO memory of this conversation, so `context` has to stand alone: name the files, the decision and what to check, and use no pronoun whose subject is not beside it.',
      'Resolve the time yourself into `in` (a duration like `3d`) or `at` (an absolute `YYYY-MM-DD` or `YYYY-MM-DD HH:MM`); never pass a phrase like "next Tuesday". A bare date runs at 09:00. Only schedule this when the user asks for it.',
    ].join('\n\n'),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['text', 'cwd', 'context'],
      properties: {
        text: {
          type: 'string',
          description: 'The ask, in one line, as the future agent will first read it.',
        },
        cwd: {
          type: 'string',
          description:
            'The absolute directory the session opens in. Use one that list_jobs showed; any other directory may stop on a trust prompt instead of running.',
        },
        context: {
          type: 'string',
          description:
            'Three to eight sentences for the agent that wakes up with no history: what was decided, which files matter, and what it should check before asking anything.',
        },
        in: {
          type: 'string',
          description: 'A duration from now: 30m, 6h, 3d, 2w, 1mo, 1y. Use this or `at`, not both.',
        },
        at: {
          type: 'string',
          description:
            "An absolute time: YYYY-MM-DD, 'YYYY-MM-DD HH:MM', or HH:MM for later today. Use this or `in`, not both.",
        },
        every: {
          type: 'string',
          description: 'Repeat this often, at least 1h: 1h, 1d, 1w, 1mo. Omit for a one-off.',
        },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
];

const ADD_KEYS = ['text', 'cwd', 'context', 'in', 'at', 'every'];
const AT_FULL = /^\d{4}-\d{1,2}-\d{1,2}([T ]\d{1,2}:\d{1,2}(:\d{1,2})?)?$/;
const AT_CLOCK = /^\d{1,2}:\d{1,2}$/;
/** How many directories a listing names before summarising the rest. */
const MAX_CWDS = 12;

const fail = (text: string): ToolResult => ({ text, isError: true });

/** When a job runs: its next fire, else its due instant, else the raw due and zone. */
function when(job: JobJson): string {
  const d = job.derived;
  const at = d.next_fire_instant ?? d.due_instant ?? `${job.due} ${job.tz}`;
  return d.relative ? `${at} (${d.relative})` : at;
}

export function listJobs(ctx: Ctx, args: Record<string, unknown>): ToolResult {
  const all = args.all === true;
  const jobs = ctx.jobs.list({ all }).map((job) => decorateJob(job, ctx));
  const lines: string[] = [];
  if (jobs.length === 0) lines.push(all ? 'No jobs at all.' : 'Nothing scheduled.');
  else lines.push(`${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'}:`);
  for (const job of jobs) {
    lines.push(`- ${job.label} (${job.id})`, `  ${job.text}`, `  runs ${when(job)} in ${job.cwd}`);
    if (job.every) lines.push(`  repeats every ${job.every}`);
    if (job.status !== 'pending') lines.push(`  status: ${job.status}`);
    if (job.derived.error) lines.push(`  ⚠ ${job.derived.error}`);
    if (job.derived.cwd_trusted === false) {
      lines.push(
        '  ⚠ this directory is not trusted, so this job will stop on a trust prompt instead of running',
      );
    }
  }
  const cwds = jobCwds(ctx);
  if (cwds.length > 0) {
    lines.push('', 'Directories a job can open in (pass one as `cwd`):');
    for (const c of cwds.slice(0, MAX_CWDS)) lines.push(`- ${c.path}`);
    if (cwds.length > MAX_CWDS) lines.push(`…and ${cwds.length - MAX_CWDS} more.`);
  }
  return { text: lines.join('\n'), isError: false };
}

function blank(v: unknown): boolean {
  return typeof v !== 'string' || v.trim() === '';
}

export function addJob(ctx: Ctx, args: Record<string, unknown>): ToolResult {
  for (const field of ['text', 'cwd', 'context']) {
    if (blank(args[field])) {
      return fail(
        `\`${field}\` is required.` +
          (field === 'cwd'
            ? ' Call list_jobs to see the directories in use, and pass one of those absolute paths.'
            : ''),
      );
    }
  }
  const unknown = Object.keys(args).find((k) => !ADD_KEYS.includes(k));
  if (unknown !== undefined) {
    return fail(
      `Unknown field \`${unknown}\`; add_job takes text, cwd, context, in, at and every.`,
    );
  }
  // A model that fills every field sends "" for the ones it does not use, and
  // null is "not given" too; /v1 drops both the same way (filter(Boolean)).
  const given = (v: unknown): unknown =>
    v === null || v === undefined || v === '' || (typeof v === 'string' && v.trim() === '')
      ? undefined
      : v;
  const dur = given(args.in);
  const at = given(args.at);
  const every = given(args.every);
  if (dur !== undefined && at !== undefined) return fail('Pass either `in` or `at`, not both.');
  if (dur === undefined && at === undefined) {
    return fail(
      'Pass one of `in` (a duration like `3d`) or `at` (an absolute date). Resolve phrasing like "next Tuesday" into one of those yourself.',
    );
  }
  if (at !== undefined && !(typeof at === 'string' && (AT_FULL.test(at) || AT_CLOCK.test(at)))) {
    return fail(
      `\`at\` must be YYYY-MM-DD, 'YYYY-MM-DD HH:MM' or HH:MM; got "${String(at)}". Relative times go in \`in\`.`,
    );
  }
  if (!isAbsolute(String(args.cwd))) {
    return fail(
      `\`cwd\` must be an absolute path; got "${String(args.cwd)}". Call list_jobs to see the directories in use.`,
    );
  }
  try {
    const input = parseCreate({
      text: args.text,
      cwd: args.cwd,
      context: args.context,
      ...(dur !== undefined && { in: dur }),
      ...(at !== undefined && { at }),
      ...(every !== undefined && { every }),
    });
    const { job, warnings } = ctx.jobs.create({ ...input, origin: { tool: 'mcp' } });
    const json = decorateJob(job, ctx);
    const lines = [
      `Scheduled: ${json.label} (${json.id})`,
      `It runs ${when(json)} in ${json.cwd}.`,
    ];
    if (json.every) lines.push(`Repeats every ${json.every}.`);
    for (const w of warnings) lines.push(`Warning: ${w.message}`);
    lines.push('Tell the user the resolved date and time, so a misread surfaces now.');
    return { text: lines.join('\n'), isError: false };
  } catch (e) {
    if (isBusy(e) || (e instanceof CronbotError && e.status === 423))
      return fail('The job store is busy; retry in a moment.');
    if (e instanceof HttpError || e instanceof CronbotError) {
      return fail(
        e.message +
          (e.message.includes('is not a directory') ? '. Pick a directory from list_jobs.' : ''),
      );
    }
    throw e;
  }
}

/** Runs the named tool; null when there is no such tool. */
export function callTool(ctx: Ctx, name: string, args: Record<string, unknown>): ToolResult | null {
  if (name === LIST_JOBS) return listJobs(ctx, args);
  if (name === ADD_JOB) return addJob(ctx, args);
  return null;
}
