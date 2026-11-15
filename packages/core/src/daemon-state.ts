import type { DateTime } from 'luxon';
import { instant } from './time.js';
import { all, type Db, exec, transaction } from './db.js';

/** What the daemon records about itself, for doctor and the watchdog. */
export type DaemonKey =
  | 'daemon_started_at'
  | 'tick_started_at'
  | 'tick_finished_at'
  | 'tick_error'
  | 'watchdog_fired_at'
  | 'watchdog_reason'
  /** Why the HTTP server could not bind; cleared once it has. */
  | 'http_error';

/** Set the keys in `patch` (a `null` deletes its key), stamping them with `now`. */
export function setDaemonState(
  db: Db,
  patch: Partial<Record<DaemonKey, string | null>>,
  now: DateTime,
): void {
  const at = instant(now);
  transaction(db, () => {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      if (value === null) {
        exec(db, db.deleteFrom('daemon_state').where('key', '=', key));
      } else {
        exec(
          db,
          db
            .insertInto('daemon_state')
            .values({ key, value, updated_at: at })
            .onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: at })),
        );
      }
    }
  });
}

export function getDaemonState(db: Db): Partial<Record<DaemonKey, string>> {
  const out: Partial<Record<DaemonKey, string>> = {};
  for (const row of all(db, db.selectFrom('daemon_state').selectAll())) {
    out[row.key as DaemonKey] = row.value;
  }
  return out;
}
