import { readFileSync } from 'node:fs';
import type { Context, Hono } from 'hono';
import { type Job, NotFound, type Run, type RunState } from '@cronbot/core';
import { type Ctx, drainInbox, handleReport } from '@cronbot/dispatch';
import {
  type ConversationResponse,
  ReportSchema,
  type RunResponse,
  type RunsResponse,
  RunStateSchema,
} from '@cronbot/protocol';
import { HttpError, param, parseBody, readJson, route } from '../http.js';
import { serializeRun } from '../serialize.js';

function parseStates(raw: string | undefined): RunState[] | undefined {
  if (raw === undefined || raw === '') return undefined;
  const states = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of states) {
    if (!RunStateSchema.safeParse(s).success) {
      throw new HttpError(
        400,
        'bad_request',
        `unknown state "${s}". Use one of: ${RunStateSchema.options.join(', ')}`,
      );
    }
  }
  return states as RunState[];
}

/** A page of `/v1/runs` holds at most this many runs, and this many by default. */
export const RUNS_MAX_LIMIT = 200;
export const RUNS_DEFAULT_LIMIT = 100;

/** The shell command that resumes a run's agent session, or null when there is none. */
export type ResumeCommand = (job: Job, run: Run, ctx: Ctx) => string | null;

function parseLimit(raw: string | undefined): number {
  if (raw === undefined || raw === '') return RUNS_DEFAULT_LIMIT;
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(n >= 1 && n <= RUNS_MAX_LIMIT)) {
    throw new HttpError(
      400,
      'bad_request',
      `limit must be a whole number from 1 to ${RUNS_MAX_LIMIT}`,
    );
  }
  return n;
}

/** `waiting=1|true` is true; `0`, `false` or absent is false (the client sends `0`). */
function parseWaiting(raw: string | undefined): boolean {
  if (raw === undefined || raw === '' || raw === '0' || raw === 'false') return false;
  if (raw === '1' || raw === 'true') return true;
  throw new HttpError(400, 'bad_request', `waiting must be 1, true, 0 or false; got "${raw}"`);
}

function query(c: Context, name: string): string | undefined {
  return c.req.query(name) || undefined;
}

function jobOf(ctx: Ctx, id: string): Job | null {
  try {
    return ctx.jobs.get(id);
  } catch (e) {
    // A removed job's runs are still shown; there is just no job to resume into.
    if (e instanceof NotFound) return null;
    throw e;
  }
}

function readBrief(path: string | null): string | null {
  if (path === null) return null;
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/**
 * A run's conversation, or null with the reason there is none. A read that
 * fails is logged. Never throws.
 */
function conversationOf(ctx: Ctx, run: Run): ConversationResponse {
  if (run.session_id === null) {
    return {
      conversation: null,
      reason:
        'This run has no Claude session: it was skipped, or ended before its agent started one.',
    };
  }
  const adapter = ctx.agents(run.agent);
  if (adapter.readConversation === undefined) {
    return { conversation: null, reason: "Codex conversations aren't shown yet." };
  }
  try {
    const cwd = jobOf(ctx, run.job_id)?.cwd ?? null;
    const read = adapter.readConversation(run.session_id, { cwd });
    if (read.conversation === null) {
      // A missing or unparseable session file: said on the page, and logged.
      ctx.log(`conversation: run ${run.id}: ${read.reason}`);
      return { conversation: null, reason: read.reason };
    }
    const { prompt, items, complete } = read.conversation;
    return {
      conversation: { brief: readBrief(run.brief_path) ?? prompt, items, complete },
      reason: null,
    };
  } catch (e) {
    ctx.log(
      `conversation: reading run ${run.id} failed: ${e instanceof Error ? e.message : String(e)}`,
    );
    return { conversation: null, reason: "This run's conversation couldn't be read." };
  }
}

export function runRoutes(app: Hono, ctx: Ctx, resumeCommand: ResumeCommand): void {
  route(app, '/v1/runs', {
    GET: (c) => {
      if (parseWaiting(c.req.query('waiting'))) {
        // Waiting on you is one short list; the other filters do not apply to it.
        const body: RunsResponse = {
          runs: ctx.runs.waiting().map(serializeRun),
          next_before: null,
        };
        return c.json(body);
      }
      const state = parseStates(c.req.query('state'));
      const since = query(c, 'since');
      const until = query(c, 'until');
      const jobRef = query(c, 'job');
      const before = query(c, 'before');
      const limit = parseLimit(c.req.query('limit'));
      const runs = ctx.runs.list({
        ...(state ? { state } : {}),
        ...(since ? { since } : {}),
        ...(until ? { until } : {}),
        ...(jobRef ? { job: ctx.jobs.get(jobRef).id } : {}),
        ...(before ? { before } : {}),
        limit,
      });
      const body: RunsResponse = {
        runs: runs.map(serializeRun),
        next_before: runs.length === limit ? (runs.at(-1)?.id ?? null) : null,
      };
      return c.json(body);
    },
  });

  route(app, '/v1/runs/:id', {
    GET: (c) => {
      const run = ctx.runs.get(param(c, 'id'));
      const job = jobOf(ctx, run.job_id);
      const body: RunResponse = {
        run: serializeRun(run),
        resume_command: job === null ? null : resumeCommand(job, run, ctx),
        conversation_available:
          run.session_id !== null && ctx.agents(run.agent).readConversation !== undefined,
      };
      return c.json(body);
    },
  });

  route(app, '/v1/runs/:id/conversation', {
    GET: (c) => c.json(conversationOf(ctx, ctx.runs.get(param(c, 'id')))),
  });

  // Takes the run off "Waiting on you". Idempotent: the first dismissal is kept.
  route(app, '/v1/runs/:id/dismiss', {
    POST: (c) => {
      const run = ctx.runs.acknowledge(ctx.runs.get(param(c, 'id')).id);
      const body: RunResponse = { run: serializeRun(run) };
      return c.json(body);
    },
  });

  route(app, '/v1/runs/:id/report', {
    POST: async (c) => {
      const report = parseBody(ReportSchema, await readJson(c));
      if (report.outcome === 'if_unreported') {
        // A sandboxed agent's own report may still be waiting in the mailbox
        // when its turn-end signal arrives here. Record it first, or the
        // signal would show a run that said it had nothing to show.
        await drainInbox(ctx, { deferEffects: true });
      }
      // Effects (show the run, or close its hidden terminal) start after the
      // reply, so an agent's own `report` call returns before anything
      // happens to its terminal. The mailbox drain applies reports the same way.
      const { run, runEffects } = handleReport(ctx, param(c, 'id'), report, {
        deferEffects: true,
      });
      const body: RunResponse = { run: serializeRun(run) };
      void runEffects();
      return c.json(body);
    },
  });
}
