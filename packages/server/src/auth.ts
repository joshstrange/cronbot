import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { ensureStateDir, paths, type Session, type SessionStore } from '@cronbot/core';
import { UI_HEADER } from '@cronbot/protocol';
import { HttpError } from './http.js';

/**
 * The bearer token clients present, from `paths().token`. When the file is
 * missing (or empty) a new one is made: 32 random bytes as hex, mode 0600.
 * The token lives only there, never in a service file.
 */
export function ensureToken(): string {
  const file = paths().token;
  try {
    const existing = readFileSync(file, 'utf8').trim();
    if (existing) return existing;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  ensureStateDir();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString('hex');
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
}

/**
 * `ensureToken()` for a process about to serve with it: a hand-edited token
 * under 32 characters is refused (exit 1) rather than served, and a token
 * file readable by others is warned about. Both messages go to stderr,
 * starting with `prefix` (`cronbot serve`, `cronbot daemon`). `exit` is for tests.
 */
export function checkedToken(
  prefix: string,
  exit: (code: number) => never = (code) => process.exit(code),
): string {
  const token = ensureToken();
  if (token.length < 32) {
    process.stderr.write(
      `${prefix}: the token in ${paths().token} is too short; ` +
        'delete the file to have a new one made. Refusing to serve.\n',
    );
    exit(1);
  }
  try {
    if (statSync(paths().token).mode & 0o077) {
      process.stderr.write(`${prefix}: warning: ${paths().token} should be mode 0600\n`);
    }
  } catch {
    // Read a moment ago; a race here is not worth failing over.
  }
  return token;
}

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();

/** Constant-time: hashing first makes the comparison independent of length too. */
function sameSecret(presented: string, expected: string): boolean {
  return timingSafeEqual(digest(presented), digest(expected));
}

/** The cookie a browser signed in by `cronbot ui` carries; its value is the session secret. */
export const SESSION_COOKIE = 'cronbot_session';

/** Who a request is: the bearer-token holder (CLI, API clients) or a signed-in browser. */
export type Auth = { kind: 'bearer' } | { kind: 'session'; session: Session };

declare module 'hono' {
  interface ContextVariableMap {
    auth: Auth;
  }
}

/** Where the sign-in page's form posts its one-time code. */
export const LOGIN_PATH = '/ui/login';

/** Requests that need no credentials: GET of the health check, GET/HEAD of the web UI (its pages hold no data). */
function isOpen(method: string, path: string): boolean {
  if (method === 'GET' && path === '/v1/health') return true;
  if (method !== 'GET' && method !== 'HEAD') return false;
  return path === '/' || path === '/ui' || path.startsWith('/ui/');
}

function forbidden(message: string): HttpError {
  return new HttpError(403, 'forbidden', message);
}

/**
 * The request rule (spec §5). Open paths aside, a request needs either the
 * bearer token or a session cookie, and an `Origin` it carries must be the
 * request's own scheme://host:port.
 *
 * - Bearer: the token must match (401). Browsers on other sites cannot send
 *   it, and a foreign `Origin` is refused anyway (403).
 * - Cookie: the session must be live (401). The cookie is `SameSite=Strict`;
 *   on top of that an `Origin` is required except on a plain GET or HEAD, and
 *   any other method must send `X-Cronbot-UI: 1`, which a cross-site form
 *   cannot set (403).
 *
 * `POST /ui/login` is the one write without credentials: the one-time code in
 * its body is the credential. It must come from this server's own sign-in page,
 * so its `Origin` must be the request's own (403); it can't send
 * `X-Cronbot-UI`, being a plain HTML form.
 *
 * Sets the `auth` variable for the routes (not on open paths).
 */
export function authenticate(token: string, sessions: SessionStore): MiddlewareHandler {
  return async (c, next) => {
    const method = c.req.method;
    if (isOpen(method, c.req.path)) return next();
    const origin = c.req.header('Origin');
    const ownOrigin = new URL(c.req.url).origin;
    if (method === 'POST' && c.req.path === LOGIN_PATH) {
      if (origin !== ownOrigin) throw forbidden("sign in from this server's own sign-in page");
      return next();
    }
    const authorization = c.req.header('Authorization');
    if (authorization !== undefined) {
      if (!token || !sameSecret(authorization, `Bearer ${token}`)) {
        throw new HttpError(401, 'unauthorized', 'a bearer token is required');
      }
      if (origin !== undefined && origin !== ownOrigin) {
        throw forbidden('cross-origin requests are not accepted');
      }
      c.set('auth', { kind: 'bearer' });
      return next();
    }
    const secret = getCookie(c, SESSION_COOKIE);
    const session = secret ? sessions.authenticate(secret) : null;
    if (session === null) {
      throw new HttpError(401, 'unauthorized', 'a bearer token or a signed-in session is required');
    }
    const read = method === 'GET' || method === 'HEAD';
    if (origin === undefined && !read) throw forbidden('an Origin header is required');
    if (origin !== undefined && origin !== ownOrigin) {
      throw forbidden('cross-origin requests are not accepted');
    }
    if (!read && c.req.header(UI_HEADER) !== '1') {
      throw forbidden(`${UI_HEADER}: 1 is required`);
    }
    c.set('auth', { kind: 'session', session });
    return next();
  };
}
