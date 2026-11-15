import { ApiError } from '@cronbot/client';
import { defineStore } from 'pinia';
import { Notify } from 'quasar';

/** Where every failed request ends up: a 401 signs the browser out, anything else is a toast. */
export const useSessionStore = defineStore('session', {
  state: () => ({
    signedOut: false,
  }),
  actions: {
    handleError(e: unknown): void {
      if (e instanceof ApiError && e.status === 401) {
        this.signedOut = true;
        if (this.router.currentRoute.value.name !== 'signed-out') {
          void this.router.push({ name: 'signed-out' });
        }
        return;
      }
      Notify.create({ type: 'negative', message: e instanceof Error ? e.message : String(e) });
    },
  },
});
