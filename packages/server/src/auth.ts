import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MiddlewareHandler } from 'hono';
import { paths } from '@cronbot/core';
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
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString('hex');
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
}

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();

/** Constant-time: hashing first makes the comparison independent of length too. */
function sameSecret(presented: string, expected: string): boolean {
  return timingSafeEqual(digest(presented), digest(expected));
}

/**
 * Every route but `GET /v1/health` needs `Authorization: Bearer <token>`.
 *
 * A page in a browser on this machine can POST to loopback cross-origin. It
 * cannot set Authorization, so the token already stops it; refusing any
 * request with an `Origin` header is a free second lock.
 */
export function requireToken(token: string): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method === 'GET' && c.req.path === '/v1/health') return next();
    if (c.req.header('Origin')) {
      throw new HttpError(403, 'forbidden', 'cross-origin requests are not accepted');
    }
    const presented = c.req.header('Authorization') ?? '';
    if (!token || !sameSecret(presented, `Bearer ${token}`)) {
      throw new HttpError(401, 'unauthorized', 'a bearer token is required');
    }
    return next();
  };
}
