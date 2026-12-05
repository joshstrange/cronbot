import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, ApiUnavailable, CronbotClient, ResponseSchemaError } from '../src/index.js';

interface Seen {
  url: string;
  init: RequestInit;
}

function fake(reply: (req: Seen) => Response | Promise<Response>): {
  fetch: typeof fetch;
  seen: Seen[];
} {
  const seen: Seen[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req = { url: String(input), init: init ?? {} };
    seen.push(req);
    return reply(req);
  };
  return { fetch: f as typeof fetch, seen };
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const baseUrl = 'http://127.0.0.1:7477/';

test('sends the bearer token, and the run header only when given', async () => {
  const { fetch, seen } = fake(() => json(200, { runs: [] }));
  await new CronbotClient({ baseUrl, token: 'tok', fetch }).listRuns();
  await new CronbotClient({ baseUrl, token: 'tok', runId: 'run9', fetch }).listRuns({
    state: 'snoozed',
    since: '2026-11-01',
  });
  const first = seen[0]?.init.headers as Record<string, string>;
  const second = seen[1]?.init.headers as Record<string, string>;
  assert.equal(first['Authorization'], 'Bearer tok');
  assert.equal(first['X-Cronbot-Run'], undefined);
  assert.equal(second['X-Cronbot-Run'], 'run9');
  assert.equal(seen[0]?.url, 'http://127.0.0.1:7477/v1/runs');
  assert.equal(seen[1]?.url, 'http://127.0.0.1:7477/v1/runs?state=snoozed&since=2026-11-01');
});

test('health sends no token', async () => {
  const { fetch, seen } = fake(() => json(200, { ok: true, port: 7477, pending: 2 }));
  const h = await new CronbotClient({ baseUrl, token: 'tok', fetch }).health();
  assert.equal(h.ok, true);
  assert.equal((seen[0]?.init.headers as Record<string, string>)['Authorization'], undefined);
});

test('a 409 body maps to ApiError with its code', async () => {
  const { fetch } = fake(() =>
    json(409, { error: { code: 'ambiguous_id', message: 'ref "j-2" is ambiguous' } }),
  );
  await assert.rejects(new CronbotClient({ baseUrl, token: 't', fetch }).getJob('j-2'), (e) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.status, 409);
    assert.equal(e.code, 'ambiguous_id');
    assert.match(e.message, /ambiguous/);
    return true;
  });
});

test('a non-JSON error body still throws ApiError', async () => {
  const { fetch } = fake(() => new Response('bad gateway', { status: 502 }));
  await assert.rejects(new CronbotClient({ baseUrl, token: 't', fetch }).options(), (e) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.status, 502);
    assert.equal(e.code, 'http_502');
    return true;
  });
});

test('a TypeError from fetch maps to ApiUnavailable', async () => {
  const { fetch } = fake(() => {
    throw new TypeError('fetch failed');
  });
  await assert.rejects(
    new CronbotClient({ baseUrl, token: 't', fetch }).health(),
    (e) => e instanceof ApiUnavailable,
  );
});

test('a malformed 200 body throws a schema error naming the field', async () => {
  const { fetch } = fake(() => json(200, { run: { id: 'r1', state: 'exploded' } }));
  await assert.rejects(new CronbotClient({ baseUrl, token: 't', fetch }).getRun('r1'), (e) => {
    assert.ok(e instanceof ResponseSchemaError);
    assert.match(e.message, /run\.state/);
    return true;
  });
});

test('mutating calls use the right verb, path and body', async () => {
  const { fetch, seen } = fake((req) =>
    req.url.endsWith('/fire')
      ? json(202, { accepted: true, id: 'j-1', warnings: [] })
      : json(200, {}),
  );
  const c = new CronbotClient({ baseUrl, token: 't', fetch });
  await assert.rejects(c.snooze('a b', '1d')); // {} is not a JobResponse
  await assert.rejects(c.editJob('j-1', { every: null }, { force: true }));
  const fired = await c.fire('j-1', { quiet: true });
  assert.equal(fired.accepted, true);
  assert.equal(seen[0]?.init.method, 'POST');
  assert.equal(seen[0]?.url, 'http://127.0.0.1:7477/v1/jobs/a%20b/snooze');
  assert.equal(seen[0]?.init.body, '{"duration":"1d"}');
  assert.equal(seen[1]?.init.method, 'PATCH');
  assert.equal(seen[1]?.init.body, '{"every":null,"force":true}');
  assert.equal(seen[2]?.init.body, '{"quiet":true}');
});

