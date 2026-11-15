import { Hono } from 'hono';
import { CronbotError, SessionStore } from '@cronbot/core';
import { type Ctx, errorText } from '@cronbot/dispatch';
import type { ErrorResponse, Health } from '@cronbot/protocol';
import { authenticate } from './auth.js';
import { HttpError, route } from './http.js';
import { mountCompat } from './routes/compat.js';
import { jobRoutes, type SpawnDetached, spawnDetachedShell } from './routes/jobs.js';
import { optionsRoutes } from './routes/options.js';
import { runRoutes } from './routes/runs.js';
import { uiRoutes } from './routes/ui.js';
import { staticRoutes } from './static.js';

export interface AppOptions {
  /** How `POST /v1/jobs/{ref}/fire` starts `cronbot fire` (tests record it instead). */
  spawnDetached?: SpawnDetached;
  /** The built web UI served at `/ui/*`; none serves a page saying how to build it. */
  webDir?: string | null;
}

const RETRY_AFTER = { 'Retry-After': '2' };

/** SQLite gave up waiting for the write lock (after the busy timeout). */
function isBusy(e: unknown): boolean {
  const code = (e as { code?: unknown }).code;
  return typeof code === 'string' && /^SQLITE_(BUSY|LOCKED)/.test(code);
}

function toHttpError(e: unknown): HttpError | null {
  if (e instanceof HttpError) return e;
  if (e instanceof CronbotError) {
    const headers = e.status === 423 ? RETRY_AFTER : {};
    return new HttpError(e.status as HttpError['status'], e.code, e.message, headers);
  }
  if (isBusy(e)) {
    return new HttpError(423, 'locked', 'the store is busy; retry shortly', RETRY_AFTER);
  }
  return null;
}

/**
 * The HTTP API (spec §7) and the web UI: `/v1/health` and the UI's pages
 * open, everything else behind the bearer token or a session cookie (see
 * `authenticate`). Every error is `{ error: { code, message } }` with the
 * status its CronbotError carries, and each request is logged on one line.
 */
export function createApp(ctx: Ctx, token: string, options: AppOptions = {}): Hono {
  const app = new Hono();

  app.use('*', async (c, next) => {
    const started = Date.now();
    await next();
    ctx.log(`${c.req.method} ${c.req.path} -> ${c.res.status} (${Date.now() - started}ms)`);
  });
  const sessions = new SessionStore(ctx.db, ctx.clock);
  app.use('*', authenticate(token, sessions));

  route(app, '/v1/health', {
    GET: (c) => {
      const body: Health = { ok: true, port: ctx.config.serve.port };
      try {
        body.pending = ctx.jobs.list().length;
      } catch (e) {
        body.ok = false;
        body.store = errorText(e);
      }
      return c.json(body, body.ok ? 200 : 503);
    },
  });
  optionsRoutes(app, ctx);
  jobRoutes(app, ctx, options.spawnDetached ?? spawnDetachedShell(ctx.log));
  runRoutes(app, ctx);
  if (ctx.config.compat.claude_reminders_api) mountCompat(app, ctx);
  uiRoutes(app, sessions);
  // Last: it answers every /ui/* path the routes above did not.
  staticRoutes(app, options.webDir);

  app.notFound((c) => {
    const body: ErrorResponse = { error: { code: 'not_found', message: 'no such route' } };
    return c.json(body, 404);
  });

  app.onError((e, c) => {
    const err = toHttpError(e);
    if (err === null) {
      ctx.log(`500 ${c.req.method} ${c.req.path}: ${e.name}: ${e.message}`);
      const body: ErrorResponse = {
        error: { code: 'internal', message: 'internal error; see cronbot.log' },
      };
      return c.json(body, 500);
    }
    const body: ErrorResponse = { error: { code: err.code, message: err.message } };
    return c.json(body, err.status, err.headers);
  });

  return app;
}
