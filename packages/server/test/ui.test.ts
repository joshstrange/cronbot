import { testHome, testRoot } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DateTime } from 'luxon';
import { loadConfig, openDb } from '@cronbot/core';
import { makeCtx } from '@cronbot/dispatch';
import {
  ErrorResponseSchema,
  HealthSchema,
  JobResponseSchema,
  JobsResponseSchema,
  LoginLinkResponseSchema,
  RevokedResponseSchema,
  UI_HEADER,
  UiSessionsResponseSchema,
} from '@cronbot/protocol';
import { useStubs } from '@cronbot/testkit';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { SESSION_COOKIE } from '../src/auth.js';

const TOKEN = 't'.repeat(64);
const START = DateTime.fromISO('2026-11-14T09:00:00', { zone: 'America/New_York' });
const BEARER = { Authorization: `Bearer ${TOKEN}` };
const INDEX = '<!doctype html><title>cronbot</title><div id="app"></div>';
const ASSET = 'console.log("a");';
const ICON = '<svg xmlns="http://www.w3.org/2000/svg"/>';
const SECRET = 'outside the web dir';
/** A reserved documentation address standing in for a tailnet IP. */
const TAILNET = 'http://192.0.2.10:7477';
const LOOPBACK = 'http://127.0.0.1:7477';

let count = 0;

interface Harness {
  app: Hono;
  clock: { now: DateTime };
  cwd: string;
}

function webDir(): string {
  count += 1;
  const parent = mkdtempSync(join(testRoot, `web-${count}-`));
  const dir = join(parent, 'dist');
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), INDEX);
  writeFileSync(join(dir, 'assets', 'a.js'), ASSET);
  writeFileSync(join(dir, 'favicon.svg'), ICON);
  // A file next to the web dir that traversal must never reach.
  writeFileSync(join(parent, 'secret.txt'), SECRET);
  writeFileSync(join(parent, 'secret'), SECRET);
  return dir;
}

function harness(opts: { web?: boolean } = {}): Harness {
  count += 1;
  useStubs();
  const dir = mkdtempSync(join(testRoot, `ui-${count}-`));
  const clock = { now: START };
  const ctx = makeCtx({
    config: loadConfig(join(dir, 'missing.toml')),
    db: openDb(join(dir, 'cronbot.db')),
    clock: () => clock.now,
    platform: {
      serviceFiles: () => [],
      installCommands: () => [],
      uninstallCommands: () => [],
      restartHint: () => '',
      legacyServicePaths: () => [],
      legacyUninstallCommands: () => [],
      serviceLoaded: async () => true,
      notify: async () => {},
    },
    cronbotBin: '"/opt/test/node" "/opt/test/main.js"',
    log: () => {},
  });
  const cwd = mkdtempSync(join(testHome, 'cwd-'));
  writeFileSync(
    join(testHome, '.claude.json'),
    JSON.stringify({ projects: { [cwd]: { hasTrustDialogAccepted: true } } }),
  );
  const app = createApp(ctx, TOKEN, {
    spawnDetached: () => {},
    webDir: opts.web === false ? null : webDir(),
  });
  return { app, clock, cwd };
}

