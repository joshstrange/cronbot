import { spawn } from 'node:child_process';
import type { Context, Hono } from 'hono';
import {
  assertMayMutate,
  Claimed,
  Forbidden,
  type Job,
  occurrences,
  parseAt,
  resolve,
  resolvePreset,
  slugify,
  type Warning,
} from '@cronbot/core';
import type { Ctx } from '@cronbot/dispatch';
import {
  type AcceptedResponse,
  AskSchema,
  type CreateJob,
  CreateJobSchema,
  type EditJob,
  EditJobSchema,
  FireSchema,
  type JobResponse,
  type JobsResponse,
  type PreviewResponse,
  type RemovedResponse,
  type RunsResponse,
  type RunSummaryResponse,
  SnoozeNextSchema,
  SnoozeSchema,
} from '@cronbot/protocol';
import { HttpError, param, parseBody, readJson, rejectDerived, route, runHeader } from '../http.js';
import { decorateJob, isoSeconds, nowStamp, serializeRun } from '../serialize.js';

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

type DateTime = ReturnType<Ctx['clock']>;

/** When a tick runs an ask whose own fire never started. */
export const ASK_FALLBACK = '2m';

/** How many upcoming runs a preview shows. */
const PREVIEW_RUNS = 3;
/** An ISO instant with its offset: `YYYY-MM-DDTHH:MM[:SS[.fff]]` then `Z` or `±HH[:]MM`. */
const INSTANT_RE =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?(?:(Z)|([+-])(\d{2}):?(\d{2}))$/i;

/** A create body, validated as `POST /v1/jobs` validates it. Preview shares it. */
export function parseCreate(body: Record<string, unknown>): CreateJob & { cwd: string } {
  rejectDerived(body);
  const input = parseBody(CreateJobSchema, body);
  if (!input.text.trim()) throw new HttpError(400, 'bad_request', 'text is required');
  if ([input.at, input.in, input.preset].filter(Boolean).length !== 1) {
    throw new HttpError(
      400,
      'bad_request',
      'pass exactly one of `at`, `in` or `preset` (GET /v1/options has the host timezone and default hour)',
    );
  }
  // The server's own cwd means nothing to the job. Require one, and say where the choices are.
  if (!input.cwd) {
    throw new HttpError(400, 'bad_request', 'cwd is required; choose one from GET /v1/options');
  }
  return { ...input, cwd: input.cwd };
}

/** A create body read from a request, then validated by `parseCreate`. */
async function readCreate(c: Context): Promise<CreateJob & { cwd: string }> {
  return parseCreate(await readJson(c));
}

/** An edit patch, validated as `PATCH /v1/jobs/{ref}` validates it. Preview shares it. */
async function readEdit(c: Context): Promise<{ patch: EditJob; force: boolean }> {
  const body = await readJson(c);
  rejectDerived(body);
  const { force, ...patch } = parseBody(EditJobSchema, body);
  if (Object.keys(patch).length === 0) {
    throw new HttpError(400, 'nothing_to_change', 'no editable field was supplied');
  }
  return { patch, force: force === true };
}

/** Said when the dispatcher would fire a job at once because its first run has passed. */
const PAST_FIRST_RUN: Warning = {
  code: 'warning',
  message: 'The first run is in the past, so it runs as soon as this is saved.',
};

/**
 * What a preview shows: the job's next few fire instants, as the dispatcher
 * will fire them. A first run at or before now (a past `at`) fires on the next
 * tick, so it leads the list, with a warning; the runs after it are listed
 * from now, as the calendar would list them.
 */
function preview(job: Job, ctx: Ctx, warnings: Warning[]): { next: string[]; warnings: Warning[] } {
  const now = ctx.clock();
  const first = job.status === 'pending' && job.deleted_at === null ? ctx.jobs.nextFire(job) : null;
  const overdue = first !== null && first <= now;
  const later = occurrences(job, now, now.plus({ years: 1000 }), now, PREVIEW_RUNS)
    .map((o) => o.at)
    .filter((at) => !overdue || at > first);
  const next = (overdue ? [first, ...later] : later).slice(0, PREVIEW_RUNS).map(isoSeconds);
  return { next, warnings: overdue ? [...warnings, PAST_FIRST_RUN] : warnings };
}