// --- cookie mode and the web UI methods ---------------------------------------------

const hdrs = (s: Seen | undefined): Record<string, string> =>
  (s?.init.headers ?? {}) as Record<string, string>;

const runJson = {
  id: 'r1',
  job_id: 'j-1',
  agent: 'claude',
  occurrence: '2026-11-15T09:00:00',
  started_at: '2026-11-15T09:00:01',
  ended_at: null,
  state: 'running',
  promoted_at: null,
  reason: null,
  summary: null,
  snooze_until: null,
  session_id: null,
  terminal: null,
  agent_name: null,
  tab_label: null,
  brief_path: null,
  acknowledged_at: null,
  tab_closed_at: null,
  waiting: false,
};

test('cookie mode sends credentials same-origin, X-Cronbot-UI and no Authorization', async () => {
  const { fetch, seen } = fake(() => json(200, { runs: [] }));
  await new CronbotClient({ baseUrl: '', fetch }).listRuns();
  assert.equal(seen[0]?.url, '/v1/runs');
  assert.equal(seen[0]?.init.credentials, 'same-origin');
  assert.equal(hdrs(seen[0])['X-Cronbot-UI'], '1');
  assert.equal(hdrs(seen[0])['Authorization'], undefined);
});

test('an empty-string token means cookie mode, not "Bearer "', async () => {
  const { fetch, seen } = fake(() => json(200, { runs: [] }));
  await new CronbotClient({ baseUrl: '', token: '', fetch }).listRuns();
  assert.equal(hdrs(seen[0])['Authorization'], undefined);
  assert.equal(hdrs(seen[0])['X-Cronbot-UI'], '1');
  assert.equal(seen[0]?.init.credentials, 'same-origin');
});

test('bearer mode is unchanged', async () => {
  const { fetch, seen } = fake(() => json(200, { runs: [] }));
  await new CronbotClient({ baseUrl, token: 'tok', fetch }).listRuns();
  assert.equal(hdrs(seen[0])['Authorization'], 'Bearer tok');
  assert.equal(hdrs(seen[0])['X-Cronbot-UI'], undefined);
  assert.equal(seen[0]?.init.credentials, undefined);
});

test('runsPage sends job, before, limit and waiting as query params', async () => {
  const { fetch, seen } = fake(() => json(200, { runs: [], next_before: null }));
  const page = await new CronbotClient({ baseUrl, token: 't', fetch }).runsPage({
    job: 'j-1',
    before: 'r9',
    limit: 20,
    until: '2026-12-01',
    waiting: true,
  });
  assert.equal(page.next_before, null);
  assert.equal(
    seen[0]?.url,
    'http://127.0.0.1:7477/v1/runs?job=j-1&before=r9&limit=20&until=2026-12-01&waiting=1',
  );
});

