import type { Job, Run } from '@cronbot/protocol';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { Notify, Quasar, Screen } from 'quasar';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { markRaw } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import App from '../../src/App.vue';
import routes from '../../src/router/routes';
import { useJobsStore } from '../../src/stores/jobs';

const api = vi.hoisted(() => ({
  listJobs: vi.fn(),
  runsPage: vi.fn(),
  options: vi.fn(),
  doctor: vi.fn(),
  getJob: vi.fn(),
  jobRunsSummary: vi.fn(),
}));
vi.mock('../../src/api', () => ({ api }));

/** Sun Nov 15 2026, 10:00 in the browser's zone. */
const NOW = new Date(2026, 10, 15, 10, 0).toISOString();
/** An instant `days` browser-local days after NOW's day, at `hour`. */
const at = (days: number, hour = 12) => new Date(2026, 10, 15 + days, hour, 0).toISOString();

function job(id: string, over: Partial<Job> = {}, next: string | null = at(0)): Job {
  return {
    id,
    text: `check ${id}`,
    context: null,
    label: `label ${id}`,
    due: '2026-11-15T12:00:00',
    tz: 'UTC',
    every: null,
    until: null,
    cwd: '/tmp/x',
    workspace: 'Cronbot',
    status: 'pending',
    origin: { tool: 'web' },
    created_at: '2026-11-01T00:00:00.000Z',
    claim: null,
    deferrals: 0,
    agent: null,
    permission_mode: null,
    retry_due: null,
    deleted_at: null,
    derived: {
      ...(next ? { next_fire_instant: next, next_fire_epoch_ms: Date.parse(next) } : {}),
      cwd_exists: true,
      cwd_trusted: true,
    },
    ...over,
  };
}

function run(id: string, jobId: string, state: Run['state']): Run {
  return {
    id,
    job_id: jobId,
    agent: 'claude',
    occurrence: '2026-11-14T09:00:00',
    started_at: '2026-11-14T09:00:00.000Z',
    ended_at: '2026-11-14T09:05:00.000Z',
    state,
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
  };
}

const ids = (jobs: Job[]) => jobs.map((j) => j.id);

describe('jobs store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('jobs group into Today, Tomorrow, This week and Later from next_fire_instant', () => {
    const store = useJobsStore();
    store.jobs = [
      job('later', {}, at(7, 8)),
      job('week6', {}, at(6, 23)),
      job('tomorrow', {}, at(1, 0)),
      job('today', {}, at(0, 23)),
      job('overdue', {}, at(-2)),
      job('week2', {}, at(2, 9)),
    ];
    const g = store.groups(NOW);
    expect(ids(g.Today)).toEqual(['overdue', 'today']);
    expect(ids(g.Tomorrow)).toEqual(['tomorrow']);
    expect(ids(g['This week'])).toEqual(['week2', 'week6']);
    expect(ids(g.Later)).toEqual(['later']);
    expect(g['Not scheduled']).toEqual([]);
  });

  it('done and awaiting_approval go to Not scheduled', () => {
    const store = useJobsStore();
    store.jobs = [
      job('a', { status: 'done' }),
      job('b', { status: 'awaiting_approval' }),
      job('c', { status: 'failed' }),
      job('d'),
    ];
    const g = store.groups(NOW);
    expect(ids(g['Not scheduled'])).toEqual(['a', 'b', 'c']);
    expect(ids(g.Today)).toEqual(['d']);
  });

  it('load keeps the newest run per job as its last outcome', async () => {
    api.listJobs.mockResolvedValue({ jobs: [job('a'), job('b')], now: NOW, warnings: [] });
    api.runsPage.mockResolvedValue({
      runs: [run('r3', 'a', 'needs_you'), run('r2', 'b', 'nothing'), run('r1', 'a', 'nothing')],
      next_before: null,
    });
    const store = useJobsStore();
    await store.load();
    expect(api.listJobs).toHaveBeenCalledWith({ all: true });
    expect(api.runsPage).toHaveBeenCalledWith({ limit: 200 });
    expect(store.lastOutcome).toEqual({ a: 'needs_you', b: 'nothing' });
    expect(store.byId('b')?.label).toBe('label b');
  });

  it('load records whether each job’s newest run was imported', async () => {
    api.listJobs.mockResolvedValue({ jobs: [job('a'), job('b')], now: NOW, warnings: [] });
    api.runsPage.mockResolvedValue({
      runs: [
        { ...run('r3', 'a', 'needs_you'), legacy: true },
        run('r2', 'b', 'nothing'),
        // An older run of a: it must not change a's newest.
        run('r1', 'a', 'nothing'),
      ],
      next_before: null,
    });
    const store = useJobsStore();
    await store.load();
    expect(store.lastOutcome).toEqual({ a: 'needs_you', b: 'nothing' });
    expect(store.lastLegacy).toEqual({ a: true, b: false });
  });
});

