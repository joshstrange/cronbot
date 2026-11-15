import type { RunState } from '@cronbot/protocol';
import { mount } from '@vue/test-utils';
import { Quasar } from 'quasar';
import { describe, expect, it } from 'vitest';
import OutcomeChip from '../../src/components/OutcomeChip.vue';

const chip = (state: RunState | null) =>
  mount(OutcomeChip, { props: { state }, global: { plugins: [Quasar] } });

// OutcomeChip is a wrapper around StatusChip until every page uses StatusChip directly.
describe('OutcomeChip', () => {
  it('labels and colours each outcome', () => {
    const want: Record<RunState, [string, string]> = {
      nothing: ['quiet', 'quiet'],
      needs_you: ['needed you', 'attention'],
      snoozed: ['snoozed', 'neutral'],
      no_report: ['no report', 'danger'],
      degraded: ['degraded', 'danger'],
      failed: ['failed', 'danger'],
      skipped: ['skipped', 'neutral'],
      running: ['running', 'accent'],
    };
    for (const [state, [label, token]] of Object.entries(want)) {
      const w = chip(state as RunState);
      expect(w.text()).toBe(label);
      expect(w.find('.status-chip').classes()).toContain(`status-${token}`);
    }
  });

  it('renders nothing without a run', () => {
    expect(chip(null).find('.status-chip').exists()).toBe(false);
  });
});
