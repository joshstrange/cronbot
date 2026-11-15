import { mount } from '@vue/test-utils';
import { Quasar } from 'quasar';
import { describe, expect, it } from 'vitest';
import ErrorBanner from '../../src/components/ui/ErrorBanner.vue';
import SegmentedControl from '../../src/components/ui/SegmentedControl.vue';
import { useConfirm } from '../../src/composables/useConfirm';
import { checkTitle } from '../../src/doctor';

describe('ErrorBanner', () => {
  const banner = (detail?: string) =>
    mount(ErrorBanner, {
      props: { message: "Couldn't load your jobs.", detail },
      global: { plugins: [Quasar] },
    });

  it('says what failed and why, as an alert in the danger tint', () => {
    const w = banner('daemon unreachable');
    expect(w.attributes('role')).toBe('alert');
    expect(w.classes()).toContain('status-danger');
    expect(w.find('strong').text()).toBe("Couldn't load your jobs.");
    expect(w.text()).toContain('daemon unreachable');
  });

  it('has a 44 px Retry that asks the page to load again', async () => {
    const w = banner();
    const retry = w.find('[data-test="retry"]');
    expect(retry.text()).toBe('Retry');
    expect(retry.classes()).toContain('cb-btn');
    await retry.trigger('click');
    expect(w.emitted('retry')).toHaveLength(1);
  });
});

describe('SegmentedControl', () => {
  const options = [
    { label: 'Month', value: 'month' },
    { label: 'Agenda', value: 'agenda' },
  ] as const;

  it('marks the chosen option and emits a new choice', async () => {
    const w = mount(SegmentedControl, {
      props: { modelValue: 'month', options, label: 'View' },
    });
    expect(w.attributes('role')).toBe('group');
    expect(w.attributes('aria-label')).toBe('View');
    const [month, agenda] = w.findAll('button');
    expect(month!.attributes('aria-pressed')).toBe('true');
    expect(agenda!.attributes('aria-pressed')).toBe('false');
    await agenda!.trigger('click');
    expect(w.emitted('update:modelValue')).toEqual([['agenda']]);
  });

  it('can fill its row', () => {
    const w = mount(SegmentedControl, {
      props: { modelValue: false, options: [{ label: 'Once', value: false }], label: 'Repeat' },
    });
    expect(w.classes()).not.toContain('segmented--spread');
    const spread = mount(SegmentedControl, {
      props: {
        modelValue: false,
        options: [{ label: 'Once', value: false }],
        label: 'Repeat',
        spread: true,
      },
    });
    expect(spread.classes()).toContain('segmented--spread');
  });
});

describe('useConfirm', () => {
  it('resolves with the answer, once', async () => {
    const { state, confirm, answer } = useConfirm();
    const yes = confirm({ title: 'Revoke?', message: 'Signed out.', ok: 'Revoke', danger: true });
    expect(state).toMatchObject({ open: true, ok: 'Revoke', danger: true });
    answer(true);
    // Closing the dialog afterwards (its hide event) changes nothing.
    answer(false);
    await expect(yes).resolves.toBe(true);
    expect(state.open).toBe(false);

    const no = confirm({ title: 'Mark done?', message: 'It stops.', ok: 'Mark done' });
    expect(state.danger).toBe(false);
    answer(false);
    await expect(no).resolves.toBe(false);
  });
});

describe('checkTitle', () => {
  it('names the known doctor checks in sentence case words', () => {
    expect(checkTitle('database')).toBe('Database');
    expect(checkTitle('database integrity')).toBe('Database');
    expect(checkTitle('jobs')).toBe('Jobs');
    expect(checkTitle('timezones')).toBe('Time zones');
    expect(checkTitle('claude trusted cwds')).toBe('Claude trusted folders');
    expect(checkTitle('codex trusted cwds')).toBe('Codex trusted folders');
    expect(checkTitle('stuck runs')).toBe('Stuck runs');
    expect(checkTitle('services installed')).toBe('Services installed');
    expect(checkTitle('daemon loaded')).toBe('Daemon loaded');
  });

  it('capitalises the first letter of an unknown check', () => {
    expect(checkTitle('daemon heartbeat')).toBe('Daemon heartbeat');
    expect(checkTitle('herdr')).toBe('Herdr');
  });
});
