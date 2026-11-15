import type { Job, Run } from '@cronbot/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { Notify, Quasar } from 'quasar';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { markRaw } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import routes from '../../src/router/routes';
import { describeRun } from '../../src/runs';
import { useSessionStore } from '../../src/stores/session';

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

/** Every error the page sent to the session store: a toast, unless it is a 401. */
let handled: MockInstance | undefined;

async function mountPage() {
  const router = createRouter({ history: createMemoryHistory(), routes });
  const pinia = createPinia();
  pinia.use(() => ({ router: markRaw(router) }));
  setActivePinia(pinia);
  // Watch the session store's error handler from the moment the store exists.
  handled = undefined;
  pinia.use(({ store }) => {
    if (store.$id === 'session') handled = vi.spyOn(store, 'handleError' as never);
  });
  await router.push('/activity');
  const w = mount(ActivityPage, {
    global: {
      plugins: [[Quasar, { plugins: { Notify } }], pinia, router],
      stubs: { QPage: { template: '<div><slot /></div>' } },
    },
  });
  await flushPromises();
  return w;
}

let waitingRuns: Run[];
/** The feed, newest first, as the server holds it. */
let feedAll: Run[];
/** The most runs the fake server returns in one page, whatever `limit` asks. */
let pageCap: number;

