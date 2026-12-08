import { z } from 'zod';
import { AgentNameSchema } from './run.js';

export const JobStatusSchema = z.enum(['pending', 'done', 'failed', 'awaiting_approval']);
export type JobStatus = z.infer<typeof JobStatusSchema>;

/**
 * `check`: an ordinary job. `ask`: a request in plain words, whose one run
 * schedules the job it describes (POST /v1/ask).
 */
export const JobKindSchema = z.enum(['check', 'ask']);
export type JobKind = z.infer<typeof JobKindSchema>;

/**
 * Per-job permission override. Claude and Codex have different scales; this is the
 * union of both and the server checks it against the job's agent (tighten-only).
 */
export const PermissionModeSchema = z.enum([
  'plan',
  'dontAsk',
  'manual',
  'acceptEdits',
  'auto',
  'bypassPermissions',
  'read-only',
  'ask',
  'approve-for-me',
  'bypass',
]);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

/** Where a job came from. Recorded faithfully; remote tools start in awaiting_approval. */
export const OriginSchema = z.looseObject({
  tool: z.string(),
  cwd: z.string().nullish(),
  session_id: z.string().nullish(),
  git_branch: z.string().nullish(),
});
export type Origin = z.infer<typeof OriginSchema>;

export const ClaimSchema = z.object({
  pid: z.number(),
  at: z.string(),
});
export type Claim = z.infer<typeof ClaimSchema>;

/**
 * Server-computed and read-only. Never stored. On a resolve failure only `error`
 * is set for that row, alongside the cwd fields.
 */
export const DerivedSchema = z.object({
  due_instant: z.string().optional(),
  due_epoch_ms: z.number().optional(),
  /** The earlier of `due` and `retry_due`. */
  next_fire_instant: z.string().optional(),
  next_fire_epoch_ms: z.number().optional(),
  relative: z.string().optional(),
  overdue: z.boolean().optional(),
  error: z.string().optional(),
  cwd_exists: z.boolean(),
  cwd_trusted: z.boolean(),
  /** `cwd` for showing: under the daemon user's home it starts with `~`. */
  cwd_display: z.string().optional(),
});
export type Derived = z.infer<typeof DerivedSchema>;

/** Stored fields, as the HTTP API returns them (before `derived`). */
const jobFields = {
  id: z.string(),
  text: z.string(),
  context: z.string().nullable(),
  label: z.string(),
  /** Naive wall clock `YYYY-MM-DDTHH:MM:SS`, resolved in `tz` only at comparison time. */
  due: z.string(),
  tz: z.string(),
  every: z.string().nullable(),
  until: z.string().nullable(),
  cwd: z.string(),
  workspace: z.string(),
  status: JobStatusSchema,
  /** Null for a job whose creator recorded none. */
  origin: OriginSchema.nullable(),
  created_at: z.string(),
  claim: ClaimSchema.nullable(),
  deferrals: z.number(),
  /** Null means the configured default agent. */
  agent: AgentNameSchema.nullable(),
  /** Null means the agent's default permission mode. */
  permission_mode: PermissionModeSchema.nullable(),
  /** An extra one-off occurrence from an agent snooze on a recurring job. */
  retry_due: z.string().nullable(),
  /** Jobs are never hard-deleted; the server hides these from lists and lookups. */
  deleted_at: z.string().nullable(),
  kind: JobKindSchema,
};

export const JobSchema = z.object({ ...jobFields, derived: DerivedSchema });
export type Job = z.infer<typeof JobSchema>;

const str = z.string();

/** One preset vocabulary for create, edit, preview and snooze-next. The server resolves it in the job's tz. */
export const PresetSchema = z.enum([
  'in-1h',
  'in-3h',
  'in-1w',
  'next-9am',
  'tomorrow-9am',
  'next-monday-9am',
]);
export type Preset = z.infer<typeof PresetSchema>;

/** Writable fields shared by create and edit. In an edit, `null` clears the field. */
const writable = {
  tz: str.nullable().optional(),
  cwd: str.optional(),
  workspace: str.nullable().optional(),
  label: str.nullable().optional(),
  every: str.nullable().optional(),
  until: str.nullable().optional(),
  context: str.nullable().optional(),
  agent: AgentNameSchema.nullable().optional(),
  permission_mode: PermissionModeSchema.nullable().optional(),
};

/**
 * POST /v1/jobs. Unknown keys (including `derived`) are rejected by name.
 * The "exactly one of at/in" rule is the server's, because its message points at /v1/options.
 */
export const CreateJobSchema = z.strictObject({
  text: str,
  at: str.optional(),
  in: str.optional(),
  preset: PresetSchema.optional(),
  ...writable,
  /**
   * Where the request came from. The CLI is an HTTP client, so it sends its
   * own `{ tool: 'cli', cwd, session_id, git_branch }` to have it recorded
   * faithfully. Absent: the server records `{ tool: 'http' }`. Not nullable.
   * Clients choose `tool` freely, so it
   * must never decide whether a job needs approval.
   */
  origin: OriginSchema.optional(),
});
export type CreateJob = z.infer<typeof CreateJobSchema>;

/** PATCH /v1/jobs/{ref}. Absent leaves a field alone; `null` clears it. */
export const EditJobSchema = z.strictObject({
  text: str.optional(),
  at: str.optional(),
  in: str.optional(),
  preset: PresetSchema.optional(),
  ...writable,
  /** Edit even while the job is claimed by a dispatcher. */
  force: z.boolean().optional(),
});
export type EditJob = z.infer<typeof EditJobSchema>;

/**
 * POST /v1/ask: a request in plain words, such as "check the nightly build
 * tomorrow morning". The server starts an agent, hidden, that schedules the
 * job it describes, and shows it only when it has a question.
 */
export const AskSchema = z.strictObject({
  text: str,
  /**
   * Where the agent starts, and the project the request is taken to be about
   * unless it names another. Absent: `ask.cwd` from the config (default `~`).
   */
  cwd: str.optional(),
  /** Absent: the configured default agent. */
  agent: AgentNameSchema.optional(),
  /** Recorded on the ask job, as on a create. */
  origin: OriginSchema.optional(),
});
export type Ask = z.infer<typeof AskSchema>;

export const SnoozeSchema = z.strictObject({ duration: str.min(1) });
export type Snooze = z.infer<typeof SnoozeSchema>;

/** POST /v1/jobs/{ref}/fire. `consume` defaults to true on the server. */
export const FireSchema = z.strictObject({
  quiet: z.boolean().optional(),
  consume: z.boolean().optional(),
});
export type Fire = z.infer<typeof FireSchema>;

/**
 * POST /v1/jobs/{ref}/snooze-next. Exactly one of the three is required (the
 * server enforces it). `until` is an ISO instant with an offset; `at` is a
 * wall-clock `YYYY-MM-DDTHH:MM` in the job's tz, as on create.
 */
export const SnoozeNextSchema = z.strictObject({
  until: str.optional(),
  at: str.optional(),
  preset: PresetSchema.optional(),
});
export type SnoozeNext = z.infer<typeof SnoozeNextSchema>;
