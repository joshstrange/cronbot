import type { RunState } from '@cronbot/protocol';

/** How a run's outcome reads everywhere: its word and its Quasar colour. */
export interface OutcomeLook {
  label: string;
  color: string;
}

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
