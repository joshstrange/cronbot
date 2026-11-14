import {
  AcceptedResponseSchema,
  ErrorResponseSchema,
  HealthSchema,
  JobResponseSchema,
  JobsResponseSchema,
  OptionsSchema,
  RemovedResponseSchema,
  RUN_HEADER,
  RunResponseSchema,
  RunsResponseSchema,
  type AcceptedResponse,
  type CreateJob,
  type EditJob,
  type Health,
  type JobResponse,
  type JobsResponse,
  type Options,
  type RemovedResponse,
  type Report,
  type RunResponse,
  type RunsResponse,
} from '@cronbot/protocol';
import type { z } from 'zod';

/** The server answered with a non-2xx status. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** The server could not be reached at all (refused, DNS, offline). */
export class ApiUnavailable extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ApiUnavailable';
  }
}

/** A 2xx body did not match its schema. `message` names the offending field. */
export class ResponseSchemaError extends Error {
  readonly issues: readonly z.core.$ZodIssue[];

  constructor(what: string, error: z.ZodError) {
    const detail = error.issues
      .map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`)
      .join('; ');
    super(`unexpected response from ${what}: ${detail}`, { cause: error });
    this.name = 'ResponseSchemaError';
    this.issues = error.issues;
  }
}

export interface ClientOptions {
  baseUrl: string;
  token: string;
  /** Sent as `X-Cronbot-Run` so the server knows the caller is inside this run. */
  runId?: string;
  fetch?: typeof fetch;
}

export interface RunQuery {
  state?: string;
  since?: string;
}

export class CronbotClient {
  readonly #baseUrl: string;
  readonly #token: string;
  readonly #runId: string | undefined;
  readonly #fetch: typeof fetch;

  constructor(options: ClientOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.#token = options.token;
    this.#runId = options.runId;
    // Wrapped so a bare `fetch` is never called with the client as `this`.
    const f = options.fetch ?? globalThis.fetch;
    this.#fetch = (input, init) => f(input, init);
  }

  health(): Promise<Health> {
    return this.#request('GET', '/v1/health', HealthSchema, { auth: false });
  }

  options(): Promise<Options> {
    return this.#request('GET', '/v1/options', OptionsSchema);
  }

  listJobs(q: { all?: boolean } = {}): Promise<JobsResponse> {
    return this.#request('GET', `/v1/jobs${q.all ? '?all=1' : ''}`, JobsResponseSchema);
  }

  getJob(ref: string): Promise<JobResponse> {
    return this.#request('GET', jobPath(ref), JobResponseSchema);
  }

  createJob(body: CreateJob): Promise<JobResponse> {
    return this.#request('POST', '/v1/jobs', JobResponseSchema, { body });
  }

  editJob(ref: string, patch: EditJob, opts: { force?: boolean } = {}): Promise<JobResponse> {
    const body = opts.force ? { ...patch, force: true } : patch;
    return this.#request('PATCH', jobPath(ref), JobResponseSchema, { body });
  }

  removeJob(ref: string): Promise<RemovedResponse> {
    return this.#request('DELETE', jobPath(ref), RemovedResponseSchema);
  }

  done(ref: string): Promise<JobResponse> {
    return this.#request('POST', `${jobPath(ref)}/done`, JobResponseSchema);
  }

  snooze(ref: string, duration: string): Promise<JobResponse> {
    return this.#request('POST', `${jobPath(ref)}/snooze`, JobResponseSchema, {
      body: { duration },
    });
  }

  fire(ref: string, opts: { quiet?: boolean } = {}): Promise<AcceptedResponse> {
    const body = opts.quiet === undefined ? undefined : { quiet: opts.quiet };
    return this.#request('POST', `${jobPath(ref)}/fire`, AcceptedResponseSchema, { body });
  }

  listRuns(q: RunQuery = {}): Promise<RunsResponse> {
    const params = new URLSearchParams();
    if (q.state) params.set('state', q.state);
    if (q.since) params.set('since', q.since);
    const qs = params.toString();
    return this.#request('GET', `/v1/runs${qs ? `?${qs}` : ''}`, RunsResponseSchema);
  }

  jobRuns(ref: string): Promise<RunsResponse> {
    return this.#request('GET', `${jobPath(ref)}/runs`, RunsResponseSchema);
  }

  getRun(id: string): Promise<RunResponse> {
    return this.#request('GET', runPath(id), RunResponseSchema);
  }

  report(runId: string, body: Report): Promise<RunResponse> {
    return this.#request('POST', `${runPath(runId)}/report`, RunResponseSchema, { body });
  }

  async #request<S extends z.ZodType>(
    method: string,
    path: string,
    schema: S,
    opts: { body?: unknown; auth?: boolean } = {},
  ): Promise<z.output<S>> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opts.auth !== false) headers['Authorization'] = `Bearer ${this.#token}`;
    if (this.#runId) headers[RUN_HEADER] = this.#runId;
    const init: RequestInit = { method, headers };
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }

    let res: Response;
    try {
      res = await this.#fetch(this.#baseUrl + path, init);
    } catch (cause) {
      throw new ApiUnavailable(
        `cannot reach ${this.#baseUrl}: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      );
    }

    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }

    if (!res.ok) {
      const parsed = ErrorResponseSchema.safeParse(json);
      if (parsed.success) {
        throw new ApiError(res.status, parsed.data.error.code, parsed.data.error.message);
      }
      throw new ApiError(res.status, `http_${res.status}`, text.trim() || res.statusText);
    }

    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new ResponseSchemaError(`${method} ${path}`, parsed.error);
    return parsed.data;
  }
}

function jobPath(ref: string): string {
  return `/v1/jobs/${encodeURIComponent(ref)}`;
}

function runPath(id: string): string {
  return `/v1/runs/${encodeURIComponent(id)}`;
}