test('the web UI methods use their routes', async () => {
  const warnings: unknown[] = [];
  const job = {
    id: 'j-1',
    text: 't',
    context: null,
    label: 'l',
    due: '2026-11-15T09:00:00',
    tz: 'UTC',
    every: null,
    until: null,
    cwd: '/c',
    workspace: 'w',
    status: 'pending',
    origin: null,
    created_at: '2026-11-14T10:00:00',
    claim: null,
    deferrals: 0,
    agent: null,
    permission_mode: null,
    retry_due: null,
    deleted_at: null,
    kind: 'check',
    derived: { cwd_exists: true, cwd_trusted: true },
  };
  const { fetch, seen } = fake((req) => {
    const u = new URL(req.url, 'http://x');
    const p = `${req.init.method} ${u.pathname}`;
    if (p === 'GET /v1/calendar')
      return json(200, { from: 'a', to: 'b', occurrences: [], runs: [] });
    if (p.endsWith('/preview')) return json(200, { next: [], rephased: null, warnings });
    if (p.endsWith('/snooze-next')) return json(200, { job, warnings });
    if (p.endsWith('/dismiss')) return json(200, { run: runJson });
    if (u.searchParams.get('summary')) {
      return json(200, { summary: { counts: { needs_you: 2 }, last: ['needs_you'] } });
    }
    if (p === 'GET /v1/doctor') {
      const daemon = Object.fromEntries(
        [
          'started_at',
          'tick_started_at',
          'tick_finished_at',
          'tick_error',
          'watchdog_fired_at',
          'watchdog_reason',
          'http_error',
        ].map((k) => [k, null]),
      );
      return json(200, { checks: [{ name: 'db', level: 'ok', detail: 'fine' }], daemon });
    }
    if (p === 'POST /v1/ui/login-links') return json(200, { code: 'c', expires_at: 'e' });
    if (p === 'GET /v1/ui/sessions') {
      const s = { id: 's1', label: 'phone', created_at: 'a', last_seen_at: 'b', current: true };
      return json(200, { sessions: [s] });
    }
    if (p.startsWith('DELETE /v1/ui/sessions')) return json(200, { revoked: 1 });
    return json(500, { error: { code: 'unexpected', message: p } });
  });
  const c = new CronbotClient({ baseUrl, fetch });
  const create = { text: 'x', in: '1h' };
  await c.calendar('2026-11-01', '2026-12-01');
  await c.previewJob(create);
  await c.previewEdit('j 1', { every: '1d' });
  await c.snoozeNext('j-1', { preset: 'in-1h' });
  assert.equal((await c.dismissRun('r1')).id, 'r1');
  assert.deepEqual((await c.jobRunsSummary('j-1')).counts, { needs_you: 2 });
  assert.equal((await c.doctor()).checks[0]?.level, 'ok');
  assert.equal((await c.createLoginLink()).code, 'c');
  assert.equal((await c.sessions())[0]?.id, 's1');
  assert.equal(await c.revokeSession('s/1'), 1);
  assert.equal(await c.revokeAllSessions(), 1);
  const base = 'http://127.0.0.1:7477';
  assert.deepEqual(
    seen.map((s) => `${s.init.method} ${s.url.slice(base.length)}`),
    [
      'GET /v1/calendar?from=2026-11-01&to=2026-12-01',
      'POST /v1/jobs/preview',
      'POST /v1/jobs/j%201/preview',
      'POST /v1/jobs/j-1/snooze-next',
      'POST /v1/runs/r1/dismiss',
      'GET /v1/jobs/j-1/runs?summary=1',
      'GET /v1/doctor',
      'POST /v1/ui/login-links',
      'GET /v1/ui/sessions',
      'DELETE /v1/ui/sessions/s%2F1',
      'DELETE /v1/ui/sessions',
    ],
  );
  assert.deepEqual(JSON.parse(String(seen[3]?.init.body)), { preset: 'in-1h' });
});

test('fire sends quiet and consume only when given', async () => {
  const { fetch, seen } = fake(() => json(200, { accepted: true, id: 'r1', warnings: [] }));
  const c = new CronbotClient({ baseUrl, token: 't', fetch });
  await c.fire('j-1');
  await c.fire('j-1', { quiet: true, consume: false });
  assert.equal(seen[0]?.init.body, undefined);
  assert.deepEqual(JSON.parse(String(seen[1]?.init.body)), { quiet: true, consume: false });
});

test("getRunConversation GETs the run's conversation and parses it", async () => {
  const body = {
    conversation: {
      brief: 'b',
      items: [
        { kind: 'message', role: 'user', text: 'hi', at: null },
        {
          kind: 'step',
          tool: 'Bash',
          title: 'ls',
          input: 'ls',
          output: null,
          output_truncated: false,
          is_error: false,
          at: '2026-11-20T10:00:00Z',
        },
      ],
      complete: false,
    },
    reason: null,
  };
  const { fetch, seen } = fake(() => json(200, body));
  const got = await new CronbotClient({ baseUrl, token: 't', fetch }).getRunConversation('r1');
  assert.deepEqual(got, body);
  assert.equal(seen[0]?.init.method, 'GET');
  assert.ok(seen[0]?.url.endsWith('/v1/runs/r1/conversation'));
  const none = fake(() => json(200, { conversation: null, reason: 'nope' }));
  const c = new CronbotClient({ baseUrl, token: 't', fetch: none.fetch });
  assert.deepEqual(await c.getRunConversation('r1'), { conversation: null, reason: 'nope' });
  const bad = fake(() =>
    json(200, {
      conversation: { brief: null, items: [{ kind: 'x' }], complete: true },
      reason: null,
    }),
  );
  await assert.rejects(
    new CronbotClient({ baseUrl, token: 't', fetch: bad.fetch }).getRunConversation('r1'),
    (e) => e instanceof ResponseSchemaError,
  );
});
