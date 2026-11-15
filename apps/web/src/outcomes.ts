import type { RunStatus } from './runs';

/** The colour family a status reads in: each is a `--cb-<token>` custom property in app.scss. */
export type StatusToken = 'attention' | 'quiet' | 'danger' | 'neutral' | 'accent';

/** How each run status reads everywhere: its word and its colour token. */
export const STATUS: Record<RunStatus, { label: string; token: StatusToken }> = {
  needs_you: { label: 'needed you', token: 'attention' },
  nothing: { label: 'quiet', token: 'quiet' },
  snoozed: { label: 'snoozed', token: 'neutral' },
  no_report: { label: 'no report', token: 'danger' },
  degraded: { label: 'degraded', token: 'danger' },
  failed: { label: 'failed', token: 'danger' },
  skipped: { label: 'skipped', token: 'neutral' },
  running: { label: 'running', token: 'accent' },
  imported: { label: 'imported', token: 'neutral' },
};
