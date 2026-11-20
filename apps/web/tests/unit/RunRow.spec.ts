import type { Run, RunResponse } from '@cronbot/protocol';
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { Quasar } from 'quasar';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getRunDetail: vi.fn() }));
vi.mock('../../src/api', () => ({ api }));

import RunRow from '../../src/components/ui/RunRow.vue';

const run = (over: Partial<Run> = {}): Run => ({
  id: 'r1',
  job_id: 'j1',
  agent: 'claude',
  occurrence: '2026-11-15T09:00',
  started_at: '2026-11-15T14:00:00.000Z',
  ended_at: '2026-11-15T14:05:00.000Z',
  state: 'needs_you',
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

const detailOf = (r: Run, resume: string | null = null): RunResponse =>
  ({ run: r, resume_command: resume }) as RunResponse;

function mountRow(props: Record<string, unknown>) {
  return mount(RunRow, {
    props: props as never,
    global: { plugins: [Quasar], stubs: { RouterLink: RouterLinkStub } },
    attachTo: document.body,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  setActivePinia(createPinia());
  document.body.innerHTML = '';
});

describe('RunRow', () => {
  it('describes a legacy run in words and keeps its machine reason out of the row', async () => {
    const legacy = run({
      legacy: true,
      reason: 'space=a tab=b terminal=c',
      terminal: 't-9',
      session_id: 's-7',
    });
    api.getRunDetail.mockResolvedValue(detailOf(legacy));
    const w = mountRow({ run: legacy });

    expect(w.attributes('data-run')).toBe('r1');
    expect(w.text()).toContain('Opened a tab');
    expect(w.find('.status-chip').text()).toBe('imported');
    expect(w.find('.status-chip').classes()).toContain('status-neutral');
    expect(w.text()).not.toContain('space=a');

    await w.trigger('click');
    await flushPromises();
    expect(api.getRunDetail).toHaveBeenCalledWith('r1');
    const technical = w.find('details');
    expect(technical.exists()).toBe(true);
    expect(technical.find('summary').text()).toBe('Technical details');
    expect(technical.text()).toContain('space=a tab=b terminal=c');
    expect(technical.text()).toContain('t-9');
    expect(technical.text()).toContain('s-7');
    // Only inside the disclosure.
    const outside = w.text().replace(technical.text(), '');
    expect(outside).not.toContain('space=a');
  });

  it('shows the summary, a prose reason and the resume command once expanded', async () => {
    const r = run({ state: 'degraded', reason: 'Herdr is not running', summary: 'Tried twice' });
    api.getRunDetail.mockResolvedValue(detailOf(r, 'claude --resume s-1'));
    const w = mountRow({ run: r });
    expect(w.text()).toContain('Tried twice');
    expect(w.text()).toContain('Herdr is not running');
    expect(w.find('.status-chip').text()).toBe('degraded');

    await w.trigger('click');
    await flushPromises();
    const dl = w.find('dl');
    expect(dl.text()).toContain('Reason');
    expect(dl.text()).toContain('Summary');
    expect(dl.text()).toContain('Started');
    expect(dl.text()).toContain('Ended');
    expect(dl.text()).toContain('claude --resume s-1');
    expect(w.find('[aria-label="Copy resume command"]').exists()).toBe(true);
    expect(w.find('details').exists()).toBe(false);

    // Collapses again, and a second open reuses the detail.
    await w.trigger('click');
    expect(w.find('dl').exists()).toBe(false);
    await w.trigger('click');
    await flushPromises();
    expect(api.getRunDetail).toHaveBeenCalledTimes(1);
  });

  it('puts the job label above the title as a link that does not expand the row', async () => {
    const to = { name: 'activity-job', params: { id: 'j1' } };
    const w = mountRow({ run: run({ summary: 'All good' }), jobLabel: 'deploy check', jobTo: to });
    const link = w.findComponent(RouterLinkStub);
    expect(link.exists()).toBe(true);
    expect(link.props('to')).toEqual(to);
    expect(link.text()).toBe('deploy check');

    await link.trigger('click');
    await flushPromises();
    expect(api.getRunDetail).not.toHaveBeenCalled();
  });

  it('has no job line without a label', () => {
    const w = mountRow({ run: run() });
    expect(w.findComponent(RouterLinkStub).exists()).toBe(false);
  });

  it('shows a Conversation link to run-conversation when conversation_available, none otherwise', async () => {
    const r = run();
    api.getRunDetail.mockResolvedValue({
      ...detailOf(r, 'claude --resume s-1'),
      conversation_available: true,
    });
    const w = mountRow({ run: r });
    await w.trigger('click');
    await flushPromises();
    const link = w.findAllComponents(RouterLinkStub).find((l) => l.text() === 'Conversation');
    expect(link?.props('to')).toEqual({ name: 'run-conversation', params: { id: 'r1' } });

    const w2 = mountRow({ run: run({ id: 'r2' }) });
    api.getRunDetail.mockResolvedValue(detailOf(run({ id: 'r2' })));
    await w2.trigger('click');
    await flushPromises();
    expect(w2.findAllComponents(RouterLinkStub).some((l) => l.text() === 'Conversation')).toBe(
      false,
    );
  });
});
