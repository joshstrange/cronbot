import { ApiError } from '@cronbot/client';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { Notify, Quasar } from 'quasar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, markRaw } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import routes from '../../src/router/routes';
import { usePolling } from '../../src/composables/usePolling';

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

function mountPoller(load: () => Promise<void>, opts?: { onError?: (e: unknown) => void }) {
  let refresh: () => Promise<void> = () => Promise.resolve();
  const Poller = defineComponent({
    setup() {
      refresh = usePolling(load, 15_000, opts).refresh;
      return () => h('div');
    },
  });
  const w = mount(Poller);
  return Object.assign(w, { refresh: () => refresh() });
}

/** A load whose every call stays pending until `finishNext()` resolves the oldest one. */
function controlledLoad() {
  const pending: Array<() => void> = [];
  let active = 0;
  let maxActive = 0;
  const load = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        pending.push(() => {
          active -= 1;
          resolve();
        });
      }),
  );
  return {
    load,
    finishNext: () => pending.shift()?.(),
    maxActive: () => maxActive,
  };
}

describe('usePolling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setVisibility('visible');
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('polls every 15 s while visible', async () => {
    const load = vi.fn(() => Promise.resolve());
    const w = mountPoller(load);
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(load).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(load).toHaveBeenCalledTimes(3);
    w.unmount();
  });

  it('does not poll while hidden', async () => {
    setVisibility('hidden');
    const load = vi.fn(() => Promise.resolve());
    const w = mountPoller(load);
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledTimes(1); // the load on mount
    await vi.advanceTimersByTimeAsync(60_000);
    expect(load).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledTimes(2); // at once on becoming visible
    w.unmount();
  });

  it('refetches on focus', async () => {
    const load = vi.fn(() => Promise.resolve());
    const w = mountPoller(load);
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledTimes(2);
    w.unmount();
  });

  it('never overlaps loads', async () => {
    let finish: () => void = () => undefined;
    const load = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const w = mountPoller(load);
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledTimes(1);
    // Still in flight: the interval, focus and visibility must all wait for it.
    await vi.advanceTimersByTimeAsync(45_000);
    window.dispatchEvent(new Event('focus'));
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledTimes(2);
    finish();
    w.unmount();
  });

  it('stops on unmount', async () => {
    const load = vi.fn(() => Promise.resolve());
    const w = mountPoller(load);
    await vi.advanceTimersByTimeAsync(0);
    w.unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event('focus'));
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('refresh during an in-flight load runs one trailing load after it', async () => {
    const c = controlledLoad();
    const w = mountPoller(c.load);
    await vi.advanceTimersByTimeAsync(0);
    expect(c.load).toHaveBeenCalledTimes(1);
    let resolved = false;
    const p = w.refresh().then(() => {
      resolved = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(c.load).toHaveBeenCalledTimes(1);
    c.finishNext();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.load).toHaveBeenCalledTimes(2);
    expect(resolved).toBe(false); // resolves when the trailing load finishes
    c.finishNext();
    await p;
    expect(resolved).toBe(true);
    expect(c.load).toHaveBeenCalledTimes(2);
    w.unmount();
  });

  it('several refreshes during one load coalesce into one trailing load', async () => {
    const c = controlledLoad();
    const w = mountPoller(c.load);
    await vi.advanceTimersByTimeAsync(0);
    const all = Promise.all([w.refresh(), w.refresh(), w.refresh()]);
    c.finishNext();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.load).toHaveBeenCalledTimes(2);
    c.finishNext();
    await all;
    await vi.advanceTimersByTimeAsync(0);
    expect(c.load).toHaveBeenCalledTimes(2);
    w.unmount();
  });

  it('loads still never overlap', async () => {
    const c = controlledLoad();
    const w = mountPoller(c.load);
    await vi.advanceTimersByTimeAsync(0);
    const p = w.refresh();
    void w.refresh();
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(30_000);
    c.finishNext();
    await vi.advanceTimersByTimeAsync(0);
    c.finishNext();
    await p;
    expect(c.maxActive()).toBe(1);
    w.unmount();
  });

  it('passes background load rejections to onError', async () => {
    const err = new Error('boom');
    const onError = vi.fn();
    const w = mountPoller(() => Promise.reject(err), { onError });
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledWith(err);
    w.unmount();
  });

  it('a background 401 routes to /signed-out via the default onError', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes });
    const pinia = createPinia();
    pinia.use(() => ({ router: markRaw(router) }));
    createApp({}).use(Quasar, { plugins: { Notify } }).use(pinia).use(router);
    setActivePinia(pinia);
    vi.useRealTimers();
    await router.push('/settings');
    const w = mountPoller(() => Promise.reject(new ApiError(401, 'unauthorized', 'no session')));
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/signed-out'));
    w.unmount();
  });
});
