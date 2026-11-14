// The claude-reminders compatible API (`/v1/reminders`), mounted only when
// `compat.claude_reminders_api` is on. Each route forwards to its `/v1/jobs`
// twin, so validation, permissions and errors are identical, and then renames
// the envelope key and reshapes each job into the legacy record.
import type { Context, Hono } from 'hono';
import type { Run } from '@cronbot/core';
import type { Ctx } from '@cronbot/dispatch';
import type { CompatFire, CompatReminder } from '@cronbot/protocol';
import { param, route } from '../http.js';
import type { JobJson } from '../serialize.js';

/**
 * Today's `fires[]` ("times it opened a tab or failed to") from a job's runs.
 * Promoted runs are `tab`; `skipped` and `degraded` keep their names; quiet
 * runs (`nothing`, `snoozed`, unpromoted `running`) are left out. A legacy run
 * was a fire entry to begin with, so it always comes back, unchanged.
 */
export function synthesiseFires(runs: Run[]): CompatFire[] {
  const fires: CompatFire[] = [];
  for (const run of [...runs].sort((a, b) => a.started_at.localeCompare(b.started_at))) {
    const detail = run.reason ?? run.summary ?? '';
    const at = run.started_at;
    if (run.promoted_at !== null) fires.push({ at, outcome: 'tab', detail });
    else if (run.state === 'skipped' || run.state === 'degraded') {
      fires.push({ at, outcome: run.state, detail });
    } else if (run.legacy) fires.push({ at, outcome: run.state, detail });
  }
  return fires;
}

/** A job in the legacy field set (the additional job fields are not part of it). */
export function toReminder(job: JobJson, runs: Run[]): CompatReminder {
  return {
    id: job.id,
    text: job.text,
    context: job.context,
    label: job.label,
    due: job.due,
    tz: job.tz,
    every: job.every,
    until: job.until,
    cwd: job.cwd,
    workspace: job.workspace,
    status: job.status,
    origin: job.origin,
    created_at: job.created_at,
    claim: job.claim,
    deferrals: job.deferrals,
    fires: synthesiseFires(runs),
    derived: job.derived,
  };
}

export function mountCompat(app: Hono, ctx: Ctx): void {
  const reminder = (job: JobJson): CompatReminder => toReminder(job, ctx.runs.listForJob(job.id));

  /** Run the `/v1/jobs` equivalent, then reshape a successful job envelope. */
  const forward = async (c: Context, jobsPath: string): Promise<Response> => {
    const url = new URL(c.req.url);
    url.pathname = jobsPath;
    const res = await app.fetch(new Request(url, c.req.raw));
    if (res.status >= 400) return res;
    const body = (await res.json()) as Record<string, unknown>;
    if (Array.isArray(body['jobs'])) {
      body['reminders'] = (body['jobs'] as JobJson[]).map(reminder);
      delete body['jobs'];
    } else if (body['job'] !== undefined) {
      body['reminder'] = reminder(body['job'] as JobJson);
      delete body['job'];
    }
    const headers = new Headers(res.headers);
    headers.delete('content-length');
    return new Response(JSON.stringify(body), { status: res.status, headers });
  };

  const ref = (c: Context): string => encodeURIComponent(param(c, 'ref'));

  route(app, '/v1/reminders', {
    GET: (c) => forward(c, '/v1/jobs'),
    POST: (c) => forward(c, '/v1/jobs'),
  });
  route(app, '/v1/reminders/:ref', {
    GET: (c) => forward(c, `/v1/jobs/${ref(c)}`),
    PATCH: (c) => forward(c, `/v1/jobs/${ref(c)}`),
    DELETE: (c) => forward(c, `/v1/jobs/${ref(c)}`),
  });
  for (const action of ['done', 'snooze', 'fire']) {
    route(app, `/v1/reminders/:ref/${action}`, {
      POST: (c) => forward(c, `/v1/jobs/${ref(c)}/${action}`),
    });
  }
}