function req(
  h: Harness,
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<Response> {
  const init: RequestInit = { method, headers: { ...headers }, redirect: 'manual' };
  if (body !== undefined) {
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return Promise.resolve(h.app.request(url, init));
}

async function json(res: Response): Promise<unknown> {
  return JSON.parse(await res.text()) as unknown;
}

async function fails(res: Response, status: number, code: string): Promise<void> {
  const text = await res.text();
  assert.equal(res.status, status, text);
  assert.equal(ErrorResponseSchema.parse(JSON.parse(text)).error.code, code);
}

async function loginCode(h: Harness): Promise<string> {
  const res = await req(h, 'POST', `${LOOPBACK}/v1/ui/login-links`, BEARER);
  assert.equal(res.status, 201);
  return LoginLinkResponseSchema.parse(await json(res)).code;
}

/** `GET /ui/login?code=`: the confirm page, which never redeems the code. */
function confirmPage(
  h: Harness,
  code: string,
  base = LOOPBACK,
  method: 'GET' | 'HEAD' = 'GET',
): Promise<Response> {
  return req(h, method, `${base}/ui/login?code=${encodeURIComponent(code)}`);
}

/** `POST /ui/login`, as the confirm page's form submits it; `origin: null` sends none. */
function submitLogin(
  h: Harness,
  code: string,
  opts: { base?: string; origin?: string | null; userAgent?: string } = {},
): Promise<Response> {
  const base = opts.base ?? LOOPBACK;
  const origin = opts.origin === undefined ? base : opts.origin;
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (origin !== null) headers.Origin = origin;
  if (opts.userAgent) headers['User-Agent'] = opts.userAgent;
  return Promise.resolve(
    h.app.request(`${base}/ui/login`, {
      method: 'POST',
      headers,
      body: new URLSearchParams({ code }).toString(),
      redirect: 'manual',
    }),
  );
}

async function assertBadLink(res: Response): Promise<void> {
  assert.equal(res.status, 400);
  assert.match(res.headers.get('Content-Type') ?? '', /^text\/html/);
  assert.equal(res.headers.get('Set-Cookie'), null);
  assert.ok(
    (await res.text()).includes(
      'This sign-in link is invalid, used or expired. Run <code>cronbot ui</code> for a new one.',
    ),
  );
}

/** Sign in with a fresh login link (confirm page, then the form); the `Cookie` header value it sets. */
async function signIn(h: Harness, base = LOOPBACK, userAgent?: string): Promise<string> {
  const code = await loginCode(h);
  const page = await confirmPage(h, code, base);
  assert.equal(page.status, 200);
  await page.text();
  const res = await submitLogin(h, code, { base, userAgent });
  assert.equal(res.status, 302, await res.clone().text());
  const set = res.headers.get('Set-Cookie') ?? '';
  return set.split(';')[0] as string;
}

function ui(cookie: string, origin?: string): Record<string, string> {
  return { Cookie: cookie, [UI_HEADER]: '1', ...(origin ? { Origin: origin } : {}) };
}

// --- login ------------------------------------------------------------------

test('login link → cookie → GET /v1/jobs', async () => {
  const h = harness();
  const code = await loginCode(h);
  const page = await confirmPage(h, code);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('Set-Cookie'), null);
  await page.text();
  const res = await submitLogin(h, code);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('Location'), '/ui/');
  const set = res.headers.get('Set-Cookie') ?? '';
  assert.match(set, new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]+;`));
  assert.ok(set.includes('cronbot_session='));
  for (const attr of ['HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=34560000']) {
    assert.ok(set.split('; ').includes(attr), `${attr} in ${set}`);
  }
  assert.ok(!/secure/i.test(set), 'no Secure on plain HTTP');
  const cookie = set.split(';')[0] as string;
  const jobs = await req(h, 'GET', `${LOOPBACK}/v1/jobs`, { Cookie: cookie });
  assert.equal(jobs.status, 200);
  JobsResponseSchema.parse(await json(jobs));
});

test('GET /ui/login shows a confirm page and does not consume the code', async () => {
  const h = harness();
  const code = await loginCode(h);
  for (let i = 0; i < 2; i += 1) {
    const page = await confirmPage(h, code);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('Content-Type') ?? '', /^text\/html/);
    assert.equal(page.headers.get('Set-Cookie'), null);
    assert.equal(page.headers.get('Cache-Control'), 'no-store');
    const html = await page.text();
    assert.ok(html.includes('Sign in to cronbot on this device?'), html);
    assert.match(html, /<form method="post" action="\/ui\/login">/);
    assert.ok(html.includes(`<input type="hidden" name="code" value="${code}">`), html);
    assert.match(html, /<button type="submit">Sign in on this device<\/button>/);
  }
  // The code still works.
  assert.equal((await submitLogin(h, code)).status, 302);
});

test('the confirm and bad-link pages are readable on a phone, with no scripts or assets', async () => {
  const h = harness();
  const pages = [
    await confirmPage(h, await loginCode(h)),
    await confirmPage(h, ''),
    await submitLogin(h, 'not-a-code'),
  ];
  assert.deepEqual(
    pages.map((p) => p.status),
    [200, 400, 400],
  );
  for (const page of pages) {
    const html = await page.text();
    assert.ok(
      html.includes('<meta name="viewport" content="width=device-width, initial-scale=1">'),
      html,
    );
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
    assert.match(style, /font(?:-size)?:\s*18px/);
    assert.match(style, /@media \(prefers-color-scheme: dark\)/);
    assert.ok(!/<script|<link|src=|url\(/i.test(html), html);
  }
  const confirm = await (await confirmPage(h, await loginCode(h))).text();
  const button = /button\s*\{([^}]*)\}/.exec(confirm)?.[1] ?? '';
  assert.match(button, /width:\s*100%/);
  assert.match(button, /min-height:\s*48px/);
});

test('the confirm page escapes the code', async () => {
  const h = harness();
  const page = await confirmPage(h, '"><script>alert(1)</script>');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(!html.includes('<script>'), html);
  assert.ok(html.includes('value="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"'), html);
});

test('HEAD /ui/login does not consume the code', async () => {
  const h = harness();
  const code = await loginCode(h);
  const head = await confirmPage(h, code, LOOPBACK, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Set-Cookie'), null);
  assert.equal((await submitLogin(h, code)).status, 302);
});

test('POST /ui/login with a foreign Origin is 403 and does not consume', async () => {
  const h = harness();
  const code = await loginCode(h);
  for (const origin of ['http://evil.example', 'http://127.0.0.1:1', 'null']) {
    const res = await submitLogin(h, code, { origin });
    assert.equal(res.headers.get('Set-Cookie'), null);
    await fails(res, 403, 'forbidden');
  }
  assert.equal((await submitLogin(h, code)).status, 302);
});

test('POST /ui/login without Origin is 403', async () => {
  const h = harness();
  const code = await loginCode(h);
  const res = await submitLogin(h, code, { origin: null });
  assert.equal(res.headers.get('Set-Cookie'), null);
  await fails(res, 403, 'forbidden');
  assert.equal((await submitLogin(h, code)).status, 302);
});

test("an oversized chunked login body is 413 and doesn't consume the code", async () => {
  const h = harness();
  const code = await loginCode(h);
  const enc = new TextEncoder();
  const chunks = [`code=${code}&pad=`, 'x'.repeat(3000), 'y'.repeat(3000)];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(enc.encode(chunk));
      controller.close();
    },
  });
  const res = await h.app.request(`${LOOPBACK}/ui/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: LOOPBACK },
    body,
    duplex: 'half',
    redirect: 'manual',
  } as RequestInit);
  assert.equal(res.headers.get('Set-Cookie'), null);
  await fails(res, 413, 'too_large');
  assert.equal((await submitLogin(h, code)).status, 302);
});

