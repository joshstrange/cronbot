import { z } from 'zod';
import { ClaimSchema, DerivedSchema, JobStatusSchema, OriginSchema } from './job.js';
import { WarningSchema } from './errors.js';

/** One entry of today's `fires[]`: "times it opened a tab or failed to". */
export const CompatFireSchema = z.object({
  at: z.string(),
  outcome: z.string(),
  detail: z.string(),
});
export type CompatFire = z.infer<typeof CompatFireSchema>;

/**
 * The claude-reminders record shape served at `/v1/reminders` when
 * `compat.claude_reminders_api` is on. Every field keeps its name, type and meaning.
 */
export const CompatReminderSchema = z.object({
  id: z.string(),
  text: z.string(),
  context: z.string().nullable(),
  label: z.string(),
  due: z.string(),
  tz: z.string(),
  every: z.string().nullable(),
  until: z.string().nullable(),
  cwd: z.string(),
  workspace: z.string(),
  status: JobStatusSchema,
  origin: OriginSchema.nullable(),
  created_at: z.string(),
  claim: ClaimSchema.nullable(),
  deferrals: z.number(),
  fires: z.array(CompatFireSchema),
  derived: DerivedSchema,
});
export type CompatReminder = z.infer<typeof CompatReminderSchema>;

export const CompatRemindersResponseSchema = z.object({
  reminders: z.array(CompatReminderSchema),
  now: z.string(),
  warnings: z.array(WarningSchema),
});
export type CompatRemindersResponse = z.infer<typeof CompatRemindersResponseSchema>;

export const CompatReminderResponseSchema = z.object({
  reminder: CompatReminderSchema,
  warnings: z.array(WarningSchema),
});
export type CompatReminderResponse = z.infer<typeof CompatReminderResponseSchema>;
