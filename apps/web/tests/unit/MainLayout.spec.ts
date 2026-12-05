import type { DoctorResponse, Run } from '@cronbot/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { Quasar } from 'quasar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markRaw } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import App from '../../src/App.vue';
import routes from '../../src/router/routes';
import { formatWhen } from '../../src/format';

// The shell's own requests answer from `handlers`; every other request (the pages') stays pending.
const handlers = vi.hoisted(() => ({}) as Record<string, (...args: unknown[]) => Promise<unknown>>);
vi.mock('../../src/api', () => ({
  api: new Proxy(
    {},
    { get: (_, key: string) => handlers[key] ?? (() => new Promise(() => undefined)) },
  ),
}));

const realWidth = window.innerWidth;

const run = (id: string): Run => ({
  id,
  job_id: 'j1',
  agent: 'claude',
  occurrence: '2026-11-15T09:00',
  started_at: '2026-11-15T14:00:00.000Z',
  ended_at: null,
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
  waiting: true,
});

function doctorAt(tickFinished: string | null, tickStarted = tickFinished): DoctorResponse {
  return {
    checks: [],
    daemon: {
      started_at: null,
      tick_started_at: tickStarted,
      tick_finished_at: tickFinished,
      tick_error: null,
      watchdog_fired_at: null,
      watchdog_reason: null,
      http_error: null,
    },
  };
}

/** Serves the waiting list for the shell's poll; other run queries (the pages') stay pending. */
function serveWaiting(runs: Run[]) {
  handlers.runsPage = (q) =>
    (q as { waiting?: boolean }).waiting
      ? Promise.resolve({ runs, next_before: null })
      : new Promise(() => undefined);
}

async function mountAt(width: number, path: string) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  const router = createRouter({ history: createMemoryHistory(), routes });
  const pinia = createPinia();
  pinia.use(() => ({ router: markRaw(router) }));
  await router.push(path);
  const w = mount(App, {
    global: { plugins: [Quasar, router, pinia] },
    attachTo: document.body,
  });
  // Quasar installs its Screen plugin once and then follows (debounced) resize events.
  window.dispatchEvent(new Event('resize'));
  await vi.waitFor(() => {
    expect(w.find('[data-test="shell"]').exists()).toBe(true);
    expect(w.find(width >= 1024 ? '[data-test="rail"]' : '[data-test="bottom-bar"]').exists()).toBe(
      true,
    );
  });
  await flushPromises();
  return w;
}

beforeEach(() => {
  for (const key of Object.keys(handlers)) delete handlers[key];
  // jsdom has no ResizeObserver; QLayout watches its size with one.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: realWidth });
  document.body.innerHTML = '';
});

