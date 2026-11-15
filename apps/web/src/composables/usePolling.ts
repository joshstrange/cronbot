import { onMounted, onUnmounted } from 'vue';

/**
 * Runs `load` on mount, every `intervalMs` while the tab is visible, and at once when the tab
 * becomes visible or the window gains focus. Two loads never overlap: a trigger during a load
 * shares it. Stops on unmount.
 *
 * `load` reports its own failures (stores pass them to `useSessionStore().handleError`); a
 * rejection from a background trigger is only logged.
 */
export function usePolling(
  load: () => Promise<void>,
  intervalMs = 15_000,
): { refresh(): Promise<void> } {
  let inFlight: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  function refresh(): Promise<void> {
    inFlight ??= (async () => {
      try {
        await load();
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  const poll = () => {
    refresh().catch((e: unknown) => console.error(e));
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
