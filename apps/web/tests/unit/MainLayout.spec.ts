import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { Quasar } from 'quasar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import App from '../../src/App.vue';
import routes from '../../src/router/routes';

// Pages that load data get an empty API, as an idle daemon would answer.
vi.mock('../../src/api', () => ({
  api: {
    runsPage: () => Promise.resolve({ runs: [], next_before: null }),
    listJobs: () => Promise.resolve({ jobs: [], now: new Date().toISOString(), warnings: [] }),
  },
}));

const realWidth = window.innerWidth;

async function mountAt(width: number, path: string) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  const router = createRouter({ history: createMemoryHistory(), routes });
  await router.push(path);
  const w = mount(App, { global: { plugins: [Quasar, createPinia(), router] }, attachTo: document.body });
  // Quasar installs its Screen plugin once and then follows (debounced) resize events.
  window.dispatchEvent(new Event('resize'));
  await vi.waitFor(() => {
    const layout = w.find('.q-layout');
    expect(layout.exists()).toBe(true);
    expect(w.find(width >= 1024 ? '.q-drawer' : '.q-footer').exists()).toBe(true);
  });
  await flushPromises();
  return w;
}

beforeEach(() => {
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
  it('shows the bottom tab bar on phones', async () => {
    const w = await mountAt(390, '/');
    expect(w.find('.q-footer .q-tabs').exists()).toBe(true);
    expect(w.find('.q-footer').text()).toContain('Upcoming');
    expect(w.find('.q-footer').text()).toContain('Calendar');
    expect(w.find('.q-footer').text()).toContain('Activity');
    expect(w.find('.q-drawer').exists()).toBe(false);
    expect(w.find('.q-header [aria-label="Settings"]').exists()).toBe(true);
    w.unmount();
  });

  it('shows a left drawer and the job beside the list at ≥ 1024 px', async () => {
    const w = await mountAt(1280, '/jobs/abc');
    expect(w.find('.q-drawer').exists()).toBe(true);
    expect(w.find('.q-footer').exists()).toBe(false);
    expect(w.text()).toContain('Upcoming');
    expect(w.text()).toContain('Job abc');
    w.unmount();
  });

  it('shows only the job on phones', async () => {
    const w = await mountAt(390, '/activity/jobs/abc');
    expect(w.text()).toContain('Job abc');
    expect(w.find('.q-page > .col').isVisible()).toBe(false);
    w.unmount();
  });
});