describe('MainLayout', () => {
  it('shows the bottom bar with all four destinations on phones, and no toolbar', async () => {
    const w = await mountAt(390, '/');
    const bar = w.find('[data-test="bottom-bar"]');
    expect(bar.text()).toContain('Upcoming');
    expect(bar.text()).toContain('Activity');
    expect(bar.text()).toContain('Calendar');
    expect(bar.text()).toContain('Settings');
    expect(w.find('[data-test="rail"]').exists()).toBe(false);
    expect(w.find('.q-header').exists()).toBe(false);
    expect(w.find('.q-toolbar').exists()).toBe(false);
    w.unmount();
  });

  it('shows the rail and the job beside the list at ≥ 1024 px', async () => {
    const w = await mountAt(1280, '/jobs/abc');
    const rail = w.find('[data-test="rail"]');
    expect(rail.text()).toContain('cronbot');
    expect(rail.text()).toContain('Settings');
    expect(w.find('[data-test="bottom-bar"]').exists()).toBe(false);
    expect(w.text()).toContain('Upcoming');
    expect(w.text()).toContain('Job abc');
    w.unmount();
  });

  it('puts the mascot beside the name in the rail, under the app base, on a deep route', async () => {
    const w = await mountAt(1280, '/jobs/abc');
    const wordmark = w.find('[data-test="wordmark"]');
    expect(wordmark.text()).toBe('cronbot');
    const img = wordmark.find('img');
    // A bare relative src would resolve against /ui/jobs/; a bare /favicon.svg misses /ui/.
    expect(img.attributes('src')).toBe(`${import.meta.env.BASE_URL}favicon.svg`);
    expect(img.attributes('src')).toMatch(/^\//);
    // Decorative: the name is right beside it.
    expect(img.attributes('alt')).toBe('');
    w.unmount();
  });

  it('shows only the job on phones', async () => {
    const w = await mountAt(390, '/activity/jobs/abc');
    expect(w.text()).toContain('Job abc');
    expect(w.find('[data-pane="list"]').isVisible()).toBe(false);
    w.unmount();
  });

  it('marks only the destination the route belongs to', async () => {
    const onCalendar = await mountAt(390, '/calendar');
    const current = onCalendar.findAll('[aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0]?.text()).toContain('Calendar');
    onCalendar.unmount();

    const onJob = await mountAt(1280, '/jobs/abc');
    const jobCurrent = onJob.findAll('[aria-current="page"]');
    expect(jobCurrent).toHaveLength(1);
    expect(jobCurrent[0]?.text()).toContain('Upcoming');
    onJob.unmount();

    const onNew = await mountAt(1280, '/jobs/new');
    expect(onNew.findAll('[aria-current="page"]')).toHaveLength(0);
    onNew.unmount();
  });

  it('badges Activity with the number of runs waiting', async () => {
    serveWaiting([run('w1'), run('w2')]);
    const w = await mountAt(390, '/calendar');
    await vi.waitFor(() => expect(w.find('[data-test="waiting-badge"]').exists()).toBe(true));
    const badge = w.find('[data-test="waiting-badge"]');
    expect(badge.text()).toBe('2');
    expect(badge.element.closest('[data-destination="activity"]')).not.toBeNull();
    w.unmount();

    serveWaiting([]);
    const none = await mountAt(390, '/calendar');
    expect(none.find('[data-test="waiting-badge"]').exists()).toBe(false);
    none.unmount();
  });

  it('says the daemon is not ticking when the last tick is 10 minutes old', async () => {
    const tenMinutesAgo = new Date(Date.now() - 10 * 60_000).toISOString();
    handlers.doctor = () => Promise.resolve(doctorAt(tenMinutesAgo));
    const w = await mountAt(1280, '/calendar');
    await vi.waitFor(() =>
      expect(w.find('[data-test="daemon-status"]').text()).toContain('Not ticking'),
    );
    expect(w.find('[data-test="daemon-status"]').classes()).toContain('is-stale');
    w.unmount();
  });

  it('says the daemon is ticking after a recent tick', async () => {
    const aMinuteAgo = new Date(Date.now() - 60_000).toISOString();
    handlers.doctor = () => Promise.resolve(doctorAt(aMinuteAgo));
    const w = await mountAt(1280, '/calendar');
    await vi.waitFor(() =>
      expect(w.find('[data-test="daemon-status"]').text()).toContain('Ticking'),
    );
    expect(w.find('[data-test="daemon-status"]').text()).not.toContain('Not ticking');
    w.unmount();
  });

  it('shows the last tick as the same text the Settings screen shows', async () => {
    const started = new Date(Date.now() - 30_000).toISOString();
    const finished = new Date(Date.now() - 60_000).toISOString();
    handlers.doctor = () => Promise.resolve(doctorAt(finished, started));
    const w = await mountAt(1280, '/calendar');
    await vi.waitFor(() =>
      expect(w.find('[data-test="daemon-status"]').text()).toContain('Ticking'),
    );
    expect(w.find('[data-test="daemon-status"]').text()).toContain(
      `Last tick ${formatWhen(started, new Date().toISOString())}`,
    );
    w.unmount();
  });

  it('says the daemon is not ticking when it has never ticked', async () => {
    handlers.doctor = () => Promise.resolve(doctorAt(null));
    const w = await mountAt(1280, '/calendar');
    await vi.waitFor(() =>
      expect(w.find('[data-test="daemon-status"]').text()).toContain('Not ticking'),
    );
    w.unmount();
  });

  it('says the daemon is not ticking when it cannot be reached', async () => {
    handlers.doctor = () => Promise.reject(new Error('Failed to fetch'));
    const w = await mountAt(1280, '/calendar');
    const status = () => w.find('[data-test="daemon-status"]');
    await vi.waitFor(() => expect(status().text()).toContain('Not ticking'));
    expect(status().text()).toContain('Cannot reach the daemon');
    expect(status().classes()).toContain('is-stale');
    w.unmount();
  });

  it('stops saying ticking once the daemon stops answering, and recovers', async () => {
    const aMinuteAgo = new Date(Date.now() - 60_000).toISOString();
    let reachable = true;
    handlers.doctor = () =>
      reachable
        ? Promise.resolve(doctorAt(aMinuteAgo))
        : Promise.reject(new Error('Failed to fetch'));
    const w = await mountAt(1280, '/calendar');
    const status = () => w.find('[data-test="daemon-status"]');
    await vi.waitFor(() => expect(status().text()).toContain('Ticking'));
    expect(status().text()).not.toContain('Not ticking');

    // The shell's polls also run when the window gains focus.
    reachable = false;
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(status().text()).toContain('Not ticking'));
    expect(status().classes()).toContain('is-stale');

    reachable = true;
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(status().text()).not.toContain('Not ticking'));
    expect(status().text()).toContain('Ticking');
    w.unmount();
  });
});
