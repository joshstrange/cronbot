// A run in words a person reads, not in fields. Pure, so every screen describes runs the same way.
import type { Run, RunState } from '@cronbot/protocol';

/** A run's state, or `imported` for a run carried over from claude-reminders. */
export type RunStatus = RunState | 'imported';

const TITLES: Record<RunStatus, string> = {
  needs_you: 'Needed you',
  nothing: 'Nothing to report',
  snoozed: 'Snoozed',
  no_report: 'Ended without reporting',
  skipped: 'Skipped',
  degraded: "Couldn't open a tab",
  failed: 'Failed',
  running: 'Running',
  // claude-reminders opened a tab for every run: its runs say nothing about whether the job
  // needed the person.
  imported: 'Opened a tab',
};

const MACHINE_TOKEN = /^[\w.-]+=\S*$/;

/** True for output such as `space=sp4 tab=tb8 terminal=t12h`: every token is `key=value`. */
export function isMachineReason(reason: string): boolean {
  const tokens = reason.split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => MACHINE_TOKEN.test(t));
}

/** The status a run shows: a legacy run is `imported` whatever state it was recorded with. */
export function runStatus(state: RunState, legacy = false): RunStatus {
  return legacy ? 'imported' : state;
}

/**
 * The run's title (its summary, else a sentence for its status), its detail (the reason, when it is
 * prose) and, when the reason is machine output, that reason as `technical` for a details
 * disclosure only.
 */
export function describeRun(run: Run): {
  title: string;
  detail: string | null;
  status: RunStatus;
  technical: string | null;
} {
  const status = runStatus(run.state, run.legacy);
  const summary = run.summary?.trim();
  const reason = run.reason?.trim() || null;
  const machine = reason !== null && isMachineReason(reason);
  return {
    title: summary || TITLES[status],
    detail: machine ? null : reason,
    status,
    technical: machine ? reason : null,
  };
}
