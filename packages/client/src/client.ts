import {
  AcceptedResponseSchema,
  CalendarResponseSchema,
  ConversationResponseSchema,
  DoctorResponseSchema,
  ErrorResponseSchema,
  HealthSchema,
  JobResponseSchema,
  JobsResponseSchema,
  LoginLinkResponseSchema,
  OptionsSchema,
  PreviewResponseSchema,
  RemovedResponseSchema,
  RevokedResponseSchema,
  RUN_HEADER,
  RunResponseSchema,
  RunsResponseSchema,
  RunSummaryResponseSchema,
  UI_HEADER,
  UiSessionsResponseSchema,
  type AcceptedResponse,
  type Ask,
  type CalendarResponse,
  type ConversationResponse,
  type CreateJob,
  type DoctorResponse,
  type EditJob,
  type Health,
  type JobResponse,
  type JobsResponse,
  type LoginLinkResponse,
  type Options,
  type PreviewResponse,
  type RemovedResponse,
  type Report,
  type Run,
  type RunResponse,
  type RunsResponse,
  type RunSummary,
  type SnoozeNext,
  type UiSession,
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
  /** `''` is allowed in cookie mode: requests then go to the page's own origin. */
  baseUrl: string;
  /** Absent means cookie mode: no `Authorization`, `credentials: 'same-origin'` and `X-Cronbot-UI`. */
  token?: string;
  /** Sent as `X-Cronbot-Run` so the server knows the caller is inside this run. */
  runId?: string;
  fetch?: typeof fetch;
}

export interface RunQuery {
  state?: string;
  since?: string;
  job?: string;
  before?: string;
  limit?: number;
  until?: string;
  waiting?: boolean;
}

export class CronbotClient {
  readonly #baseUrl: string;
  readonly #token: string | undefined;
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

  /**
   * Hand a request in plain words to an agent, which schedules the job it
   * describes. Answers once the ask job exists (202); the agent runs after.
   */
  ask(body: Ask): Promise<JobResponse> {
    return this.#request('POST', '/v1/ask', JobResponseSchema, { body });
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

  snoozeNext(ref: string, body: SnoozeNext): Promise<JobResponse> {
    return this.#request('POST', `${jobPath(ref)}/snooze-next`, JobResponseSchema, { body });
  }

  fire(ref: string, opts: { quiet?: boolean; consume?: boolean } = {}): Promise<AcceptedResponse> {
    const body: { quiet?: boolean; consume?: boolean } = {};
    if (opts.quiet !== undefined) body.quiet = opts.quiet;
    if (opts.consume !== undefined) body.consume = opts.consume;
    return this.#request('POST', `${jobPath(ref)}/fire`, AcceptedResponseSchema, {
      body: Object.keys(body).length ? body : undefined,
    });
  }

  calendar(from: string, to: string): Promise<CalendarResponse> {
    const qs = new URLSearchParams({ from, to }).toString();
    return this.#request('GET', `/v1/calendar?${qs}`, CalendarResponseSchema);
  }

  previewJob(body: CreateJob): Promise<PreviewResponse> {
    return this.#request('POST', '/v1/jobs/preview', PreviewResponseSchema, { body });
  }

  previewEdit(ref: string, patch: EditJob): Promise<PreviewResponse> {
    return this.#request('POST', `${jobPath(ref)}/preview`, PreviewResponseSchema, {
      body: patch,
    });
  }

  listRuns(q: RunQuery = {}): Promise<RunsResponse> {
    return this.runsPage(q);
  }

  /** Like `listRuns`; named for callers that read `next_before` to page. */
  runsPage(q: RunQuery = {}): Promise<RunsResponse> {
    const params = new URLSearchParams();
    if (q.state) params.set('state', q.state);
    if (q.since) params.set('since', q.since);
    if (q.job) params.set('job', q.job);
    if (q.before) params.set('before', q.before);
    if (q.limit !== undefined) params.set('limit', String(q.limit));
    if (q.until) params.set('until', q.until);
    if (q.waiting !== undefined) params.set('waiting', q.waiting ? '1' : '0');
    const qs = params.toString();
    return this.#request('GET', `/v1/runs${qs ? `?${qs}` : ''}`, RunsResponseSchema);
  }

  async jobRunsSummary(ref: string): Promise<RunSummary> {
    const res = await this.#request(
      'GET',
      `${jobPath(ref)}/runs?summary=1`,
      RunSummaryResponseSchema,
    );
    return res.summary;
  }

  getRunDetail(id: string): Promise<RunResponse> {
    return this.getRun(id);
  }

  async dismissRun(id: string): Promise<Run> {
    const res = await this.#request('POST', `${runPath(id)}/dismiss`, RunResponseSchema);
    return res.run;
  }

  doctor(): Promise<DoctorResponse> {
    return this.#request('GET', '/v1/doctor', DoctorResponseSchema);
  }

  createLoginLink(): Promise<LoginLinkResponse> {
    return this.#request('POST', '/v1/ui/login-links', LoginLinkResponseSchema);
  }

  async sessions(): Promise<UiSession[]> {
    const res = await this.#request('GET', '/v1/ui/sessions', UiSessionsResponseSchema);
    return res.sessions;
  }

  async revokeSession(id: string): Promise<number> {
    const res = await this.#request(
      'DELETE',
      `/v1/ui/sessions/${encodeURIComponent(id)}`,
      RevokedResponseSchema,
    );
    return res.revoked;
  }

  async revokeAllSessions(): Promise<number> {
    const res = await this.#request('DELETE', '/v1/ui/sessions', RevokedResponseSchema);
    return res.revoked;
  }

  jobRuns(ref: string): Promise<RunsResponse> {
    return this.#request('GET', `${jobPath(ref)}/runs`, RunsResponseSchema);
  }

  getRun(id: string): Promise<RunResponse> {
    return this.#request('GET', runPath(id), RunResponseSchema);
  }

  getRunConversation(id: string): Promise<ConversationResponse> {
    return this.#request('GET', `${runPath(id)}/conversation`, ConversationResponseSchema);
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
    const init: RequestInit = { method, headers };
    if (!this.#token) {
      // Cookie mode: the browser attaches the session cookie; the header is the CSRF guard.
      init.credentials = 'same-origin';
      headers[UI_HEADER] = '1';
    } else if (opts.auth !== false) {
      headers['Authorization'] = `Bearer ${this.#token}`;
    }
    if (this.#runId) headers[RUN_HEADER] = this.#runId;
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