describe('Upcoming page', () => {
  const realWidth = window.innerWidth;

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    api.options.mockResolvedValue({ defaults: { agent: 'claude' } });
    // The shell's daemon check: never answers here.
    api.doctor.mockReturnValue(new Promise(() => undefined));
    // jsdom has no Web Animations; Quasar's transitions settle on a timer.
    Element.prototype.animate = vi.fn(
      () => ({ cancel() {}, reverse() {}, onfinish: null }) as unknown as Animation,
    );
  });

  afterEach(() => {
    delete (Element.prototype as Partial<Element>).animate;
    vi.unstubAllGlobals();
    vi.resetAllMocks();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: realWidth });
    Screen.gt.sm = true;
    Screen.lt.md = false;
    document.body.innerHTML = '';
  });

  /** Jobs for the list, and `waiting` runs for the shell's waiting poll. */
  function serve(jobs: Job[], runs: Run[] = [], waiting: Run[] = []) {
    api.listJobs.mockResolvedValue({ jobs, now: NOW, warnings: [] });
    api.runsPage.mockImplementation((q: { waiting?: boolean }) =>
      Promise.resolve({ runs: q.waiting ? waiting : runs, next_before: null }),
    );
  }

  // Width comes from Quasar's Screen, set explicitly: jsdom's default width is neither.
  async function mountUpcoming(opts: { wide?: boolean; until?: string } = {}) {
    const wide = opts.wide ?? false;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: wide ? 1280 : 390 });
    const router = createRouter({ history: createMemoryHistory(), routes });
    const pinia = createPinia();
    pinia.use(() => ({ router: markRaw(router) }));
    // Watch the session store's error handler from the moment the store exists.
    handled = undefined;
    pinia.use(({ store }) => {
      if (store.$id === 'session') handled = vi.spyOn(store, 'handleError' as never);
    });
    await router.push('/');
    const w = mount(App, {
      global: { plugins: [[Quasar, { plugins: { Notify } }], pinia, router] },
      attachTo: document.body,
    });
    Screen.gt.sm = wide;
    Screen.lt.md = !wide;
    await vi.waitFor(() => expect(w.find(opts.until ?? '[data-group]').exists()).toBe(true));
    await flushPromises();
    return { w, router };
  }

  const row = (w: VueWrapper, id: string) => w.find(`[data-job="${id}"]`);
  /** Every error a page sent to the session store: a toast, unless it is a 401. */
  let handled: MockInstance | undefined;

  it("a pending job with no next run and an error says Can't schedule and why", async () => {
    serve([
      job('bad', { derived: { cwd_exists: true, cwd_trusted: true, error: 'bad zone' } }, null),
    ]);
    const { w } = await mountUpcoming({ until: '[data-job="bad"]' });
    const r = row(w, 'bad');
    expect(r.text()).toContain("Can't schedule");
    expect(r.text()).toContain('bad zone');
    expect(r.text()).not.toContain('Not scheduled');
  });

  it('a repeating job shows its time, the repeat icon and its last outcome', async () => {
    serve(
      [
        job('rep', { every: '1d', agent: 'codex' }, at(0, 19)),
        job('one', { agent: 'claude' }, at(1, 9)),
        job('gone', { status: 'done' }, null),
      ],
      [run('r1', 'rep', 'needs_you')],
    );
    const { w } = await mountUpcoming();

    const today = w.find('[data-group="Today"]');
    expect(today.text()).toContain('Today');
    const rep = row(w, 'rep');
    expect(rep.text()).toContain('label rep');
    expect(rep.text()).toContain('check rep');
    // The time sits in its own column; today's rows show no day.
    expect(rep.find('.time-cell').text()).toBe('7:00pm');
    expect(rep.find('[data-test="repeats"]').exists()).toBe(true);
    // The last outcome is a dot with its word as the accessible label, not a chip.
    expect(rep.find('.status-dot').attributes('aria-label')).toBe('needed you');
    expect(rep.find('.status-chip').exists()).toBe(false);
    expect(rep.text()).toContain('Codex'); // not the default agent, by its display name

    const tomorrow = w.find('[data-group="Tomorrow"]');
    const one = row(w, 'one');
    expect(tomorrow.find('[data-job="one"]').exists()).toBe(true);
    // The Tomorrow heading names the day: the row does not repeat it.
    expect(one.find('.time-cell').text()).toBe('9:00am');
    expect(one.find('[data-test="repeats"]').exists()).toBe(false);
    expect(one.find('.status-dot').exists()).toBe(false); // no run yet
    expect(one.text()).not.toContain('claude'); // the default agent is not shown

    // Not scheduled is collapsed: its rows are not shown until it is opened.
    const notScheduled = w.find('[data-group="Not scheduled"]');
    expect(notScheduled.text()).toContain('Not scheduled (1)');
    expect(row(w, 'gone').isVisible()).toBe(false);
    await notScheduled.find('[data-test="not-scheduled-toggle"]').trigger('click');
    await vi.waitFor(() => expect(row(w, 'gone').isVisible()).toBe(true));
    expect(row(w, 'gone').text()).toContain('label gone');
    expect(row(w, 'gone').text()).toContain('Done');

    // No middle-dot joins anywhere in the list.
    expect(w.find('[data-pane="list"]').text()).not.toContain('·');
    w.unmount();
  });

  it('names the day in the time column only under This week and Later', async () => {
    serve([
      job('today', {}, at(0, 19)),
      job('tomorrow', {}, at(1, 9)),
      job('week', {}, at(3, 8)),
      job('later', {}, at(10, 8)),
    ]);
    const { w } = await mountUpcoming();
    const time = (id: string) => row(w, id).find('.time-cell');
    expect(time('today').text()).toBe('7:00pm');
    expect(time('tomorrow').text()).toBe('9:00am');
    expect(time('week').find('.cb-caption').text()).toBe('Wed Nov 18');
    expect(time('later').find('.cb-caption').text()).toBe('Wed Nov 25');
    w.unmount();
  });

  it('an overdue job under Today still names its day', async () => {
    serve([job('overdue', {}, at(-2, 9))]);
    const { w } = await mountUpcoming();
    expect(row(w, 'overdue').find('.time-cell .cb-caption').text()).toBe('Fri Nov 13');
    w.unmount();
  });

  it('a job whose newest run was imported shows a neutral imported dot, not needs you', async () => {
    serve(
      [job('a'), job('b', {}, at(1))],
      [{ ...run('r1', 'a', 'needs_you'), legacy: true }, run('r2', 'b', 'needs_you')],
    );
    const { w } = await mountUpcoming();
    const dot = row(w, 'a').find('.status-dot');
    expect(dot.attributes('aria-label')).toBe('imported');
    expect(dot.classes()).toContain('status-neutral');
    expect(dot.classes()).not.toContain('status-attention');
    // A run of cronbot's own still reads as itself.
    expect(row(w, 'b').find('.status-dot').attributes('aria-label')).toBe('needed you');
    w.unmount();
  });

  it('a failed load shows one banner with Retry, no toast and no empty list under it', async () => {
    api.listJobs.mockRejectedValue(new Error('daemon unreachable'));
    api.runsPage.mockResolvedValue({ runs: [], next_before: null });
    const { w } = await mountUpcoming({ until: '[data-test="load-error"]' });
    const banner = w.find('[data-test="load-error"]');
    expect(banner.attributes('role')).toBe('alert');
    expect(banner.text()).toContain("Couldn't load your jobs.");
    expect(banner.text()).toContain('daemon unreachable');
    // Neither the skeleton nor "Nothing scheduled yet." sits under the error.
    expect(w.find('[aria-label="Loading jobs"]').exists()).toBe(false);
    expect(w.find('[data-pane="list"]').text()).not.toContain('Nothing scheduled yet.');
    // No toast: the banner is the one message.
    expect(handled?.mock.calls ?? []).toEqual([]);

    serve([job('a')]);
    await banner.find('[data-test="retry"]').trigger('click');
    await vi.waitFor(() => expect(row(w, 'a').exists()).toBe(true));
    await flushPromises();
    expect(w.find('[data-test="load-error"]').exists()).toBe(false);
    w.unmount();
  });

  it('has no floating button; the header’s Add job goes to the new job form', async () => {
    serve([job('a')]);
    const phone = await mountUpcoming();
    expect(phone.w.find('.q-page-sticky').exists()).toBe(false);
    expect(phone.w.find('.q-btn--fab').exists()).toBe(false);
    const add = phone.w.find('.page-header [data-test="add-job"]');
    expect(add.attributes('aria-label')).toBe('Add job');
    expect(add.attributes('href')).toBe('/jobs/new');
    phone.w.unmount();

    const wide = await mountUpcoming({ wide: true });
    const label = wide.w.find('.page-header [data-test="add-job"]');
    expect(label.text()).toContain('Add job');
    expect(label.attributes('href')).toBe('/jobs/new');
    expect(wide.w.find('.q-btn--fab').exists()).toBe(false);
    wide.w.unmount();
  });

  it('the filter narrows the list by label and text as you type', async () => {
    serve([
      job('a', { label: 'Pizza place', text: 'is it open' }),
      job('b', { label: 'louisville', text: 'Best PIZZA this week' }, at(1)),
      job('c', { label: 'deploy', text: 'check the deploy' }, at(2)),
      job('d', { label: 'pizzeria list', status: 'done' }, null),
    ]);
    const { w } = await mountUpcoming();
    expect(w.findAll('[data-job]')).toHaveLength(4);

    await w.find('input[data-test="job-filter"]').setValue('pizza');
    await flushPromises();
    const shown = w.findAll('[data-job]').map((r) => r.attributes('data-job'));
    expect(shown).toEqual(['a', 'b']);
    expect(w.find('[data-group="This week"]').exists()).toBe(false);
    expect(w.find('[data-group="Not scheduled"]').exists()).toBe(false);

    await w.find('input[data-test="job-filter"]').setValue('nothing like it');
    await flushPromises();
    expect(w.findAll('[data-job]')).toHaveLength(0);
    expect(w.find('[data-pane="list"]').text()).toContain('No jobs match');

    await w.find('input[data-test="job-filter"]').setValue('');
    await flushPromises();
    expect(w.findAll('[data-job]')).toHaveLength(4);
    w.unmount();
  });

  it('the Not scheduled toggle is disabled while a filter is active', async () => {
    serve([
      job('a', { label: 'deploy', text: 'check the deploy' }),
      job('d', { label: 'pizza night', status: 'done' }, null),
    ]);
    const { w } = await mountUpcoming();
    const toggle = () => w.find('[data-test="not-scheduled-toggle"]');
    expect(toggle().attributes('aria-disabled')).toBeUndefined();

    await w.find('input[data-test="job-filter"]').setValue('pizza');
    await flushPromises();
    expect(toggle().attributes('aria-disabled')).toBe('true');
    expect(toggle().attributes('disabled')).toBeDefined();
    expect(toggle().attributes('aria-expanded')).toBe('true');
    await toggle().trigger('click');
    expect(toggle().attributes('aria-expanded')).toBe('true');

    await w.find('input[data-test="job-filter"]').setValue('');
    await flushPromises();
    expect(toggle().attributes('aria-disabled')).toBeUndefined();
    expect(toggle().attributes('aria-expanded')).toBe('false');
    await toggle().trigger('click');
    expect(toggle().attributes('aria-expanded')).toBe('true');
    w.unmount();
  });

  it('the Upcoming group header and the agenda day header share one style class', async () => {
    serve([job('a', { label: 'deploy' })]);
    const { w } = await mountUpcoming();
    for (const h of w.findAll('.day-group__header'))
      expect(h.classes()).toContain('cb-group-header');
    expect(w.findAll('.cb-group-header').length).toBeGreaterThan(0);
    w.unmount();
  });

  it('the filter also searches the collapsed Not scheduled group', async () => {
    serve([
      job('a', { label: 'deploy', text: 'check the deploy' }),
      job('d', { label: 'pizza night', status: 'done' }, null),
    ]);
    const { w } = await mountUpcoming();
    // Collapsed with no filter.
    expect(row(w, 'd').isVisible()).toBe(false);

    await w.find('input[data-test="job-filter"]').setValue('pizza');
    await flushPromises();
    // The match shows without opening the group, and "No jobs match" does not.
    await vi.waitFor(() => expect(row(w, 'd').isVisible()).toBe(true));
    expect(w.find('[data-test="not-scheduled-toggle"]').attributes('aria-expanded')).toBe('true');
    expect(w.find('[data-test="no-match"]').exists()).toBe(false);

    // A query with no match anywhere says so.
    await w.find('input[data-test="job-filter"]').setValue('nowhere');
    await flushPromises();
    expect(w.find('[data-test="no-match"]').text()).toContain('No jobs match');

    // Clearing the filter collapses the group again.
    await w.find('input[data-test="job-filter"]').setValue('');
    await flushPromises();
    await vi.waitFor(() => expect(row(w, 'd').isVisible()).toBe(false));
    w.unmount();
  });

  it('a banner counts the runs waiting on you and links to Activity', async () => {
    const waiting = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...run(`w${i}`, 'a', 'needs_you'), waiting: true }));

    serve([job('a')], [], waiting(2));
    const two = await mountUpcoming();
    await vi.waitFor(() =>
      expect(two.w.find('[data-test="waiting-banner"]').text()).toContain(
        '2 runs are waiting on you',
      ),
    );
    expect(two.w.find('[data-test="waiting-banner"]').attributes('href')).toBe('/activity');
    await two.w.find('[data-test="waiting-banner"]').trigger('click');
    await vi.waitFor(() => expect(two.router.currentRoute.value.name).toBe('activity'));
    two.w.unmount();

    serve([job('a')], [], waiting(1));
    const one = await mountUpcoming();
    await vi.waitFor(() =>
      expect(one.w.find('[data-test="waiting-banner"]').text()).toContain(
        '1 run is waiting on you',
      ),
    );
    one.w.unmount();

    serve([job('a')], [], []);
    const none = await mountUpcoming();
    expect(none.w.find('[data-test="waiting-banner"]').exists()).toBe(false);
    none.w.unmount();
  });

  it('on wide screens the open job sits beside the list and its row is selected', async () => {
    serve([job('a'), job('b', {}, at(1))]);
    api.getJob.mockResolvedValue({ job: job('a'), warnings: [] });
    api.jobRunsSummary.mockResolvedValue({ counts: {}, last: [] });
    const { w, router } = await mountUpcoming({ wide: true });
    await router.push('/jobs/a');
    await flushPromises();
    expect(w.find('[data-pane="list"]').isVisible()).toBe(true);
    expect(w.find('[data-pane="detail"]').text()).toContain('label a');
    expect(row(w, 'a').classes()).toContain('is-active');
    expect(row(w, 'b').classes()).not.toContain('is-active');
    w.unmount();
  });
});
