import { z } from 'zod';
import { JobSchema } from './job.js';
import { RunSchema, RunSummarySchema } from './run.js';
import { WarningSchema } from './errors.js';

export * from './job.js';
export * from './run.js';
export * from './conversation.js';
export * from './options.js';
export * from './report.js';
export * from './errors.js';
export * from './compat.js';
export * from './calendar.js';
export * from './ui.js';

/** Header the web UI sends on every request; the server requires it on cookie-authenticated writes. */
export const UI_HEADER = 'X-Cronbot-UI';

/** Request header carrying the run id of an agent calling the API from inside a run. */
export const RUN_HEADER = 'X-Cronbot-Run';

export const JobsResponseSchema = z.object({
  jobs: z.array(JobSchema),
  now: z.string(),
  warnings: z.array(WarningSchema),
});
export type JobsResponse = z.infer<typeof JobsResponseSchema>;

export const JobResponseSchema = z.object({
  job: JobSchema,
  warnings: z.array(WarningSchema),
});
export type JobResponse = z.infer<typeof JobResponseSchema>;

export const RunsResponseSchema = z.object({
  runs: z.array(RunSchema),
  /** Cursor for the next older page; absent or null on the last page. */
  next_before: z.string().nullable().optional(),
});
export type RunsResponse = z.infer<typeof RunsResponseSchema>;

export const RunResponseSchema = z.object({
  run: RunSchema,
  /** The shell command that resumes the run's agent session, when there is one. */
  resume_command: z.string().nullable().optional(),
  /** True when the run has a session id and its agent can show the conversation. */
  conversation_available: z.boolean().optional(),
});
export type RunResponse = z.infer<typeof RunResponseSchema>;

export const RunSummaryResponseSchema = z.object({ summary: RunSummarySchema });
export type RunSummaryResponse = z.infer<typeof RunSummaryResponseSchema>;

/** POST /v1/jobs/preview and /v1/jobs/{ref}/preview. */
export const PreviewResponseSchema = z.object({
  /** At most three upcoming ISO instants. */
  next: z.array(z.string()).max(3),
  rephased: z.string().nullable(),
  warnings: z.array(WarningSchema),
});
export type PreviewResponse = z.infer<typeof PreviewResponseSchema>;

export const RemovedResponseSchema = z.object({
  removed: z.string(),
  label: z.string().nullable(),
  warnings: z.array(WarningSchema),
});
export type RemovedResponse = z.infer<typeof RemovedResponseSchema>;

export const AcceptedResponseSchema = z.object({
  accepted: z.literal(true),
  id: z.string(),
  warnings: z.array(WarningSchema),
});
export type AcceptedResponse = z.infer<typeof AcceptedResponseSchema>;
