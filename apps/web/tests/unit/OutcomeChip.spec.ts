import type { RunState } from '@cronbot/protocol';
import { mount } from '@vue/test-utils';
import { Quasar } from 'quasar';
import { describe, expect, it } from 'vitest';
import OutcomeChip from '../../src/components/OutcomeChip.vue';

const chip = (state: RunState | null) =>
  mount(OutcomeChip, { props: { state }, global: { plugins: [Quasar] } });

describe('OutcomeChip', () => {
  it('labels and colours each outcome', () => {
    const want: Record<RunState, [string, string]> = {
      nothing: ['quiet', 'green'],
      needs_you: ['needed you', 'orange'],
      snoozed: ['snoozed', 'grey'],
      no_report: ['no report', 'red'],
      degraded: ['degraded', 'red'],
      failed: ['failed', 'red'],
      skipped: ['skipped', 'grey'],
      running: ['running', 'blue'],
    };
    for (const [state, [label, colour]] of Object.entries(want)) {
      const w = chip(state as RunState);
      expect(w.text()).toBe(label);
      expect(w.find('.q-chip').classes()).toContain(`bg-${colour}`);
    }
  });

  it('renders nothing without a run', () => {
    expect(chip(null).find('.q-chip').exists()).toBe(false);
  });
});
