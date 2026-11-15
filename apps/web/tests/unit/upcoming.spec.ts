import type { Job, Run } from '@cronbot/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { Notify, Quasar } from 'quasar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markRaw } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import App from '../../src/App.vue';
import routes from '../../src/router/routes';
import { useJobsStore } from '../../src/stores/jobs';

const api = vi.hoisted(() => ({
  listJobs: vi.fn(),
  runsPage: vi.fn(),
  options: vi.fn(),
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
    // jsdom has no Web Animations; QExpansionItem slides open with one and settles on a timer.
    Element.prototype.animate = vi.fn(
      () => ({ cancel() {}, reverse() {}, onfinish: null }) as unknown as Animation,
    );
  });

  afterEach(() => {
    delete (Element.prototype as Partial<Element>).animate;
    vi.unstubAllGlobals();
    vi.resetAllMocks();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: realWidth });
    document.body.innerHTML = '';
  });

  async function mountUpcoming() {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const router = createRouter({ history: createMemoryHistory(), routes });
    const pinia = createPinia();
    pinia.use(() => ({ router: markRaw(router) }));
    await router.push('/');
    const w = mount(App, {
      global: { plugins: [[Quasar, { plugins: { Notify } }], pinia, router] },
      attachTo: document.body,
    });
    await vi.waitFor(() => expect(w.find('[data-group]').exists()).toBe(true));
    await flushPromises();
    return w;
  }

  it('a repeating job shows ↻ and every day', async () => {
    api.listJobs.mockResolvedValue({
      jobs: [
        job('rep', { every: '1d', agent: 'codex' }, at(0, 19)),
        job('one', { agent: 'claude' }, at(1, 9)),
        job('gone', { status: 'done' }, null),
      ],
      now: NOW,
      warnings: [],
    });
    api.runsPage.mockResolvedValue({ runs: [run('r1', 'rep', 'needs_you')], next_before: null });
    const w = await mountUpcoming();

    const today = w.find('[data-group="Today"]');
    expect(today.text()).toContain('label rep');
    expect(today.text()).toContain('check rep');
    expect(today.text()).toContain('↻');
    expect(today.text()).toContain('today 7:00pm · every day');
    expect(today.text()).toContain('needed you');
    expect(today.text()).toContain('codex'); // not the default agent

    const tomorrow = w.find('[data-group="Tomorrow"]');
    expect(tomorrow.text()).toContain('1');
    expect(tomorrow.text()).toContain('tomorrow 9:00am');
    expect(tomorrow.text()).not.toContain('claude'); // the default agent is not shown

    // Not scheduled is collapsed: its rows are not shown until it is opened.
    const notScheduled = w.find('[data-group="Not scheduled"]');
    expect(notScheduled.text()).toContain('Not scheduled (1)');
    expect(notScheduled.find('.q-item.job-row').isVisible()).toBe(false);
    await notScheduled.find('.q-expansion-item__container > .q-item').trigger('click');
    await vi.waitFor(() => expect(notScheduled.find('.q-item.job-row').isVisible()).toBe(true));
    expect(notScheduled.text()).toContain('label gone');

    expect(w.find('[aria-label="Add a job"]').attributes('href')).toBe('/jobs/new');
    w.unmount();
  });
});
