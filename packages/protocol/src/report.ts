import { z } from 'zod';

const base = {
  reason: z.string().optional(),
  summary: z.string().optional(),
  /** The agent's session id, when the caller already knows it. */
  session_id: z.string().optional(),
  /**
   * The raw payload an agent's stop / waiting signal handed to
   * `cronbot report --hook-stdin`. The server reads it with the run's agent
   * adapter: a payload about another session makes the report a no-op, and
   * one carrying a session id records it.
   */
  hook_raw: z.string().optional(),
};

/**
 * POST /v1/runs/{id}/report. The agent ends its run with exactly one of
 * these; `if_unreported` is its stop / waiting signal, which only acts on a
 * run that is still running.
 */
export const ReportSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('needs_you'), ...base }),
  z.strictObject({ outcome: z.literal('nothing'), ...base }),
  z.strictObject({
    outcome: z.literal('snooze'),
    ...base,
    /** Duration `N(m|h|d|w|mo|y)`. */
    for: z.string().min(1),
  }),
  z.strictObject({ outcome: z.literal('if_unreported'), ...base }),
]);
export type Report = z.infer<typeof ReportSchema>;