/** An ISO instant that states its offset, to the second; anything else is 400. */
function parseInstant(text: string): DateTime {
  const m = INSTANT_RE.exec(text.trim());
  const bad = () =>
    new HttpError(
      400,
      'bad_request',
      `until must be an ISO instant with an offset, e.g. 2026-11-15T09:00:00-05:00; got "${text}"`,
    );
  if (!m) throw bad();
  const [, date, hm, sec = '00', z, sign, oh, om] = m;
  let wall: DateTime;
  try {
    wall = resolve(`${date}T${hm}:${sec}`, 'UTC');
  } catch {
    throw bad();
  }
  const offset = z ? 0 : (sign === '-' ? -1 : 1) * (Number(oh) * 60 + Number(om));
  return wall.minus({ minutes: offset });
}

/**
 * The instant a snooze-next body names: exactly one of `until` (an ISO
 * instant with its offset), `at` (a wall clock in the job's zone) or `preset`
 * (resolved in the job's zone).
 */
function snoozeTarget(body: Record<string, unknown>, job: Job, now: DateTime): DateTime {
  const { until, at, preset } = parseBody(SnoozeNextSchema, body);
  if ([until, at, preset].filter((v) => v !== undefined).length !== 1) {
    throw new HttpError(400, 'bad_request', 'pass exactly one of `until`, `at` or `preset`');
  }
  if (preset !== undefined) return resolvePreset(preset, now, job.tz);
  if (at !== undefined) return parseAt(at, { now, zone: job.tz });
  return parseInstant(until as string);
}

/**
 * The origin a create records: what the client sent, with `run` set from the
 * `X-Cronbot-Run` header alone, so a job an agent made points at its run.
 */
function originOf(
  given: Record<string, unknown> | undefined,
  run: string | undefined,
): Record<string, unknown> {
  const { run: _sent, ...rest } = given ?? { tool: 'http' };
  return run ? { ...rest, run } : rest;
}

function truthy(raw: string | undefined): boolean {
  return ['1', 'true'].includes(raw ?? '');
}

