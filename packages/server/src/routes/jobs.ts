import { spawn } from 'node:child_process';
import type { Hono } from 'hono';
import { assertMayMutate, Forbidden, type Warning } from '@cronbot/core';
import type { Ctx } from '@cronbot/dispatch';
import {
  type AcceptedResponse,
  CreateJobSchema,
  EditJobSchema,
  FireSchema,
  type JobResponse,
  type JobsResponse,
  type RemovedResponse,
  type RunsResponse,
  SnoozeSchema,
} from '@cronbot/protocol';
import { HttpError, param, parseBody, readJson, rejectDerived, route, runHeader } from '../http.js';
import { decorateJob, nowStamp, serializeRun } from '../serialize.js';

/** Starts a shell command in the background, detached from the server. */
export type SpawnDetached = (command: string) => void;

/** Detached and unwaited: a fire can take minutes, and outlives the request. */
export function spawnDetachedShell(log: (message: string) => void): SpawnDetached {
  return (command) => {
    const child = spawn('/bin/sh', ['-c', command], { detached: true, stdio: 'ignore' });
    child.on('error', (e) => log(`spawn failed: ${command}: ${e.message}`));
    child.unref();
  };
}

/** A word for sh, left bare when it needs no quoting (job ids never do). */
function shellWord(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

export function jobRoutes(app: Hono, ctx: Ctx, spawnDetached: SpawnDetached): void {
  const reply = (
    job: Parameters<typeof decorateJob>[0],
    warnings: Warning[] = [],
  ): JobResponse => ({
    job: decorateJob(job, ctx),
    warnings,
  });

  route(app, '/v1/jobs', {
    GET: (c) => {
      const all = ['1', 'true'].includes(c.req.query('all') ?? '');
      const body: JobsResponse = {
        jobs: ctx.jobs.list({ all }).map((job) => decorateJob(job, ctx)),
        now: nowStamp(ctx),
        warnings: [],
      };
      return c.json(body);
    },

    POST: async (c) => {
      const body = await readJson(c);
      rejectDerived(body);
      const input = parseBody(CreateJobSchema, body);
      if (!input.text.trim()) throw new HttpError(400, 'bad_request', 'text is required');
      if (Boolean(input.at) === Boolean(input.in)) {
        throw new HttpError(
          400,
          'bad_request',
          'pass exactly one of `at` or `in` (GET /v1/options has the host timezone and default hour)',
        );
      }
      // The server's own cwd means nothing to the job. Require one, and say where the choices are.
      if (!input.cwd) {
        throw new HttpError(400, 'bad_request', 'cwd is required; choose one from GET /v1/options');
      }
      const { job, warnings } = ctx.jobs.create({
        ...input,
        cwd: input.cwd,
        origin: input.origin === undefined ? { tool: 'http' } : input.origin,
      });
      return c.json(reply(job, warnings), 201);
    },
  });

  route(app, '/v1/jobs/:ref', {
    GET: (c) => c.json(reply(ctx.jobs.get(param(c, 'ref')))),

    PATCH: async (c) => {
      const body = await readJson(c);
      rejectDerived(body);
      const { force, ...patch } = parseBody(EditJobSchema, body);
      if (Object.keys(patch).length === 0) {
        throw new HttpError(400, 'nothing_to_change', 'no editable field was supplied');
      }
      const job = ctx.jobs.get(param(c, 'ref'));
      assertMayMutate(ctx.db, runHeader(c), job.id, 'edit');
      const res = ctx.jobs.edit(job.id, patch, { force: force === true });
      const warnings: Warning[] = [...res.warnings];
      if (res.rephased) warnings.push({ code: 'warning', message: res.rephased });
      return c.json(reply(res.job, warnings));
    },

    DELETE: (c) => {
      const job = ctx.jobs.get(param(c, 'ref'));
      assertMayMutate(ctx.db, runHeader(c), job.id, 'rm');
      ctx.jobs.remove(job.id);
      const body: RemovedResponse = { removed: job.id, label: job.label, warnings: [] };
      return c.json(body);
    },
  });

  route(app, '/v1/jobs/:ref/done', {
    POST: (c) => {
      const job = ctx.jobs.get(param(c, 'ref'));
      assertMayMutate(ctx.db, runHeader(c), job.id, 'done');
      return c.json(reply(ctx.jobs.done(job.id)));
    },
  });

  route(app, '/v1/jobs/:ref/snooze', {
    POST: async (c) => {
      const { duration } = parseBody(
        SnoozeSchema,
        await readJson(c),
        'duration is required, e.g. "1w"',
      );
      const job = ctx.jobs.get(param(c, 'ref'));
      assertMayMutate(ctx.db, runHeader(c), job.id, 'snooze');
      return c.json(reply(ctx.jobs.snooze(job.id, duration)));
    },
  });

  // 202 and detached, because a dispatch can block for minutes. The outcome
  // lands in the job's runs; poll them.
  route(app, '/v1/jobs/:ref/fire', {
    POST: async (c) => {
      const { quiet } = parseBody(FireSchema, await readJson(c));
      const job = ctx.jobs.get(param(c, 'ref'));
      if (job.status === 'awaiting_approval') {
        throw new Forbidden(`${job.id} is awaiting approval; it cannot run until it is approved`);
      }
      const command = `${ctx.cronbotBin} fire ${shellWord(job.id)} --consume${quiet ? ' --quiet' : ''}`;
      spawnDetached(command);
      const body: AcceptedResponse = { accepted: true, id: job.id, warnings: [] };
      return c.json(body, 202);
    },
  });

  route(app, '/v1/jobs/:ref/runs', {
    GET: (c) => {
      const job = ctx.jobs.get(param(c, 'ref'));
      const body: RunsResponse = { runs: ctx.runs.listForJob(job.id).map(serializeRun) };
      return c.json(body);
    },
  });
}
