import { z } from 'zod';
import { PermissionModeSchema } from './job.js';
import { AgentNameSchema } from './run.js';

export const CwdOptionSchema = z.object({
  path: z.string(),
  name: z.string(),
  parent: z.string(),
  last_used_ms: z.number().nullable(),
  /** Unique across rows: widened only where basenames collide. */
  display: z.string(),
});
export type CwdOption = z.infer<typeof CwdOptionSchema>;

export const WorkspaceOptionSchema = z.object({
  label: z.string(),
  workspace_id: z.string().nullable(),
  default: z.boolean(),
});
export type WorkspaceOption = z.infer<typeof WorkspaceOptionSchema>;

/** GET /v1/options. */
export const OptionsSchema = z.object({
  cwds: z.object({
    claude: z.array(CwdOptionSchema),
    codex: z.array(CwdOptionSchema),
  }),
  workspaces: z.array(WorkspaceOptionSchema),
  /** `ok`, or why Herdr could not be asked (the list then holds only the default). */
  workspaces_status: z.string(),
  defaults: z.object({
    workspace: z.string(),
    agent: AgentNameSchema,
    cwd: z.string().nullable(),
    hour: z.number(),
  }),
  /** Allowed modes per agent, strictest first, ending at the configured mode. */
  permission_modes: z.object({
    claude: z.array(PermissionModeSchema),
    codex: z.array(PermissionModeSchema),
  }),
  default_permission_mode: z.object({
    claude: PermissionModeSchema,
    codex: PermissionModeSchema,
  }),
  host_tz: z.string(),
  now: z.string(),
});
export type Options = z.infer<typeof OptionsSchema>;

/** GET /v1/health (unauthenticated). */
export const HealthSchema = z.object({
  ok: z.boolean(),
  port: z.number().optional(),
  /** The cronbot version the daemon runs; `scripts/upgrade-local.sh` checks it after an upgrade. */
  version: z.string().optional(),
  pending: z.number().optional(),
  store: z.string().optional(),
});
export type Health = z.infer<typeof HealthSchema>;
