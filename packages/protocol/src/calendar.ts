import { z } from 'zod';
import { RunSchema } from './run.js';

export const OccurrenceKindSchema = z.enum(['repeat', 'once', 'retry']);
export type OccurrenceKind = z.infer<typeof OccurrenceKindSchema>;

/** One future firing of a job, as an ISO instant. */
export const OccurrenceSchema = z.object({
  job_id: z.string(),
  at: z.string(),
  kind: OccurrenceKindSchema,
});
export type Occurrence = z.infer<typeof OccurrenceSchema>;

/** GET /v1/calendar?from=&to=. */
export const CalendarResponseSchema = z.object({
  from: z.string(),
  to: z.string(),
  occurrences: z.array(OccurrenceSchema),
  runs: z.array(RunSchema),
});
export type CalendarResponse = z.infer<typeof CalendarResponseSchema>;
