import { testStateDir } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DateTime } from 'luxon';
import { openDb, openDbReadOnly } from '../src/db.js';
import { getDaemonState, setDaemonState } from '../src/daemon-state.js';

const now = DateTime.fromISO('2026-09-01T10:00:00Z', { zone: 'utc' });

test('set then get round-trips, and null deletes', () => {
  const db = openDb(join(testStateDir, 'daemon-state.db'));
  assert.deepEqual(getDaemonState(db), {});
  setDaemonState(db, { daemon_started_at: 'a', tick_error: 'boom' }, now);
  assert.deepEqual(getDaemonState(db), { daemon_started_at: 'a', tick_error: 'boom' });
  setDaemonState(db, { tick_error: null, tick_started_at: 'b' }, now.plus({ seconds: 5 }));
  assert.deepEqual(getDaemonState(db), { daemon_started_at: 'a', tick_started_at: 'b' });
  const row = db.raw
    .prepare("SELECT updated_at FROM daemon_state WHERE key = 'tick_started_at'")
    .get();
  assert.deepEqual(row, { updated_at: '2026-09-01T10:00:05Z' });
});

test('openDbReadOnly returns null for a missing file and does not create it', () => {
  const file = join(testStateDir, 'missing.db');
  assert.equal(openDbReadOnly(file), null);
  assert.equal(existsSync(file), false);
});

test('openDbReadOnly refuses writes', () => {
  const file = join(testStateDir, 'ro.db');
  openDb(file).raw.close();
  const ro = openDbReadOnly(file);
  assert.ok(ro);
  assert.deepEqual(getDaemonState(ro), {});
  assert.throws(() =>
    ro.raw.prepare("INSERT INTO daemon_state (key, value, updated_at) VALUES ('k','v','t')").run(),
  );
});
