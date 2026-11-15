import type { Context, Hono } from 'hono';
import { SESSION_MAX_AGE_DAYS, type SessionStore } from '@cronbot/core';
import type { LoginLinkResponse, RevokedResponse, UiSessionsResponse } from '@cronbot/protocol';
import { LOGIN_PATH, SESSION_COOKIE } from '../auth.js';
import { HttpError, param, route } from '../http.js';

/** 400 days (34 560 000 s), the longest a browser keeps a cookie. */
const SESSION_MAX_AGE_SECONDS = SESSION_MAX_AGE_DAYS * 24 * 60 * 60;

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] as string);

/**
 * The sign-in pages' look, inline: plain HTML and CSS, no scripts and no
 * assets. A system font at 18px in a centred card, a full-width 48px button
 * for a thumb, and dark colours when the device asks for them.
 */
const PAGE_STYLE = `:root { color-scheme: light dark; --bg: #f4f5f7; --card: #fff; --fg: #1d1f23; --muted: #5b616b; --accent: #1f6feb; --accent-fg: #fff; --code: #eef0f3; }
@media (prefers-color-scheme: dark) { :root { --bg: #111317; --card: #1c1f25; --fg: #e8eaed; --muted: #a1a7b0; --accent: #4c8dff; --accent-fg: #0b0d10; --code: #2a2e35; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--bg); color: var(--fg); font: 18px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { width: 100%; max-width: 26rem; padding: 24px; border-radius: 12px; background: var(--card); box-shadow: 0 1px 3px rgb(0 0 0 / 0.15); }
h1 { margin: 0 0 8px; font-size: 22px; }
p { margin: 0 0 20px; color: var(--muted); }
p:last-child { margin-bottom: 0; }
code { padding: 1px 6px; border-radius: 4px; background: var(--code); color: var(--fg); font-size: 16px; }
button { display: block; width: 100%; min-height: 48px; border: 0; border-radius: 8px; background: var(--accent); color: var(--accent-fg); font: inherit; font-weight: 600; cursor: pointer; }
button:focus-visible { outline: 3px solid var(--fg); outline-offset: 2px; }`;

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${PAGE_STYLE}</style></head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

/**
 * What a sign-in link opens. It only asks: link previewers (iMessage, Slack)
 * fetch links with GET or HEAD, and must neither burn the code nor get the
 * session. The button posts the code back to redeem it.
 */
function confirmPage(code: string): string {
  return page(
    'cronbot: sign in',
    `<h1>cronbot</h1>
<p>Sign in to cronbot on this device?</p>
<form method="post" action="${LOGIN_PATH}">
<input type="hidden" name="code" value="${escapeHtml(code)}">
<button type="submit">Sign in on this device</button>
</form>`,
  );
}

const BAD_LINK_PAGE = page(
  'cronbot: sign-in link',
  `<h1>cronbot</h1>
<p>This sign-in link is invalid, used or expired. Run <code>cronbot ui</code> for a new one.</p>`,
);

const BROWSERS: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\b(?:OPR|Opera)\//, 'Opera'],
  [/\b(?:Firefox|FxiOS)\//, 'Firefox'],
  [/\b(?:Chrome|CriOS|Chromium)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
];

const SYSTEMS: [RegExp, string][] = [
  [/\b(?:iPhone|iPad|iPod)\b/, 'iOS'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS'],
  [/\bLinux\b/, 'Linux'],
];

/**
 * A session's label, from its `User-Agent`: "<browser> on <OS>". The order of
 * each list matters (Edge says Chrome and Safari too; iOS says "like Mac OS
 * X"; Android says Linux). Anything unrecognised is just "browser".
 */
export function sessionLabel(userAgent: string | undefined): string {
  const ua = userAgent ?? '';
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1];
  const system = SYSTEMS.find(([re]) => re.test(ua))?.[1];
  if (browser === undefined) return 'browser';
  return system === undefined ? browser : `${browser} on ${system}`;
}

function sessionCookie(secret: string): string {
  return `${SESSION_COOKIE}=${secret}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
}

/** The most a login form body may be: it carries one code. */
const LOGIN_BODY_MAX = 4096;

/**
 * The `code` of an `application/x-www-form-urlencoded` body. Any other
 * Content-Type is 400. The stream is read with a cap of LOGIN_BODY_MAX bytes,
 * whatever Content-Length says (or omits, as a chunked body does), and a
 * longer body is 413 `too_large`.
 */
async function loginCode(c: Context): Promise<string | null> {
  const type = (c.req.header('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') {
    throw new HttpError(
      400,
      'bad_request',
      'login takes an application/x-www-form-urlencoded body',
    );
  }
  const tooLarge = new HttpError(413, 'too_large', `body exceeds ${LOGIN_BODY_MAX} bytes`);
  if (Number(c.req.header('Content-Length') ?? 0) > LOGIN_BODY_MAX) throw tooLarge;
  const stream = c.req.raw.body;
  if (stream === null) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > LOGIN_BODY_MAX) throw tooLarge;
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8')).get('code');
}

function currentSessionId(c: Context): string | null {
  const auth = c.get('auth');
  return auth.kind === 'session' ? auth.session.id : null;
}

/**
 * Web UI sign-in (spec §5): `cronbot ui` asks for a one-time login link with
 * the bearer token; the link's `GET /ui/login` page asks to sign in, and its
 * button trades the code at `POST /ui/login` for a session cookie; signed-in
 * browsers are listed and revoked under `/v1/ui/sessions`.
 */
export function uiRoutes(app: Hono, sessions: SessionStore): void {
  route(app, '/v1/ui/login-links', {
    POST: (c) => {
      // A browser session may not mint more sessions; only the token holder can.
      if (c.get('auth').kind !== 'bearer') {
        throw new HttpError(403, 'forbidden', 'login links need the bearer token');
      }
      const body: LoginLinkResponse = sessions.createLoginLink();
      return c.json(body, 201);
    },
  });

  // Open (the auth rule lets GET/HEAD /ui/* through). Never redeems: see confirmPage.
  app.get(LOGIN_PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    // Not `no-referrer`: under it the form's POST would send `Origin: null`.
    c.header('Referrer-Policy', 'same-origin');
    c.header('X-Frame-Options', 'DENY');
    const code = c.req.query('code');
    if (!code) return c.html(BAD_LINK_PAGE, 400);
    return c.html(confirmPage(code));
  });

  // Open, from this server's own Origin only (see authenticate): the code is the credential.
  app.post(LOGIN_PATH, async (c) => {
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    const code = await loginCode(c);
    const redeemed = code ? sessions.redeem(code, sessionLabel(c.req.header('User-Agent'))) : null;
    if (redeemed === null) return c.html(BAD_LINK_PAGE, 400);
    c.header('Set-Cookie', sessionCookie(redeemed.secret));
    return c.redirect('/ui/', 302);
  });

  route(app, '/v1/ui/sessions', {
    GET: (c) => {
      const current = currentSessionId(c);
      const body: UiSessionsResponse = {
        sessions: sessions.list().map((s) => ({
          id: s.id,
          label: s.label,
          created_at: s.created_at,
          last_seen_at: s.last_seen_at,
          current: s.id === current,
        })),
      };
      return c.json(body);
    },
    DELETE: (c) => {
      const body: RevokedResponse = { revoked: sessions.revokeAll() };
      return c.json(body);
    },
  });

  route(app, '/v1/ui/sessions/:id', {
    DELETE: (c) => {
      sessions.revoke(param(c, 'id'));
      const body: RevokedResponse = { revoked: 1 };
      return c.json(body);
    },
  });
}
