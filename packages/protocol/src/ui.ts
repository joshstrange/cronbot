import { z } from 'zod';

export const DoctorCheckSchema = z.object({
  name: z.string(),
  level: z.enum(['ok', 'warn', 'FAIL']),
  detail: z.string(),
});
export type DoctorCheck = z.infer<typeof DoctorCheckSchema>;

/** GET /v1/doctor. */
export const DoctorResponseSchema = z.object({
  checks: z.array(DoctorCheckSchema),
  daemon: z.object({
    started_at: z.string().nullable(),
    tick_started_at: z.string().nullable(),
    tick_finished_at: z.string().nullable(),
    tick_error: z.string().nullable(),
    watchdog_fired_at: z.string().nullable(),
    watchdog_reason: z.string().nullable(),
    /** Why the HTTP server could not bind on its last attempt; null once it has. */
    http_error: z.string().nullable(),
  }),
});
export type DoctorResponse = z.infer<typeof DoctorResponseSchema>;

/** POST /v1/ui/login-links. */
export const LoginLinkResponseSchema = z.object({
  code: z.string(),
  expires_at: z.string(),
});
export type LoginLinkResponse = z.infer<typeof LoginLinkResponseSchema>;

export const UiSessionSchema = z.object({
  id: z.string(),
  label: z.string(),
  created_at: z.string(),
  last_seen_at: z.string(),
  current: z.boolean(),
});
export type UiSession = z.infer<typeof UiSessionSchema>;

export const UiSessionsResponseSchema = z.object({ sessions: z.array(UiSessionSchema) });
export type UiSessionsResponse = z.infer<typeof UiSessionsResponseSchema>;

export const RevokedResponseSchema = z.object({ revoked: z.number() });
export type RevokedResponse = z.infer<typeof RevokedResponseSchema>;
