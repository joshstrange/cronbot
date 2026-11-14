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
