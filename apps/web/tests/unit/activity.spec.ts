import type { Job, Run } from '@cronbot/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { Notify, Quasar } from 'quasar';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { markRaw } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import routes from '../../src/router/routes';

const runsPage = vi.fn();
const dismissRun = vi.fn();
const listJobs = vi.fn();
vi.mock('../../src/api', () => ({
  api: {
    runsPage: (q: unknown) => runsPage(q),
    dismissRun: (id: string) => dismissRun(id),
    listJobs: (q: unknown) => listJobs(q),
  },
}));

import ActivityPage from '../../src/pages/ActivityPage.vue';

const run = (id: string, over: Partial<Run> = {}): Run => ({
  id,
  job_id: 'j1',
  agent: 'claude',
  occurrence: '2026-11-15T09:00',
  started_at: '2026-11-15T14:00:00.000Z',
  ended_at: null,
  state: 'needs_you',
  promoted_at: '2026-11-15T14:00:00.000Z',
  reason: `reason ${id}`,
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
  waiting: true,
  ...over,
});

async function mountPage() {
  const router = createRouter({ history: createMemoryHistory(), routes });
  const pinia = createPinia();
  pinia.use(() => ({ router: markRaw(router) }));
  setActivePinia(pinia);
  await router.push('/activity');
  const w = mount(ActivityPage, {
    global: { plugins: [[Quasar, { plugins: { Notify } }], pinia, router], stubs: { QPage: { template: '<div><slot /></div>' } } },
  });
  await flushPromises();
  return w;
}

let waitingRuns: Run[];
let feedPages: Record<string, { runs: Run[]; next_before: string | null }>;

beforeEach(() => {
  vi.clearAllMocks();
  waitingRuns = [run('w1'), run('w2')];
  feedPages = {
    first: { runs: [run('f1', { waiting: false, state: 'nothing' })], next_before: 'cur1' },
    cur1: { runs: [run('f2', { waiting: false, state: 'failed' })], next_before: null },
  };
  runsPage.mockImplementation(async (q: { waiting?: boolean; before?: string }) => {
    if (q.waiting) return { runs: waitingRuns, next_before: null };
    return feedPages[q.before ?? 'first'];
  });
  dismissRun.mockImplementation(async (id: string) => {
    waitingRuns = waitingRuns.filter((r) => r.id !== id);
    return run(id);
  });
  listJobs.mockResolvedValue({
    jobs: [{ id: 'j1', label: 'Water plants' } as Job],
    now: '2026-11-15T15:00:00.000Z',
    warnings: [],
  });
});

describe('Activity', () => {
  it('waiting runs are pinned with Dismiss', async () => {
    const w = await mountPage();
    expect(runsPage).toHaveBeenCalledWith({ waiting: true });
    const rows = w.findAll('[data-test="waiting-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.text()).toContain('Water plants');
    expect(rows[0]?.text()).toContain('reason w1');
    expect(rows[0]?.find('[data-test="dismiss"]').text()).toBe('Dismiss');
    // Pinned: Waiting on you comes before the feed.
    const text = w.text();
    expect(text.indexOf('Waiting on you')).toBeLessThan(text.indexOf('Feed'));
  });

  it('Dismiss removes the run at once and calls dismissRun', async () => {
    let finish: () => void = () => undefined;
    dismissRun.mockImplementation(
      (id: string) =>
        new Promise<Run>((resolve) => {
          finish = () => {
            waitingRuns = waitingRuns.filter((r) => r.id !== id);
            resolve(run(id));
          };
        }),
    );
    const w = await mountPage();
    await w.findAll('[data-test="dismiss"]')[0]?.trigger('click');
    await flushPromises();
    // The request is still pending, yet the row is gone.
    expect(dismissRun).toHaveBeenCalledWith('w1');
    expect(w.findAll('[data-test="waiting-row"]')).toHaveLength(1);
    expect(w.text()).not.toContain('reason w1');
    finish();
    await flushPromises();
    expect(w.findAll('[data-test="waiting-row"]')).toHaveLength(1);
  });

  it('the feed pages with next_before', async () => {
    const w = await mountPage();
    expect(runsPage).toHaveBeenCalledWith({ limit: 50 });
    expect(w.findAll('[data-test="feed-row"]')).toHaveLength(1);
    await w.find('[data-test="load-more"]').trigger('click');
    await flushPromises();
    expect(runsPage).toHaveBeenCalledWith({ before: 'cur1', limit: 50 });
    expect(w.findAll('[data-test="feed-row"]')).toHaveLength(2);
    expect(w.find('[data-test="load-more"]').exists()).toBe(false);
  });

  it('a poll keeps the older pages loaded by Load more', async () => {
    const w = await mountPage();
    await w.find('[data-test="load-more"]').trigger('click');
    await flushPromises();
    expect(w.findAll('[data-test="feed-row"]')).toHaveLength(2);
    const { useActivityStore } = await import('../../src/stores/activity');
    const store = useActivityStore();
    await store.load();
    expect(store.feed.map((r) => r.id)).toEqual(['f1', 'f2']);
    expect(store.nextBefore).toBeNull();
    w.unmount();
  });

  it('filtering by state sends state', async () => {
    const w = await mountPage();
    const { useActivityStore } = await import('../../src/stores/activity');
    const store = useActivityStore();
    runsPage.mockClear();
    store.states = ['failed', 'no_report'];
    await store.loadFeed(store.filterQuery());
    expect(runsPage).toHaveBeenCalledWith({ state: 'failed,no_report', limit: 50 });
    w.unmount();
  });

  it('the empty waiting list says Nothing is waiting on you', async () => {
    waitingRuns = [];
    const w = await mountPage();
    expect(w.text()).toContain('Nothing is waiting on you.');
    expect(w.find('[data-test="waiting-row"]').exists()).toBe(false);
  });
});
