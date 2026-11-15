import type { Hono } from 'hono';
import type { RunState } from '@cronbot/core';
import { type Ctx, drainInbox, handleReport } from '@cronbot/dispatch';
import {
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