export function jobRoutes(app: Hono, ctx: Ctx, spawnDetached: SpawnDetached): void {
  const reply = (job: Job, warnings: Warning[] = []): JobResponse => ({
    job: decorateJob(job, ctx),
    warnings,
  });

  route(app, '/v1/jobs', {
    GET: (c) => {
      const all = truthy(c.req.query('all'));
      const body: JobsResponse = {
        jobs: ctx.jobs.list({ all }).map((job) => decorateJob(job, ctx)),
        now: nowStamp(ctx),
        warnings: [],
      };
      return c.json(body);
    },

    POST: async (c) => {
      const input = await readCreate(c);
      const { job, warnings } = ctx.jobs.create({
        ...input,
        origin: originOf(input.origin, runHeader(c)),
      });
      return c.json(reply(job, warnings), 201);
    },
  });

  // A request in plain words. It becomes a one-off `ask` job, due now, and is
  // fired hidden at once (the same detached `cronbot fire` as Run now), so its
  // agent schedules the job it describes and shows up only with a question.
  route(app, '/v1/ask', {
    POST: async (c) => {
      const input = parseBody(AskSchema, await readJson(c));
      if (!input.text.trim()) throw new HttpError(400, 'bad_request', 'text is required');
      const agent = input.agent ?? ctx.config.default_agent;
      if (agent === 'codex' && ctx.config.agents.codex.permission_mode !== 'bypass') {
        // Its sandbox blocks the loopback port, and `cronbot add` has no mailbox.
        throw new HttpError(
          400,
          'bad_request',
          `an ask needs to run cronbot add, which Codex in "${ctx.config.agents.codex.permission_mode}" ` +
            'mode cannot reach; send agent "claude"',
        );
      }
      const create = {
        kind: 'ask' as const,
        text: input.text,
        // Fired below, at once. Due a little later rather than now, so a tick never
        // launches it beside that fire, and does launch it if the fire never ran.
        in: ASK_FALLBACK,
        cwd: input.cwd ?? ctx.config.ask.cwd,
        label: `ask-${slugify(input.text, 24)}`,
        agent: input.agent ?? null,
        origin: originOf(input.origin, runHeader(c)),
      };
      // Nobody is there to answer a folder-trust dialog, so refuse before making the job.
      const untrusted = ctx.jobs
        .previewCreate(create)
        .warnings.find((w) => w.code === 'cwd_untrusted');
      if (untrusted) {
        throw new HttpError(
          400,
          'bad_request',
          `${untrusted.message} (or set ask.cwd in the config to a folder it trusts)`,
        );
      }
      const { job, warnings } = ctx.jobs.create(create);
      spawnDetached(`${ctx.cronbotBin} fire ${shellWord(job.id)} --consume --quiet`);
      return c.json(reply(job, warnings), 202);
    },
  });

  // Only POST, and before `/v1/jobs/:ref`: a job may be labelled `preview`,
  // and GET, PATCH and DELETE of that path still reach it.
  app.post('/v1/jobs/preview', async (c) => {
    const { job, warnings } = ctx.jobs.previewCreate(await readCreate(c));
    const body: PreviewResponse = { ...preview(job, ctx, warnings), rephased: null };
    return c.json(body);
  });

  route(app, '/v1/jobs/:ref', {
    GET: (c) => c.json(reply(ctx.jobs.get(param(c, 'ref')))),

    PATCH: async (c) => {
      const { patch, force } = await readEdit(c);
      const job = ctx.jobs.get(param(c, 'ref'));
      assertMayMutate(ctx.db, runHeader(c), job.id, 'edit');
      const res = ctx.jobs.edit(job.id, patch, { force });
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

  // What the edit would make of the job, validated exactly as PATCH, saving nothing.
  route(app, '/v1/jobs/:ref/preview', {
    POST: async (c) => {
      const { patch } = await readEdit(c);
      const res = ctx.jobs.previewEdit(ctx.jobs.get(param(c, 'ref')).id, patch);
      const body: PreviewResponse = {
        ...preview(res.job, ctx, res.warnings),
        rephased: res.rephased,
      };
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

  // Moves only the next occurrence; a series keeps its time (spec §6).
  route(app, '/v1/jobs/:ref/snooze-next', {
    POST: async (c) => {
      const body = await readJson(c);
      const job = ctx.jobs.get(param(c, 'ref'));
      const until = snoozeTarget(body, job, ctx.clock());
      assertMayMutate(ctx.db, runHeader(c), job.id, 'snooze');
      const res = ctx.jobs.snoozeOccurrence(job.id, until);
      return c.json(reply(res.job, res.warnings));
    },
  });

  // 202 and detached, because a dispatch can block for minutes. The outcome
  // lands in the job's runs; poll them. `consume` defaults to true (plan
  // ruling P1): a fire consumes the occurrence unless a client says otherwise.
  route(app, '/v1/jobs/:ref/fire', {
    POST: async (c) => {
      const raw = await readJson(c);
      const { quiet, consume = true } = parseBody(FireSchema, raw);
      const consumeSent = 'consume' in raw;
      let job = ctx.jobs.get(param(c, 'ref'));
      if (job.status === 'awaiting_approval') {
        throw new Forbidden(`${job.id} is awaiting approval; it cannot run until it is approved`);
      }
      if (consume) {
        // A stale page's Run now on a one-off that has since run: consuming it
        // again would run it twice.
        if (job.status !== 'pending') {
          throw new Claimed(
            `${job.id} is not scheduled (it is ${job.status}), so there is nothing to run now. ` +
              'Reload to see its latest run.' +
              (consumeSent
                ? ''
                : ' To run it anyway without changing its status, send consume: false.'),
          );
        }
        // A double-tapped Run now: the first fire holds the claim, so say so
        // here rather than start a second `fire` that fails where nobody sees it.
        ctx.jobs.clearStaleClaims();
        job = ctx.jobs.get(job.id);
        if (job.claim_pid !== null) {
          throw new Claimed(
            `${job.id} is being dispatched right now (pid ${job.claim_pid}, since ${job.claim_at}). ` +
              'Retry in a minute.',
          );
        }
      }
      const command =
        `${ctx.cronbotBin} fire ${shellWord(job.id)}` +
        `${consume ? ' --consume' : ''}${quiet ? ' --quiet' : ''}`;
      spawnDetached(command);
      const body: AcceptedResponse = { accepted: true, id: job.id, warnings: [] };
      return c.json(body, 202);
    },
  });

  route(app, '/v1/jobs/:ref/runs', {
    GET: (c) => {
      const job = ctx.jobs.get(param(c, 'ref'));
      if (truthy(c.req.query('summary'))) {
        const body: RunSummaryResponse = { summary: ctx.runs.summary(job.id) };
        return c.json(body);
      }
      const body: RunsResponse = { runs: ctx.runs.listForJob(job.id).map(serializeRun) };
      return c.json(body);
    },
  });
}
