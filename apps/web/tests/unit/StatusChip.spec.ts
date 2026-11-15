import type { RunState } from '@cronbot/protocol';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import StatusChip from '../../src/components/ui/StatusChip.vue';
import StatusDot from '../../src/components/ui/StatusDot.vue';
import TimeCell from '../../src/components/ui/TimeCell.vue';
import { STATUS } from '../../src/outcomes';

describe('StatusChip', () => {
  it('shows the status word with its colour token', () => {
    for (const [state, look] of Object.entries(STATUS)) {
      if (state === 'imported') continue;
      const w = mount(StatusChip, { props: { state: state as RunState } });
      expect(w.text()).toBe(look.label);
      expect(w.classes()).toEqual(expect.arrayContaining(['status-chip', `status-${look.token}`]));
    }
  });

  it('shows a legacy run as imported, never in the attention colour', () => {
    const w = mount(StatusChip, { props: { state: 'needs_you', legacy: true } });
    expect(w.text()).toBe('imported');
    expect(w.classes()).toContain('status-neutral');
  });

  it('renders nothing without a run', () => {
    expect(mount(StatusChip, { props: { state: null } }).html()).not.toContain('status-chip');
  });
});

describe('StatusDot', () => {
  it('names its status for screen readers and on hover', () => {
    const w = mount(StatusDot, { props: { state: 'failed' } });
    expect(w.attributes('aria-label')).toBe('failed');
    expect(w.attributes('title')).toBe('failed');
    expect(w.classes()).toContain('status-danger');
  });

  it('is imported for a legacy run, and absent without a run', () => {
    expect(
      mount(StatusDot, { props: { state: 'nothing', legacy: true } }).attributes('aria-label'),
    ).toBe('imported');
    expect(mount(StatusDot, { props: { state: null } }).html()).not.toContain('status-dot');
  });
});

describe('TimeCell', () => {
  // Local wall-clock instants, so the day logic holds in any zone the tests run in.
  const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).toISOString();

  it('shows only the time on the same day', () => {
    const w = mount(TimeCell, { props: { at: at(15, 19, 30), now: at(15, 9) } });
    expect(w.text()).toBe('7:30pm');
  });

  it('showDay overrides the comparison either way', () => {
    // A list whose heading names the day: never under the time.
    const hidden = mount(TimeCell, { props: { at: at(16, 9), now: at(15, 9), showDay: false } });
    expect(hidden.text()).toBe('9:00am');
    // A list of mixed days: always.
    const shown = mount(TimeCell, { props: { at: at(15, 19), now: at(15, 9), showDay: true } });
    expect(shown.find('.cb-caption').text()).toBe('Sun Nov 15');
  });

  it('adds the day under the time on another day', () => {
    const w = mount(TimeCell, { props: { at: at(16, 9), now: at(15, 23, 59) } });
    expect(w.find('.cb-time').text()).toBe('9:00am');
    expect(w.find('.cb-caption').text()).toBe('Mon Nov 16');
  });
});
