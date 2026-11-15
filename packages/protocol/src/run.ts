import { z } from 'zod';

export const AgentNameSchema = z.enum(['claude', 'codex']);
export type AgentName = z.infer<typeof AgentNameSchema>;

/** `running` ends in one of the rest. `skipped`, `degraded` and `failed` are dispatch-level ends. */
export const RunStateSchema = z.enum([
  'running',
  'needs_you',
  'nothing',
  'snoozed',
  'no_report',
  'skipped',
  'degraded',
  'failed',
]);
export type RunState = z.infer<typeof RunStateSchema>;

export const RunSchema = z.object({
  id: z.string(),
  job_id: z.string(),
  agent: AgentNameSchema,
  /** The due wall clock this run was for (series due or retry_due). */
  occurrence: z.string(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
  state: RunStateSchema,
  /** When the tab was attached to the Herdr window; null for quiet runs. */
  promoted_at: z.string().nullable(),
  reason: z.string().nullable(),
  summary: z.string().nullable(),
  snooze_until: z.string().nullable(),
  session_id: z.string().nullable(),
  terminal: z.string().nullable(),
  agent_name: z.string().nullable(),
  tab_label: z.string().nullable(),
  brief_path: z.string().nullable(),
  /** True for a run synthesised from a claude-reminders `fires[]` entry. */
  legacy: z.boolean(),
  /** When the person dismissed this run from "Waiting on you". */
  acknowledged_at: z.string().nullable(),
  /** When the run's Herdr tab was seen closed. */
  tab_closed_at: z.string().nullable(),
  /** Server-computed: the run needs the person and nothing has handled it yet. */
  waiting: z.boolean(),
});
export type Run = z.infer<typeof RunSchema>;

/** Run counts by state, and the states of the most recent runs, newest first. */
export const RunSummarySchema = z.object({
  counts: z.partialRecord(RunStateSchema, z.number()),
  last: z.array(RunStateSchema),
});
export type RunSummary = z.infer<typeof RunSummarySchema>;