test('a JSON login body is 400', async () => {
  const h = harness();
  const code = await loginCode(h);
  const res = await h.app.request(`${LOOPBACK}/ui/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: LOOPBACK },
    body: JSON.stringify({ code }),
    redirect: 'manual',
  });
  assert.equal(res.headers.get('Set-Cookie'), null);
  await fails(res, 400, 'bad_request');
  assert.equal((await submitLogin(h, code)).status, 302);
});

test('POST /ui/login twice: second is 400', async () => {
  const h = harness();
  const code = await loginCode(h);
  assert.equal((await submitLogin(h, code)).status, 302);
  await assertBadLink(await submitLogin(h, code));
});

test('a login link works once', async () => {
  const h = harness();
  const code = await loginCode(h);
  assert.equal((await submitLogin(h, code)).status, 302);
  // The confirm page doesn't check the code (no oracle); the form is refused.
  const page = await confirmPage(h, code);
  assert.equal(page.status, 200);
  await page.text();
  await assertBadLink(await submitLogin(h, code));
});

test('a login link expires after 600 s, and a missing code is refused', async () => {
  const h = harness();
  const code = await loginCode(h);
  h.clock.now = START.plus({ seconds: 601 });
  await assertBadLink(await submitLogin(h, code));
  await assertBadLink(await req(h, 'GET', `${LOOPBACK}/ui/login`));
  await assertBadLink(await req(h, 'GET', `${LOOPBACK}/ui/login?code=`));
  await assertBadLink(await submitLogin(h, ''));
  const noField = await h.app.request(`${LOOPBACK}/ui/login`, {
    method: 'POST',
    headers: { Origin: LOOPBACK, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: '',
  });
  await assertBadLink(noField);
});

test('login-links needs the bearer token', async () => {
  const h = harness();
  await fails(await req(h, 'POST', `${LOOPBACK}/v1/ui/login-links`), 401, 'unauthorized');
});

test('login-links refuses a session', async () => {
  const h = harness();
  const cookie = await signIn(h);
  const res = await req(h, 'POST', `${LOOPBACK}/v1/ui/login-links`, ui(cookie, LOOPBACK));
  await fails(res, 403, 'forbidden');
});

// --- the cookie rule --------------------------------------------------------

test('cookie POST without X-Cronbot-UI is 403', async () => {
  const h = harness();
  const cookie = await signIn(h);
  const res = await req(
    h,
    'POST',
    `${LOOPBACK}/v1/jobs`,
    { Cookie: cookie, Origin: LOOPBACK },
    { text: 'x', in: '3d', cwd: h.cwd },
  );
  await fails(res, 403, 'forbidden');
  const wrong = await req(
    h,
    'POST',
    `${LOOPBACK}/v1/jobs`,
    { Cookie: cookie, Origin: LOOPBACK, [UI_HEADER]: '0' },
    { text: 'x', in: '3d', cwd: h.cwd },
  );
  await fails(wrong, 403, 'forbidden');
});

test('cookie POST with a foreign Origin is 403', async () => {
  const h = harness();
  const cookie = await signIn(h);
  const body = { text: 'x', in: '3d', cwd: h.cwd };
  const evil = await req(h, 'POST', `${LOOPBACK}/v1/jobs`, ui(cookie, 'http://evil.example'), body);
  await fails(evil, 403, 'forbidden');
  // Same host, another port is another origin.
  const port = await req(h, 'POST', `${LOOPBACK}/v1/jobs`, ui(cookie, 'http://127.0.0.1:1'), body);
  await fails(port, 403, 'forbidden');
});

test('cookie POST with no Origin is 403', async () => {
  const h = harness();
  const cookie = await signIn(h);
  const res = await req(h, 'POST', `${LOOPBACK}/v1/jobs`, ui(cookie), {
    text: 'x',
    in: '3d',
    cwd: h.cwd,
  });
  await fails(res, 403, 'forbidden');
});

test('cookie GET with a foreign Origin is 403', async () => {
  const h = harness();
  const cookie = await signIn(h);
  const res = await req(h, 'GET', `${LOOPBACK}/v1/jobs`, {
    Cookie: cookie,
    Origin: 'http://evil.example',
  });
  await fails(res, 403, 'forbidden');
});

test('cookie POST with its own Origin and X-Cronbot-UI creates a job', async () => {
  const h = harness();
  const cookie = await signIn(h);
  const res = await req(h, 'POST', `${LOOPBACK}/v1/jobs`, ui(cookie, LOOPBACK), {
    text: 'from the browser',
    in: '3d',
    cwd: h.cwd,
  });
  assert.equal(res.status, 201);
  assert.equal(JobResponseSchema.parse(await json(res)).job.text, 'from the browser');
});

test('a phone on the tailnet', async () => {
  const h = harness();
  const cookie = await signIn(h, TAILNET);
  const body = { text: 'from the phone', in: '3d', cwd: h.cwd };
  const res = await req(h, 'POST', `${TAILNET}/v1/jobs`, ui(cookie, TAILNET), body);
  assert.equal(res.status, 201, await res.clone().text());
  // The same cookie from another site is refused.
  const evil = await req(h, 'POST', `${TAILNET}/v1/jobs`, ui(cookie, 'http://evil.example'), body);
  await fails(evil, 403, 'forbidden');
});

test('no cookie and no token is 401; a bad cookie is 401', async () => {
  const h = harness();
  await fails(await req(h, 'GET', `${LOOPBACK}/v1/jobs`), 401, 'unauthorized');
  await fails(
    await req(h, 'GET', `${LOOPBACK}/v1/jobs`, { Cookie: `${SESSION_COOKIE}=nope` }),
    401,
    'unauthorized',
  );
});

test('a revoked session is 401', async () => {
  const h = harness();
  const cookie = await signIn(h);
  const list = UiSessionsResponseSchema.parse(
    await json(await req(h, 'GET', `${LOOPBACK}/v1/ui/sessions`, BEARER)),
  );
  const id = list.sessions[0]?.id as string;
  const res = await req(h, 'DELETE', `${LOOPBACK}/v1/ui/sessions/${id}`, BEARER);
  assert.equal(res.status, 200);
  assert.deepEqual(RevokedResponseSchema.parse(await json(res)), { revoked: 1 });
  await fails(await req(h, 'GET', `${LOOPBACK}/v1/jobs`, { Cookie: cookie }), 401, 'unauthorized');
});

test('a session expires after 400 days', async () => {
  const h = harness();
  const cookie = await signIn(h);
  h.clock.now = START.plus({ days: 401 });
  await fails(await req(h, 'GET', `${LOOPBACK}/v1/jobs`, { Cookie: cookie }), 401, 'unauthorized');
});

// --- sessions ---------------------------------------------------------------

test('sessions lists the current one', async () => {
  const h = harness();
  await signIn(h, LOOPBACK, 'curl/8.0');
  const mine = await signIn(
    h,
    LOOPBACK,
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 ' +
      '(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  );
  const res = await req(h, 'GET', `${LOOPBACK}/v1/ui/sessions`, { Cookie: mine });
  assert.equal(res.status, 200);
  const { sessions } = UiSessionsResponseSchema.parse(await json(res));
  assert.equal(sessions.length, 2);
  const current = sessions.filter((s) => s.current);
  assert.equal(current.length, 1);
  assert.equal(current[0]?.label, 'Safari on iOS');
  assert.equal(sessions.find((s) => !s.current)?.label, 'browser');
  // The bearer token is no session: none is current.
  const bearer = UiSessionsResponseSchema.parse(
    await json(await req(h, 'GET', `${LOOPBACK}/v1/ui/sessions`, BEARER)),
  );
  assert.ok(bearer.sessions.every((s) => !s.current));
});

test('session labels name the browser and the OS', async () => {
  const h = harness();
  const agents: [string, string][] = [
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) ' +
        'Chrome/130.0.0.0 Safari/537.36',
      'Chrome on macOS',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
        'Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
      'Edge on Windows',
    ],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0', 'Firefox on Linux'],
    [
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) ' +
        'Chrome/130.0.0.0 Mobile Safari/537.36',
      'Chrome on Android',
    ],
  ];
  for (const [ua] of agents) await signIn(h, LOOPBACK, ua);
  const { sessions } = UiSessionsResponseSchema.parse(
    await json(await req(h, 'GET', `${LOOPBACK}/v1/ui/sessions`, BEARER)),
  );
  assert.deepEqual(sessions.map((s) => s.label).sort(), agents.map(([, label]) => label).sort());
});

test('revoke-all revokes every session', async () => {
  const h = harness();
  const a = await signIn(h);
  const b = await signIn(h);
  const res = await req(h, 'DELETE', `${LOOPBACK}/v1/ui/sessions`, ui(a, LOOPBACK));
  assert.equal(res.status, 200);
  assert.deepEqual(RevokedResponseSchema.parse(await json(res)), { revoked: 2 });
  for (const cookie of [a, b]) {
    await fails(
      await req(h, 'GET', `${LOOPBACK}/v1/jobs`, { Cookie: cookie }),
      401,
      'unauthorized',
    );
  }
});

test('revoking an unknown session is 404', async () => {
  const h = harness();
  await fails(
    await req(h, 'DELETE', `${LOOPBACK}/v1/ui/sessions/0123456789abcdef`, BEARER),
    404,
    'not_found',
  );
});

// --- static -----------------------------------------------------------------

test('/ redirects to /ui/', async () => {
  const h = harness();
  for (const path of ['/', '/ui']) {
    const res = await req(h, 'GET', `${LOOPBACK}${path}`);
    assert.equal(res.status, 302, path);
    assert.equal(res.headers.get('Location'), '/ui/');
  }
});

test('/ui/ serves index.html without authentication', async () => {
  const h = harness();
  const res = await req(h, 'GET', `${LOOPBACK}/ui/`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), INDEX);
  const head = await req(h, 'HEAD', `${LOOPBACK}/ui/`);
  assert.equal(head.status, 200);
});

test('a top-level icon in the web dir is served without authentication', async () => {
  const h = harness();
  const res = await req(h, 'GET', `${LOOPBACK}/ui/favicon.svg`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Type') ?? '', /^image\/svg\+xml/);
  assert.equal(await res.text(), ICON);
});

test('an unknown /ui route returns index.html', async () => {
  const h = harness();
  for (const path of ['/ui/jobs/abc123', '/ui/settings', '/ui/assets']) {
    const res = await req(h, 'GET', `${LOOPBACK}${path}`);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('Content-Type') ?? '', /^text\/html/);
    assert.equal(res.headers.get('Cache-Control'), 'no-cache');
    assert.equal(await res.text(), INDEX);
  }
});

test('a missing asset is 404', async () => {
  const h = harness();
  for (const path of ['/ui/assets/missing.js', '/ui/favicon.ico']) {
    const res = await req(h, 'GET', `${LOOPBACK}${path}`);
    await fails(res, 404, 'not_found');
  }
});

test('assets are immutable and index.html no-cache', async () => {
  const h = harness();
  const asset = await req(h, 'GET', `${LOOPBACK}/ui/assets/a.js`);
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.equal(await asset.text(), ASSET);
  for (const path of ['/ui/', '/ui/index.html']) {
    const index = await req(h, 'GET', `${LOOPBACK}${path}`);
    assert.equal(index.status, 200, path);
    assert.equal(index.headers.get('Cache-Control'), 'no-cache', path);
    await index.text();
  }
});

test('traversal is 404', async () => {
  const h = harness();
  for (const path of [
    '/ui/..%2fsecret.txt',
    '/ui/%2e%2e%2fsecret.txt',
    '/ui/..%2fsecret',
    '/ui/assets/..%2f..%2fsecret',
    '/ui/..%5csecret.txt',
    '/ui/%2e%2e%5csecret',
  ]) {
    const res = await req(h, 'GET', `${LOOPBACK}${path}`);
    const text = await res.text();
    assert.equal(res.status, 404, `${path}: ${text}`);
    assert.ok(!text.includes(SECRET), path);
  }
});

test('dot segments in the URL never reach outside the web dir', async () => {
  const h = harness();
  // URL parsing folds these to /secret.txt, which is outside /ui and needs auth.
  for (const path of ['/ui/../secret.txt', '/ui/%2e%2e/secret.txt', '/ui/assets/../../secret']) {
    for (const headers of [{}, BEARER]) {
      const res = await req(h, 'GET', `${LOOPBACK}${path}`, headers);
      const text = await res.text();
      assert.notEqual(res.status, 200, `${path}: ${text}`);
      assert.ok(!text.includes(SECRET), path);
    }
  }
});

test('writes to /ui still need authentication', async () => {
  const h = harness();
  await fails(await req(h, 'POST', `${LOOPBACK}/ui/`), 401, 'unauthorized');
  await fails(await req(h, 'POST', `${LOOPBACK}/`), 401, 'unauthorized');
});

test("no webDir: /ui/ says the web UI isn't built and /v1/health still answers", async () => {
  const h = harness({ web: false });
  for (const path of ['/ui/', '/ui/jobs/abc']) {
    const res = await req(h, 'GET', `${LOOPBACK}${path}`);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('Content-Type') ?? '', /^text\/html/);
    assert.ok(
      (await res.text()).includes(
        "The web UI isn't built. Run npm run build:web in the cronbot repo, or install a published cronbot.",
      ),
    );
  }
  const health = await req(h, 'GET', `${LOOPBACK}/v1/health`);
  assert.equal(HealthSchema.parse(await json(health)).ok, true);
  const jobs = await req(h, 'GET', `${LOOPBACK}/v1/jobs`, BEARER);
  assert.equal(jobs.status, 200);
  // Sign-in still works without the UI built.
  const cookie = await signIn(h);
  assert.equal((await req(h, 'GET', `${LOOPBACK}/v1/jobs`, { Cookie: cookie })).status, 200);
});
