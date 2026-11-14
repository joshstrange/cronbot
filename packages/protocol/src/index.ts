import { z } from 'zod';
import { JobSchema } from './job.js';
import { RunSchema } from './run.js';
import { WarningSchema } from './errors.js';

export * from './job.js';
export * from './run.js';
export * from './options.js';
export * from './report.js';
export * from './errors.js';
export * from './compat.js';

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

export const RunsResponseSchema = z.object({ runs: z.array(RunSchema) });
export type RunsResponse = z.infer<typeof RunsResponseSchema>;

export const RunResponseSchema = z.object({ run: RunSchema });
export type RunResponse = z.infer<typeof RunResponseSchema>;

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
