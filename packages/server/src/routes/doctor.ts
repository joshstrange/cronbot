import type { Hono } from 'hono';
import { getDaemonState } from '@cronbot/core';
import type { Ctx } from '@cronbot/dispatch';
import type { DoctorCheck, DoctorResponse } from '@cronbot/protocol';
import { route } from '../http.js';

/** The `cronbot doctor` checks, run against the daemon's own open store. */
export type Doctor = (ctx: Ctx) => Promise<DoctorCheck[]>;

/**
 * `cronbot doctor` as data, read-only (plan ruling P7). The checks get the
 * daemon's open `ctx.db`; nothing here opens, migrates or closes a database,
 * so the next request still has its store.
 */
export function doctorRoutes(app: Hono, ctx: Ctx, doctor: Doctor): void {
  route(app, '/v1/doctor', {
    GET: async (c) => {
      const checks = await doctor(ctx);
      const state = getDaemonState(ctx.db);
      const body: DoctorResponse = {
        checks,
        daemon: {
          started_at: state.daemon_started_at ?? null,
          tick_started_at: state.tick_started_at ?? null,
          tick_finished_at: state.tick_finished_at ?? null,
          tick_error: state.tick_error ?? null,
          watchdog_fired_at: state.watchdog_fired_at ?? null,
          watchdog_reason: state.watchdog_reason ?? null,
          http_error: state.http_error ?? null,
        },
      };
      return c.json(body);
    },
  });
}
