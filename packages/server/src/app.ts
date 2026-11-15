import { Hono } from 'hono';
import { CronbotError } from '@cronbot/core';
import { type Ctx, errorText } from '@cronbot/dispatch';
import type { ErrorResponse, Health } from '@cronbot/protocol';
import { requireToken } from './auth.js';
import { HttpError, route } from './http.js';
import { calendarRoutes } from './routes/calendar.js';
import { mountCompat } from './routes/compat.js';
import { type Doctor, doctorRoutes } from './routes/doctor.js';
import { jobRoutes, type SpawnDetached, spawnDetachedShell } from './routes/jobs.js';
import { optionsRoutes } from './routes/options.js';
import { type ResumeCommand, runRoutes } from './routes/runs.js';

export interface AppOptions {
  /** How `POST /v1/jobs/{ref}/fire` starts `cronbot fire` (tests record it instead). */
  spawnDetached?: SpawnDetached;
  /** The checks `GET /v1/doctor` returns. Given the daemon's open store; must never close it. */
  doctor?: Doctor;
  /** The `resume_command` of `GET /v1/runs/{id}`. */
  resumeCommand?: ResumeCommand;
}

// Placeholders until dispatch's runDoctor and resumeCommand are wired in as the defaults.
const noChecks: Doctor = async () => [];
const noResume: ResumeCommand = () => null;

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
 * The HTTP API (spec §7): `/v1/health` open, everything else behind the
 * bearer token. Every error is `{ error: { code, message } }` with the
 * status its CronbotError carries, and each request is logged on one line.
 */
export function createApp(ctx: Ctx, token: string, options: AppOptions = {}): Hono {
  const app = new Hono();

  app.use('*', async (c, next) => {
    const started = Date.now();
    await next();
    ctx.log(`${c.req.method} ${c.req.path} -> ${c.res.status} (${Date.now() - started}ms)`);
  });
  app.use('*', requireToken(token));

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
  runRoutes(app, ctx, options.resumeCommand ?? noResume);
  calendarRoutes(app, ctx);
  doctorRoutes(app, ctx, options.doctor ?? noChecks);
  if (ctx.config.compat.claude_reminders_api) mountCompat(app, ctx);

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
