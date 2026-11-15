import type { RunState } from '@cronbot/protocol';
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

/** How a run's outcome reads in screens not yet on the design tokens: its word and Quasar colour. */
export interface OutcomeLook {
  label: string;
  color: string;
}

// Still read by HistoryStrip and MonthGrid until their screens move to STATUS.
// `running` has its own colour: blue is a repeating job's pill in the calendar.
export const OUTCOMES: Record<RunState, OutcomeLook> = {
  nothing: { label: 'quiet', color: 'green' },
  needs_you: { label: 'needed you', color: 'orange' },
  snoozed: { label: 'snoozed', color: 'grey' },
  no_report: { label: 'no report', color: 'red' },
  degraded: { label: 'degraded', color: 'red' },
  failed: { label: 'failed', color: 'red' },
  skipped: { label: 'skipped', color: 'grey' },
  running: { label: 'running', color: 'teal' },
};
