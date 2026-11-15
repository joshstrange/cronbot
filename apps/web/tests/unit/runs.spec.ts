import type { Run } from '@cronbot/protocol';
import { describe, expect, it } from 'vitest';
import { describeRun, isMachineReason } from '../../src/runs';

const run = (over: Partial<Run> = {}): Run => ({
  id: 'r1',
  job_id: 'j1',
  agent: 'claude',
  occurrence: '2026-11-15T09:00',
  started_at: '2026-11-15T14:00:00.000Z',
  ended_at: '2026-11-15T14:05:00.000Z',
  state: 'nothing',
  promoted_at: null,
  reason: null,
  summary: null,
  snooze_until: null,
  session_id: null,
  terminal: null,
  agent_name: null,
  tab_label: null,
  brief_path: null,
  legacy: false,
  acknowledged_at: null,
  tab_closed_at: null,
  waiting: false,
  ...over,
});

const MACHINE = 'space=sp4 tab=tb8 terminal=t12h agent=rem-x';

describe('isMachineReason', () => {
  it('is true when every token is key=value', () => {
    expect(isMachineReason(MACHINE)).toBe(true);
    expect(isMachineReason('  space=a   tab=b  ')).toBe(true);
    expect(isMachineReason('key=')).toBe(true);
  });

  it('is false for prose', () => {
    expect(isMachineReason('tab closed by user')).toBe(false);
    expect(isMachineReason('space=a and then it failed')).toBe(false);
    expect(isMachineReason('')).toBe(false);
    expect(isMachineReason('   ')).toBe(false);
  });
});

describe('describeRun', () => {
  it('uses the summary as the title', () => {
    expect(describeRun(run({ summary: 'Found two failures', state: 'needs_you' }))).toEqual({
      title: 'Found two failures',
      detail: null,
      status: 'needs_you',
      technical: null,
    });
  });

  it('says what the state means when there is no summary', () => {
    const want = {
      needs_you: 'Needed you',
      nothing: 'Nothing to report',
      snoozed: 'Snoozed',
      no_report: 'Ended without reporting',
      skipped: 'Skipped',
      degraded: "Couldn't open a tab",
      failed: 'Failed',
      running: 'Running',
    } as const;
    for (const [state, title] of Object.entries(want)) {
      expect(describeRun(run({ state: state as Run['state'] })).title).toBe(title);
    }
  });

  it('shows a prose reason as the detail', () => {
    const d = describeRun(run({ state: 'degraded', reason: 'Herdr is not running' }));
    expect(d).toEqual({
      title: "Couldn't open a tab",
      detail: 'Herdr is not running',
      status: 'degraded',
      technical: null,
    });
  });

  it('describes a legacy run as an imported tab and withholds its machine reason', () => {
    expect(describeRun(run({ legacy: true, state: 'needs_you', reason: MACHINE }))).toEqual({
      title: 'Opened a tab',
      status: 'imported',
      detail: null,
      technical: MACHINE,
    });
  });

  it('withholds a machine reason from the detail of any run', () => {
    const d = describeRun(run({ state: 'needs_you', reason: MACHINE }));
    expect(d.detail).toBeNull();
    expect(d.technical).toBe(MACHINE);
    expect(d.status).toBe('needs_you');
  });
});
