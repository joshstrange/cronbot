import { testStateDir } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { DateTime } from 'luxon';
import { type Db, openDb } from '../src/db.js';
import { NotFound } from '../src/errors.js';
import { SessionStore } from '../src/sessions.js';

let count = 0;

function harness() {
  count += 1;
  const db: Db = openDb(join(testStateDir, `sessions-${count}.db`));
  const clock = { now: DateTime.fromISO('2026-09-01T10:00:00Z', { zone: 'utc' }) };
  const store = new SessionStore(db, () => clock.now);
  return { db, clock, store };
}

test('a login link redeems once', () => {
  const { store } = harness();
  const { code } = store.createLoginLink();
  const got = store.redeem(code, 'iPhone');
  assert.ok(got);
  assert.equal(got.session.label, 'iPhone');
  assert.match(got.session.id, /^[0-9a-f]{16}$/);
  assert.equal(store.redeem(code, 'iPhone'), null);
});

test('an unknown login code does not redeem', () => {
  const { store } = harness();
  assert.equal(store.redeem('nope', 'x'), null);
});

test('a login link expires after 600 s', () => {
  const { store, clock } = harness();
  const { code, expires_at } = store.createLoginLink();
  assert.equal(expires_at, '2026-09-01T10:10:00Z');
  clock.now = clock.now.plus({ seconds: 601 });
  assert.equal(store.redeem(code, 'late'), null);
});

test('codes and secrets are stored hashed', () => {
  const { store, db } = harness();
  const { code } = store.createLoginLink();
  const { secret } = store.redeem(code, 'iPhone') as { secret: string };
  const dump = JSON.stringify([
    db.raw.prepare('SELECT * FROM login_links').all(),
    db.raw.prepare('SELECT * FROM sessions').all(),
  ]);
  assert.ok(!dump.includes(code));
  assert.ok(!dump.includes(secret));
});

test('authenticate accepts the secret and rejects a wrong one', () => {
  const { store } = harness();
  const { secret, session } = store.redeem(store.createLoginLink().code, 'a') as {
    secret: string;
    session: { id: string };
  };
  assert.equal(store.authenticate(secret)?.id, session.id);
  assert.equal(store.authenticate('wrong'), null);
});

test('a revoked session no longer authenticates', () => {
  const { store } = harness();
  const { secret, session } = store.redeem(store.createLoginLink().code, 'a') as {
    secret: string;
    session: { id: string };
  };
  assert.ok(store.revoke(session.id).revoked_at);
  assert.equal(store.authenticate(secret), null);
  assert.throws(() => store.revoke('0000000000000000'), NotFound);
});

test('a 401-day-old session no longer authenticates', () => {
  const { store, clock } = harness();
  const { secret } = store.redeem(store.createLoginLink().code, 'a') as { secret: string };
  clock.now = clock.now.plus({ days: 399 });
  assert.ok(store.authenticate(secret));
  clock.now = clock.now.plus({ days: 2 });
  assert.equal(store.authenticate(secret), null);
});

test('last_seen_at moves at most once a minute', () => {
  const { store, clock } = harness();
  const { secret } = store.redeem(store.createLoginLink().code, 'a') as { secret: string };
  const first = store.authenticate(secret)?.last_seen_at;
  clock.now = clock.now.plus({ seconds: 30 });
  assert.equal(store.authenticate(secret)?.last_seen_at, first);
  clock.now = clock.now.plus({ seconds: 31 });
  const later = store.authenticate(secret)?.last_seen_at;
  assert.notEqual(later, first);
  assert.equal(later, '2026-09-01T10:01:01Z');
});

test('list is live sessions, newest first', () => {
  const { store, clock } = harness();
  const a = store.redeem(store.createLoginLink().code, 'a') as { session: { id: string } };
  clock.now = clock.now.plus({ seconds: 5 });
  const b = store.redeem(store.createLoginLink().code, 'b') as { session: { id: string } };
  assert.deepEqual(
    store.list().map((s) => s.id),
    [b.session.id, a.session.id],
  );
});

test('revokeAll returns the count and list() is empty after', () => {
  const { store } = harness();
  store.redeem(store.createLoginLink().code, 'a');
  store.redeem(store.createLoginLink().code, 'b');
  assert.equal(store.revokeAll(), 2);
  assert.deepEqual(store.list(), []);
  assert.equal(store.revokeAll(), 0);
});
