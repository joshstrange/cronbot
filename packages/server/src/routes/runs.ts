import type { Hono } from 'hono';
import { applyReport, type Effect, type Run, type RunState } from '@cronbot/core';
import { type Ctx, errorText, promote, quietClose } from '@cronbot/dispatch';
import {
  ReportSchema,
  type RunResponse,
  type RunsResponse,
  RunStateSchema,
} from '@cronbot/protocol';
import { HttpError, param, parseBody, readJson, route } from '../http.js';
import { serializeRun } from '../serialize.js';

/**
 * Show the run, or close its hidden terminal. Scheduled after the reply is
 * built, so an agent's own `report` call returns before anything happens to
 * its terminal.
 */
function runEffects(run: Run, effects: Effect[], ctx: Ctx): void {
  if (effects.length === 0) return;
  setTimeout(() => {
    for (const effect of effects) {
      if (effect.kind === 'promote') {
        promote(run.id, ctx).catch((e: unknown) =>
          ctx.log(`promote ${run.id} after report failed: ${errorText(e)}`),
        );
      } else {
        quietClose(run, ctx, effect.delayMs);
      }
    }
  }, 0);
}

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

export function runRoutes(app: Hono, ctx: Ctx): void {
  route(app, '/v1/runs', {
    GET: (c) => {
      const state = parseStates(c.req.query('state'));
      const since = c.req.query('since') || undefined;
      const runs = ctx.runs.list({ ...(state ? { state } : {}), ...(since ? { since } : {}) });
      const body: RunsResponse = { runs: runs.map(serializeRun) };
      return c.json(body);
    },
  });

  route(app, '/v1/runs/:id', {
    GET: (c) => {
      const body: RunResponse = { run: serializeRun(ctx.runs.get(param(c, 'id'))) };
      return c.json(body);
    },
  });

  route(app, '/v1/runs/:id/report', {
    POST: async (c) => {
      const { hook_raw, session_id, ...report } = parseBody(ReportSchema, await readJson(c));
      const ref = param(c, 'id');
      let sessionId = session_id;
      if (hook_raw !== undefined) {
        // The agent's own stop / waiting payload, read by the run's adapter.
        const run = ctx.runs.get(ref);
        const hook = ctx.agents(run.agent).parseHookInput(hook_raw);
        if (hook.ignore) {
          ctx.log(`report on ${run.id} ignored: the hook payload is about another session`);
          const body: RunResponse = { run: serializeRun(run) };
          return c.json(body);
        }
        sessionId = hook.sessionId ?? sessionId;
      }
      const { run, effects } = applyReport(ctx.db, ctx.clock, ref, {
        ...report,
        ...(sessionId ? { session_id: sessionId } : {}),
      });
      const body: RunResponse = { run: serializeRun(run) };
      runEffects(run, effects, ctx);
      return c.json(body);
    },
  });
}
