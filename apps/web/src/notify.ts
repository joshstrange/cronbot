import type { Warning } from '@cronbot/protocol';
import { Notify } from 'quasar';

// Toasts for pages and components. Kept in a .ts module, as the session store's are: Quasar's Vite
// plugin rewrites a .vue file's `quasar` imports to per-file ones, so a Notify imported in a .vue
// file is not the object tests (and the session store) see.

export function notify(type: 'positive' | 'warning', message: string, timeout?: number): void {
  Notify.create({ type, message, ...(timeout === undefined ? {} : { timeout }) });
}

/** A successful response's non-fatal notes, each as a toast that stays a little longer. */
export function notifyWarnings(warnings: readonly Warning[]): void {
  for (const w of warnings) notify('warning', w.message, 8000);
}
