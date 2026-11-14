import { z } from 'zod';

const base = {
  reason: z.string().optional(),
  summary: z.string().optional(),
};

/** POST /v1/runs/{id}/report. The agent ends its run with exactly one of these. */
export const ReportSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('needs_you'), ...base }),
  z.strictObject({ outcome: z.literal('nothing'), ...base }),
  z.strictObject({
    outcome: z.literal('snooze'),
    ...base,
    /** Duration `N(m|h|d|w|mo|y)`. */
    for: z.string().min(1),
  }),
]);
export type Report = z.infer<typeof ReportSchema>;
