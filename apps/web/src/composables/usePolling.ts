import { onMounted, onUnmounted } from 'vue';
import { useSessionStore } from '../stores/session';

/**
 * Runs `load` on mount, every `intervalMs` while the tab is visible, and at once when the tab
 * becomes visible or the window gains focus. Two loads never overlap.
 *
 * A background trigger (interval, focus, visibility) during a load shares it. `refresh()` is for
 * "something just changed": during a load it queues exactly one trailing load (several calls
 * coalesce) and resolves when that trailing load finishes, so it never returns pre-change data.
 *
 * Rejections from background and focus loads go to `onError`, by default the session store's
 * `handleError`, so a 401 reaches the sign-in gate without per-store code. A `refresh()` caller
 * gets the rejection itself.
 */
export function usePolling(
  load: () => Promise<void>,
  intervalMs = 15_000,
  opts: { onError?: (e: unknown) => void } = {},
): { refresh(): Promise<void> } {
  const onError = opts.onError ?? ((e: unknown) => useSessionStore().handleError(e));
  let inFlight: Promise<void> | null = null;
  let dirty = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  async function cycle(): Promise<void> {
    try {
      do {
        dirty = false;
        await load();
      } while (dirty);
    } finally {
      inFlight = null;
    }
  }

  function refresh(): Promise<void> {
    if (inFlight) dirty = true;
    else inFlight = cycle();
    return inFlight;
  }

  const poll = () => {
    (inFlight ?? refresh()).catch(onError);
  };
  const pollIfVisible = () => {
    if (document.visibilityState === 'visible') poll();
  };

  onMounted(() => {
    poll();
    timer = setInterval(pollIfVisible, intervalMs);
    document.addEventListener('visibilitychange', pollIfVisible);
    window.addEventListener('focus', poll);
  });

  onUnmounted(() => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', pollIfVisible);
    window.removeEventListener('focus', poll);
  });

  return { refresh };
}