beforeEach(() => {
  vi.clearAllMocks();
  waitingRuns = [run('w1'), run('w2')];
  feedAll = [
    run('f1', { waiting: false, state: 'nothing' }),
    run('f2', { waiting: false, state: 'failed' }),
  ];
  pageCap = 1;
  // A cursor is `cur<N>`: N runs are already behind it.
  runsPage.mockImplementation(
    async (q: { waiting?: boolean; state?: string; before?: string; limit?: number }) => {
      if (q.waiting) return { runs: waitingRuns, next_before: null };
      const offset = q.before ? Number(q.before.slice(3)) : 0;
      const matching = q.state
        ? feedAll.filter((r) => q.state?.split(',').includes(r.state))
        : feedAll;
      const take = Math.min(q.limit ?? pageCap, pageCap);
      const runs = matching.slice(offset, offset + take);
      return {
        runs,
        next_before: offset + take < matching.length ? `cur${offset + take}` : null,
      };
    },
  );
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
    expect(rows[0]?.text()).toContain(describeRun(waitingRuns[0] as Run).title);
    // The job label is plain text in the text colour, not a link.
    const label = rows[0]?.find('[data-test="waiting-job"]');
    expect(label?.text()).toBe('Water plants');
    expect(label?.element.tagName).not.toBe('A');
    expect(rows[0]?.find('a').exists()).toBe(false);
    expect(rows[0]?.find('[data-test="dismiss"]').text()).toBe('Dismiss');
    // Pinned: Waiting on you comes before the feed.
    const text = w.text();
    expect(text.indexOf('Waiting on you')).toBeLessThan(text.indexOf('History'));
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

  it('poll after load more keeps every loaded run once, newest first', async () => {
    feedAll = Array.from({ length: 5 }, (_, i) =>
      run(`f${i + 1}`, { waiting: false, state: 'nothing' }),
    );
    pageCap = 2;
    const w = await mountPage();
    await w.find('[data-test="load-more"]').trigger('click');
    await flushPromises();
    const { useActivityStore } = await import('../../src/stores/activity');
    const store = useActivityStore();
    expect(store.feed.map((r) => r.id)).toEqual(['f1', 'f2', 'f3', 'f4']);
    // A new run arrives, then a poll: no gap, no duplicate, no stale tail.
    feedAll = [run('f0', { waiting: false, state: 'nothing' }), ...feedAll];
    pageCap = 50;
    await store.load();
    expect(store.feed.map((r) => r.id)).toEqual(['f0', 'f1', 'f2', 'f3', 'f4', 'f5']);
    expect(store.nextBefore).toBeNull();
    w.unmount();
  });

  it('a poll refetches everything loaded so far as one page', async () => {
    const w = await mountPage();
    const { useActivityStore } = await import('../../src/stores/activity');
    const store = useActivityStore();
    store.feed = Array.from({ length: 120 }, (_, i) => run(`x${i}`, { waiting: false }));
    runsPage.mockClear();
    await store.loadFeed(store.filterQuery());
    expect(runsPage).toHaveBeenCalledWith({ limit: 120 });
    store.feed = Array.from({ length: 500 }, (_, i) => run(`y${i}`, { waiting: false }));
    runsPage.mockClear();
    await store.loadFeed(store.filterQuery());
    expect(runsPage).toHaveBeenCalledWith({ limit: 200 });
    w.unmount();
  });

  it('load more waits for a poll in flight', async () => {
    const w = await mountPage();
    const { useActivityStore } = await import('../../src/stores/activity');
    const store = useActivityStore();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const inner = runsPage.getMockImplementation()!;
    runsPage.mockImplementationOnce(async (q: never) => {
      await gate;
      return inner(q);
    });
    const poll = store.loadFeed(store.filterQuery());
    const more = store.loadMore();
    await flushPromises();
    // Only the poll's request has gone out so far: no older page is asked for yet.
    expect(runsPage.mock.calls.some(([q]) => (q as { before?: string }).before)).toBe(false);
    release();
    await Promise.all([poll, more]);
    expect(store.feed.map((r) => r.id)).toEqual(['f1', 'f2']);
    w.unmount();
  });

  it('running ignores the outcome filter', async () => {
    feedAll = [
      run('f1', { waiting: false, state: 'failed' }),
      run('r1', { waiting: false, state: 'running' }),
    ];
    const w = await mountPage();
    const { useActivityStore } = await import('../../src/stores/activity');
    const store = useActivityStore();
    store.states = ['failed'];
    await store.load();
    expect(runsPage).toHaveBeenCalledWith({ state: 'running' });
    expect(store.running.map((r) => r.id)).toEqual(['r1']);
    expect(store.feed.map((r) => r.id)).toEqual(['f1']);
    w.unmount();
  });

  it('a failed dismiss restores only that run', async () => {
    const w = await mountPage();
    const { useActivityStore } = await import('../../src/stores/activity');
    const store = useActivityStore();
    dismissRun.mockRejectedValueOnce(new Error('nope'));
    const failing = store.dismiss('w1').catch(() => undefined);
    // Meanwhile another run is dismissed for good.
    await store.dismiss('w2');
    await failing;
    expect(store.waiting.map((r) => r.id)).toEqual(['w1']);
    w.unmount();
  });

  it('a poll that was in flight cannot bring a dismissed run back', async () => {
    const w = await mountPage();
    const { useActivityStore } = await import('../../src/stores/activity');
    const store = useActivityStore();
    let answer: (r: unknown) => void = () => undefined;
    runsPage.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const poll = store.loadWaiting();
    await store.dismiss('w1');
    answer({ runs: [run('w1'), run('w2')], next_before: null });
    await poll;
    expect(store.waiting.map((r) => r.id)).toEqual(['w2']);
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

  it('a failed load shows a banner with Retry, no toast, and never says nothing is waiting', async () => {
    listJobs.mockRejectedValue(new Error('daemon unreachable'));
    const w = await mountPage();
    const banner = w.find('[data-test="load-error"]');
    expect(banner.exists()).toBe(true);
    expect(banner.attributes('role')).toBe('alert');
    expect(banner.text()).toContain("Couldn't load activity.");
    expect(banner.text()).toContain('daemon unreachable');
    // A failed load cannot say the lists are empty.
    expect(w.text()).not.toContain('Nothing is waiting on you.');
    expect(w.text()).not.toContain('No runs.');
    expect(w.find('[aria-label="Loading"]').exists()).toBe(false);
    // No toast: the banner is the one message.
    expect(handled?.mock.calls ?? []).toEqual([]);

    waitingRuns = [];
    feedAll = [];
    listJobs.mockResolvedValue({ jobs: [], now: '2026-11-15T15:00:00.000Z', warnings: [] });
    await banner.find('[data-test="retry"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-test="load-error"]').exists()).toBe(false);
    expect(w.text()).toContain('Nothing is waiting on you.');
    expect(w.text()).toContain('No runs.');
    w.unmount();
  });

  it('a 401 still goes to sign-in rather than the banner', async () => {
    const { ApiError } = await import('@cronbot/client');
    listJobs.mockRejectedValue(new ApiError(401, 'unauthorized', 'signed out'));
    const w = await mountPage();
    expect(handled?.mock.calls).toHaveLength(1);
    expect(useSessionStore().signedOut).toBe(true);
    expect(w.find('[data-test="load-error"]').exists()).toBe(false);
    w.unmount();
  });

  it('the outcome chips sit in one scrolling row; Load more and the job select are 44 px', async () => {
    const w = await mountPage();
    const row = w.find('[data-test="state-filter"]');
    expect(row.classes()).toContain('cb-chip-scroller');
    const chips = row.findAll('button');
    expect(chips).toHaveLength(8);
    for (const c of chips) expect(c.classes()).toContain('cb-toggle-chip');
    expect(w.find('[data-test="load-more"]').classes()).toContain('cb-btn');
    expect(w.find('.activity__job-filter').classes()).toContain('cb-field-44');
    w.unmount();
  });

  it('the outcome filter is a set of toggle chips that reload the feed', async () => {
    const w = await mountPage();
    runsPage.mockClear();
    const chip = w.find('[data-test="state-filter"] [data-state="needs_you"]');
    expect(chip.attributes('aria-pressed')).toBe('false');
    await chip.trigger('click');
    await flushPromises();
    expect(runsPage).toHaveBeenCalledWith({ state: 'needs_you', limit: 50 });
    expect(chip.attributes('aria-pressed')).toBe('true');
    runsPage.mockClear();
    await chip.trigger('click');
    await flushPromises();
    expect(runsPage).toHaveBeenCalledWith({ limit: 50 });
    w.unmount();
  });

  it('feed rows are RunRows with a job label linking to activity-job', async () => {
    const w = await mountPage();
    const row = w.find('[data-test="feed-row"]');
    expect(row.classes()).toContain('run-row');
    const link = row.find('a.run-row__job');
    expect(link.text()).toBe('Water plants');
    expect(link.attributes('href')).toBe('/activity/jobs/j1');
    w.unmount();
  });

  it('shows no raw key=value reason outside technical details', async () => {
    waitingRuns = [run('w1', { reason: 'space=sp4 tab=tb8 terminal=t12h' })];
    feedAll = [
      run('f1', { waiting: false, state: 'degraded', reason: 'space=sp4 tab=tb8 terminal=t12h' }),
    ];
    const w = await mountPage();
    const outside = w.html().replace(/<details[\s\S]*?<\/details>/g, '');
    expect(outside).not.toContain('space=');
    w.unmount();
  });
});
