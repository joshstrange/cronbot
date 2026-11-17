// Request plumbing shared by every route: the error type the app maps onto a
// status, the JSON body reader, and schema validation with messages that name
// the offending field. It sits apart from app.ts because app.ts imports the
// routes, and the routes and app.ts both need these.
import type { Context, Hono, Handler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { RUN_HEADER } from '@cronbot/protocol';

/** Request bodies larger than this are refused with 413. */
export const MAX_BODY = 256 * 1024;

/** SQLite gave up waiting for the write lock (after the busy timeout). */
export function isBusy(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const code = (e as { code?: unknown }).code;
  return typeof code === 'string' && /^SQLITE_(BUSY|LOCKED)/.test(code);
}

export class HttpError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/**
 * The JSON object a request carries. No body is `{}`. Anything that is not a
 * JSON object, or is over MAX_BODY, is refused.
 */
export async function readJson(c: Context): Promise<Record<string, unknown>> {
  const declared = Number(c.req.header('Content-Length') ?? 0);
  if (declared > MAX_BODY) throw tooLarge();
  const text = await c.req.text();
  if (Buffer.byteLength(text) > MAX_BODY) throw tooLarge();
  if (!text.trim()) return {};
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch (e) {
    throw new HttpError(400, 'bad_request', `body is not valid JSON (${(e as Error).message})`);
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new HttpError(400, 'bad_request', 'body must be a JSON object');
  }
  return payload as Record<string, unknown>;
}

function tooLarge(): HttpError {
  return new HttpError(413, 'too_large', `body exceeds ${MAX_BODY} bytes`);
}

/** `derived` is computed by the server; a client sending it back is told so by name. */
export function rejectDerived(body: Record<string, unknown>): void {
  if ('derived' in body) {
    throw new HttpError(400, 'read_only_field', '`derived` is computed by the server');
  }
}

interface Issue {
  code: string;
  path: PropertyKey[];
  message: string;
  keys?: string[];
  input?: unknown;
}

interface Schema<T> {
  safeParse(
    value: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: Issue[] } };
}

/**
 * Validate a body against its protocol schema. An unknown key is refused by
 * name (a typo that silently no-ops is the failure this API exists to avoid);
 * any other problem names its field, or is replaced by `invalid` when given.
 */
export function parseBody<T>(schema: Schema<T>, body: unknown, invalid?: string): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const { issues } = result.error;
  const unknown = issues.flatMap((i) => (i.code === 'unrecognized_keys' ? (i.keys ?? []) : []));
  if (unknown.length > 0) {
    const shape = (schema as { shape?: Record<string, unknown> }).shape;
    const known = shape ? `. Known: ${Object.keys(shape).sort().join(', ')}` : '';
    throw new HttpError(
      400,
      'unknown_field',
      `unknown field(s): ${[...new Set(unknown)].sort().join(', ')}${known}`,
    );
  }
  if (invalid !== undefined) throw new HttpError(400, 'bad_request', invalid);
  const message = issues
    .map((i) => {
      const where = i.path.map(String).join('.');
      if (i.code === 'invalid_type' && i.input === undefined && where)
        return `${where} is required`;
      return where ? `${where}: ${i.message}` : i.message;
    })
    .join('; ');
  throw new HttpError(400, 'bad_request', message);
}

/** The run a request was made from, when an agent's CLI sent `X-Cronbot-Run`. */
export function runHeader(c: Context): string | undefined {
  return c.req.header(RUN_HEADER) || undefined;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** Register a path's handlers; any other method on it is 405. */
export function route(app: Hono, path: string, handlers: Partial<Record<Method, Handler>>): void {
  const allowed = Object.keys(handlers) as Method[];
  for (const method of allowed) app.on(method, path, handlers[method] as Handler);
  app.all(path, (c) => {
    throw new HttpError(
      405,
      'method_not_allowed',
      `${c.req.method} not allowed here; use ${allowed.join(', ')}`,
      { Allow: allowed.join(', ') },
    );
  });
}

/** A path parameter of the matched route (Hono has already percent-decoded it). */
export function param(c: Context, name: string): string {
  const value = c.req.param(name) as string | undefined;
  if (!value) throw new HttpError(404, 'not_found', 'no such route');
  return value;
}
