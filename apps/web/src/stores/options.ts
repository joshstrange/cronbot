import type { Options } from '@cronbot/protocol';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '../api';

/** How long a fetched `/v1/options` is reused before `load()` asks again. */
const TTL_MS = 60_000;

/** The form's choices: trusted folders, workspaces, permission modes and defaults. */
export const useOptionsStore = defineStore('options', () => {
  const options = ref<Options | null>(null);
  let loadedAt = 0;
  let inFlight: Promise<Options> | null = null;

  /** The cached options while fresh (60 s), else a fetch; concurrent callers share it. */
  function load(): Promise<Options> {
    if (options.value && Date.now() - loadedAt < TTL_MS) return Promise.resolve(options.value);
    inFlight ??= api
      .options()
      .then((o) => {
        options.value = o;
        loadedAt = Date.now();
        return o;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  return { options, load };
});
