import { ApiError } from '@cronbot/client';
import { createPinia, setActivePinia } from 'pinia';
import { Notify, Quasar } from 'quasar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, markRaw } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import routes from '../../src/router/routes';
import { useSessionStore } from '../../src/stores/session';

let router: Router;

beforeEach(async () => {
  router = createRouter({ history: createMemoryHistory(), routes });
  // As Quasar's generated app does: every store gets the router.
  const pinia = createPinia();
  pinia.use(() => ({ router: markRaw(router) }));
  // Notify.create exists once the plugin is installed, as in the app.
  createApp({}).use(Quasar, { plugins: { Notify } }).use(pinia).use(router);
  setActivePinia(pinia);
  await router.push('/settings');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('session store', () => {
  it('a 401 sets signedOut and routes to /signed-out', async () => {
    const notify = vi.spyOn(Notify, 'create').mockImplementation(() => () => undefined);
    const session = useSessionStore();
    expect(session.signedOut).toBe(false);
    session.handleError(new ApiError(401, 'unauthorized', 'no session'));
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/signed-out'));
    expect(session.signedOut).toBe(true);
    expect(notify).not.toHaveBeenCalled();
  });

  it('a 409 shows a notification and does not sign out', async () => {
    const notify = vi.spyOn(Notify, 'create').mockImplementation(() => () => undefined);
    const session = useSessionStore();
    session.handleError(new ApiError(409, 'claimed', 'the job is already running'));
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'negative', message: 'the job is already running' }),
    );
    expect(session.signedOut).toBe(false);
    expect(router.currentRoute.value.path).toBe('/settings');
  });

  it('a non-API error shows its message', () => {
    const notify = vi.spyOn(Notify, 'create').mockImplementation(() => () => undefined);
    useSessionStore().handleError(new Error('cronbot is not reachable'));
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'cronbot is not reachable' }),
    );
  });
});
